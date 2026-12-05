import type {
  EventApi,
  EventDropArg,
  EventInput,
  EventMountArg,
  EventSourceFuncArg
} from "@fullcalendar/core";
import { Calendar } from "@fullcalendar/core";
import type { EventResizeDoneArg } from "@fullcalendar/interaction";
import interactionPlugin from "@fullcalendar/interaction";
import timeGridPlugin from "@fullcalendar/timegrid";

import {
  ClockUpdateError,
  HeadingRenameError,
  getStatus,
  listCalDAVEvents,
  listClocks,
  listHeadings,
  renameHeading,
  appendClock,
  splitClock,
  updateClock,
  type CalendarSource,
  type ClockEntry,
  type StatusResponse
} from "./api";
import { openCalDAVDialog } from "./caldav-dialog";
import {
  openEntryDialog,
  isTypingTarget,
  type EntryDialogValues
} from "./clock-dialog";
import { AppendQueue } from "./append-queue";
import { ClockTimeQueue } from "./clock-queue";
import { ClockFocusController, isEditableClock } from "./calendar-navigation";
import { mountDebugPanel } from "./debug-panel";
import { openHelpDialog } from "./help-dialog";
import { createStatsPanel, type StatsEntry } from "./stats-panel";
import "./styles.css";

const debugEnabled =
  import.meta.env.VITE_DEBUG_PANEL === "1" ||
  new URLSearchParams(window.location.search).has("debug");

const eventTimeFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit"
});

/** One slot of the calendar grid; keyboard moves and resizes step by this amount. */
const SLOT_MS = 15 * 60 * 1000;

/** Accessible name for an event element, for example "Lunch, Tue 12:00 to Tue 13:00". */
function eventAccessibleLabel(event: EventApi): string {
  const title = event.title !== "" ? event.title : "Untitled entry";
  if (event.start === null || event.end === null) {
    return title;
  }
  return `${title}, ${eventTimeFormatter.format(event.start)} to ${eventTimeFormatter.format(event.end)}`;
}

const calendarElement = document.querySelector<HTMLElement>("#calendar");
const appElement = document.querySelector<HTMLElement>("#app");

if (!calendarElement || !appElement) {
  throw new Error("Calendar root not found");
}

const toolbarElement = document.createElement("section");
toolbarElement.className = "toolbar";
toolbarElement.innerHTML = `
  <div class="source-filter" aria-label="Calendar sources"></div>
  <button class="reload-button" type="button">Reload</button>
  <span class="status-line" role="status"></span>
`;
appElement.insertBefore(toolbarElement, calendarElement);

const sourceFilterElement = toolbarElement.querySelector<HTMLElement>(".source-filter");
const reloadButton = toolbarElement.querySelector<HTMLButtonElement>(".reload-button");
const statusLine = toolbarElement.querySelector<HTMLElement>(".status-line");

if (!sourceFilterElement || !reloadButton || !statusLine) {
  throw new Error("Toolbar controls not found");
}

const sourceFilter = sourceFilterElement;
let selectedFileIds = new Set<string>();
let selectedCaldavIds = new Set<string>();
let orgSources: CalendarSource[] = [];
let caldavSources: CalendarSource[] = [];
let fileColors = new Map<string, string>();
let writeMode: StatusResponse["write_mode"] = "read-only";
let refreshCalDAVNext = false;

let dragActive = false;
let dragCancelRequested = false;
let refreshDebugPanel: () => void = () => {};

document.addEventListener("keydown", (event: KeyboardEvent) => {
  if (event.key !== "Escape" || !dragActive) {
    return;
  }
  dragCancelRequested = true;
  // End the drag the way a mouse release would. FullCalendar computes the
  // final mutation from the last hit and fires eventDrop/eventResize, where
  // the cancel flag makes us revert instead of saving.
  document.dispatchEvent(new MouseEvent("mouseup"));
});

const isDialogOpen = (): boolean => document.querySelector("dialog[open]") !== null;

