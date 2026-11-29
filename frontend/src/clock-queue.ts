import type { ClockEntry } from "./api";

/** One step of the calendar grid; keyboard commands move by this amount. */
export const SLOT_MS = 15 * 60 * 1000;

export type ClockCommandKind = "move" | "resize";

export interface ClockCommandBase {
  start: Date;
  end: Date;
  revision: string;
}

export interface ClockSaveRequest {
  id: string;
  start: Date;
  end: Date;
  expectedRevision: string;
}

export interface ClockQueueCallbacks {
  /** Saves one time change. Returns the saved entry with its new revision. */
  save: (request: ClockSaveRequest) => Promise<ClockEntry>;
  /** Called once after the last queued command for an event saved successfully. */
  onDrained: () => void;
  /** Called when a save failed. The queue for that event stops and clears. */
  onError: (error: unknown) => void;
}

interface QueueState {
  /** The latest queued target, which later commands build on. */
  start: Date;
  end: Date;
  /** The revision returned by the last successful save. */
  revision: string;
  tail: Promise<void>;
  /** Commands accepted but not finished yet. */
  pending: number;
  /**
   * Creation order of the latest successful save. A fetch acknowledges every
   * snapshot whose latest save completed before the fetch began, because the
   * fetched file state includes those saves or supersedes them. The counter
   * advances at save completion, not at command creation, so a fetch that
   * starts while a save is still running cannot clear that save's snapshot.
   * Revisions themselves are file-wide hashes and cannot be ordered, so
   * ordering comes from this counter instead.
   */
  generation: number;
}

/**
 * Serializes keyboard time changes per event ID.
 *
 * Rapid key presses must not reuse stale times or revisions. The first
 * command starts a request at once; later commands for the same event apply
 * their increment to the queued target and wait for the running request.
 * Each successful request carries the revision returned by the previous one,
 * so a fast sequence saves every increment instead of the same one twice.
 *
 * A drained queue keeps its saved times and revision as a retained snapshot.
 * FullCalendar still shows the old event until its refresh installs fresh
 * data, so a command in that window builds on the snapshot instead of the
 * stale event. The calendar integration marks each fetch with beginFetch and
 * closes it with acknowledgeFetch. A snapshot is cleared when a fetch that
 * began after the snapshot's latest save completed, because the fetched file
 * state includes that save or supersedes it. A fetch that began before the
 * save leaves the snapshot in place, so an older overlapping fetch cannot
 * discard a newer snapshot. Revisions are not compared, because they are
 * file-wide hashes with no order.
 */
export class ClockTimeQueue {
  private queues = new Map<string, QueueState>();
  /** Counts snapshot creations; fetch tokens are snapshots of this counter. */
  private generation = 0;

  constructor(private readonly callbacks: ClockQueueCallbacks) {}

  /**
   * Applies one command for the event and queues its request.
   * Returns false when the command is rejected, for example a resize that
   * would leave no duration. A rejected command sends no request.
   */
  command(id: string, kind: ClockCommandKind, base: ClockCommandBase, deltaMs: number): boolean {
    const existing = this.queues.get(id);
    if (existing === undefined) {
      const fresh: QueueState = {
        start: base.start,
        end: base.end,
        revision: base.revision,
        tail: Promise.resolve(),
        pending: 0,
        generation: ++this.generation
      };
      this.queues.set(id, fresh);
      if (!this.apply(fresh, kind, deltaMs)) {
        // Nothing was queued, so the fresh state must not stay in the map.
        this.queues.delete(id);
        return false;
      }
      this.enqueue(id, fresh);
      return true;
    }
    return this.applyAndEnqueue(id, existing, kind, deltaMs);
  }

  /** True while commands for the event are saved or waiting. */
  isBusy(id: string): boolean {
    const state = this.queues.get(id);
    return state !== undefined && state.pending > 0;
  }

  /**
   * Records a successful save that did not run through the queue, for example
   * a mouse drag. Later keyboard commands for the event chain from this state
   * instead of the stale event data. A pending queue for the event wins,
   * because its target is already ahead of the dragged result.
   */
  adopt(id: string, entry: ClockEntry): void {
    const state = this.queues.get(id);
    if (state !== undefined && state.pending > 0) {
      return;
    }
    this.queues.set(id, {
      start: new Date(entry.start),
      end: new Date(entry.end),
      revision: entry.revision,
      tail: Promise.resolve(),
      pending: 0,
      generation: ++this.generation
    });
  }

  /**
   * Marks the start of a calendar fetch. The returned token captures the
   * snapshots that exist now; acknowledgeFetch clears exactly those once the
   * fetch completes.
   */
  beginFetch(): number {
    return this.generation;
  }

  /**
   * Ends a fetch begun with beginFetch. Clears drained snapshots whose
   * latest save completed before the fetch began: the fetched file state
   * includes those saves or supersedes them, so the event data the calendar
   * installs is at least as new. Snapshots whose latest save completed while
   * the fetch was running stay, because the fetch may not include them. Pass
   * null when the fetch produced no clock data; nothing is cleared then.
   * Pending queues stay untouched, so a refresh never discards commands that
   * are still queued.
   */
  acknowledgeFetch(token: number | null): void {
    if (token === null) {
      return;
    }
    for (const [id, state] of this.queues) {
      if (state.pending === 0 && state.generation <= token) {
        this.queues.delete(id);
      }
    }
  }

  private applyAndEnqueue(
    id: string,
    state: QueueState,
    kind: ClockCommandKind,
    deltaMs: number
  ): boolean {
    if (!this.apply(state, kind, deltaMs)) {
      return false;
    }
    this.enqueue(id, state);
    return true;
  }

  private apply(state: QueueState, kind: ClockCommandKind, deltaMs: number): boolean {
    if (kind === "move") {
      state.start = new Date(state.start.getTime() + deltaMs);
      state.end = new Date(state.end.getTime() + deltaMs);
      return true;
    }
    const newEnd = new Date(state.end.getTime() + deltaMs);
    if (newEnd.getTime() <= state.start.getTime()) {
      return false;
    }
    state.end = newEnd;
    return true;
  }

  private enqueue(id: string, state: QueueState): void {
    state.pending += 1;
    // Snapshot the target now. A later command advances the state, but this
    // request must save the increment that was accepted for it.
    const target = { start: state.start, end: state.end };
    const step = async (): Promise<void> => {
      // A failure cleared this queue. The command was computed from state
      // that no longer exists, so it must not be sent.
      if (this.queues.get(id) !== state) {
        state.pending -= 1;
        return;
      }
      try {
        const entry = await this.callbacks.save({
          id,
          start: target.start,
          end: target.end,
          // Read the live revision so this request carries the revision
          // returned by the request before it.
          expectedRevision: state.revision
        });
        state.revision = entry.revision;
        // The save has completed, so file state from now on includes it.
        // Advance the generation here, not at command creation, or a fetch
        // that started while this save was pending would clear it.
        state.generation = ++this.generation;
        state.pending -= 1;
        if (state.pending === 0) {
          // The queue drained. Keep the saved times and revision as the base
          // for commands that arrive before the calendar refresh installs
          // fresh event data; acknowledgeFetch clears this state once a
          // fetch that began after the save completes.
          this.callbacks.onDrained();
        }
      } catch (error: unknown) {
        state.pending -= 1;
        if (this.queues.get(id) === state) {
          this.queues.delete(id);
        }
        this.callbacks.onError(error);
      }
    };
    state.tail = state.tail.then(step);
  }
}
