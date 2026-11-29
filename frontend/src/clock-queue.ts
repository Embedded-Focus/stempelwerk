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
 * stale event. The calendar integration calls acknowledgeFetched with the
 * revisions of the fetched clock data. A snapshot is cleared only when the
 * fetched data confirms its saved revision, so an older overlapping fetch
 * cannot discard a newer snapshot.
 */
export class ClockTimeQueue {
  private queues = new Map<string, QueueState>();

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
        pending: 0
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
      pending: 0
    });
  }

  /**
   * Removes retained snapshots that the fetched clock data confirms.
   *
   * A snapshot is cleared only when the fetched revision equals the saved
   * revision, which means the fetch read the state after the save, or when
   * the fetched data no longer contains the event, which means the event is
   * gone. A fetch that started before the save returns an older revision and
   * leaves the snapshot in place, so a later command still chains from the
   * saved state. Pending queues stay untouched, so a refresh never discards
   * commands that are still queued. Pass null when the fetch produced no
   * clock data at all; nothing is cleared then.
   */
  acknowledgeFetched(revisions: ReadonlyMap<string, string> | null): void {
    if (revisions === null) {
      return;
    }
    for (const [id, state] of this.queues) {
      if (state.pending > 0) {
        continue;
      }
      const fetched = revisions.get(id);
      if (fetched === undefined || fetched === state.revision) {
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
        state.pending -= 1;
        if (state.pending === 0) {
          // The queue drained. Keep the saved times and revision as the base
          // for commands that arrive before the calendar refresh installs
          // fresh event data; acknowledgeAll clears this state later.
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