// View navigation works only outside inputs and dialogs. Without that guard,
// typing a letter in the title field or the heading search would move the view.
document.addEventListener("keydown", (event: KeyboardEvent) => {
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return;
  }
  if (dragActive || isDialogOpen() || isTypingTarget(document.activeElement)) {
    return;
  }
  if (event.key === "?") {
    event.preventDefault();
    openHelpDialog();
    return;
  }
  switch (event.key) {
    case "t":
      calendar.today();
      break;
    case "n":
      calendar.next();
      break;
    case "p":
      calendar.prev();
      break;
    case "d":
      calendar.changeView("timeGridDay");
      break;
    case "w":
      calendar.changeView("timeGridWeek");
      break;
    case "c":
      // Jump target and empty-group behavior live in the navigation module.
      if (!clockFocus.focusActiveClock()) {
        statusLine.textContent = "No editable clocks";
      }
      break;
    case "r":
      reloadAllSources();
      break;
  }
});

/** Names the navigation shortcut on the toolbar buttons that FullCalendar renders. */
function applyToolbarButtonTitles(): void {
  const titles: [string, string][] = [
    [".fc-prev-button", "Previous period (p)"],
    [".fc-next-button", "Next period (n)"],
    [".fc-today-button", "Today (t)"],
    [".fc-timeGridDay-button", "Day view (d)"],
    [".fc-timeGridWeek-button", "Week view (w)"]
  ];
  for (const [selector, title] of titles) {
    document.querySelector<HTMLButtonElement>(selector)?.setAttribute("title", title);
  }
}

const handleClockChange = async (change: ClockTimeChange): Promise<void> => {
  const { event, start, end, revert } = change;

  if (event.extendedProps.sourceKind !== "org") {
    revert();
    statusLine.textContent = "Calendar events cannot be changed";
    return;
  }

  if (dragCancelRequested) {
    dragCancelRequested = false;
    revert();
    statusLine.textContent = "Change cancelled";
    return;
  }

  const revision = event.extendedProps.revision;

  if (typeof revision !== "string") {
    revert();
    statusLine.textContent = "Could not update clock";
    return;
  }

  try {
    const updated = await updateClock({
      id: event.id,
      start: start.toISOString(),
      end: end.toISOString(),
      expectedRevision: revision
    });
    // Publish the dragged result, so a keyboard command during the refresh
    // window chains from the saved state instead of the stale event.
    clockFocus.reportEventRename(event.id, updated.id);
    clockQueue.adopt(event.id, updated);
    statusLine.textContent = "Clock updated";
    calendar.refetchEvents();
  } catch (error: unknown) {
    console.error(error);
    revert();
    if (error instanceof ClockUpdateError && error.status === 409) {
      statusLine.textContent = "Org file changed on disk - reloading calendar";
      calendar.refetchEvents();
    } else {
      statusLine.textContent = "Could not update clock";
    }
  }
};

interface ClockTimeChange {
  event: EventApi;
  start: Date;
  end: Date;
  /** Restores the calendar view when the save fails. The keyboard path needs no restore. */
  revert: () => void;
}

// Keyboard moves and resizes are serialized per event. Rapid presses build on
// the queued target and carry each returned revision into the next request,
// so no increment is lost and no false conflict is created.
const clockQueue = new ClockTimeQueue({
  save: ({ id, start, end, expectedRevision }) =>
    updateClock({
      id,
      start: start.toISOString(),
      end: end.toISOString(),
      expectedRevision
    }).then((updated) => {
      // A save rewrites the clock line and event ids are derived from the
      // line text, so the saved entry returns from the refresh under a new
      // id. Report the rename, or the focus restoration loses the entry.
      clockFocus.reportEventRename(id, updated.id);
      return updated;
    }),
  onDrained: () => {
    statusLine.textContent = "Clock updated";
    calendar.refetchEvents();
  },
  onError: (error: unknown) => {
    console.error(error);
    if (error instanceof ClockUpdateError && error.status === 409) {
      statusLine.textContent = "Org file changed on disk - reloading calendar";
    } else {
      statusLine.textContent = "Could not update clock";
    }
    calendar.refetchEvents();
  }
});

/** Tells the user where an append landed. It may be a later gap, not the anchor's end. */
function appendedMessage(entry: ClockEntry): string {
  const start = eventTimeFormatter.format(new Date(entry.start));
  const end = eventTimeFormatter.format(new Date(entry.end));
  return `Appended ${entry.duration_minutes} min, ${start} to ${end}`;
}

