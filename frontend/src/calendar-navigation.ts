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
 *   perpendicular axis, then start time, then end time, then event ID,
 *   then stable rendered geometry.
 * - Navigation never wraps. A direction with no candidate keeps focus where
 *   it is. Home and End use chronological order instead of visual position.
 * - One clock can render as several segments, for example when it crosses
 *   midnight. FullCalendar gives every segment the same event ID. Each
 *   segment takes part in navigation on its own; the event ID stays data
 *   and never identifies a segment.
 *
 * The module is independent of FullCalendar. calendar.ts feeds mounted
 * segments in, applies the results to the DOM, and calls reconcile once
 * after a refresh replaced the event elements.
 */

export type Direction = "up" | "down" | "left" | "right";

/** Rendered geometry in viewport pixels, with the same fields as getBoundingClientRect(). */
export interface Rectangle {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** One rendered clock segment as the pure navigation functions see it. */
export interface SpatialClock {
  /**
   * Stable identity of one rendered segment; equal keys mean the same
   * segment. The focus controller uses the rendered element as the key.
   */
  readonly key: object;
  /** Backend event ID of the clock that renders as this segment. */
  readonly eventId: string;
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

/** One mounted editable clock segment as calendar.ts reports it to the focus controller. */
export interface MountedSegment {
  /** Backend event ID of the clock; all segments of one clock share it. */
  readonly eventId: string;
  readonly start: Date;
  readonly end: Date;
  /** Rendered element; identifies the segment in the registry. */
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
 * Finds the segment that lies nearest to the current segment in the visual
 * direction, using the priority rules from the module comment. Segments of
 * one clock tie on start, end, and event ID, so the rendered geometry is
 * the final tie-breaker. The result does not depend on the order of
 * `clocks`. Returns null when the current segment is unknown or no segment
 * lies in the direction.
 */
export function findClockInDirection(
  currentKey: object,
  clocks: readonly SpatialClock[],
  direction: Direction
): SpatialClock | null {
  const current = clocks.find((clock) => clock.key === currentKey);
  if (current === undefined) {
    return null;
  }
  const primaryAxis: "x" | "y" = direction === "left" || direction === "right" ? "x" : "y";
  const perpendicularAxis: "x" | "y" = primaryAxis === "x" ? "y" : "x";
  // A candidate qualifies when its center sits strictly on the requested
  // side; a center level with the current center is behind the direction.
  const side = direction === "up" || direction === "left" ? -1 : 1;

  const ranked = clocks
    .filter((clock) => clock.key !== currentKey)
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
        compareIds(a.clock.eventId, b.clock.eventId) ||
        a.clock.rect.top - b.clock.rect.top ||
        a.clock.rect.left - b.clock.rect.left
    );

  return ranked.length > 0 ? ranked[0].clock : null;
}

function chronologicalCompare(a: SpatialClock, b: SpatialClock): number {
  return (
    a.start.getTime() - b.start.getTime() ||
    a.end.getTime() - b.end.getTime() ||
    compareIds(a.eventId, b.eventId) ||
    a.rect.top - b.rect.top ||
    a.rect.left - b.rect.left
  );
}

/** Returns the clock with the earliest start time; ties break on end time, event ID, and geometry. */
export function firstClockInTimeOrder(clocks: readonly SpatialClock[]): SpatialClock | null {
  if (clocks.length === 0) {
    return null;
  }
  return [...clocks].sort(chronologicalCompare)[0];
}

/** Returns the clock with the latest start time; ties break on end time, event ID, and geometry. */
export function lastClockInTimeOrder(clocks: readonly SpatialClock[]): SpatialClock | null {
  if (clocks.length === 0) {
    return null;
  }
  return [...clocks].sort(chronologicalCompare)[clocks.length - 1];
}

/** Geometry of a focused segment, kept until the refresh reconciliation picks a replacement. */
interface PendingRestore {
  /** Backend event ID whose segment held the focus at unmount. */
  eventId: string;
  /** Viewport position of that segment; the replacement is the segment closest to it. */
  top: number;
  left: number;
}

/**
 * Owns the roving tab stop over the mounted editable clock segments.
 *
 * Exactly one registered segment has tabIndex 0 and every other segment has
 * -1, so Tab reaches the group once and leaves it again. The registry is
 * keyed by the rendered element, because one clock can render as several
 * segments that all carry the same event ID. The controller keeps the tab
 * stop valid when segments mount or unmount, moves DOM focus on spatial
 * navigation, and repairs focus after a refresh through reconcile.
 * calendar.ts calls register and unregister from the FullCalendar mount
 * hooks, reports focus through handleFocus, delegates unmodified navigation
 * keys to handleNavigationKey, and calls reconcile from one lifecycle hook
 * after the event DOM update.
 */
export class ClockFocusController {
  /** Mounted segments by rendered element; a missing entry means the segment is not on screen. */
  private segments = new Map<HTMLElement, MountedSegment>();
  /** Element that owns the tab stop, or null while no segment is registered. */
  private activeSegment: HTMLElement | null = null;
  /** Focused segment lost to a refresh; consumed by the next reconcile call. */
  private pendingRestore: PendingRestore | null = null;
  /**
   * Event id renames reported by saves since the last reconcile. A save
   * rewrites the clock line and event ids are derived from the line text,
   * so the saved entry returns from the refresh under a new id.
   */
  private renamedEvents = new Map<string, string>();
  /**
   * True once navigation or a focus change picked the tab stop on purpose.
   * While false, the tab stop keeps following the first segment in time
   * order, so the entry point is stable no matter in which order events
   * mount.
   */
  private interacted = false;
  private readRect: (element: HTMLElement) => Rectangle;

