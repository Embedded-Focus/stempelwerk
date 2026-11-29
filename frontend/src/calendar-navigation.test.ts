import { afterEach, describe, expect, it } from "vitest";

import {
  ClockFocusController,
  directionForKey,
  findClockInDirection,
  firstClockInTimeOrder,
  isEditableClock,
  lastClockInTimeOrder,
  type Rectangle,
  type SpatialClock
} from "./calendar-navigation";

/** Three day columns of 100px, separated by a 10px gutter; one hour is 50px, grid starts at 08:00. */
const DAY_WIDTH = 100;
const DAY_GAP = 10;
const HOUR_HEIGHT = 50;
const GRID_START_HOUR = 8;

/** Rectangle of a clock on day `day` (0-based) from `startHour` to `endHour`. */
function dayRect(day: number, startHour: number, endHour: number): Rectangle {
  const left = day * (DAY_WIDTH + DAY_GAP);
  const top = (startHour - GRID_START_HOUR) * HOUR_HEIGHT;
  return {
    left,
    top,
    right: left + DAY_WIDTH,
    bottom: top + (endHour - startHour) * HOUR_HEIGHT
  };
}

function clock(id: string, day: number, startHour: number, endHour: number): SpatialClock {
  const dayStart = new Date(`2025-06-0${day + 2}T00:00:00`);
  const start = new Date(dayStart.getTime() + startHour * 60 * 60 * 1000);
  const end = new Date(dayStart.getTime() + endHour * 60 * 60 * 1000);
  return { id, start, end, rect: dayRect(day, startHour, endHour) };
}

function element(): HTMLElement {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
}

/** Rendered rectangles of the mounted test elements; jsdom has no layout engine. */
const rectsByElement = new Map<HTMLElement, Rectangle>();

afterEach(() => {
  document.body.replaceChildren();
  rectsByElement.clear();
});

/** A mounted clock for the controller tests, with times and geometry from the same grid as the spatial tests. */
function mounted(id: string, day: number, startHour: number, endHour: number) {
  const spatial = clock(id, day, startHour, endHour);
  const clockElement = element();
  rectsByElement.set(clockElement, spatial.rect);
  return { id, start: spatial.start, end: spatial.end, element: clockElement };
}

/** A controller whose geometry comes from rectsByElement instead of getBoundingClientRect. */
function testController(): ClockFocusController {
  return new ClockFocusController({
    readRect: (element) =>
      rectsByElement.get(element) ?? { left: 0, top: 0, right: 0, bottom: 0 }
  });
}