/** Turns a failed append into a status line text. */
function appendErrorMessage(error: unknown): string {
  if (error instanceof ClockUpdateError) {
    if (error.status === 409) {
      return "Org file changed on disk - reloading calendar";
    }
    if (error.status === 404) {
      return "This entry no longer exists - reloading calendar";
    }
    if (error.code === "no_free_slot") {
      return "No free 30-minute slot left on this day";
    }
  }
  return "Could not append an entry";
}

/**
 * A message that must survive the next calendar refresh. The refresh replaces
 * the status line with the clock count, which would hide where an append
 * landed.
 */
let statusNote: string | null = null;

// The + key appends to the focused entry. The queue runs one append at a
// time, so quick presses append several entries in a row.
const appendQueue = new AppendQueue({
  append: (id, expectedRevision) => appendClock({ id, expectedRevision }),
  onAppended: (entry: ClockEntry) => {
    statusLine.textContent = appendedMessage(entry);
  },
  onDrained: () => {
    statusNote = statusLine.textContent;
    calendar.refetchEvents();
  },
  onError: (error: unknown) => {
    console.error(error);
    statusLine.textContent = appendErrorMessage(error);
    statusNote = statusLine.textContent;
    calendar.refetchEvents();
  }
});

/** Owns the roving tab stop and the spatial navigation over the mounted editable clock segments. */
const clockFocus = new ClockFocusController();

/**
 * Hands one mounted segment of an editable clock to the focus controller and
 * reports every focus gain back, so the tab stop follows the clock the user
 * is on. A cross-day clock renders as several segments that all carry the
 * same event ID; the element identifies the segment, and the event ID stays
 * available for dialog and edit actions.
 */
function registerEditableSegment(event: EventApi, element: HTMLElement): void {
  if (event.start === null || event.end === null) {
    return;
  }
  clockFocus.register({ eventId: event.id, start: event.start, end: event.end, element });
  element.addEventListener("focus", () => {
    clockFocus.handleFocus(element);
  });
}

const statsPanel = createStatsPanel({ colorForFile });

/**
 * Applies a Shift+Arrow move or an Alt+Shift+Arrow resize to an editable
 * clock. Returns true when the key combination belongs to clock editing,
 * even when the clock cannot be edited; such a key must not navigate.
 */
function handleClockEditKey(event: KeyboardEvent, clock: EventApi): boolean {
  if (!event.shiftKey || event.ctrlKey || event.metaKey || !event.key.startsWith("Arrow")) {
    return false;
  }
  const props = clock.extendedProps as {
    sourceKind?: unknown;
    editable?: unknown;
    revision?: unknown;
  };
  if (props.sourceKind !== "org" || props.editable === false) {
    return true;
  }
  if (clock.start === null || clock.end === null) {
    return true;
  }
  const delta =
    event.key === "ArrowLeft" || event.key === "ArrowUp"
      ? -SLOT_MS
      : event.key === "ArrowRight" || event.key === "ArrowDown"
        ? SLOT_MS
        : 0;
  if (delta === 0) {
    return true;
  }
  event.preventDefault();
  const revision = props.revision;
  if (typeof revision !== "string") {
    return true;
  }
  // Resize changes only the end, move shifts start and end by the same
  // amount. The queue serializes the request; the refetch after the queue
  // drains shows the final time.
  clockQueue.command(
    clock.id,
    event.altKey ? "resize" : "move",
    { start: clock.start, end: clock.end, revision },
    delta
  );
  return true;
}

/**
 * Appends a 30-minute entry after the clock, for the + key. The backend puts
 * it at the clock's end or in the next free gap of that day. Returns true
 * when the key belongs to this action, even when the clock cannot be edited.
 */
const handleClockAppendKey = (event: KeyboardEvent, clock: EventApi): boolean => {
  if (event.key !== "+" || event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }
  event.preventDefault();
  const props = clock.extendedProps as {
    sourceKind?: unknown;
    editable?: unknown;
    revision?: unknown;
    fileId?: unknown;
  };
  if (
    props.sourceKind !== "org" ||
    props.editable === false ||
    typeof props.revision !== "string" ||
    typeof props.fileId !== "string"
  ) {
    return true;
  }
  if (clockQueue.isBusy(clock.id)) {
    // A move or resize of this entry is still saving. Its result changes the
    // entry's id and the file revision, so an append now would conflict.
    statusLine.textContent = "Wait until the change is saved, then press + again";
    return true;
  }
  appendQueue.command(clock.id, props.fileId, props.revision);
  return true;
};

