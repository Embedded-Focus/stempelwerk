import { beforeAll, describe, expect, it, vi } from "vitest";

import { Calendar } from "@fullcalendar/core";

import { ClockFocusController } from "./calendar-navigation";

/**
 * Smoke and wiring tests for calendar.ts. FullCalendar renders no event
 * elements under jsdom, so the navigation behavior itself is covered in
 * calendar-navigation.test.ts; these tests pin the global key wiring,
 * including the guards that keep the shortcuts out of inputs and dialogs.
 */

const statusBody = {
  status: "ok",
  emacs_available: false,
  write_mode: "read-only",
  timezone: "UTC",
  files: [],
  file_colors: {},
  sources: []
};

vi.stubGlobal(
  "fetch",
  vi.fn(async () => ({ ok: true, json: async () => statusBody }) as Response)
);

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeAll(async () => {
  document.body.innerHTML = '<main id="app"><div id="calendar"></div></main>';
  await import("./calendar");
  await flush();
});

function pressC(init: KeyboardEventInit = {}): void {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "c", cancelable: true, ...init }));
}

function pressR(init: KeyboardEventInit = {}): void {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "r", cancelable: true, ...init }));
}

function spyRefetch(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(Calendar.prototype, "refetchEvents").mockReturnValue(undefined);
}

function statusText(): string | null {
  return document.querySelector(".status-line")?.textContent ?? null;
}

function spyJump(): ReturnType<typeof vi.spyOn> {
  return vi
    .spyOn(ClockFocusController.prototype, "focusActiveClock")
    .mockReturnValue(true);
}

describe("calendar wiring", () => {
  it("boots the calendar with the toolbar and the status line", () => {
    expect(document.querySelector(".toolbar .reload-button")).not.toBeNull();
    expect(document.querySelector(".fc-toolbar")).not.toBeNull();
    expect(document.querySelector(".status-line")).not.toBeNull();
  });

  it("jumps into the editable clocks on the unmodified c key", () => {
    const spy = spyJump();

    pressC();

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("reloads all sources on the unmodified r key", () => {
    const spy = spyRefetch();

    pressR();

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("keeps the reload behind the global guards for modified keys, dialogs, and typing targets", () => {
    const spy = spyRefetch();

    pressR({ ctrlKey: true });
    pressR({ altKey: true });
    expect(spy).not.toHaveBeenCalled();

    const dialog = document.createElement("dialog");
    dialog.open = true;
    document.body.append(dialog);
    pressR();
    expect(spy).not.toHaveBeenCalled();
    dialog.remove();

    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    pressR();
    expect(spy).not.toHaveBeenCalled();
    input.remove();

    spy.mockRestore();
  });

  it("reports when the jump finds no editable clocks", () => {
    const spy = vi
      .spyOn(ClockFocusController.prototype, "focusActiveClock")
      .mockReturnValue(false);

    pressC();

    expect(statusText()).toBe("No editable clocks");
    spy.mockRestore();
  });

  it("keeps the global guards for modified keys, dialogs, and typing targets", () => {
    const spy = spyJump();

    // The drag guard needs a FullCalendar drag simulation, which jsdom does
    // not support; the modifiers, dialogs, and typing targets are reachable.
    pressC({ ctrlKey: true });
    pressC({ altKey: true });
    expect(spy).not.toHaveBeenCalled();

    const dialog = document.createElement("dialog");
    dialog.open = true;
    document.body.append(dialog);
    pressC();
    expect(spy).not.toHaveBeenCalled();
    dialog.remove();

    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    pressC();
    expect(spy).not.toHaveBeenCalled();
    input.remove();

    spy.mockRestore();
  });
});