describe("findClockInDirection", () => {
  it("moves down to a clock in the same day column before a nearer clock in another column", () => {
    const current = clock("current", 1, 10, 11);
    const nearOtherColumn = clock("near", 2, 9, 10);
    const sameColumn = clock("below", 1, 12, 13);

    const next = findClockInDirection(
      "current",
      [nearOtherColumn, sameColumn, current],
      "down"
    );

    expect(next?.id).toBe("below");
  });

  it("moves right to a clock at an overlapping time before a nearer clock at another time", () => {
    const current = clock("current", 1, 10, 11);
    const nearOtherTime = clock("near", 2, 9, 9.5);
    const overlappingTime = clock("overlap", 2, 10.5, 11.5);

    const next = findClockInDirection(
      "current",
      [nearOtherTime, overlappingTime, current],
      "right"
    );

    expect(next?.id).toBe("overlap");
  });

  it("takes a diagonal clock when no clock overlaps on the perpendicular axis", () => {
    const current = clock("current", 1, 10, 11);
    const farDiagonal = clock("far", 2, 13, 14);
    const nearDiagonal = clock("near", 2, 9.5, 10.5);

    const next = findClockInDirection("current", [farDiagonal, nearDiagonal, current], "right");

    expect(next?.id).toBe("near");
  });

  it("ignores a clock behind the requested direction", () => {
    const current = clock("current", 1, 10, 11);
    const above = clock("above", 1, 8, 9);
    const below = clock("below", 1, 13, 14);

    const next = findClockInDirection("current", [above, below, current], "up");

    expect(next?.id).toBe("above");
    const nothingBelow = findClockInDirection("current", [above, current], "down");
    expect(nothingBelow).toBeNull();
  });

  it("prefers the closest clock on the requested axis", () => {
    const current = clock("current", 1, 10, 11);
    const near = clock("near", 1, 12, 13);
    const far = clock("far", 1, 14, 15);

    const next = findClockInDirection("current", [far, near, current], "down");

    expect(next?.id).toBe("near");
  });

  it("breaks a primary-distance tie with the perpendicular center distance", () => {
    const current = clock("current", 1, 10, 11);
    // Both candidates sit one column to the left, so the primary distance is
    // equal; their vertical centers differ from the current center.
    const closer = clock("closer", 0, 8, 9.5);
    const farther = clock("farther", 0, 12.5, 13.5);

    const next = findClockInDirection("current", [farther, closer, current], "left");

    expect(next?.id).toBe("closer");
  });

  it("breaks a full distance tie with the start time and then the ID", () => {
    const current = clock("current", 1, 10, 11);
    const sameRect = (id: string, startHour: number): SpatialClock => ({
      id,
      start: clock(id, 0, startHour, startHour + 1).start,
      end: clock(id, 0, startHour, startHour + 1).end,
      rect: dayRect(0, 10, 11)
    });
    const laterStart = sameRect("z-later", 11);
    const earlierStart = sameRect("a-earlier", 9);
    const twinA = sameRect("a-twin", 9);
    const twinB = sameRect("b-twin", 9);

    const byStart = findClockInDirection(
      "current",
      [laterStart, earlierStart, current],
      "left"
    );
    expect(byStart?.id).toBe("a-earlier");

    const byId = findClockInDirection("current", [twinB, twinA, current], "left");
    expect(byId?.id).toBe("a-twin");
  });

  it("counts touching edges as perpendicular overlap", () => {
    const current = clock("current", 1, 10, 11);
    // The bottom edge of this clock touches the top edge of the current one.
    const touching = clock("touching", 1, 9, 10);
    const nearerButDetached = clock("detached", 2, 9.5, 10.5);

    const next = findClockInDirection(
      "current",
      [nearerButDetached, touching, current],
      "up"
    );

    expect(next?.id).toBe("touching");
  });

  it("returns null for an empty candidate set", () => {
    expect(findClockInDirection("current", [], "down")).toBeNull();
  });

  it("returns null when the current clock is unknown", () => {
    const other = clock("other", 1, 10, 11);
    expect(findClockInDirection("missing", [other], "down")).toBeNull();
  });

  it("does not depend on the input order", () => {
    const current = clock("current", 1, 10, 11);
    const a = clock("a", 0, 8, 9.5);
    const b = clock("b", 2, 12.5, 13.5);
    const forward = findClockInDirection("current", [a, b, current], "left");
    const backward = findClockInDirection("current", [current, b, a], "left");
    expect(forward?.id).toBe("a");
    expect(backward?.id).toBe("a");
  });
});

describe("chronological boundaries", () => {
  const clocks = [
    clock("a-late", 0, 10, 11),
    clock("b-long", 0, 9, 12),
    clock("c-short", 0, 10, 10.5),
    clock("d-long", 0, 9, 12)
  ];

  it("orders the first clock by start time, end time, and ID", () => {
    const first = firstClockInTimeOrder(clocks);
    expect(first?.id).toBe("b-long");
  });

  it("orders the last clock by start time, end time, and ID", () => {
    const last = lastClockInTimeOrder(clocks);
    expect(last?.id).toBe("a-late");
  });

  it("returns null without clocks", () => {
    expect(firstClockInTimeOrder([])).toBeNull();
    expect(lastClockInTimeOrder([])).toBeNull();
  });
});

describe("directionForKey", () => {
  it("maps arrows and lowercase Vim aliases to directions", () => {
    expect(directionForKey("ArrowUp")).toBe("up");
    expect(directionForKey("k")).toBe("up");
    expect(directionForKey("ArrowDown")).toBe("down");
    expect(directionForKey("j")).toBe("down");
    expect(directionForKey("ArrowLeft")).toBe("left");
    expect(directionForKey("h")).toBe("left");
    expect(directionForKey("ArrowRight")).toBe("right");
    expect(directionForKey("l")).toBe("right");
  });

  it("rejects other keys and uppercase aliases", () => {
    expect(directionForKey("H")).toBeNull();
    expect(directionForKey("Enter")).toBeNull();
    expect(directionForKey("Home")).toBeNull();
  });
});