const calendar = new Calendar(calendarElement, {
  plugins: [interactionPlugin, timeGridPlugin],
  initialView: "timeGridWeek",
  firstDay: 1,
  nowIndicator: true,
  selectable: false,
  editable: true,
  eventStartEditable: true,
  eventDurationEditable: true,
  allDaySlot: false,
  slotDuration: "00:15:00",
  businessHours: {
    daysOfWeek: [1, 2, 3, 4, 5],
    startTime: "07:00",
    endTime: "20:00"
  },
  headerToolbar: {
    left: "prev,next today",
    center: "title",
    right: "timeGridDay,timeGridWeek"
  },
  events: async (info: EventSourceFuncArg): Promise<EventInput[]> => {
    statusLine.textContent = "Loading";

    const refresh = refreshCalDAVNext;
    refreshCalDAVNext = false;

    // Mark the fetch start. The queue clears retained snapshots for saves
    // that existed before this point once the fetch completes; saves made
    // while the fetch was running stay retained.
    const fetchToken = clockQueue.beginFetch();
    const appendFetchToken = appendQueue.beginFetch();

    // Fetch both source kinds independently so one failure keeps the other's
    // events on the calendar. An empty Org selection resolves to no clocks;
    // calling the backend with no file_id would return every file's clocks.
    const [orgResult, caldavResult] = await Promise.allSettled([
      selectedFileIds.size > 0
        ? listClocks({
            start: info.startStr,
            end: info.endStr,
            fileIds: [...selectedFileIds]
          })
        : Promise.resolve({ clocks: [], revisions: {} }),
      selectedCaldavIds.size > 0
        ? listCalDAVEvents({
            start: info.startStr,
            end: info.endStr,
            calendarIds: [...selectedCaldavIds],
            refresh
          })
        : Promise.resolve({ events: [], errors: [] })
    ]);

    const warnings: string[] = [];
    let clockInputs: EventInput[] = [];
    let caldavInputs: EventInput[] = [];

    if (orgResult.status === "fulfilled") {
      clockInputs = orgResult.value.clocks.map((clock) => ({
        id: clock.id,
        title: clock.heading_title,
        start: clock.start,
        end: clock.end,
        backgroundColor: colorForFile(clock.file_id),
        borderColor: colorForFile(clock.file_id),
        textColor: textColorForBackground(colorForFile(clock.file_id)),
        editable: clock.editable,
        startEditable: clock.editable,
        durationEditable: clock.editable,
        extendedProps: {
          sourceKind: "org",
          fileId: clock.file_id,
          headingId: clock.heading_id,
          outline: clock.outline,
          revision: clock.revision,
          editable: clock.editable
        }
      }));
    } else {
      console.error(orgResult.reason);
      warnings.push("Org clocks unavailable");
    }

    if (caldavResult.status === "fulfilled") {
      caldavInputs = caldavResult.value.events.map((caldavEvent) => {
        const color = colorForCaldavId(caldavEvent.calendar_id);
        return {
          id: caldavEvent.id,
          title: caldavEvent.title,
          start: caldavEvent.start,
          end: caldavEvent.end,
          allDay: caldavEvent.all_day,
          backgroundColor: color,
          borderColor: color,
          textColor: textColorForBackground(color),
          editable: false,
          startEditable: false,
          durationEditable: false,
          extendedProps: {
            sourceKind: "caldav",
            calendarId: caldavEvent.calendar_id,
            calendarName: caldavEvent.calendar_name,
            location: caldavEvent.location
          }
        };
      });
      if (caldavResult.value.errors.length > 0) {
        const unavailableNames = caldavResult.value.errors
          .map((error) => caldavNameForId(error.calendar_id))
          .filter((name): name is string => name !== null);
        if (unavailableNames.length > 0) {
          warnings.push(`Calendar ${unavailableNames.join(", ")} unavailable`);
        } else {
          warnings.push("Calendar unavailable");
        }
      }
    } else {
      console.error(caldavResult.reason);
      warnings.push("Calendars unavailable");
    }

    const summary = `${clockInputs.length} clocks, ${caldavInputs.length} calendar events`;
    statusLine.textContent = warnings.length > 0 ? `${summary} - ${warnings.join("; ")}` : summary;
    if (statusNote !== null) {
      statusLine.textContent = `${statusNote} - ${statusLine.textContent}`;
      statusNote = null;
    }
    // Close the fetch. A failed Org fetch clears nothing, because it says
    // nothing about the clock state. A completed fetch clears every snapshot
    // that existed before it began, no matter which revision the fetch
    // returned: revisions are file-wide hashes, so only the fetch order
    // decides whether the data includes a save.
    clockQueue.acknowledgeFetch(orgResult.status === "fulfilled" ? fetchToken : null);
    appendQueue.acknowledgeFetch(orgResult.status === "fulfilled" ? appendFetchToken : null);
    return [...clockInputs, ...caldavInputs];
  },
  eventDidMount: (info: EventMountArg) => {
    const outline = info.event.extendedProps.outline;
    if (Array.isArray(outline)) {
      info.el.title = `${info.event.extendedProps.fileId}: ${outline.join(" / ")}`;
    }
    info.el.setAttribute("role", "button");
    info.el.setAttribute("aria-label", eventAccessibleLabel(info.event));
    if (
      isEditableClock(info.event) &&
      info.event.start !== null &&
      info.event.end !== null
    ) {
      registerEditableSegment(info.event, info.el);
    } else {
      // CalDAV events and read-only Org events stay in the plain Tab order.
      info.el.tabIndex = 0;
    }
    info.el.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        handleEventOpen(info.event, info.el);
        return;
      }
      if (handleClockEditKey(event, info.event) || handleClockAppendKey(event, info.event)) {
        return;
      }
      // Navigation applies only while the event element itself holds focus,
      // so a descendant control keeps its native keyboard behavior.
      if (event.target !== info.el || !isEditableClock(info.event)) {
        return;
      }
      clockFocus.handleNavigationKey(event, info.el);
    });
    // FullCalendar cancels the mousedown to start its drag handling, so a
    // click does not focus the entry on its own. Focus it here, so a click
    // selects the entry like the arrow keys do: the focus handler moves the
    // tab stop, and the keyboard shortcuts then act on this entry.
    info.el.addEventListener("click", () => {
      if (document.activeElement !== info.el) {
        info.el.focus({ preventScroll: true });
      }
    });
    info.el.addEventListener("dblclick", (event: MouseEvent) => {
      event.preventDefault();
      handleEventOpen(info.event, info.el);
    });
  },
  eventWillUnmount: (info: EventMountArg) => {
    if (isEditableClock(info.event)) {
      clockFocus.unregister(info.el);
    }
  },
  eventDrop: (info: EventDropArg) => {
    if (info.event.start === null || info.event.end === null) {
      info.revert();
      return;
    }
    void handleClockChange({
      event: info.event,
      start: info.event.start,
      end: info.event.end,
      revert: () => info.revert()
    });
  },
  eventResize: (info: EventResizeDoneArg) => {
    if (info.event.start === null || info.event.end === null) {
      info.revert();
      return;
    }
    void handleClockChange({
      event: info.event,
      start: info.event.start,
      end: info.event.end,
      revert: () => info.revert()
    });
  },
  eventDragStart: () => {
    dragActive = true;
    dragCancelRequested = false;
  },
  eventDragStop: () => {
    dragActive = false;
  },
  eventResizeStart: () => {
    dragActive = true;
    dragCancelRequested = false;
  },
  eventResizeStop: () => {
    dragActive = false;
  },
  eventsSet: () => {
    // The reconcile runs here because eventsSet fires after FullCalendar has
    // mounted and unmounted the event elements of a refresh, so it sees the
    // final registry state. One hook repairs the focus for all events.
    clockFocus.reconcile();
    updateStats();
  },
  datesSet: () => {
    updateStats();
    applyToolbarButtonTitles();
  }
});