  constructor(options: ClockFocusControllerOptions = {}) {
    this.readRect = options.readRect ?? rectangleOf;
  }

  /** Adds a mounted segment and repairs the tab stop. Call from the event mount hook. */
  register(segment: MountedSegment): void {
    this.segments.set(segment.element, segment);
    const activeValid = this.activeSegment !== null && this.segments.has(this.activeSegment);
    if (activeValid && this.interacted) {
      segment.element.tabIndex = -1;
      return;
    }
    // Without user interaction, or without a valid tab stop, the first
    // segment in time order owns the tab stop.
    const first = firstClockInTimeOrder(this.spatialClocks());
    if (first !== null) {
      this.activate(first.key as HTMLElement);
    }
  }

  /** Removes one unmounted segment and repairs the tab stop. Call from the event unmount hook. */
  unregister(element: HTMLElement): void {
    const segment = this.segments.get(element);
    if (segment === undefined) {
      return;
    }
    // The unmount hook runs before FullCalendar detaches the element, so
    // the element still holds the focus here. Remember which segment of
    // which event it was; reconcile decides the replacement after the
    // refresh, because a later segment can be the correct one.
    if (element.contains(document.activeElement)) {
      const rect = this.readRect(element);
      this.pendingRestore = { eventId: segment.eventId, top: rect.top, left: rect.left };
    }
    this.segments.delete(element);
    if (this.activeSegment === element) {
      this.activeSegment = null;
      element.tabIndex = -1;
      const next = this.firstChronologicalSegment();
      if (next !== null) {
        this.activate(next.element);
      }
    }
  }

  /** Element that owns the tab stop, or null when no segment is registered. */
  get activeElement(): HTMLElement | null {
    return this.activeSegment;
  }

  /**
   * Moves the DOM focus to the clock that owns the tab stop, so one key
   * press reaches the editable clock group. The target is the active tab
   * stop; when that segment is unregistered or detached, the target is the
   * first connected segment in chronological order. Returns false when no
   * connected segment exists; nothing changes then. Calling it while the
   * focus already sits on an editable clock keeps the focus there.
   */
  focusActiveClock(): boolean {
    const target = this.jumpTarget();
    if (target === null) {
      return false;
    }
    this.interacted = true;
    target.element.focus();
    return true;
  }

  /** Connected segment that a jump should focus, or null when none exists. */
  private jumpTarget(): MountedSegment | null {
    const active =
      this.activeSegment !== null ? this.segments.get(this.activeSegment) : undefined;
    if (active !== undefined && active.element.isConnected) {
      return active;
    }
    const first = firstClockInTimeOrder(this.connectedClocks());
    return first !== null ? (this.segments.get(first.key as HTMLElement) ?? null) : null;
  }

  /** Spatial snapshot restricted to segments that are still in the document. */
  private connectedClocks(): SpatialClock[] {
    return this.spatialClocks().filter((clock) => (clock.key as HTMLElement).isConnected);
  }

  /** Makes the focused segment the active tab stop. Call from the focus event of a clock element. */
  handleFocus(element: HTMLElement): void {
    if (this.segments.has(element) && element !== this.activeSegment) {
      this.interacted = true;
      this.activate(element);
    }
  }

  /**
   * Reports that a save changed the event id, so the next reconcile can
   * restore the focus on the saved entry. Call with the id the calendar
   * still shows and the id the save returned.
   */
  reportEventRename(oldId: string, newId: string): void {
    if (oldId === newId) {
      return;
    }
    // An entry can rename back to an earlier id, for example when a move is
    // undone. Dropping the outgoing mapping of newId makes newId the sink of
    // the graph again, so the map stays acyclic and restoreTarget terminates.
    this.renamedEvents.delete(newId);
    for (const [from, to] of this.renamedEvents) {
      if (to === oldId) {
        this.renamedEvents.set(from, newId);
      }
    }
    this.renamedEvents.set(oldId, newId);
  }

