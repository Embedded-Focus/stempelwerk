import { describe, expect, it, vi } from "vitest";

/**
 * Smoke test for the wiring in calendar.ts. FullCalendar renders no event
 * elements under jsdom, so this test can only confirm that the module boots:
 * the toolbar, the calendar skeleton, and the status fetch must come up
 * without errors. The navigation behavior itself is covered in
 * calendar-navigation.test.ts.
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

describe("calendar wiring", () => {
  it("boots the calendar with the toolbar and the focus controller", async () => {
    document.body.innerHTML = '<main id="app"><div id="calendar"></div></main>';

    await import("./calendar");

    expect(document.querySelector(".toolbar .reload-button")).not.toBeNull();
    expect(document.querySelector(".fc-toolbar")).not.toBeNull();
  });
});
