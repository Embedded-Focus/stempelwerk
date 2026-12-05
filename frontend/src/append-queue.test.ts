import { describe, expect, it, vi } from "vitest";

import { AppendQueue, type AppendQueueCallbacks } from "./append-queue";
import type { ClockEntry } from "./api";

function entry(id: string, revision: string): ClockEntry {
  return {
    id,
    file_id: "work",
    heading_id: "h",
    heading_title: "Work",
    outline: ["Work"],
    start: "2026-07-31T10:00:00+02:00",
    end: "2026-07-31T10:30:00+02:00",
    duration_minutes: 30,
    revision,
    editable: true
  };
}

function setup(append: AppendQueueCallbacks["append"]): {
  queue: AppendQueue;
  callbacks: { onAppended: ReturnType<typeof vi.fn>; onDrained: ReturnType<typeof vi.fn>; onError: ReturnType<typeof vi.fn> };
} {
  const callbacks = { onAppended: vi.fn(), onDrained: vi.fn(), onError: vi.fn() };
  return { queue: new AppendQueue({ append, ...callbacks }), callbacks };
}

describe("AppendQueue", () => {
  it("chains rapid appends with the revision of the previous append", async () => {
    let counter = 0;
    const append = vi.fn(async (_id: string, _revision: string) => {
      counter += 1;
      return entry(`new-${counter}`, `rev-${counter}`);
    });
    const { queue, callbacks } = setup(append);

    queue.command("anchor", "work", "rev-0");
    queue.command("anchor", "work", "rev-0");
    queue.command("anchor", "work", "rev-0");
    await queue.idle();

    expect(append.mock.calls.map((call) => call[1])).toEqual(["rev-0", "rev-1", "rev-2"]);
    expect(callbacks.onAppended).toHaveBeenCalledTimes(3);
    expect(callbacks.onDrained).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).not.toHaveBeenCalled();
  });

  it("keeps the revisions of different files apart", async () => {
    const append = vi.fn(async (id: string, _revision: string) => entry(`after-${id}`, `rev-after-${id}`));
    const { queue } = setup(append);

    queue.command("a", "work", "work-0");
    queue.command("b", "other", "other-0");
    await queue.idle();

    expect(append.mock.calls.map((call) => call[1])).toEqual(["work-0", "other-0"]);
  });

  it("drops the queued appends after an error and reports it once", async () => {
    const failure = new Error("conflict");
    const append = vi.fn(async (_id: string, _revision: string): Promise<ClockEntry> => {
      throw failure;
    });
    const { queue, callbacks } = setup(append);

    queue.command("anchor", "work", "rev-0");
    queue.command("anchor", "work", "rev-0");
    await queue.idle();

    expect(append).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).toHaveBeenCalledWith(failure);
    expect(callbacks.onDrained).not.toHaveBeenCalled();

    // A new press after the error runs again, with the event's revision.
    append.mockResolvedValueOnce(entry("new", "rev-1"));
    queue.command("anchor", "work", "rev-fresh");
    await queue.idle();
    expect(append).toHaveBeenLastCalledWith("anchor", "rev-fresh");
  });

  it("forgets a stored revision only after a fetch that began after the append", async () => {
    const append = vi.fn(async () => entry("new", "rev-1"));
    const { queue } = setup(append);

    const earlyToken = queue.beginFetch();
    queue.command("anchor", "work", "rev-0");
    await queue.idle();

    // This fetch began before the append, so its data may be older.
    queue.acknowledgeFetch(earlyToken);
    queue.command("anchor", "work", "rev-stale");
    await queue.idle();
    expect(append).toHaveBeenLastCalledWith("anchor", "rev-1");

    // A fetch that began after the append returns fresh event revisions.
    queue.acknowledgeFetch(queue.beginFetch());
    queue.command("anchor", "work", "rev-fresh");
    await queue.idle();
    expect(append).toHaveBeenLastCalledWith("anchor", "rev-fresh");
  });

  it("keeps the stored revision when the fetch failed", async () => {
    const append = vi.fn(async () => entry("new", "rev-1"));
    const { queue } = setup(append);

    queue.command("anchor", "work", "rev-0");
    await queue.idle();
    queue.acknowledgeFetch(null);
    queue.command("anchor", "work", "rev-stale");
    await queue.idle();

    expect(append).toHaveBeenLastCalledWith("anchor", "rev-1");
  });
});
