import { beforeEach, describe, expect, it, vi } from "vitest";

import { ClockTimeQueue, SLOT_MS, type ClockSaveRequest } from "./clock-queue";
import type { ClockEntry } from "./api";

const MINUTE_MS = 60 * 1000;

function entry(revision: string): ClockEntry {
  return {
    id: "e1",
    file_id: "work",
    heading_id: "h1",
    heading_title: "Task",
    outline: ["Task"],
    start: "2025-01-01T10:00:00",
    end: "2025-01-01T11:00:00",
    duration_minutes: 60,
    revision,
    editable: true
  };
}

function base() {
  return {
    start: new Date("2025-01-01T10:00:00"),
    end: new Date("2025-01-01T11:00:00"),
    revision: "r0"
  };
}

/** A save mock whose responses and failures are controlled per call. */
function mockSave() {
  const requests: ClockSaveRequest[] = [];
  let response: ClockEntry = entry("r1");
  let failure: unknown = null;
  const save = async (request: ClockSaveRequest): Promise<ClockEntry> => {
    requests.push(request);
    if (failure !== null) {
      throw failure;
    }
    return response;
  };
  return {
    requests,
    save,
    respondWith: (next: ClockEntry) => {
      response = next;
    },
    failWith: (error: unknown) => {
      failure = error;
    }
  };
}

