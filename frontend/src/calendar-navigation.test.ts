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

/** Times and geometry of a clock on day `day` (0-based) from `startHour` to `endHour`. */
function clock(id: string, day: number, startHour: number, endHour: number): SpatialClock {
  const dayStart = new Date(`2025-06-0${day + 2}T00:00:00`);
  const start = new Date(dayStart.getTime() + startHour * 60 * 60 * 1000);
  const end = new Date(dayStart.getTime() + endHour * 60 * 60 * 1000);
  return {
    key: { segment: id },
    eventId: id,
    start,
    end,
    rect: dayRect(day, startHour, endHour)
  };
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

/** A mounted segment for the controller tests, with times and geometry from the same grid as the spatial tests. */
function mounted(eventId: string, day: number, startHour: number, endHour: number) {
  const spatial = clock(eventId, day, startHour, endHour);
  const clockElement = element();
  rectsByElement.set(clockElement, spatial.rect);
  return { eventId, start: spatial.start, end: spatial.end, element: clockElement };
}

/** A controller whose geometry comes from rectsByElement instead of getBoundingClientRect. */
function testController(): ClockFocusController {
  return new ClockFocusController({
    readRect: (element) =>
      rectsByElement.get(element) ?? { left: 0, top: 0, right: 0, bottom: 0 }
  });
}

function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", { cancelable: true, ...init });
}

describe("findClockInDirection", () => {
  it("moves down to a clock in the same day column before a nearer clock in another column", () => {
    const current = clock("current", 1, 10, 11);
    const nearOtherColumn = clock("near", 2, 9, 10);
    const sameColumn = clock("below", 1, 12, 13);

    const next = findClockInDirection(
      current.key,
      [nearOtherColumn, sameColumn, current],
      "down"
    );

    expect(next?.eventId).toBe("below");
  });

  it("moves right to a clock at an overlapping time before a nearer clock at another time", () => {
    const current = clock("current", 1, 10, 11);
    const nearOtherTime = clock("near", 2, 9, 9.5);
    const overlappingTime = clock("overlap", 2, 10.5, 11.5);

    const next = findClockInDirection(
      current.key,
      [nearOtherTime, overlappingTime, current],
      "right"
    );

    expect(next?.eventId).toBe("overlap");
  });

  it("takes a diagonal clock when no clock overlaps on the perpendicular axis", () => {
    const current = clock("current", 1, 10, 11);
    const farDiagonal = clock("far", 2, 13, 14);
    const nearDiagonal = clock("near", 2, 9.5, 10.5);

    const next = findClockInDirection(current.key, [farDiagonal, nearDiagonal, current], "right");

    expect(next?.eventId).toBe("near");
  });

  it("ignores a clock behind the requested direction", () => {
    const current = clock("current", 1, 10, 11);
    const above = clock("above", 1, 8, 9);
    const below = clock("below", 1, 13, 14);

    const next = findClockInDirection(current.key, [above, below, current], "up");

    expect(next?.eventId).toBe("above");
    const nothingBelow = findClockInDirection(current.key, [above, current], "down");
    expect(nothingBelow).toBeNull();
  });

  it("prefers the closest clock on the requested axis", () => {
    const current = clock("current", 1, 10, 11);
    const near = clock("near", 1, 12, 13);
    const far = clock("far", 1, 14, 15);

    const next = findClockInDirection(current.key, [far, near, current], "down");

    expect(next?.eventId).toBe("near");
  });

  it("breaks a primary-distance tie with the perpendicular center distance", () => {
    const current = clock("current", 1, 10, 11);
    // Both candidates sit one column to the left, so the primary distance is
    // equal; their vertical centers differ from the current center.
    const closer = clock("closer", 0, 8, 9.5);
    const farther = clock("farther", 0, 12.5, 13.5);

    const next = findClockInDirection(current.key, [farther, closer, current], "left");

    expect(next?.eventId).toBe("closer");
  });

  it("breaks a full distance tie with the start time and then the event ID", () => {
    const current = clock("current", 1, 10, 11);
    const sameRect = (id: string, startHour: number): SpatialClock => {
      const base = clock(id, 0, startHour, startHour + 1);
      return { ...base, rect: dayRect(0, 10, 11) };
    };
    const laterStart = sameRect("z-later", 11);
    const earlierStart = sameRect("a-earlier", 9);
    const twinA = sameRect("a-twin", 9);
    const twinB = sameRect("b-twin", 9);

    const byStart = findClockInDirection(current.key, [laterStart, earlierStart, current], "left");
    expect(byStart?.eventId).toBe("a-earlier");

    const byId = findClockInDirection(current.key, [twinB, twinA, current], "left");
    expect(byId?.eventId).toBe("a-twin");
  });

  it("breaks a same-event tie between segments with the rendered geometry", () => {
    const current = clock("current", 1, 10, 11);
    const leftSegment = clock("multi", 0, 10, 11);
    const rightSegment = clock("multi", 2, 10, 11);

    const next = findClockInDirection(
      current.key,
      [rightSegment, leftSegment, current],
      "left"
    );

    expect(next?.key).toBe(leftSegment.key);
  });

  it("counts touching edges as perpendicular overlap", () => {
    const current = clock("current", 1, 10, 11);
    // The bottom edge of this clock touches the top edge of the current one.
    const touching = clock("touching", 1, 9, 10);
    const nearerButDetached = clock("detached", 2, 9.5, 10.5);

    const next = findClockInDirection(current.key, [nearerButDetached, touching, current], "up");

    expect(next?.eventId).toBe("touching");
  });

  it("returns null for an empty candidate set", () => {
    expect(findClockInDirection({ segment: "current" }, [], "down")).toBeNull();
  });

  it("returns null when the current clock is unknown", () => {
    const other = clock("other", 1, 10, 11);
    expect(findClockInDirection({ segment: "missing" }, [other], "down")).toBeNull();
  });

  it("does not depend on the input order", () => {
    const current = clock("current", 1, 10, 11);
    const a = clock("a", 0, 8, 9.5);
    const b = clock("b", 2, 12.5, 13.5);
    const forward = findClockInDirection(current.key, [a, b, current], "left");
    const backward = findClockInDirection(current.key, [current, b, a], "left");
    expect(forward?.eventId).toBe("a");
    expect(backward?.eventId).toBe("a");
  });
});