  /**
   * Repairs the tab stop and the DOM focus after a refresh replaced event
   * elements. calendar.ts calls this once from a lifecycle hook that runs
   * after the event DOM update, so no per-event timer is needed. The rules:
   * another control keeps the focus; a returned event restores the segment
   * closest to the old position, otherwise its closest remaining segment;
   * a vanished event falls back to the segment nearest to the old position,
   * which keeps the focus in the region the user worked in; focus moves
   * only from document.body; the pending restoration and the recorded
   * renames are always cleared.
   */
  reconcile(): void {
    const renames = this.renamedEvents;
    this.renamedEvents = new Map();
    const pending = this.pendingRestore;
    if (pending === null) {
      return;
    }
    this.pendingRestore = null;
    const owner = document.activeElement;
    // The browser drops a removed element's focus to body; that is the one
    // state in which the calendar may take the focus back.
    const focusIsFree = owner === null || owner === document.body;
    const target = this.restoreTarget(pending, renames);
    if (target === null) {
      // No editable segment remains; leave the focus where the browser put it.
      return;
    }
    this.interacted = true;
    this.activate(target.element);
    if (focusIsFree) {
      target.element.focus();
    }
  }

  private restoreTarget(pending: PendingRestore, renames: Map<string, string>): MountedSegment | null {
    // A save renamed the focused entry; follow the renames to its new id.
    let wanted = pending.eventId;
    while (renames.has(wanted)) {
      wanted = renames.get(wanted) as string;
    }
    const candidates: { segment: MountedSegment; distance: number }[] = [];
    for (const segment of this.segments.values()) {
      const rect = this.readRect(segment.element);
      const distance = Math.abs(rect.top - pending.top) + Math.abs(rect.left - pending.left);
      candidates.push({ segment, distance });
    }
    if (candidates.length === 0) {
      return null;
    }
    // Distance first, then chronological order, then geometry, so ties pick
    // a stable segment no matter in which order the events mounted.
    candidates.sort(
      (a, b) =>
        a.distance - b.distance ||
        a.segment.start.getTime() - b.segment.start.getTime() ||
        a.segment.end.getTime() - b.segment.end.getTime() ||
        compareIds(a.segment.eventId, b.segment.eventId) ||
        this.readRect(a.segment.element).top - this.readRect(b.segment.element).top ||
        this.readRect(a.segment.element).left - this.readRect(b.segment.element).left
    );
    return (
      candidates.find((candidate) => candidate.segment.eventId === wanted)?.segment ??
      candidates[0].segment
    );
  }

  /**
   * Applies an unmodified navigation key. Arrows and Vim aliases move in the
   * visual direction; Home and End jump to the chronological boundaries.
   * Modified keys return false so the edit shortcuts keep working.
   * preventDefault stops page scrolling even when no segment lies in the
   * requested direction. Returns true when the key was a navigation key.
   */
  handleNavigationKey(event: KeyboardEvent, currentElement: HTMLElement): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
      return false;
    }
    const direction = directionForKey(event.key);
    if (direction !== null) {
      event.preventDefault();
      const next = findClockInDirection(currentElement, this.spatialClocks(), direction);
      if (next !== null) {
        this.navigateTo(next.key as HTMLElement);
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
        this.navigateTo(boundary.key as HTMLElement);
      }
      return true;
    }
    return false;
  }

  /** Snapshot of the mounted segments with freshly read geometry. */
  private spatialClocks(): SpatialClock[] {
    return [...this.segments.values()].map((segment) => ({
      key: segment.element,
      eventId: segment.eventId,
      start: segment.start,
      end: segment.end,
      rect: this.readRect(segment.element)
    }));
  }

  private firstChronologicalSegment(): MountedSegment | null {
    const first = firstClockInTimeOrder(this.spatialClocks());
    // The controller builds the keys itself, so a key is always its element.
    return first !== null ? (this.segments.get(first.key as HTMLElement) ?? null) : null;
  }

  private activate(element: HTMLElement): void {
    this.activeSegment = element;
    for (const [segmentElement] of this.segments) {
      segmentElement.tabIndex = segmentElement === element ? 0 : -1;
    }
  }

  private navigateTo(element: HTMLElement): void {
    const segment = this.segments.get(element);
    if (segment === undefined) {
      return;
    }
    this.interacted = true;
    this.activate(element);
    segment.element.focus();
  }
}