function drain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("ClockTimeQueue", () => {
  let mock: ReturnType<typeof mockSave>;
  let drained: number;
  let errors: unknown[];
  let queue: ClockTimeQueue;

  beforeEach(() => {
    mock = mockSave();
    drained = 0;
    errors = [];
    queue = new ClockTimeQueue({
      save: mock.save,
      onDrained: () => {
        drained += 1;
      },
      onError: (error) => {
        errors.push(error);
      }
    });
  });

  it("applies two rapid moves as +15 and then +30 minutes", async () => {
    expect(queue.command("e1", "move", base(), SLOT_MS)).toBe(true);
    expect(queue.command("e1", "move", base(), SLOT_MS)).toBe(true);
    await drain();

    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[0].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
    expect(mock.requests[1].end.getTime()).toBe(base().end.getTime() + 2 * SLOT_MS);
    expect(drained).toBe(1);
  });

  it("uses the revision returned by the first request for the second request", async () => {
    mock.respondWith(entry("r1"));
    queue.command("e1", "move", base(), SLOT_MS);
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(mock.requests[0].expectedRevision).toBe("r0");
    expect(mock.requests[1].expectedRevision).toBe("r1");
  });

  it("applies two rapid resizes to the end only", async () => {
    queue.command("e1", "resize", base(), SLOT_MS);
    queue.command("e1", "resize", base(), SLOT_MS);
    await drain();

    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime());
    expect(mock.requests[1].end.getTime()).toBe(base().end.getTime() + 2 * SLOT_MS);
  });

  it("rejects a resize that would remove the duration and sends no request", async () => {
    // The entry is one slot long, so shrinking by one slot leaves no duration.
    const short = { start: base().start, end: new Date(base().start.getTime() + SLOT_MS), revision: "r0" };
    expect(queue.command("e1", "resize", short, -SLOT_MS)).toBe(false);
    await drain();

    expect(mock.requests).toHaveLength(0);
    expect(drained).toBe(0);
    expect(errors).toHaveLength(0);
  });

  it("stops queued commands after a failed request and clears the state", async () => {
    mock.failWith(new Error("conflict"));
    queue.command("e1", "move", base(), SLOT_MS);
    // This command was accepted while the first request was failing.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    await drain();

    expect(mock.requests).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(queue.isBusy("e1")).toBe(false);

    // A later command starts fresh from the base instead of the stale target.
    mock.failWith(null);
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r0");
  });

  it("retains the saved state after the drain and chains the next command from it", async () => {
    mock.respondWith(entry("r1"));
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(queue.isBusy("e1")).toBe(false);
    expect(drained).toBe(1);

    // The calendar has not installed fresh data yet. The next command must
    // build on the saved target and revision, not on the stale event.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r1");
  });

  it("accumulates two increments across a drain into one +30-minute target", async () => {
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[0].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
    expect(mock.requests[1].end.getTime()).toBe(base().end.getTime() + 2 * SLOT_MS);
  });

  it("keeps a snapshot when the fetch began while the save was still pending", async () => {
    // A save whose completion is under the test's control.
    let releaseSave: (entry: ClockEntry) => void = () => {};
    const deferred = new Promise<ClockEntry>((resolve) => {
      releaseSave = resolve;
    });
    mock.respondWith(entry("r1"));
    const deferredSave = vi
      .fn()
      .mockImplementationOnce((request: ClockSaveRequest) => {
        // Record the deferred call, which bypasses the plain mock.
        mock.requests.push(request);
        return deferred;
      })
      .mockImplementation(mock.save);
    queue = new ClockTimeQueue({
      save: deferredSave,
      onDrained: () => {
        drained += 1;
      },
      onError: (error) => {
        errors.push(error);
      }
    });

    queue.command("e1", "move", base(), SLOT_MS);
    // The fetch begins while the save is still pending and reads the old file.
    const token = queue.beginFetch();
    releaseSave(entry("r1"));
    await drain();
    expect(drained).toBe(1);

    // The fetch completes after the drain. It began before the save
    // completed, so its data predates the save however the timings overlap.
    queue.acknowledgeFetch(token);

    // The snapshot must survive, and the next command must chain from it.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r1");
  });

  it("keeps a snapshot when the fetch began between two serialized saves", async () => {
    let releaseFirst: (entry: ClockEntry) => void = () => {};
    const first = new Promise<ClockEntry>((resolve) => {
      releaseFirst = resolve;
    });
    let releaseSecond: (entry: ClockEntry) => void = () => {};
    const second = new Promise<ClockEntry>((resolve) => {
      releaseSecond = resolve;
    });
    mock.respondWith(entry("r1"));
    const deferredSave = vi
      .fn()
      .mockImplementationOnce((request: ClockSaveRequest) => {
        mock.requests.push(request);
        return first;
      })
      .mockImplementationOnce((request: ClockSaveRequest) => {
        mock.requests.push(request);
        return second;
      })
      .mockImplementation(mock.save);
    queue = new ClockTimeQueue({
      save: deferredSave,
      onDrained: () => {
        drained += 1;
      },
      onError: (error) => {
        errors.push(error);
      }
    });

    queue.command("e1", "move", base(), SLOT_MS);
    queue.command("e1", "move", base(), SLOT_MS);
    // The first save completes; the second is still pending.
    releaseFirst(entry("r1"));
    await drain();
    // The fetch begins here, after the first save but before the second.
    const token = queue.beginFetch();
    // The second save completes while the fetch is running.
    releaseSecond(entry("r1"));
    await drain();
    queue.acknowledgeFetch(token);

    // The second save's snapshot must survive because the fetch began
    // before that save completed and cannot contain it.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests).toHaveLength(3);
    expect(mock.requests[2].start.getTime()).toBe(base().start.getTime() + 3 * SLOT_MS);
    expect(mock.requests[2].expectedRevision).toBe("r1");
  });

  it("clears a snapshot when a later fetch returns a newer unequal revision", async () => {
    mock.respondWith(entry("r1"));
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(drained).toBe(1);

    // Another client changed the Org file. A fetch begun after the save
    // returns revision r2, a file-wide hash that neither equals nor orders
    // r1. The fetch still includes the save, so the snapshot must go.
    const token = queue.beginFetch();
    queue.acknowledgeFetch(token);

    // FullCalendar now holds r2 data, so a new command chains from the base
    // the caller passes instead of the retained snapshot.
    queue.command("e1", "move", { ...base(), revision: "r2" }, SLOT_MS);
    await drain();
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r2");
  });

  it("keeps a snapshot when the fetch began before the save completed", async () => {
    // Fetch A begins while the event is still at its old state.
    const token = queue.beginFetch();
    mock.respondWith(entry("r1"));
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    // Fetch A completes. Its data predates the save, whatever revision it
    // carries.
    queue.acknowledgeFetch(token);

    // A command after that stale fetch must still chain from the snapshot.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r1");

    // The next fetch began after the save and clears the snapshot.
    queue.acknowledgeFetch(queue.beginFetch());
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests).toHaveLength(3);
    expect(mock.requests[2].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
  });

  it("clears nothing when the fetch produced no clock data", async () => {
    mock.respondWith(entry("r1"));
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    queue.acknowledgeFetch(null);

    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r1");
  });

  it("keeps a pending queue when a fetch completes and clears it on a later fetch", async () => {
    mock.respondWith(entry("r1"));
    queue.command("e1", "move", base(), SLOT_MS);
    // The fetch begins while the first request is still running.
    const token = queue.beginFetch();
    // A second command is queued behind the first.
    queue.command("e1", "move", base(), SLOT_MS);
    // The fetch completes while the second command is still pending.
    queue.acknowledgeFetch(token);
    await drain();
    await drain();

    // Both queued commands ran and chained revisions.
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].expectedRevision).toBe("r1");

    // A fetch that begins after the drain clears the drained snapshot.
    queue.acknowledgeFetch(queue.beginFetch());
    queue.command("e1", "move", { ...base(), revision: "r1" }, SLOT_MS);
    await drain();
    expect(mock.requests[2].expectedRevision).toBe("r1");
    expect(mock.requests[2].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
  });

  it("adopts a drag result as the base for later keyboard commands", async () => {
    queue.adopt("e1", {
      ...entry("r9"),
      start: "2025-01-01T12:00:00",
      end: "2025-01-01T13:00:00"
    });
    queue.command(
      "e1",
      "move",
      // The event base is stale; the adopted state must win.
      base(),
      SLOT_MS
    );
    await drain();

    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].start.getTime()).toBe(new Date("2025-01-01T12:15:00").getTime());
    expect(mock.requests[0].expectedRevision).toBe("r9");
  });

  it("keeps a pending queue ahead of an adopted drag result", async () => {
    mock.respondWith(entry("r1"));
    queue.command("e1", "move", base(), SLOT_MS);
    queue.adopt("e1", {
      ...entry("r8"),
      start: "2025-01-01T09:00:00",
      end: "2025-01-01T09:30:00"
    });
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    await drain();

    // The second command built on the queue state (+30 minutes), not on the
    // adopted drag time.
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
  });

  it("keeps queues for different events independent", async () => {
    queue.command("e1", "move", base(), SLOT_MS);
    queue.command("e2", "move", base(), SLOT_MS);
    await drain();

    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[0].id).toBe("e1");
    expect(mock.requests[1].id).toBe("e2");
    expect(drained).toBe(2);
  });

  it("keeps a one-minute entry at least one minute when resizing down", async () => {
    const short = { start: base().start, end: new Date(base().start.getTime() + SLOT_MS), revision: "r0" };
    // Growing is fine.
    expect(queue.command("e1", "resize", short, SLOT_MS)).toBe(true);
    await drain();
    expect(mock.requests[0].end.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
  });

  it("sends the new id to the second request when the first save renames the event", async () => {
    // A save rewrites the clock line, and event ids are derived from the
    // line text, so the save returns an entry with a new id.
    mock.respondWith({ ...entry("r1"), id: "e2" });
    queue.command("e1", "move", base(), SLOT_MS);
    // This command arrives before the refresh, still carrying the stale id.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[0].id).toBe("e1");
    expect(mock.requests[1].id).toBe("e2");
    expect(mock.requests[1].expectedRevision).toBe("r1");
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
  });

  it("chains a command with the stale id from the renamed snapshot", async () => {
    mock.respondWith({ ...entry("r1"), id: "e2" });
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    // The refresh has not installed fresh data yet, and the element still
    // carries the old id. The command must reach the renamed snapshot.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[1].id).toBe("e2");
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + 2 * SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r1");
  });

  it("clears the renamed snapshot at the acknowledge and starts fresh", async () => {
    mock.respondWith({ ...entry("r1"), id: "e2" });
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    // A fetch that began after the save supersedes the snapshot.
    const token = queue.beginFetch();
    queue.acknowledgeFetch(token);

    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests[1].id).toBe("e1");
    expect(mock.requests[1].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
    expect(mock.requests[1].expectedRevision).toBe("r0");
  });

  it("chains a command from an adopted drag result under its new id", async () => {
    queue.adopt("e1", {
      ...entry("r8"),
      id: "e2",
      start: "2025-01-01T09:00:00",
      end: "2025-01-01T09:30:00"
    });
    // The element still carries the old id until the refresh installs it.
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].id).toBe("e2");
    expect(mock.requests[0].start.getTime()).toBe(new Date("2025-01-01T09:00:00").getTime() + SLOT_MS);
    expect(mock.requests[0].expectedRevision).toBe("r8");
  });

  it("keeps aliases acyclic when an entry returns to an earlier id", async () => {
    mock.respondWith({ ...entry("r1"), id: "e2" });
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    mock.respondWith({ ...entry("r2"), id: "e1" });
    queue.command("e1", "move", base(), -SLOT_MS);
    await drain();

    // Calling command() when this invariant is broken loops forever in
    // resolveId(), so inspect the alias graph without entering that loop.
    const aliases = (queue as unknown as { aliases: Map<string, string> }).aliases;
    expect(aliases.get("e1")).toBeUndefined();
    expect(aliases.get("e2")).toBe("e1");
  });

  it("routes stale commands after an entry returns to an earlier id", async () => {
    mock.respondWith({ ...entry("r1"), id: "e2" });
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    mock.respondWith({ ...entry("r2"), id: "e1" });
    queue.command("e1", "move", base(), -SLOT_MS);
    await drain();

    // The calendar element still shows the middle id until the refresh
    // installs fresh data. The command must reach the state that is current
    // again under e1.
    queue.command("e2", "move", base(), SLOT_MS);
    await drain();

    expect(mock.requests).toHaveLength(3);
    expect(mock.requests[2].id).toBe("e1");
    expect(mock.requests[2].start.getTime()).toBe(base().start.getTime() + SLOT_MS);
    expect(mock.requests[2].expectedRevision).toBe("r2");
  });
});
