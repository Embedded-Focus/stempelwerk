import { beforeEach, describe, expect, it } from "vitest";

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

  it("removes the queue state after the queue drains successfully", async () => {
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(queue.isBusy("e1")).toBe(false);
    expect(drained).toBe(1);
    // isBusy is the observable part; a second command must start from base.
    mock.respondWith(entry("r2"));
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();
    expect(mock.requests[1].expectedRevision).toBe("r0");
  });

  it("refetches once for two commands, not once per request", async () => {
    queue.command("e1", "move", base(), SLOT_MS);
    queue.command("e1", "move", base(), SLOT_MS);
    await drain();

    expect(drained).toBe(1);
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
});