calendarElement.after(statsPanel.element);

const openCalDAVEventDialog = (event: EventApi, element: HTMLElement): void => {
  const { calendarName, location } = event.extendedProps as {
    calendarName?: unknown;
    location?: unknown;
  };

  if (event.start === null || event.end === null || typeof calendarName !== "string") {
    statusLine.textContent = "Could not open the entry";
    return;
  }

  openCalDAVDialog({
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    calendarName,
    location: typeof location === "string" ? location : null,
    returnFocusTo: element
  });
};

const handleEventOpen = (event: EventApi, element: HTMLElement): void => {
  if (event.extendedProps.sourceKind === "caldav") {
    openCalDAVEventDialog(event, element);
    return;
  }

  if (writeMode === "read-only" || writeMode === "emacs") {
    statusLine.textContent = "Editing is not available in this write mode";
    return;
  }

  const { fileId, headingId, outline, revision, editable } = event.extendedProps as {
    fileId?: unknown;
    headingId?: unknown;
    outline?: unknown;
    revision?: unknown;
    editable?: unknown;
  };

  if (
    event.start === null ||
    event.end === null ||
    typeof fileId !== "string" ||
    typeof headingId !== "string" ||
    !Array.isArray(outline) ||
    typeof revision !== "string"
  ) {
    statusLine.textContent = "Could not open the entry";
    return;
  }

  const initialRevision = revision;
  let clockId = event.id;
  let revisionState = initialRevision;
  let savedStart = event.start;
  let savedEnd = event.end;
  const savedTitle = event.title;

  openEntryDialog({
    fileId,
    headingId,
    outline: outline.filter((part): part is string => typeof part === "string"),
    title: event.title,
    start: event.start,
    end: event.end,
    timesEditable: editable !== false,
    loadHeadings: listHeadings,
    returnFocusTo: element,
    onAppend: async () => {
      try {
        const appended: ClockEntry = await appendClock({
          id: clockId,
          expectedRevision: revisionState
        });
        revisionState = appended.revision;
        statusLine.textContent = appendedMessage(appended);
        statusNote = statusLine.textContent;
        calendar.refetchEvents();
      } catch (error: unknown) {
        if (error instanceof ClockUpdateError && error.status === 409) {
          statusLine.textContent = "Org file changed on disk - reloading calendar";
          calendar.refetchEvents();
          throw new Error("The Org file changed on disk. Close the dialog and try again.");
        }
        if (error instanceof ClockUpdateError && error.status === 404) {
          statusLine.textContent = "This entry no longer exists - reloading calendar";
          calendar.refetchEvents();
          throw new Error("This entry no longer exists. Close the dialog.");
        }
        if (error instanceof ClockUpdateError && error.code === "no_free_slot") {
          throw new Error("No free 30-minute slot is left on this day.");
        }
        console.error(error);
        throw new Error("Could not append an entry");
      }
    },
    onSave: async ({ title, headingId: targetHeadingId, start, end, splitAt }: EntryDialogValues) => {
      if (splitAt !== null) {
        try {
          await splitClock({
            id: clockId,
            splitAt: splitAt.toISOString(),
            expectedRevision: revisionState
          });
          statusLine.textContent = "Entry split";
          calendar.refetchEvents();
        } catch (error: unknown) {
          if (error instanceof ClockUpdateError && error.status === 409) {
            statusLine.textContent = "Org file changed on disk - reloading calendar";
            calendar.refetchEvents();
            throw new Error("The Org file changed on disk. Close the dialog and try again.");
          }
          if (error instanceof ClockUpdateError && error.status === 404) {
            statusLine.textContent = "This entry no longer exists - reloading calendar";
            calendar.refetchEvents();
            throw new Error("This entry no longer exists. Close the dialog.");
          }
          if (
            error instanceof ClockUpdateError &&
            error.status === 422 &&
            error.code === "invalid_time_range"
          ) {
            throw new Error("The split time must be between the start and the end of the entry.");
          }
          console.error(error);
          throw new Error("Could not split the entry");
        }
        return;
      }

      const timesChanged =
        start.getTime() !== savedStart.getTime() || end.getTime() !== savedEnd.getTime();

      if (targetHeadingId !== null && targetHeadingId !== headingId) {
        try {
          await updateClock({
            id: clockId,
            start: start.toISOString(),
            end: end.toISOString(),
            expectedRevision: revisionState,
            headingId: targetHeadingId
          });
          statusLine.textContent = "Entry moved";
          calendar.refetchEvents();
        } catch (error: unknown) {
          if (error instanceof ClockUpdateError && error.status === 409) {
            statusLine.textContent = "Org file changed on disk - reloading calendar";
            calendar.refetchEvents();
            throw new Error("The Org file changed on disk. Close the dialog and try again.");
          }
          if (error instanceof ClockUpdateError && error.status === 404) {
            if (error.code === "unknown_heading_id") {
              throw new Error(
                "The selected heading no longer exists. Close the dialog and try again."
              );
            }
            statusLine.textContent = "This entry no longer exists - reloading calendar";
            calendar.refetchEvents();
            throw new Error("This entry no longer exists. Close the dialog.");
          }
          if (
            error instanceof ClockUpdateError &&
            error.status === 422 &&
            error.code === "invalid_time_range"
          ) {
            throw new Error("End must be at least one minute after start.");
          }
          console.error(error);
          throw new Error("Could not move the entry");
        }
        return;
      }

      const titleChanged = title !== null && title.trim() !== savedTitle;
      if (!timesChanged && !titleChanged) {
        return;
      }

      let timesSaved = false;
      if (timesChanged) {
        try {
          const updated: ClockEntry = await updateClock({
            id: clockId,
            start: start.toISOString(),
            end: end.toISOString(),
            expectedRevision: revisionState
          });
          clockId = updated.id;
          revisionState = updated.revision;
          savedStart = start;
          savedEnd = end;
          timesSaved = true;
        } catch (error: unknown) {
          if (error instanceof ClockUpdateError && error.status === 409) {
            statusLine.textContent = "Org file changed on disk - reloading calendar";
            calendar.refetchEvents();
            throw new Error("The Org file changed on disk. Close the dialog and try again.");
          }
          if (error instanceof ClockUpdateError && error.status === 404) {
            statusLine.textContent = "This entry no longer exists - reloading calendar";
            calendar.refetchEvents();
            throw new Error("This entry no longer exists. Close the dialog.");
          }
          if (
            error instanceof ClockUpdateError &&
            error.status === 422 &&
            error.code === "invalid_time_range"
          ) {
            throw new Error("End must be at least one minute after start.");
          }
          console.error(error);
          throw new Error("Could not save the times");
        }
      }

      if (titleChanged) {
        try {
          await renameHeading({
            fileId,
            headingId,
            title: title.trim(),
            expectedRevision: revisionState
          });
        } catch (error: unknown) {
          if (error instanceof HeadingRenameError && error.status === 409) {
            statusLine.textContent = timesSaved
              ? "Times saved, but the Org file changed on disk - reloading calendar"
              : "Org file changed on disk - reloading calendar";
            calendar.refetchEvents();
            return;
          }
          let message = "Could not rename heading";
          if (
            error instanceof HeadingRenameError &&
            error.status === 422 &&
            error.code === "invalid_title"
          ) {
            message =
              "This title cannot be stored as written. Check for line breaks, a leading uppercase word, or a trailing :tag:.";
          } else if (!(error instanceof HeadingRenameError)) {
            console.error(error);
          }
          if (timesSaved) {
            statusLine.textContent = `Times saved. ${message}`;
            calendar.refetchEvents();
          }
          throw new Error(message);
        }
      }

      statusLine.textContent = timesChanged && titleChanged
        ? "Entry updated"
        : timesChanged
          ? "Times updated"
          : "Heading renamed";
      calendar.refetchEvents();
    }
  });
}