describe("isEditableClock", () => {
  it("accepts an Org event with an editable flag that is not false", () => {
    const event = { id: "1", extendedProps: { sourceKind: "org", editable: true } };
    expect(isEditableClock(event)).toBe(true);
    const eventWithoutFlag = { id: "2", extendedProps: { sourceKind: "org" } };
    expect(isEditableClock(eventWithoutFlag)).toBe(true);
  });

  it("rejects CalDAV events and read-only Org events", () => {
    const caldav = { id: "1", extendedProps: { sourceKind: "caldav", editable: false } };
    expect(isEditableClock(caldav)).toBe(false);
    const readOnly = { id: "2", extendedProps: { sourceKind: "org", editable: false } };
    expect(isEditableClock(readOnly)).toBe(false);
  });
});

describe("ClockFocusController", () => {
  it("gives the first clock in time order the only tab stop", () => {
    const controller = testController();
    const late = mounted("late", 1, 12, 13);
    const early = mounted("early", 0, 9, 10);

    controller.register(late);
    expect(late.element.tabIndex).toBe(0);
    controller.register(early);
    expect(early.element.tabIndex).toBe(0);
    expect(late.element.tabIndex).toBe(-1);
  });

  it("moves focus and the tab stop with an arrow key", () => {
    const controller = testController();
    const top = mounted("top", 0, 9, 10);
    const bottom = mounted("bottom", 0, 12, 13);
    controller.register(top);
    controller.register(bottom);
    top.element.focus();

    const handled = controller.handleNavigationKey(
      new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }),
      "top"
    );

    expect(handled).toBe(true);
    expect(document.activeElement).toBe(bottom.element);
    expect(bottom.element.tabIndex).toBe(0);
    expect(top.element.tabIndex).toBe(-1);
  });

  it("maps the Vim aliases to their arrow directions", () => {
    const controller = testController();
    const left = mounted("left", 0, 10, 11);
    const right = mounted("right", 2, 10, 11);
    controller.register(left);
    controller.register(right);
    right.element.focus();

    controller.handleNavigationKey(
      new KeyboardEvent("keydown", { key: "h", cancelable: true }),
      "right"
    );
    expect(document.activeElement).toBe(left.element);

    controller.handleNavigationKey(
      new KeyboardEvent("keydown", { key: "l", cancelable: true }),
      "left"
    );
    expect(document.activeElement).toBe(right.element);
  });

  it("ignores modified Vim keys and modified arrows", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    a.element.focus();

    for (const init of [
      { key: "j", shiftKey: true },
      { key: "j", ctrlKey: true },
      { key: "j", altKey: true },
      { key: "j", metaKey: true },
      { key: "ArrowDown", shiftKey: true }
    ]) {
      const handled = controller.handleNavigationKey(
        new KeyboardEvent("keydown", { cancelable: true, ...init }),
        "a"
      );
      expect(handled).toBe(false);
    }
    expect(document.activeElement).toBe(a.element);
  });

  it("does not wrap at an edge", () => {
    const controller = testController();
    const top = mounted("top", 0, 9, 10);
    const bottom = mounted("bottom", 0, 12, 13);
    controller.register(top);
    controller.register(bottom);
    bottom.element.focus();
    controller.handleFocus("bottom");

    const handled = controller.handleNavigationKey(
      new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }),
      "bottom"
    );

    expect(handled).toBe(true);
    expect(document.activeElement).toBe(bottom.element);
    expect(bottom.element.tabIndex).toBe(0);
  });

  it("jumps to the chronological boundaries with Home and End", () => {
    const controller = testController();
    const middle = mounted("middle", 1, 10, 11);
    const earliest = mounted("earliest", 0, 9, 10);
    const latest = mounted("latest", 2, 13, 14);
    controller.register(middle);
    controller.register(earliest);
    controller.register(latest);
    middle.element.focus();

    controller.handleNavigationKey(
      new KeyboardEvent("keydown", { key: "Home", cancelable: true }),
      "middle"
    );
    expect(document.activeElement).toBe(earliest.element);

    controller.handleNavigationKey(
      new KeyboardEvent("keydown", { key: "End", cancelable: true }),
      "earliest"
    );
    expect(document.activeElement).toBe(latest.element);
  });

  it("makes a focused clock the active tab stop", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    expect(a.element.tabIndex).toBe(0);

    b.element.focus();
    controller.handleFocus("b");

    expect(b.element.tabIndex).toBe(0);
    expect(a.element.tabIndex).toBe(-1);
  });

  it("keeps one tab stop when the active clock unmounts", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);

    controller.unregister("a");

    expect(b.element.tabIndex).toBe(0);
    expect(a.element.tabIndex).toBe(-1);
  });

  it("leaves no tab stop when the last clock unmounts", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    controller.register(a);
    expect(a.element.tabIndex).toBe(0);

    controller.unregister("a");

    expect(a.element.tabIndex).toBe(-1);
    controller.register(a);
    expect(a.element.tabIndex).toBe(0);
  });

  it("reads the geometry at navigation time, not at registration time", () => {
    const rects = new Map<HTMLElement, Rectangle>();
    const controller = new ClockFocusController({ readRect: (element_) => rects.get(element_) ?? { left: 0, top: 0, right: 100, bottom: 50 } });
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    rects.set(a.element, { left: 0, top: 0, right: 100, bottom: 50 });
    rects.set(b.element, { left: 0, top: 500, right: 100, bottom: 550 });
    a.element.focus();

    controller.handleNavigationKey(
      new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true }),
      "a"
    );

    expect(document.activeElement).toBe(b.element);
  });

  it("restores the active clock and its focus after a refresh", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    b.element.focus();
    controller.handleFocus("b");

    // The unmount hook fires while the element is still attached, then
    // FullCalendar removes it and the browser drops focus to the body.
    controller.unregister("b");
    b.element.remove();
    expect(document.activeElement).toBe(document.body);

    const replacement = mounted("b", 0, 12, 13);
    controller.register(replacement);

    expect(document.activeElement).toBe(replacement.element);
    expect(replacement.element.tabIndex).toBe(0);
    expect(a.element.tabIndex).toBe(-1);
  });

  it("keeps exactly one clock in the tab sequence after a refresh", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    a.element.focus();
    controller.handleFocus("a");

    for (const clock of [a, b]) {
      controller.unregister(clock.id);
      clock.element.remove();
    }
    const replacementA = mounted("a", 0, 10, 11);
    const replacementB = mounted("b", 0, 12, 13);
    controller.register(replacementB);
    controller.register(replacementA);

    const tabStops = [replacementA.element, replacementB.element].filter(
      (element) => element.tabIndex === 0
    );
    expect(tabStops).toEqual([replacementA.element]);
    expect(document.activeElement).toBe(replacementA.element);
  });

  it("does not steal focus from another control after a refresh", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    controller.register(a);
    a.element.focus();
    controller.handleFocus("a");

    controller.unregister("a");
    a.element.remove();

    const button = document.createElement("button");
    document.body.append(button);
    button.focus();

    const replacement = mounted("a", 0, 10, 11);
    controller.register(replacement);

    expect(document.activeElement).toBe(button);
    expect(replacement.element.tabIndex).toBe(0);
  });

  it("picks a valid new tab stop when the active clock disappears", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    b.element.focus();
    controller.handleFocus("b");

    // The clock is deleted, so it never mounts again.
    controller.unregister("b");
    b.element.remove();
    const c = mounted("c", 0, 14, 15);
    controller.register(c);

    expect(controller.activeClockId).toBe("a");
    expect(a.element.tabIndex).toBe(0);
    expect(c.element.tabIndex).toBe(-1);
  });

  it("leaves no stale registry entry after a refresh with no editable clocks", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    controller.register(a);
    controller.unregister("a");
    a.element.remove();

    expect(controller.activeClockId).toBeNull();

    const b = mounted("b", 0, 12, 13);
    controller.register(b);
    expect(controller.activeClockId).toBe("b");
    expect(b.element.tabIndex).toBe(0);
  });
});
