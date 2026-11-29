/**
 * Spatial keyboard navigation for the editable clocks on the calendar.
 *
 * The module holds the navigation rules in one authoritative place:
 *
 * - A direction is up, down, left, or right, read from the rendered
 *   rectangles of the clock elements, never from DOM order.
 * - Two rectangles overlap on an axis when they touch or cross on that
 *   axis; touching edges count as overlap.
 * - Candidates in a direction sort by: perpendicular overlap first, then
 *   distance on the requested axis, then center distance on the
 *   perpendicular axis, then start time, then end time, then ID.
 * - Navigation never wraps. A direction with no candidate keeps focus where
 *   it is. Home and End use chronological order instead of visual position.
 *
 * The module is independent of FullCalendar. calendar.ts feeds mounted
 * clocks in and applies the results to the DOM.
 */

export type Direction = "up" | "down" | "left" | "right";

/** Rendered geometry in viewport pixels, with the same fields as getBoundingClientRect(). */
export interface Rectangle {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** One clock as the pure navigation functions see it. */
export interface SpatialClock {
  readonly id: string;
  readonly start: Date;
  readonly end: Date;
  /** Rendered rectangle, fresh at navigation time; stale geometry gives wrong results. */
  readonly rect: Rectangle;
}

/** Minimal shape of a mounted calendar event; calendar.ts passes FullCalendar event objects. */
export interface EventLike {
  readonly id: string;
  readonly extendedProps: Record<string, unknown>;
}

/** One mounted editable clock as calendar.ts reports it to the focus controller. */
export interface MountedClock {
  readonly id: string;
  readonly start: Date;
  readonly end: Date;
  readonly element: HTMLElement;
}

export interface ClockFocusControllerOptions {
  /**
   * Supplies the rendered rectangle of a clock element. Production uses
   * rectangleOf. Tests inject fake geometry because jsdom has no layout.
   */
  readRect?: (element: HTMLElement) => Rectangle;
}

const DIRECTION_KEYS: Record<string, Direction> = {
  ArrowUp: "up",
  k: "up",
  ArrowDown: "down",
  j: "down",
  ArrowLeft: "left",
  h: "left",
  ArrowRight: "right",
  l: "right"
};

/**
 * Decides which mounted events belong to the spatial navigation group.
 * An editable clock is an Org event whose `editable` flag is not false.
 * CalDAV events and read-only Org events keep their plain Tab behavior and
 * are never navigation candidates.
 */
export function isEditableClock(event: EventLike): boolean {
  return event.extendedProps.sourceKind === "org" && event.extendedProps.editable !== false;
}

/**
 * Maps a navigation key to its direction. The Vim aliases work only for
 * lowercase h, j, k, and l; the caller must reject modified keys.
 * Returns null for every other key.
 */
export function directionForKey(key: string): Direction | null {
  return DIRECTION_KEYS[key] ?? null;
}

/** Reads the rendered viewport geometry of an element. Call it at navigation time, not at mount time. */
export function rectangleOf(element: HTMLElement): Rectangle {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function centerOf(rect: Rectangle, axis: "x" | "y"): number {
  return axis === "x" ? (rect.left + rect.right) / 2 : (rect.top + rect.bottom) / 2;
}

function overlapsOnAxis(a: Rectangle, b: Rectangle, axis: "x" | "y"): boolean {
  return axis === "x"
    ? a.left <= b.right && b.left <= a.right
    : a.top <= b.bottom && b.top <= a.bottom;
}

/**
 * Finds the clock that lies nearest to the current clock in the visual
 * direction, using the priority rules from the module comment. The result
 * does not depend on the order of `clocks`. Returns null when the current
 * clock is unknown or no clock lies in the direction.
 */
export function findClockInDirection(
  currentId: string,
  clocks: readonly SpatialClock[],
  direction: Direction
): SpatialClock | null {
  const current = clocks.find((clock) => clock.id === currentId);
  if (current === undefined) {
    return null;
  }
  const primaryAxis: "x" | "y" = direction === "left" || direction === "right" ? "x" : "y";
  const perpendicularAxis: "x" | "y" = primaryAxis === "x" ? "y" : "x";
  // A candidate qualifies when its center sits strictly on the requested
  // side; a center level with the current center is behind the direction.
  const side = direction === "up" || direction === "left" ? -1 : 1;

  const ranked = clocks
    .filter((clock) => clock.id !== currentId)
    .filter(
      (clock) =>
        side * (centerOf(clock.rect, primaryAxis) - centerOf(current.rect, primaryAxis)) > 0
    )
    .map((clock) => ({
      clock,
      overlap: overlapsOnAxis(current.rect, clock.rect, perpendicularAxis),
      primaryDistance: Math.abs(
        centerOf(clock.rect, primaryAxis) - centerOf(current.rect, primaryAxis)
      ),
      perpendicularDistance: Math.abs(
        centerOf(clock.rect, perpendicularAxis) - centerOf(current.rect, perpendicularAxis)
      )
    }))
    .sort(
      (a, b) =>
        Number(b.overlap) - Number(a.overlap) ||
        a.primaryDistance - b.primaryDistance ||
        a.perpendicularDistance - b.perpendicularDistance ||
        a.clock.start.getTime() - b.clock.start.getTime() ||
        a.clock.end.getTime() - b.clock.end.getTime() ||
        compareIds(a.clock.id, b.clock.id)
    );

  return ranked.length > 0 ? ranked[0].clock : null;
}

function chronologicalCompare(a: SpatialClock, b: SpatialClock): number {
  return (
    a.start.getTime() - b.start.getTime() ||
    a.end.getTime() - b.end.getTime() ||
    compareIds(a.id, b.id)
  );
}

/** Returns the clock with the earliest start time; ties break on end time, then ID. */
export function firstClockInTimeOrder(clocks: readonly SpatialClock[]): SpatialClock | null {
  if (clocks.length === 0) {
    return null;
  }
  return [...clocks].sort(chronologicalCompare)[0];
}

/** Returns the clock with the latest start time; ties break on end time, then ID. */
export function lastClockInTimeOrder(clocks: readonly SpatialClock[]): SpatialClock | null {
  if (clocks.length === 0) {
    return null;
  }
  return [...clocks].sort(chronologicalCompare)[clocks.length - 1];
}

/**
 * Owns the roving tab stop over the mounted editable clocks.
 *
 * Exactly one registered clock has tabIndex 0 and every other clock has -1,
 * so Tab reaches the group once and leaves it again. The controller keeps
 * the tab stop valid when clocks mount or unmount, and it moves DOM focus
 * on spatial navigation. calendar.ts calls register and unregister from the
 * FullCalendar mount hooks, reports focus through handleFocus, and
 * delegates unmodified navigation keys to handleNavigationKey.
 */
export class ClockFocusController {
  /** Mounted clocks by event ID; a missing entry means the clock is not on screen. */
  private clocks = new Map<string, MountedClock>();
  /** ID of the clock with tabIndex 0, or null while no clock is registered. */
  private activeId: string | null = null;
  /**
   * ID of the clock whose element held DOM focus when it unmounted and that
   * has not mounted again. Null when no clock waits for focus restoration.
   */
  private pendingRestoreId: string | null = null;
  /**
   * True once navigation or a focus change picked the tab stop on purpose.
   * While false, the tab stop keeps following the first clock in time order,
   * so the entry point is stable no matter in which order events mount.
   */
  private interacted = false;
  private readRect: (element: HTMLElement) => Rectangle;

  constructor(options: ClockFocusControllerOptions = {}) {
    this.readRect = options.readRect ?? rectangleOf;
  }

  /** Adds a mounted clock and repairs the tab stop. Call from the event mount hook. */
  register(clock: MountedClock): void {
    this.clocks.set(clock.id, clock);
    if (this.pendingRestoreId === clock.id) {
      // A refresh removed the focused element, and this clock is its
      // replacement. It takes back the tab stop and the DOM focus, but only
      // while no other control took focus in between.
      this.pendingRestoreId = null;
      this.interacted = true;
      this.activate(clock.id);
      const owner = document.activeElement;
      if (owner === null || owner === document.body) {
        clock.element.focus();
      }
      return;
    }
    const activeValid = this.activeId !== null && this.clocks.has(this.activeId);
    if (activeValid && this.interacted) {
      clock.element.tabIndex = -1;
      return;
    }
    // Without user interaction, or without a valid tab stop, the first clock
    // in time order owns the tab stop.
    const first = firstClockInTimeOrder(this.spatialClocks());
    if (first !== null) {
      this.activate(first.id);
    }
  }

  /** Removes an unmounted clock and repairs the tab stop. Call from the event unmount hook. */
  unregister(id: string): void {
    const clock = this.clocks.get(id);
    if (clock === undefined) {
      return;
    }
    // The unmount hook runs before FullCalendar detaches the element, so the
    // element still holds the focus here. Remember the clock, because its
    // replacement may arrive within the same refresh.
    if (clock.element.contains(document.activeElement)) {
      this.pendingRestoreId = id;
    }
    this.clocks.delete(id);
    if (this.activeId === id) {
      this.activeId = null;
      clock.element.tabIndex = -1;
      const next = firstClockInTimeOrder(this.spatialClocks());
      if (next !== null) {
        this.activate(next.id);
      }
    }
  }

  /** ID of the clock that currently owns the tab stop, or null when none does. */
  get activeClockId(): string | null {
    return this.activeId;
  }

  /** Makes the focused clock the active tab stop. Call from the focus event of a clock element. */
  handleFocus(id: string): void {
    if (this.clocks.has(id) && id !== this.activeId) {
      this.interacted = true;
      this.activate(id);
    }
  }

  /**
   * Applies an unmodified navigation key. Arrows and Vim aliases move in the
   * visual direction; Home and End jump to the chronological boundaries.
   * Modified keys return false so the edit shortcuts keep working.
   * preventDefault stops page scrolling even when no clock lies in the
   * requested direction. Returns true when the key was a navigation key.
   */
  handleNavigationKey(event: KeyboardEvent, currentId: string): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
      return false;
    }
    const direction = directionForKey(event.key);
    if (direction !== null) {
      event.preventDefault();
      const next = findClockInDirection(currentId, this.spatialClocks(), direction);
      if (next !== null) {
        this.navigateTo(next.id);
      }
      return true;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const boundary =
        event.key === "Home"
          ? firstClockInTimeOrder(this.spatialClocks())
          : lastClockInTimeOrder(this.spatialClocks());
      if (boundary !== null) {
        this.navigateTo(boundary.id);
      }
      return true;
    }
    return false;
  }

  /** Snapshot of the mounted clocks with freshly read geometry. */
  private spatialClocks(): SpatialClock[] {
    return [...this.clocks.values()].map((clock) => ({
      id: clock.id,
      start: clock.start,
      end: clock.end,
      rect: this.readRect(clock.element)
    }));
  }

  private activate(id: string): void {
    this.activeId = id;
    for (const [clockId, clock] of this.clocks) {
      clock.element.tabIndex = clockId === id ? 0 : -1;
    }
  }

  private navigateTo(id: string): void {
    const clock = this.clocks.get(id);
    if (clock === undefined) {
      return;
    }
    this.interacted = true;
    this.activate(id);
    clock.element.focus();
  }
}