function updateStats(): void {
  const view = calendar.view;
  const entries: StatsEntry[] = [];
  for (const event of calendar.getEvents()) {
    const { fileId, headingId, outline } = event.extendedProps;
    if (
      // Work statistics count only Org clocks, never CalDAV events.
      event.extendedProps.sourceKind !== "org" ||
      event.start === null ||
      event.end === null ||
      typeof fileId !== "string" ||
      typeof headingId !== "string" ||
      !Array.isArray(outline)
    ) {
      continue;
    }
    entries.push({
      start: event.start,
      end: event.end,
      fileId,
      headingId,
      title: event.title,
      outline: outline.filter((part): part is string => typeof part === "string")
    });
  }
  statsPanel.update({
    entries,
    rangeStart: view.activeStart,
    rangeEnd: view.activeEnd,
    rangeTitle: view.title,
    isWeek: view.type === "timeGridWeek"
  });
}

calendar.render();
applyToolbarButtonTitles();

// The Reload button and the r key share this path, so a change to the
// reload behavior reaches both entry points.
function reloadAllSources(): void {
  refreshCalDAVNext = true;
  calendar.refetchEvents();
  refreshDebugPanel();
}

reloadButton.addEventListener("click", reloadAllSources);

void getStatus()
  .then((status) => {
    writeMode = status.write_mode;
    orgSources = status.sources.filter((source) => source.kind === "org");
    caldavSources = status.sources.filter((source) => source.kind === "caldav");
    selectedFileIds = new Set(orgSources.map((source) => source.id));
    selectedCaldavIds = new Set(caldavSources.map((source) => source.id));
    fileColors = new Map(Object.entries(status.file_colors));
    renderSourceFilter();
    calendar.setOption("allDaySlot", caldavSources.length > 0);
    statusLine.textContent = status.sources.length === 0 ? "No configured sources" : "Ready";
    if (debugEnabled) {
      refreshDebugPanel = mountDebugPanel(appElement, status.files, {
        onStatus: (message: string) => {
          statusLine.textContent = message;
        }
      });
    }
    calendar.refetchEvents();
  })
  .catch((error: unknown) => {
    console.error(error);
    statusLine.textContent = "Backend unavailable";
  });

