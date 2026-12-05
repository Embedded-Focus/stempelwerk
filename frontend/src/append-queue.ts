import type { ClockEntry } from "./api";

export interface AppendQueueCallbacks {
  /** Sends one append request after the clock with this id. */
  append: (id: string, expectedRevision: string) => Promise<ClockEntry>;
  /** Called after each successful append with the new entry. */
  onAppended: (entry: ClockEntry) => void;
  /** Called when the last queued append has finished successfully. */
  onDrained: () => void;
  /** Called when an append fails. The appends still queued are dropped. */
  onError: (error: unknown) => void;
}

interface KnownRevision {
  revision: string;
  /** The save counter value when this revision was stored. */
  generation: number;
}

/**
 * Serializes appends from the calendar keyboard shortcut.
 *
 * A revision is a hash of the whole file, so an append makes the revision
 * of every calendar event from that file stale until the calendar refetch
 * completes. Without this queue, a second quick press would send the stale
 * revision and get a false conflict. The queue runs one append at a time and
 * sends the revision that the previous append returned for the same file.
 * Pressing + three times therefore appends three entries in a row.
 */
export class AppendQueue {
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  /** Increments on every error, so queued appends from before it skip. */
  private epoch = 0;
  /** Increments on every successful append. */
  private generation = 0;
  private readonly revisions = new Map<string, KnownRevision>();

  constructor(private readonly callbacks: AppendQueueCallbacks) {}

  /** Queues one append after the clock. `revision` is the calendar event's revision. */
  command(id: string, fileId: string, revision: string): void {
    const epoch = this.epoch;
    this.pending += 1;
    this.chain = this.chain.then(async () => {
      try {
        if (epoch !== this.epoch) {
          return;
        }
        const expected = this.revisions.get(fileId)?.revision ?? revision;
        try {
          const entry = await this.callbacks.append(id, expected);
          this.generation += 1;
          this.revisions.set(fileId, { revision: entry.revision, generation: this.generation });
          this.callbacks.onAppended(entry);
        } catch (error: unknown) {
          this.epoch += 1;
          this.revisions.delete(fileId);
          this.callbacks.onError(error);
          return;
        }
        if (this.pending === 1) {
          this.callbacks.onDrained();
        }
      } finally {
        this.pending -= 1;
      }
    });
  }

  /** Waits until all queued appends have finished. Meant for tests. */
  idle(): Promise<void> {
    return this.chain;
  }

  /**
   * Marks the start of a calendar fetch. Pass the token to acknowledgeFetch
   * when the fetch completes.
   */
  beginFetch(): number {
    return this.generation;
  }

  /**
   * Forgets the revisions stored before the fetch began. The fetched events
   * carry those revisions or newer ones. Revisions stored while the fetch was
   * running stay, because the fetch may not include them. Pass null when the
   * fetch failed; nothing is forgotten then.
   */
  acknowledgeFetch(token: number | null): void {
    if (token === null) {
      return;
    }
    for (const [fileId, known] of this.revisions) {
      if (known.generation <= token) {
        this.revisions.delete(fileId);
      }
    }
  }
}
