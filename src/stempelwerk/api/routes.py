import asyncio
import logging
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from stempelwerk.caldav_reader import CalDAVReader
from stempelwerk.config import AppConfig, load_config
from stempelwerk.domain import (
    BackupInfo,
    BackupsListResponse,
    CalDAVCalendarError,
    CalDAVEvent,
    CalDAVEventsResponse,
    CalendarSource,
    ClockAppendRequest,
    ClockEntriesResponse,
    ClockEntry,
    ClockSplitRequest,
    ClockSplitResponse,
    ClockUpdateRequest,
    Heading,
    HeadingRenameRequest,
    StatusResponse,
)
from stempelwerk.org_reader import OrgReader, UnknownOrgFileError
from stempelwerk.org_writer import (
    ClockNotFoundError,
    HeadingNotFoundError,
    InvalidHeadingTitleError,
    InvalidSplitTimeError,
    NoFreeSlotError,
    OrgWriter,
    RevisionConflictError,
    backup_created_at,
    list_backups,
)

logger = logging.getLogger(__name__)
router = APIRouter()
FileIdQuery = Annotated[list[str] | None, Query()]
CalendarIdQuery = Annotated[list[str] | None, Query()]


@router.get("/status", response_model=StatusResponse)
def get_status() -> StatusResponse:
    config = load_config()
    sources = [
        CalendarSource(
            id=file.id,
            name=file.id,
            kind="org",
            color=file.color,
            editable=config.write_mode not in ("read-only", "emacs"),
        )
        for file in config.files
    ]
    sources.extend(
        CalendarSource(
            id=calendar.id,
            name=calendar.name,
            kind="caldav",
            color=calendar.color,
            editable=False,
        )
        for calendar in config.caldav_calendars
    )
    return StatusResponse(
        status="ok",
        emacs_available=False,
        write_mode=config.write_mode,
        timezone=config.timezone,
        files=[file.id for file in config.files],
        file_colors={file.id: file.color for file in config.files if file.color is not None},
        sources=sources,
    )


@router.get("/headings", response_model=list[Heading])
def list_headings(
    query: str = "",
    file_id: FileIdQuery = None,
) -> list[Heading]:
    config = load_config()
    file_ids = file_id or []
    reader = OrgReader(config.files, config.timezone)
    try:
        headings = reader.list_headings()
    except FileNotFoundError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    if file_ids:
        configured_ids = {file.id for file in config.files}
        unknown = sorted(set(file_ids) - configured_ids)
        if unknown:
            raise HTTPException(
                status_code=422, detail={"code": "unknown_file_id", "files": unknown}
            )
        headings = [heading for heading in headings if heading.file_id in file_ids]

    normalized_query = query.casefold().strip()
    if normalized_query:
        headings = [
            heading
            for heading in headings
            if normalized_query in " / ".join(heading.outline).casefold()
            or any(normalized_query in tag.casefold() for tag in heading.tags)
        ]

    return headings


@router.get("/clocks", response_model=ClockEntriesResponse)
def list_clocks(
    start: datetime,
    end: datetime,
    file_id: FileIdQuery = None,
) -> ClockEntriesResponse:
    if end <= start:
        raise HTTPException(status_code=422, detail={"code": "invalid_time_range"})

    config = load_config()
    reader = OrgReader(config.files, config.timezone)
    try:
        clocks, revisions = reader.list_clocks(start=start, end=end, file_ids=file_id)
    except UnknownOrgFileError as error:
        raise HTTPException(
            status_code=422,
            detail={"code": "unknown_file_id", "files": error.file_ids},
        ) from error
    except FileNotFoundError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    return ClockEntriesResponse(clocks=clocks, revisions=revisions)


def _ensure_writable(config: AppConfig, action: str) -> None:
    """Raise HTTPException if the configuration does not allow writes.

    `action` describes the rejected request for the log, for example
    "update of clock clock:work:abc".
    """
    if config.write_mode == "read-only":
        logger.warning(
            'Rejected %s: write_mode is "read-only" in the loaded config, '
            'set write_mode to "auto" or "disk" to allow writes',
            action,
        )
        raise HTTPException(status_code=422, detail={"code": "read_only"})
    if config.write_mode == "emacs":
        logger.warning(
            'Rejected %s: write_mode is "emacs", but Emacs-mediated writes are not yet supported',
            action,
        )
        raise HTTPException(status_code=422, detail={"code": "emacs_not_supported"})


