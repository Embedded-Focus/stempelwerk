import { describe, expect, it } from "vitest";

import { sections } from "./help-dialog";

function calendarEntries() {
  const calendar = sections.find((section) => section.heading === "Calendar");
  if (calendar === undefined) {
    throw new Error("Calendar section missing from the help dialog");
  }
  return calendar.entries;
}

describe("help dialog calendar shortcuts", () => {
  it("does not describe the old Tab behavior", () => {
    for (const entry of calendarEntries()) {
      expect(entry.description).not.toBe("Move between entries");
    }
  });

  it("lists the jump shortcut before the navigation keys", () => {
    const entries = calendarEntries();
    const jumpIndex = entries.findIndex((entry) => entry.keys === "c");
    const arrowsIndex = entries.findIndex((entry) => entry.keys.startsWith("Arrow keys"));

    expect(jumpIndex).toBeGreaterThanOrEqual(0);
    expect(jumpIndex).toBeLessThan(arrowsIndex);
  });

  it("lists the reload shortcut after the jump shortcut", () => {
    const entries = calendarEntries();
    const jumpIndex = entries.findIndex((entry) => entry.keys === "c");
    const reloadIndex = entries.findIndex((entry) => entry.keys === "r");

    expect(jumpIndex).toBeGreaterThanOrEqual(0);
    expect(reloadIndex).toBe(jumpIndex + 1);
  });

  it("documents the spatial navigation controls", () => {
    const entries = calendarEntries();
    const byKeys = new Map(entries.map((entry) => [entry.keys, entry.description]));

    expect(byKeys.get("c")).toBe("Jump into the editable clocks");
    expect(byKeys.get("r")).toBe("Reload the calendar files");
    expect(byKeys.get("Arrow keys or h/j/k/l")).toBe("Move between editable clocks");
    expect(byKeys.get("Home / End")).toBe("Move to the first or last editable clock");
    expect(byKeys.get("Tab")).toBe("Enter or leave the editable clock group");
    expect(byKeys.get("Enter or Space")).toBe("Open the focused entry");
    expect(byKeys.get("Shift+Arrow")).toBe("Move the focused entry by 15 minutes");
    expect(byKeys.get("Alt+Shift+Up / Alt+Shift+Down")).toBe(
      "Change the length of the focused entry"
    );
  });
});