function renderSourceFilter(): void {
  sourceFilter.replaceChildren();

  if (orgSources.length === 0 && caldavSources.length === 0) {
    const empty = document.createElement("span");
    empty.className = "empty-sources";
    empty.textContent = "No configured sources";
    sourceFilter.append(empty);
    return;
  }

  if (orgSources.length > 0) {
    sourceFilter.append(
      renderFilterGroup("Org files", orgSources, (source) => {
        if (selectedFileIds.has(source.id)) {
          selectedFileIds.delete(source.id);
        } else {
          selectedFileIds.add(source.id);
        }
        calendar.refetchEvents();
      })
    );
  }

  if (caldavSources.length > 0) {
    sourceFilter.append(
      renderFilterGroup("Calendars", caldavSources, (source) => {
        if (selectedCaldavIds.has(source.id)) {
          selectedCaldavIds.delete(source.id);
        } else {
          selectedCaldavIds.add(source.id);
        }
        calendar.refetchEvents();
      })
    );
  }
}

function renderFilterGroup(
  groupLabel: string,
  sources: CalendarSource[],
  onToggle: (source: CalendarSource) => void
): HTMLElement {
  const group = document.createElement("div");
  group.className = "filter-group";

  const heading = document.createElement("span");
  heading.className = "filter-group-label";
  heading.textContent = groupLabel;
  group.append(heading);

  for (const source of sources) {
    const label = document.createElement("label");
    label.className = "file-option";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = source.id;
    checkbox.checked =
      source.kind === "org" ? selectedFileIds.has(source.id) : selectedCaldavIds.has(source.id);
    checkbox.addEventListener("change", () => {
      onToggle(source);
    });

    const text = document.createElement("span");
    text.textContent = source.name;

    const swatch = document.createElement("span");
    swatch.className = "file-swatch";
    swatch.style.backgroundColor = colorForSource(source);
    swatch.setAttribute("aria-hidden", "true");

    label.append(checkbox, swatch, text);
    group.append(label);
  }

  return group;
}

function colorForFile(fileId: string): string {
  return fileColors.get(fileId) ?? fallbackColor(fileId);
}

function colorForSource(source: CalendarSource): string {
  return source.color ?? fallbackColor(source.id);
}

function colorForCaldavId(calendarId: string): string {
  const source = caldavSources.find((entry) => entry.id === calendarId);
  return source !== undefined ? colorForSource(source) : fallbackColor(calendarId);
}

function caldavNameForId(calendarId: string): string | null {
  return caldavSources.find((entry) => entry.id === calendarId)?.name ?? null;
}

function fallbackColor(fileId: string): string {
  const palette = ["#2563eb", "#16a34a", "#dc2626", "#9333ea", "#ca8a04", "#0891b2"];
  let hash = 0;
  for (const char of fileId) {
    hash = (hash * 31 + char.charCodeAt(0)) % palette.length;
  }
  return palette[hash];
}

function textColorForBackground(hexColor: string): string {
  const red = Number.parseInt(hexColor.slice(1, 3), 16);
  const green = Number.parseInt(hexColor.slice(3, 5), 16);
  const blue = Number.parseInt(hexColor.slice(5, 7), 16);
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return luminance > 0.62 ? "#111827" : "#ffffff";
}