@router.get("/caldav/events", response_model=CalDAVEventsResponse)
async def list_caldav_events(
    start: datetime,
    end: datetime,
    calendar_id: CalendarIdQuery = None,
    refresh: bool = False,
) -> CalDAVEventsResponse:
    for value in (start, end):
        if value.tzinfo is None or value.tzinfo.utcoffset(value) is None:
            raise HTTPException(status_code=422, detail={"code": "timezone_required"})
    if end <= start:
        raise HTTPException(status_code=422, detail={"code": "invalid_time_range"})

    config = load_config()
    requested_ids = list(dict.fromkeys(calendar_id or []))
    configured_ids = {calendar.id for calendar in config.caldav_calendars}
    unknown = sorted(set(requested_ids) - configured_ids)
    if unknown:
        raise HTTPException(
            status_code=422, detail={"code": "unknown_calendar_id", "calendars": unknown}
        )

    selected_ids = requested_ids or [calendar.id for calendar in config.caldav_calendars]
    reader = CalDAVReader(
        config.caldav_calendars,
        timeout_seconds=config.caldav_timeout_seconds,
        cache_seconds=config.caldav_cache_seconds,
    )
    results = await asyncio.gather(
        *(
            asyncio.to_thread(reader.read_events, calendar_id, start, end, refresh=refresh)
            for calendar_id in selected_ids
        ),
        return_exceptions=True,
    )

    events: list[CalDAVEvent] = []
    errors: list[CalDAVCalendarError] = []
    for selected_id, result in zip(selected_ids, results, strict=True):
        if isinstance(result, BaseException):
            if not isinstance(result, Exception):
                raise result
            logger.warning("CalDAV calendar %s failed with %s", selected_id, type(result).__name__)
            errors.append(CalDAVCalendarError(calendar_id=selected_id))
            continue
        events.extend(result)
    # ISO strings keep the sort deterministic without comparing date and
    # datetime objects directly, which raises TypeError.
    events.sort(
        key=lambda event: (
            event.start.isoformat(),
            event.end.isoformat(),
            event.calendar_id,
            event.id,
        )
    )
    errors.sort(key=lambda error: error.calendar_id)
    return CalDAVEventsResponse(events=events, errors=errors)


@router.patch("/clocks/{clock_id}", response_model=ClockEntry)
def update_clock(clock_id: str, payload: ClockUpdateRequest) -> ClockEntry:
    start = payload.start.replace(second=0, microsecond=0)
    end = payload.end.replace(second=0, microsecond=0)
    if end <= start:
        logger.warning(
            "Rejected update of clock %s: end (%s) is not after start (%s)",
            clock_id,
            payload.end,
            payload.start,
        )
        raise HTTPException(status_code=422, detail={"code": "invalid_time_range"})

    config = load_config()
    _ensure_writable(config, f"update of clock {clock_id}")

    reader = OrgReader(config.files, config.timezone)
    writer = OrgWriter()
    moving = payload.heading_id is not None
    try:
        if moving:
            assert payload.heading_id is not None
            updated = writer.move_clock(
                reader,
                clock_id,
                payload.heading_id,
                start=start,
                end=end,
                expected_revision=payload.expected_revision,
            )
        else:
            updated = writer.update_clock(
                reader,
                clock_id,
                start=start,
                end=end,
                expected_revision=payload.expected_revision,
            )
    except ClockNotFoundError as error:
        logger.warning(
            "Rejected update of clock %s: no clock with that id exists in the current file",
            clock_id,
        )
        raise HTTPException(status_code=404, detail={"code": "unknown_clock_id"}) from error
    except HeadingNotFoundError as error:
        logger.warning(
            "Rejected update of clock %s: target heading %s is unknown or not in the clock's file",
            clock_id,
            error.heading_id,
        )
        raise HTTPException(status_code=404, detail={"code": "unknown_heading_id"}) from error
    except RevisionConflictError as error:
        logger.warning(
            "Rejected update of clock %s: expected revision %s but file is now at %s "
            "(the underlying Org file changed since it was loaded)",
            clock_id,
            error.expected_revision,
            error.actual_revision,
        )
        raise HTTPException(status_code=409, detail={"code": "revision_conflict"}) from error
    except FileNotFoundError as error:
        logger.warning("Rejected update of clock %s: %s", clock_id, error)
        raise HTTPException(status_code=422, detail=str(error)) from error

    if moving:
        assert payload.heading_id is not None
        logger.info(
            "Moved clock %s to heading %s, new id %s", clock_id, payload.heading_id, updated.id
        )
    else:
        logger.info("Updated clock %s, new id %s", clock_id, updated.id)
    return updated