describe("chronological boundaries", () => {
  const clocks = [
    clock("a-late", 0, 10, 11),
    clock("b-long", 0, 9, 12),
    clock("c-short", 0, 10, 10.5),
    clock("d-long", 0, 9, 12)
  ];

  it("orders the first clock by start time, end time, and event ID", () => {
    const first = firstClockInTimeOrder(clocks);
    expect(first?.eventId).toBe("b-long");
  });

  it("orders the last clock by start time, end time, and event ID", () => {
    const last = lastClockInTimeOrder(clocks);
    expect(last?.eventId).toBe("a-late");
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
  it("gives the first segment in time order the only tab stop", () => {
    const controller = testController();
    const late = mounted("late", 1, 12, 13);
    const early = mounted("early", 0, 9, 10);

    controller.register(late);
    expect(late.element.tabIndex).toBe(0);
    controller.register(early);
    expect(early.element.tabIndex).toBe(0);
    expect(late.element.tabIndex).toBe(-1);
  });

  it("gives two segments of one event exactly one tab stop", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);

    controller.register(firstSegment);
    controller.register(secondSegment);

    const tabStops = [firstSegment.element, secondSegment.element].filter(
      (element) => element.tabIndex === 0
    );
    expect(tabStops).toHaveLength(1);
  });

  it("keeps both segments of one event as navigation candidates", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);
    const other = mounted("other", 1, 10, 11);
    controller.register(firstSegment);
    controller.register(secondSegment);
    controller.register(other);
    other.element.focus();
    controller.handleFocus(other.element);

    controller.handleNavigationKey(keydown({ key: "ArrowLeft" }), other.element);
    expect(document.activeElement).toBe(firstSegment.element);

    controller.handleNavigationKey(keydown({ key: "ArrowRight" }), other.element);
    expect(document.activeElement).toBe(secondSegment.element);
  });

  it("navigates from one segment of an event to its other segment", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);
    controller.register(firstSegment);
    controller.register(secondSegment);
    firstSegment.element.focus();
    controller.handleFocus(firstSegment.element);

    controller.handleNavigationKey(keydown({ key: "ArrowRight" }), firstSegment.element);

    expect(document.activeElement).toBe(secondSegment.element);
    expect(secondSegment.element.tabIndex).toBe(0);
    expect(firstSegment.element.tabIndex).toBe(-1);
  });

  it("keeps the second segment registered when the first unmounts", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);
    const other = mounted("other", 1, 10, 11);
    controller.register(firstSegment);
    controller.register(secondSegment);
    controller.register(other);
    other.element.focus();
    controller.handleFocus(other.element);

    controller.unregister(firstSegment.element);

    // The first segment is gone, so left finds nothing and focus stays.
    controller.handleNavigationKey(keydown({ key: "ArrowLeft" }), other.element);
    expect(document.activeElement).toBe(other.element);

    // The second segment is still a candidate to the right.
    controller.handleNavigationKey(keydown({ key: "ArrowRight" }), other.element);
    expect(document.activeElement).toBe(secondSegment.element);
  });

  it("leaves no stale registration when the second segment unmounts", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);
    const other = mounted("other", 1, 10, 11);
    controller.register(firstSegment);
    controller.register(secondSegment);
    controller.register(other);
    other.element.focus();
    controller.handleFocus(other.element);
    controller.unregister(firstSegment.element);
    controller.unregister(secondSegment.element);

    controller.handleNavigationKey(keydown({ key: "ArrowRight" }), other.element);

    expect(document.activeElement).toBe(other.element);
    expect(controller.activeElement).toBe(other.element);
  });

  it("picks the same active segment in reverse registration order", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);

    controller.register(secondSegment);
    controller.register(firstSegment);

    expect(controller.activeElement).toBe(firstSegment.element);
    expect(firstSegment.element.tabIndex).toBe(0);
    expect(secondSegment.element.tabIndex).toBe(-1);
  });

  it("moves focus and the tab stop with an arrow key", () => {
    const controller = testController();
    const top = mounted("top", 0, 9, 10);
    const bottom = mounted("bottom", 0, 12, 13);
    controller.register(top);
    controller.register(bottom);
    top.element.focus();

    const handled = controller.handleNavigationKey(keydown({ key: "ArrowDown" }), top.element);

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

    controller.handleNavigationKey(keydown({ key: "h" }), right.element);
    expect(document.activeElement).toBe(left.element);

    controller.handleNavigationKey(keydown({ key: "l" }), left.element);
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
      const handled = controller.handleNavigationKey(keydown(init), a.element);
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
    controller.handleFocus(bottom.element);

    const handled = controller.handleNavigationKey(keydown({ key: "ArrowDown" }), bottom.element);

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

    controller.handleNavigationKey(keydown({ key: "Home" }), middle.element);
    expect(document.activeElement).toBe(earliest.element);

    controller.handleNavigationKey(keydown({ key: "End" }), earliest.element);
    expect(document.activeElement).toBe(latest.element);
  });

  it("makes a focused segment the active tab stop", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    expect(a.element.tabIndex).toBe(0);

    b.element.focus();
    controller.handleFocus(b.element);

    expect(b.element.tabIndex).toBe(0);
    expect(a.element.tabIndex).toBe(-1);
  });

  it("keeps one tab stop when the active segment unmounts", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);

    controller.unregister(a.element);

    expect(controller.activeElement).toBe(b.element);
    expect(b.element.tabIndex).toBe(0);
    expect(a.element.tabIndex).toBe(-1);
  });

  it("leaves no tab stop when the last segment unmounts", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    controller.register(a);
    expect(a.element.tabIndex).toBe(0);

    controller.unregister(a.element);

    expect(controller.activeElement).toBeNull();
    expect(a.element.tabIndex).toBe(-1);
    controller.register(a);
    expect(a.element.tabIndex).toBe(0);
  });

  it("jumps to the active tab stop", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    b.element.focus();
    controller.handleFocus(b.element);

    const moved = controller.focusActiveClock();

    expect(moved).toBe(true);
    expect(document.activeElement).toBe(b.element);
  });

  it("jumps to the first chronological clock without prior interaction", () => {
    const controller = testController();
    const late = mounted("late", 1, 12, 13);
    const early = mounted("early", 0, 9, 10);
    controller.register(late);
    controller.register(early);

    const moved = controller.focusActiveClock();

    expect(moved).toBe(true);
    expect(document.activeElement).toBe(early.element);
    expect(early.element.tabIndex).toBe(0);
  });

  it("falls back to the first chronological clock when the active segment is detached", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    b.element.focus();
    controller.handleFocus(b.element);

    // A refresh can leave a segment registered while its element is already
    // out of the document; such a segment must not receive the focus.
    b.element.remove();

    const moved = controller.focusActiveClock();

    expect(moved).toBe(true);
    expect(document.activeElement).toBe(a.element);
  });

  it("returns false without segments and keeps the focus", () => {
    const controller = testController();
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();

    expect(controller.focusActiveClock()).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("keeps the tab stops when the focus is already on the active segment", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    a.element.focus();
    controller.handleFocus(a.element);

    const moved = controller.focusActiveClock();

    expect(moved).toBe(true);
    expect(document.activeElement).toBe(a.element);
    expect(a.element.tabIndex).toBe(0);
    expect(b.element.tabIndex).toBe(-1);
  });

  it("reads the geometry at navigation time, not at registration time", () => {
    const rects = new Map<HTMLElement, Rectangle>();
    const controller = new ClockFocusController({
      readRect: (element_) => rects.get(element_) ?? { left: 0, top: 0, right: 100, bottom: 50 }
    });
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    rects.set(a.element, { left: 0, top: 0, right: 100, bottom: 50 });
    rects.set(b.element, { left: 0, top: 500, right: 100, bottom: 550 });
    a.element.focus();

    controller.handleNavigationKey(keydown({ key: "ArrowDown" }), a.element);

    expect(document.activeElement).toBe(b.element);
  });

  it("moves focus to the new tab stop after a refresh deleted the focused clock", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    a.element.focus();
    controller.handleFocus(a.element);

    // The deletion refetch unmounts the focused element and mounts nothing
    // for its event; the browser drops the focus to the body.
    controller.unregister(a.element);
    a.element.remove();
    expect(document.activeElement).toBe(document.body);

    controller.reconcile();

    expect(document.activeElement).toBe(b.element);
    expect(b.element.tabIndex).toBe(0);
  });

  it("clears the pending restoration at reconciliation", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    a.element.focus();
    controller.handleFocus(a.element);

    controller.unregister(a.element);
    a.element.remove();
    controller.reconcile();
    expect(document.activeElement).toBe(b.element);

    // A second reconciliation must not move the focus again.
    b.element.blur();
    expect(document.activeElement).toBe(document.body);
    controller.reconcile();
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves no stale state when the only editable clock is deleted", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    controller.register(a);
    a.element.focus();
    controller.handleFocus(a.element);

    controller.unregister(a.element);
    a.element.remove();
    controller.reconcile();

    expect(controller.activeElement).toBeNull();
    expect(document.activeElement).toBe(document.body);

    const b = mounted("b", 0, 12, 13);
    controller.register(b);
    expect(controller.activeElement).toBe(b.element);
    expect(b.element.tabIndex).toBe(0);
  });

  it("does not steal focus from another control after a refresh", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    controller.register(a);
    a.element.focus();
    controller.handleFocus(a.element);

    controller.unregister(a.element);
    a.element.remove();

    const button = document.createElement("button");
    document.body.append(button);
    button.focus();

    const replacement = mounted("a", 0, 10, 11);
    controller.register(replacement);
    controller.reconcile();

    expect(document.activeElement).toBe(button);
    expect(replacement.element.tabIndex).toBe(0);
  });

  it("restores the replacement of a focused single-segment clock", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    controller.register(a);
    a.element.focus();
    controller.handleFocus(a.element);

    controller.unregister(a.element);
    a.element.remove();

    const replacement = mounted("a", 0, 10, 11);
    controller.register(replacement);
    controller.reconcile();

    expect(document.activeElement).toBe(replacement.element);
    expect(replacement.element.tabIndex).toBe(0);
  });

  it("restores the renamed focused clock after a save", () => {
    const controller = testController();
    const a = mounted("a-old", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    a.element.focus();
    controller.handleFocus(a.element);

    // The save rewrote the clock line, so the refreshed segment mounts with
    // a new event id and the old id is gone.
    controller.unregister(a.element);
    a.element.remove();
    const replacement = mounted("a-new", 0, 10, 11);
    controller.register(replacement);
    controller.reportEventRename("a-old", "a-new");

    controller.reconcile();

    expect(document.activeElement).toBe(replacement.element);
    expect(replacement.element.tabIndex).toBe(0);
  });

  it("follows a chain of renames from rapid saves", () => {
    const controller = testController();
    const a = mounted("a-old", 0, 10, 11);
    controller.register(a);
    a.element.focus();
    controller.handleFocus(a.element);

    controller.unregister(a.element);
    a.element.remove();
    const replacement = mounted("a-new", 0, 10, 11);
    controller.register(replacement);
    controller.reportEventRename("a-old", "a-mid");
    controller.reportEventRename("a-mid", "a-new");

    controller.reconcile();

    expect(document.activeElement).toBe(replacement.element);
  });

  it("keeps rename tracking acyclic when an entry returns to an earlier id", () => {
    const controller = testController();
    controller.reportEventRename("a-old", "a-new");
    controller.reportEventRename("a-new", "a-old");

    // A cycle would hang restoreTarget in an endless loop, so inspect the
    // rename graph instead of exercising it.
    const renames = (controller as unknown as { renamedEvents: Map<string, string> })
      .renamedEvents;
    expect(renames.get("a-old")).toBeUndefined();
    expect(renames.get("a-new")).toBe("a-old");
  });

  it("restores the nearest segment when the focused clock vanishes", () => {
    const controller = testController();
    const early = mounted("early", 0, 9, 10);
    const focused = mounted("focused", 0, 12, 13);
    const late = mounted("late", 0, 13, 14);
    controller.register(early);
    controller.register(focused);
    controller.register(late);
    focused.element.focus();
    controller.handleFocus(focused.element);

    // The focused clock is deleted. The nearest remaining segment sits one
    // hour below, while the first chronological clock sits three hours above.
    controller.unregister(focused.element);
    focused.element.remove();

    controller.reconcile();

    expect(document.activeElement).toBe(late.element);
    expect(late.element.tabIndex).toBe(0);
  });

  it("restores the matching segment of a refreshed cross-day clock", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);
    controller.register(firstSegment);
    controller.register(secondSegment);
    firstSegment.element.focus();
    controller.handleFocus(firstSegment.element);

    // Both segments unmount in the refresh and both mount again.
    controller.unregister(firstSegment.element);
    controller.unregister(secondSegment.element);
    firstSegment.element.remove();
    secondSegment.element.remove();
    const replacementFirst = mounted("multi", 0, 10, 11);
    const replacementSecond = mounted("multi", 2, 10, 11);
    controller.register(replacementFirst);
    controller.register(replacementSecond);

    controller.reconcile();

    expect(document.activeElement).toBe(replacementFirst.element);
    expect(replacementFirst.element.tabIndex).toBe(0);
    expect(replacementSecond.element.tabIndex).toBe(-1);
  });

  it("chooses the closest remaining segment of the same event", () => {
    const controller = testController();
    const firstSegment = mounted("multi", 0, 10, 11);
    const secondSegment = mounted("multi", 2, 10, 11);
    controller.register(firstSegment);
    controller.register(secondSegment);
    firstSegment.element.focus();
    controller.handleFocus(firstSegment.element);

    // The first segment disappears from the view; only the second returns.
    controller.unregister(firstSegment.element);
    controller.unregister(secondSegment.element);
    firstSegment.element.remove();
    secondSegment.element.remove();
    const replacementSecond = mounted("multi", 2, 10, 11);
    controller.register(replacementSecond);

    controller.reconcile();

    expect(document.activeElement).toBe(replacementSecond.element);
    expect(replacementSecond.element.tabIndex).toBe(0);
  });

  it("selects a valid new tab stop when the active clock disappears", () => {
    const controller = testController();
    const a = mounted("a", 0, 10, 11);
    const b = mounted("b", 0, 12, 13);
    controller.register(a);
    controller.register(b);
    b.element.focus();
    controller.handleFocus(b.element);

    // The clock is deleted, so it never mounts again.
    controller.unregister(b.element);
    b.element.remove();
    const c = mounted("c", 0, 14, 15);
    controller.register(c);
    controller.reconcile();

    expect(controller.activeElement).toBe(a.element);
    expect(document.activeElement).toBe(a.element);
    expect(a.element.tabIndex).toBe(0);
    expect(c.element.tabIndex).toBe(-1);
  });
});