_APPEND_DURATION_MINUTES = 30


@router.post("/clocks/{clock_id}/append", response_model=ClockEntry)
def append_clock(clock_id: str, payload: ClockAppendRequest) -> ClockEntry:
    config = load_config()
    _ensure_writable(config, f"append after clock {clock_id}")

    reader = OrgReader(config.files, config.timezone)
    writer = OrgWriter()
    try:
        appended = writer.append_clock(
            reader,
            clock_id,
            expected_revision=payload.expected_revision,
            duration_minutes=_APPEND_DURATION_MINUTES,
        )
    except ClockNotFoundError as error:
        logger.warning(
            "Rejected append after clock %s: no clock with that id exists in the current file",
            clock_id,
        )
        raise HTTPException(status_code=404, detail={"code": "unknown_clock_id"}) from error
    except RevisionConflictError as error:
        logger.warning(
            "Rejected append after clock %s: expected revision %s but file is now at %s "
            "(the underlying Org file changed since it was loaded)",
            clock_id,
            error.expected_revision,
            error.actual_revision,
        )
        raise HTTPException(status_code=409, detail={"code": "revision_conflict"}) from error
    except NoFreeSlotError as error:
        logger.warning(
            "Rejected append after clock %s: no free %d-minute slot between %s and %s",
            clock_id,
            _APPEND_DURATION_MINUTES,
            error.after.isoformat(),
            error.until.isoformat(),
        )
        raise HTTPException(status_code=422, detail={"code": "no_free_slot"}) from error
    except FileNotFoundError as error:
        logger.warning("Rejected append after clock %s: %s", clock_id, error)
        raise HTTPException(status_code=422, detail=str(error)) from error

    logger.info("Appended clock %s after %s", appended.id, clock_id)
    return appended


@router.post("/clocks/{clock_id}/split", response_model=ClockSplitResponse)
def split_clock(clock_id: str, payload: ClockSplitRequest) -> ClockSplitResponse:
    split_at = payload.split_at.replace(second=0, microsecond=0)
    config = load_config()
    _ensure_writable(config, f"split of clock {clock_id}")

    reader = OrgReader(config.files, config.timezone)
    writer = OrgWriter()
    try:
        first, second = writer.split_clock(
            reader,
            clock_id,
            split_at=split_at,
            expected_revision=payload.expected_revision,
        )
    except ClockNotFoundError as error:
        logger.warning(
            "Rejected split of clock %s: no clock with that id exists in the current file",
            clock_id,
        )
        raise HTTPException(status_code=404, detail={"code": "unknown_clock_id"}) from error
    except InvalidSplitTimeError as error:
        logger.warning(
            "Rejected split of clock %s: split time %s is %s",
            clock_id,
            payload.split_at,
            error.reason,
        )
        raise HTTPException(status_code=422, detail={"code": "invalid_time_range"}) from error
    except RevisionConflictError as error:
        logger.warning(
            "Rejected split of clock %s: expected revision %s but file is now at %s "
            "(the underlying Org file changed since it was loaded)",
            clock_id,
            error.expected_revision,
            error.actual_revision,
        )
        raise HTTPException(status_code=409, detail={"code": "revision_conflict"}) from error
    except FileNotFoundError as error:
        logger.warning("Rejected split of clock %s: %s", clock_id, error)
        raise HTTPException(status_code=422, detail=str(error)) from error

    logger.info("Split clock %s into %s and %s", clock_id, first.id, second.id)
    return ClockSplitResponse(clocks=[first, second])


@router.patch("/files/{file_id}/headings/{heading_id}", status_code=204)
def rename_heading(file_id: str, heading_id: str, payload: HeadingRenameRequest) -> None:
    config = load_config()
    _ensure_writable(config, f"rename of heading {heading_id} in {file_id}")

    reader = OrgReader(config.files, config.timezone)
    writer = OrgWriter()
    try:
        written = writer.rename_heading(
            reader,
            file_id,
            heading_id,
            title=payload.title,
            expected_revision=payload.expected_revision,
        )
    except UnknownOrgFileError as error:
        logger.warning(
            "Rejected rename of heading %s in %s: unknown Org file id(s) %s",
            heading_id,
            file_id,
            ", ".join(error.file_ids),
        )
        raise HTTPException(
            status_code=404,
            detail={"code": "unknown_file_id", "files": error.file_ids},
        ) from error
    except HeadingNotFoundError as error:
        logger.warning(
            "Rejected rename of heading %s in %s: no heading with that id exists in the current file",
            heading_id,
            file_id,
        )
        raise HTTPException(status_code=404, detail={"code": "unknown_heading_id"}) from error
    except RevisionConflictError as error:
        logger.warning(
            "Rejected rename of heading %s in %s: expected revision %s but file is now at %s "
            "(the underlying Org file changed since it was loaded)",
            heading_id,
            file_id,
            error.expected_revision,
            error.actual_revision,
        )
        raise HTTPException(status_code=409, detail={"code": "revision_conflict"}) from error
    except InvalidHeadingTitleError as error:
        logger.warning(
            "Rejected rename of heading %s in %s: invalid title %r (%s)",
            heading_id,
            file_id,
            error.title,
            error.reason,
        )
        raise HTTPException(
            status_code=422, detail={"code": "invalid_title", "reason": error.reason}
        ) from error
    except FileNotFoundError as error:
        logger.warning("Rejected rename of heading %s in %s: %s", heading_id, file_id, error)
        raise HTTPException(status_code=422, detail=str(error)) from error

    if written:
        logger.info("Renamed heading %s in %s", heading_id, file_id)
    else:
        logger.info("Heading %s in %s already has this title", heading_id, file_id)


def _configured_file(config, file_id: str):
    return next((file for file in config.files if file.id == file_id), None)


@router.post("/files/{file_id}/backups", status_code=201, response_model=BackupInfo)
def create_file_backup(file_id: str) -> BackupInfo:
    config = load_config()
    reader = OrgReader(config.files, config.timezone)
    writer = OrgWriter()
    try:
        backup_path = writer.create_backup(reader, file_id)
    except UnknownOrgFileError as error:
        logger.warning(
            "Rejected backup creation: unknown Org file id(s) %s", ", ".join(error.file_ids)
        )
        raise HTTPException(
            status_code=404,
            detail={"code": "unknown_file_id", "files": error.file_ids},
        ) from error
    except FileNotFoundError as error:
        logger.warning("Rejected backup creation: %s", error)
        raise HTTPException(status_code=422, detail=str(error)) from error

    logger.info("Created backup %s", backup_path)
    created_at = backup_created_at(backup_path.name)
    assert created_at is not None
    return BackupInfo(file_id=file_id, filename=backup_path.name, created_at=created_at)


@router.get("/files/{file_id}/backups", response_model=BackupsListResponse)
def list_file_backups(file_id: str) -> BackupsListResponse:
    config = load_config()
    file_config = _configured_file(config, file_id)
    if file_config is None:
        logger.warning("Rejected backup listing: unknown Org file id %s", file_id)
        raise HTTPException(
            status_code=404,
            detail={"code": "unknown_file_id", "files": [file_id]},
        )

    backups = []
    for entry in list_backups(file_config.path):
        created_at = backup_created_at(entry.name)
        assert created_at is not None
        backups.append(BackupInfo(file_id=file_id, filename=entry.name, created_at=created_at))
    return BackupsListResponse(backups=backups)
