from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from stempelwerk.config import OrgFileConfig
from stempelwerk.org_reader import OrgReader, UnknownOrgFileError
from stempelwerk.org_writer import (
    ClockNotFoundError,
    HeadingNotFoundError,
    InvalidHeadingTitleError,
    InvalidSplitTimeError,
    NoFreeSlotError,
    OrgWriter,
    RevisionConflictError,
    TextEdit,
    backup_created_at,
    find_free_slot,
    format_clock_duration,
    format_clock_timestamp,
    list_backups,
)
from stempelwerk.revisions import revision_for_file


def test_replace_clock_line_preserves_surrounding_text() -> None:
    source = "before\nCLOCK: old\n after\n"
    edit = TextEdit(start=7, end=17, replacement="CLOCK: new")

    assert OrgWriter().replace_clock_line(source, edit) == "before\nCLOCK: new\n after\n"


def test_format_clock_timestamp_includes_weekday() -> None:
    moment = datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna"))

    assert format_clock_timestamp(moment) == "[2026-07-31 Fri 09:30]"


def test_format_clock_duration_formats_as_hmm() -> None:
    start = datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna"))
    end = datetime(2026, 7, 31, 10, 45, tzinfo=ZoneInfo("Europe/Vienna"))

    assert format_clock_duration(start, end) == "1:15"


def test_format_clock_duration_pads_single_digit_minutes() -> None:
    start = datetime(2026, 7, 31, 9, 0, tzinfo=ZoneInfo("Europe/Vienna"))
    end = datetime(2026, 7, 31, 9, 5, tzinfo=ZoneInfo("Europe/Vienna"))

    assert format_clock_duration(start, end) == "0:05"


def _reader(tmp_path: Path, org_text: str) -> tuple[OrgReader, Path]:
    org_file = tmp_path / "work.org"
    org_file.write_text(org_text, encoding="utf-8")
    return OrgReader([OrgFileConfig(id="work", path=org_file)], timezone="Europe/Vienna"), org_file


def test_update_clock_preserves_indentation_and_replaces_only_target_line(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Acme\n"
        "** Development\n"
        ":LOGBOOK:\n"
        "  CLOCK: [2026-07-31 Fri 09:15]--[2026-07-31 Fri 11:30] =>  2:15\n"
        ":END:\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n",
    )
    window: dict[str, Any] = {
        "start": datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        "end": datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    }
    clocks, _ = reader.list_clocks(**window)
    development = next(c for c in clocks if c.heading_title == "Development")
    old_revision = development.revision

    updated = OrgWriter().update_clock(
        reader,
        development.id,
        start=datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 10, 45, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=development.revision,
    )

    assert updated.start == datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna"))
    assert updated.end == datetime(2026, 7, 31, 10, 45, tzinfo=ZoneInfo("Europe/Vienna"))
    assert updated.duration_minutes == 75
    assert updated.id != development.id
    assert updated.revision != old_revision

    assert org_file.read_text(encoding="utf-8") == (
        "* Acme\n"
        "** Development\n"
        ":LOGBOOK:\n"
        "  CLOCK: [2026-07-31 Fri 09:30]--[2026-07-31 Fri 10:45] =>  1:15\n"
        ":END:\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n"
    )


def test_update_clock_does_not_create_backup(tmp_path: Path) -> None:
    reader, _org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clocks, _ = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )
    clock = clocks[0]

    OrgWriter().update_clock(
        reader,
        clock.id,
        start=datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 10, 45, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert list(tmp_path.glob("work.org.bak.*")) == []


def test_create_backup_copies_current_contents_under_timestamped_name(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    original_text = org_file.read_text(encoding="utf-8")

    backup_path = OrgWriter().create_backup(reader, "work")

    assert backup_path.parent == tmp_path
    assert backup_path.name.startswith("work.org.bak.")
    assert backup_created_at(backup_path.name) is not None
    assert backup_path.read_text(encoding="utf-8") == original_text


def test_create_backup_unknown_file_id_raises(tmp_path: Path) -> None:
    reader, _org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )

    with pytest.raises(UnknownOrgFileError):
        OrgWriter().create_backup(reader, "other")


def test_create_backup_missing_file_raises_file_not_found(tmp_path: Path) -> None:
    reader = OrgReader(
        [OrgFileConfig(id="work", path=tmp_path / "missing.org")],
        timezone="Europe/Vienna",
    )

    with pytest.raises(FileNotFoundError):
        OrgWriter().create_backup(reader, "work")


def test_list_backups_returns_matching_files_oldest_first(tmp_path: Path) -> None:
    org_file = tmp_path / "work.org"
    org_file.write_text("* Work\n", encoding="utf-8")
    old = tmp_path / "work.org.bak.20260101T120000000000"
    new = tmp_path / "work.org.bak.20260201T090000000000"
    stray = tmp_path / "work.org.bak.not-a-timestamp"
    unrelated = tmp_path / "other.org.bak.20260101T120000000000"
    for path, content in ((old, "old"), (new, "new"), (stray, "stray"), (unrelated, "other")):
        path.write_text(content, encoding="utf-8")

    assert list_backups(org_file) == [old, new]


def test_backup_created_at_rejects_invalid_names() -> None:
    assert backup_created_at("work.org.bak.not-a-timestamp") is None
    assert backup_created_at("work.org") is None
    assert backup_created_at("work.org.bak.20260101T120000000000") == datetime(
        2026, 1, 1, 12, 0, 0, tzinfo=UTC
    )


def test_rename_heading_changes_only_the_title_text(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Acme\n"
        "** TODO Implementation :backend:\n"
        "  CLOCK: [2026-07-31 Fri 09:15]--[2026-07-31 Fri 11:30] =>  2:15\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n",
    )
    heading_id = _heading_id_by_outline(reader, ["Acme", "Implementation"])

    written = OrgWriter().rename_heading(
        reader,
        "work",
        heading_id,
        title="Coding",
        expected_revision=revision_for_file(org_file),
    )

    assert written is True
    assert org_file.read_text(encoding="utf-8") == (
        "* Acme\n"
        "** TODO Coding :backend:\n"
        "  CLOCK: [2026-07-31 Fri 09:15]--[2026-07-31 Fri 11:30] =>  2:15\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n"
    )


def test_rename_heading_keeps_whitespace_between_title_and_tags(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Client Work      :billable:x:\n",
    )
    heading_id = _heading_id_by_outline(reader, ["Client Work"])

    OrgWriter().rename_heading(
        reader,
        "work",
        heading_id,
        title="Customer Work",
        expected_revision=revision_for_file(org_file),
    )

    assert org_file.read_text(encoding="utf-8") == "* Customer Work      :billable:x:\n"


def test_rename_heading_treats_priority_cookie_as_title(tmp_path: Path) -> None:
    reader, org_file = _reader(tmp_path, "*** [#A] Fix bug\n")
    heading_id = _heading_id_by_outline(reader, ["[#A] Fix bug"])

    OrgWriter().rename_heading(
        reader,
        "work",
        heading_id,
        title="[#B] Fix bug",
        expected_revision=revision_for_file(org_file),
    )

    assert org_file.read_text(encoding="utf-8") == "*** [#B] Fix bug\n"


def test_rename_heading_changes_only_the_target_among_equal_titles(
    tmp_path: Path,
) -> None:
    reader, org_file = _reader(tmp_path, "* Notes\n* Notes\n")
    headings = reader.list_headings()
    first_id = headings[0].id
    second_id = headings[1].id

    OrgWriter().rename_heading(
        reader,
        "work",
        first_id,
        title="Journal",
        expected_revision=revision_for_file(org_file),
    )

    assert org_file.read_text(encoding="utf-8") == "* Journal\n* Notes\n"
    assert reader.find_heading("work", second_id) is not None
    assert reader.find_heading("work", first_id) is None


def test_rename_heading_updates_titles_seen_by_clocks_and_children(
    tmp_path: Path,
) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Acme\n"
        "** Development\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "*** Coding\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n",
    )
    heading_id = _heading_id_by_outline(reader, ["Acme", "Development"])
    window: dict[str, Any] = {
        "start": datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        "end": datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    }

    OrgWriter().rename_heading(
        reader,
        "work",
        heading_id,
        title="Engineering",
        expected_revision=revision_for_file(org_file),
    )

    clocks, _ = reader.list_clocks(**window)
    by_title = {clock.heading_title for clock in clocks}
    assert by_title == {"Engineering", "Coding"}
    outlines = {tuple(clock.outline) for clock in clocks}
    assert ("Acme", "Engineering", "Coding") in outlines


def test_rename_heading_strips_surrounding_whitespace(tmp_path: Path) -> None:
    reader, org_file = _reader(tmp_path, "* Work\n")
    heading_id = _heading_id_by_outline(reader, ["Work"])

    OrgWriter().rename_heading(
        reader,
        "work",
        heading_id,
        title="  Paid Work  ",
        expected_revision=revision_for_file(org_file),
    )

    assert org_file.read_text(encoding="utf-8") == "* Paid Work\n"


def test_rename_heading_same_title_is_a_no_op(tmp_path: Path) -> None:
    reader, org_file = _reader(tmp_path, "* Work\n")
    heading_id = _heading_id_by_outline(reader, ["Work"])
    before = org_file.read_bytes()

    written = OrgWriter().rename_heading(
        reader,
        "work",
        heading_id,
        title="Work",
        expected_revision=revision_for_file(org_file),
    )

    assert written is False
    assert org_file.read_bytes() == before


def test_rename_heading_rejects_stale_revision(tmp_path: Path) -> None:
    reader, org_file = _reader(tmp_path, "* Work\n")
    heading_id = _heading_id_by_outline(reader, ["Work"])
    before = org_file.read_bytes()

    with pytest.raises(RevisionConflictError):
        OrgWriter().rename_heading(
            reader,
            "work",
            heading_id,
            title="New",
            expected_revision="sha256:stale",
        )

    assert org_file.read_bytes() == before


def test_rename_heading_unknown_heading_id_raises(tmp_path: Path) -> None:
    reader, org_file = _reader(tmp_path, "* Work\n")

    with pytest.raises(HeadingNotFoundError):
        OrgWriter().rename_heading(
            reader,
            "work",
            "heading:doesnotexist",
            title="New",
            expected_revision=revision_for_file(org_file),
        )


def test_rename_heading_unknown_file_id_raises(tmp_path: Path) -> None:
    reader, _org_file = _reader(tmp_path, "* Work\n")

    with pytest.raises(UnknownOrgFileError):
        OrgWriter().rename_heading(
            reader,
            "other",
            "heading:whatever",
            title="New",
            expected_revision="sha256:stale",
        )


@pytest.mark.parametrize(
    ("title", "org_text"),
    [
        ("", "* Work\n"),
        ("   ", "* Work\n"),
        ("a\nb", "* Work\n"),
        ("WIP changes", "* Work\n"),
        ("Done :tag:", "* Work\n"),
    ],
)
def test_rename_heading_rejects_invalid_titles_and_keeps_file(
    tmp_path: Path, title: str, org_text: str
) -> None:
    reader, org_file = _reader(tmp_path, org_text)
    heading_id = _heading_id_by_outline(reader, [org_text.removeprefix("*").strip()])
    before = org_file.read_bytes()

    with pytest.raises(InvalidHeadingTitleError):
        OrgWriter().rename_heading(
            reader,
            "work",
            heading_id,
            title=title,
            expected_revision=revision_for_file(org_file),
        )

    assert org_file.read_bytes() == before


def test_rename_heading_creates_no_backup(tmp_path: Path) -> None:
    reader, org_file = _reader(tmp_path, "* Work\n")
    heading_id = _heading_id_by_outline(reader, ["Work"])

    OrgWriter().rename_heading(
        reader,
        "work",
        heading_id,
        title="New",
        expected_revision=revision_for_file(org_file),
    )

    assert list(tmp_path.glob("work.org.bak.*")) == []


def _heading_id_by_outline(reader: OrgReader, outline: list[str]) -> str:
    return next(heading.id for heading in reader.list_headings() if heading.outline == outline)


def _heading_id_by_title(reader: OrgReader, title: str) -> str:
    return next(h.id for h in reader.list_headings() if h.title == title)


def test_split_clock_replaces_one_line_with_two_lines(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:45] =>  1:45\n"
        ":END:\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    first, second = OrgWriter().split_clock(
        reader,
        clock.id,
        split_at=datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert first.start == datetime(2026, 7, 31, 9, 0, tzinfo=ZoneInfo("Europe/Vienna"))
    assert first.end == datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna"))
    assert first.duration_minutes == 30
    assert second.start == datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna"))
    assert second.end == datetime(2026, 7, 31, 10, 45, tzinfo=ZoneInfo("Europe/Vienna"))
    assert second.duration_minutes == 75
    assert first.heading_id == second.heading_id == clock.heading_id
    assert first.id != second.id != clock.id

    assert org_file.read_text(encoding="utf-8") == (
        "* Work\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 09:30] =>  0:30\n"
        "CLOCK: [2026-07-31 Fri 09:30]--[2026-07-31 Fri 10:45] =>  1:15\n"
        ":END:\n"
    )


def test_split_clock_preserves_indentation_and_unrelated_content(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Acme\n"
        "** Development\n"
        "  CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0]
    development = next(c for c in clock if c.heading_title == "Development")

    OrgWriter().split_clock(
        reader,
        development.id,
        split_at=datetime(2026, 7, 31, 9, 20, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=development.revision,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Acme\n"
        "** Development\n"
        "  CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 09:20] =>  0:20\n"
        "  CLOCK: [2026-07-31 Fri 09:20]--[2026-07-31 Fri 10:00] =>  0:40\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n"
    )


def test_split_clock_uses_crlf_line_breaks(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\r\n"
        ":LOGBOOK:\r\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\r\n"
        ":END:\r\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    OrgWriter().split_clock(
        reader,
        clock.id,
        split_at=datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert org_file.read_bytes() == (
        b"* Work\r\n"
        b":LOGBOOK:\r\n"
        b"CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 09:30] =>  0:30\r\n"
        b"CLOCK: [2026-07-31 Fri 09:30]--[2026-07-31 Fri 10:00] =>  0:30\r\n"
        b":END:\r\n"
    )


@pytest.mark.parametrize(
    "split_time",
    [
        datetime(2026, 7, 31, 9, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        datetime(2026, 7, 31, 10, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        datetime(2026, 7, 31, 8, 59, tzinfo=ZoneInfo("Europe/Vienna")),
        datetime(2026, 7, 31, 10, 1, tzinfo=ZoneInfo("Europe/Vienna")),
        # Seconds truncate onto the start boundary.
        datetime(2026, 7, 31, 9, 0, 30, tzinfo=ZoneInfo("Europe/Vienna")),
    ],
)
def test_split_clock_rejects_split_outside_the_entry(tmp_path: Path, split_time: datetime) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    before = org_file.read_bytes()

    with pytest.raises(InvalidSplitTimeError):
        OrgWriter().split_clock(
            reader, clock.id, split_at=split_time, expected_revision=clock.revision
        )

    assert org_file.read_bytes() == before


def test_split_clock_rejects_stale_revision(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    before = org_file.read_bytes()

    with pytest.raises(RevisionConflictError):
        OrgWriter().split_clock(
            reader,
            clock.id,
            split_at=datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna")),
            expected_revision="sha256:stale",
        )

    assert org_file.read_bytes() == before


def test_split_clock_unknown_clock_raises_and_writes_nothing(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    before = org_file.read_bytes()

    with pytest.raises(ClockNotFoundError):
        OrgWriter().split_clock(
            reader,
            "clock:work:missing",
            split_at=datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna")),
            expected_revision=revision_for_file(org_file),
        )

    assert org_file.read_bytes() == before


def test_split_clock_creates_no_backup(tmp_path: Path) -> None:
    reader, _org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    OrgWriter().split_clock(
        reader,
        clock.id,
        split_at=datetime(2026, 7, 31, 9, 30, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert list(tmp_path.glob("work.org.bak.*")) == []


def test_append_clock_inserts_thirty_minute_line_after_anchor(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:45] =>  1:45\n"
        ":END:\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    appended = OrgWriter().append_clock(
        reader,
        clock.id,
        expected_revision=clock.revision,
        duration_minutes=30,
    )

    assert appended.start == datetime(2026, 7, 31, 10, 45, tzinfo=ZoneInfo("Europe/Vienna"))
    assert appended.end == datetime(2026, 7, 31, 11, 15, tzinfo=ZoneInfo("Europe/Vienna"))
    assert appended.duration_minutes == 30
    assert appended.heading_id == clock.heading_id
    assert appended.id != clock.id

    assert org_file.read_text(encoding="utf-8") == (
        "* Work\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:45] =>  1:45\n"
        "CLOCK: [2026-07-31 Fri 10:45]--[2026-07-31 Fri 11:15] =>  0:30\n"
        ":END:\n"
    )


def test_append_clock_keeps_anchor_id_resolvable(tmp_path: Path) -> None:
    reader, _org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    OrgWriter().append_clock(
        reader,
        clock.id,
        expected_revision=clock.revision,
        duration_minutes=30,
    )

    assert reader.find_clock(clock.id) is not None


def test_append_clock_preserves_indentation_on_bare_line(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Acme\n"
        "** Development\n"
        "  CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n",
    )
    clocks = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0]
    development = next(c for c in clocks if c.heading_title == "Development")
    support = next(c for c in clocks if c.heading_title == "Support")

    OrgWriter().append_clock(
        reader,
        development.id,
        expected_revision=development.revision,
        duration_minutes=30,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Acme\n"
        "** Development\n"
        "  CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "  CLOCK: [2026-07-31 Fri 10:00]--[2026-07-31 Fri 10:30] =>  0:30\n"
        "** Support\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 13:45] =>  0:45\n"
    )
    # The Support entry keeps its times; its id changes because the line
    # number shifted, which is why the frontend refetches after an append.
    clocks_after = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0]
    support_after = next(c for c in clocks_after if c.heading_title == "Support")
    assert support_after.start == support.start
    assert support_after.end == support.end
    assert support_after.id != support.id


def test_append_clock_uses_crlf_line_breaks(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\r\n"
        ":LOGBOOK:\r\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\r\n"
        ":END:\r\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    OrgWriter().append_clock(
        reader,
        clock.id,
        expected_revision=clock.revision,
        duration_minutes=30,
    )

    assert org_file.read_bytes() == (
        b"* Work\r\n"
        b":LOGBOOK:\r\n"
        b"CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\r\n"
        b"CLOCK: [2026-07-31 Fri 10:00]--[2026-07-31 Fri 10:30] =>  0:30\r\n"
        b":END:\r\n"
    )


def test_append_clock_adds_missing_final_line_break(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    OrgWriter().append_clock(
        reader,
        clock.id,
        expected_revision=clock.revision,
        duration_minutes=30,
    )

    content = org_file.read_text(encoding="utf-8")
    assert content == (
        "* Work\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "CLOCK: [2026-07-31 Fri 10:00]--[2026-07-31 Fri 10:30] =>  0:30\n"
    )
    assert all(line.endswith("\n") for line in content.splitlines(keepends=True))


def test_append_clock_keeps_drawer_intact(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 14:00] =>  1:00\n"
        ":END:\n",
    )
    clocks = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0]
    first = next(c for c in clocks if c.start.hour == 9)

    OrgWriter().append_clock(
        reader,
        first.id,
        expected_revision=first.revision,
        duration_minutes=30,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Work\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "CLOCK: [2026-07-31 Fri 10:00]--[2026-07-31 Fri 10:30] =>  0:30\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 14:00] =>  1:00\n"
        ":END:\n"
    )


def test_append_clock_rejects_stale_revision(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    before = org_file.read_bytes()

    with pytest.raises(RevisionConflictError):
        OrgWriter().append_clock(
            reader,
            clock.id,
            expected_revision="sha256:stale",
            duration_minutes=30,
        )

    assert org_file.read_bytes() == before


def test_append_clock_unknown_clock_raises_and_writes_nothing(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    before = org_file.read_bytes()

    with pytest.raises(ClockNotFoundError):
        OrgWriter().append_clock(
            reader,
            "clock:work:missing",
            expected_revision=revision_for_file(org_file),
            duration_minutes=30,
        )

    assert org_file.read_bytes() == before


@pytest.mark.parametrize("duration_minutes", [0, -30])
def test_append_clock_rejects_non_positive_duration(tmp_path: Path, duration_minutes: int) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    before = org_file.read_bytes()

    with pytest.raises(ValueError):
        OrgWriter().append_clock(
            reader,
            clock.id,
            expected_revision=clock.revision,
            duration_minutes=duration_minutes,
        )

    assert org_file.read_bytes() == before


def test_append_clock_creates_no_backup(tmp_path: Path) -> None:
    reader, _org_file = _reader(
        tmp_path,
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]

    OrgWriter().append_clock(
        reader,
        clock.id,
        expected_revision=clock.revision,
        duration_minutes=30,
    )

    assert list(tmp_path.glob("work.org.bak.*")) == []


def test_move_clock_into_existing_drawer_inserts_first(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        ":END:\n"
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-30 Thu 08:00]--[2026-07-30 Thu 09:00] =>  1:00\n"
        ":END:\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 30, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 2, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    moved = OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert moved.heading_title == "Target"
    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        "CLOCK: [2026-07-30 Thu 08:00]--[2026-07-30 Thu 09:00] =>  1:00\n"
        ":END:\n"
    )


def test_move_clock_into_indented_drawer_keeps_indent(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        ":END:\n"
        "* Target\n"
        " :LOGBOOK:\n"
        " :END:\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        "* Target\n"
        " :LOGBOOK:\n"
        " CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        " :END:\n"
    )


def test_move_clock_creates_drawer_directly_after_heading(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n:END:\n* Target\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    moved = OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert moved.heading_title == "Target"
    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        ":END:\n"
    )


def test_move_clock_creates_drawer_after_planning_line(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        ":END:\n"
        "* Target\n"
        "SCHEDULED: <2026-08-01 Sat>\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        "* Target\n"
        "SCHEDULED: <2026-08-01 Sat>\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        ":END:\n"
    )


def test_move_clock_creates_drawer_after_properties(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        ":END:\n"
        "* Target\n"
        "DEADLINE: <2023-02-02 Thu>\n"
        ":PROPERTIES:\n"
        ":ARCHIVE_TIME: 2023-02-02 Thu 11:10\n"
        ":END:\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        "* Target\n"
        "DEADLINE: <2023-02-02 Thu>\n"
        ":PROPERTIES:\n"
        ":ARCHIVE_TIME: 2023-02-02 Thu 11:10\n"
        ":END:\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        ":END:\n"
    )


def test_move_clock_creates_drawer_between_heading_and_first_child(
    tmp_path: Path,
) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n:END:\n* Target\n** Child\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        ":END:\n"
        "** Child\n"
    )


def test_move_clock_removes_empty_source_drawer(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n:END:\n* Target\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert ":LOGBOOK:" not in org_file.read_text(encoding="utf-8").split("* Target")[0]


def test_move_clock_keeps_drawer_with_remaining_clock(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 14:00] =>  1:00\n"
        ":END:\n"
        "* Target\n",
    )
    clocks, _ = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )
    first = next(c for c in clocks if c.start.hour == 9)
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        first.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=first.revision,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 13:00]--[2026-07-31 Fri 14:00] =>  1:00\n"
        ":END:\n"
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        ":END:\n"
    )


def test_move_clock_removes_bare_clock_line(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n* Target\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert org_file.read_text(encoding="utf-8") == (
        "* Source\n"
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        ":END:\n"
    )


def test_move_clock_to_target_above_source(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Target\n:LOGBOOK:\nCLOCK: [2026-07-30 Thu 08:00]--[2026-07-30 Thu 09:00] =>  1:00\n:END:\n* Source\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    moved = OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert moved.heading_title == "Target"
    assert org_file.read_text(encoding="utf-8") == (
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        "CLOCK: [2026-07-30 Thu 08:00]--[2026-07-30 Thu 09:00] =>  1:00\n"
        ":END:\n"
        "* Source\n"
    )


def test_move_clock_to_last_heading_without_final_break(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n:END:\n* Target",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    content = org_file.read_text(encoding="utf-8")
    assert content == (
        "* Source\n"
        "* Target\n"
        ":LOGBOOK:\n"
        "CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n"
        ":END:\n"
    )
    assert all(line.endswith("\n") for line in content.splitlines(keepends=True))


def test_move_clock_uses_crlf_line_breaks(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\r\n:LOGBOOK:\r\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\r\n:END:\r\n* Target\r\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")

    OrgWriter().move_clock(
        reader,
        clock.id,
        target_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert org_file.read_bytes() == (
        b"* Source\r\n"
        b"* Target\r\n"
        b":LOGBOOK:\r\n"
        b"CLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\r\n"
        b":END:\r\n"
    )


def test_move_clock_to_current_heading_updates_times_only(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n:END:\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    heading_id = next(h.id for h in reader.list_headings() if h.title == "Work")
    before = org_file.read_bytes()

    moved = OrgWriter().move_clock(
        reader,
        clock.id,
        heading_id,
        start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        expected_revision=clock.revision,
    )

    assert moved.heading_title == "Work"
    assert org_file.read_bytes() != before
    assert org_file.read_text(encoding="utf-8") == (
        "* Work\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 11:00]--[2026-07-31 Fri 12:00] =>  1:00\n:END:\n"
    )


def test_move_clock_rejects_stale_revision(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n:END:\n* Target\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")
    before = org_file.read_bytes()

    with pytest.raises(RevisionConflictError):
        OrgWriter().move_clock(
            reader,
            clock.id,
            target_id,
            start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
            end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
            expected_revision="sha256:stale",
        )

    assert org_file.read_bytes() == before


def test_move_clock_unknown_clock_or_target_raises(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Source\n:LOGBOOK:\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n:END:\n* Target\n",
    )
    clock = reader.list_clocks(
        start=datetime(2026, 7, 31, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
        end=datetime(2026, 8, 1, 0, 0, tzinfo=ZoneInfo("Europe/Vienna")),
    )[0][0]
    target_id = _heading_id_by_title(reader, "Target")
    before = org_file.read_bytes()

    with pytest.raises(ClockNotFoundError):
        OrgWriter().move_clock(
            reader,
            "clock:work:missing",
            target_id,
            start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
            end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
            expected_revision=clock.revision,
        )
    with pytest.raises(HeadingNotFoundError):
        OrgWriter().move_clock(
            reader,
            clock.id,
            "heading:missing",
            start=datetime(2026, 7, 31, 11, 0, tzinfo=ZoneInfo("Europe/Vienna")),
            end=datetime(2026, 7, 31, 12, 0, tzinfo=ZoneInfo("Europe/Vienna")),
            expected_revision=clock.revision,
        )

    assert org_file.read_bytes() == before


VIENNA = ZoneInfo("Europe/Vienna")


def _at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 7, 31, hour, minute, tzinfo=VIENNA)


def test_find_free_slot_starts_at_after_when_free() -> None:
    busy = [(_at(10, 30), _at(11))]

    assert find_free_slot(_at(10), timedelta(minutes=30), busy, _at(23)) == _at(10)


def test_find_free_slot_skips_gaps_that_are_too_short() -> None:
    # The 15-minute gap between 10:30 and 10:45 is too short.
    busy = [(_at(10, 45), _at(11, 30)), (_at(10), _at(10, 30))]

    assert find_free_slot(_at(10), timedelta(minutes=30), busy, _at(23)) == _at(11, 30)


def test_find_free_slot_handles_nested_and_overlapping_ranges() -> None:
    busy = [(_at(10), _at(12)), (_at(10, 30), _at(11)), (_at(11, 45), _at(12, 15))]

    assert find_free_slot(_at(10), timedelta(minutes=30), busy, _at(23)) == _at(12, 15)


def test_find_free_slot_returns_none_when_the_slot_would_pass_the_limit() -> None:
    busy = [(_at(10), _at(22, 45))]

    assert find_free_slot(_at(10), timedelta(minutes=30), busy, _at(23)) is None
    assert find_free_slot(_at(10), timedelta(minutes=15), busy, _at(23)) == _at(22, 45)


def test_append_clock_uses_the_next_free_slot_after_later_entries(tmp_path: Path) -> None:
    reader, org_file = _reader(
        tmp_path,
        "* Work\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "* Meeting\n"
        "CLOCK: [2026-07-31 Fri 10:00]--[2026-07-31 Fri 10:30] =>  0:30\n"
        "CLOCK: [2026-07-31 Fri 10:45]--[2026-07-31 Fri 11:30] =>  0:45\n",
    )
    clocks, _ = reader.list_clocks(start=_at(0), end=_at(23))
    work = next(c for c in clocks if c.heading_title == "Work")

    appended = OrgWriter().append_clock(
        reader, work.id, expected_revision=work.revision, duration_minutes=30
    )

    assert (appended.start, appended.end) == (_at(11, 30), _at(12))
    assert appended.heading_id == work.heading_id
    assert org_file.read_text(encoding="utf-8").startswith(
        "* Work\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "CLOCK: [2026-07-31 Fri 11:30]--[2026-07-31 Fri 12:00] =>  0:30\n"
    )


def test_append_clock_counts_clocks_of_other_files_as_busy(tmp_path: Path) -> None:
    work_file = tmp_path / "work.org"
    work_file.write_text(
        "* Work\nCLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n",
        encoding="utf-8",
    )
    other_file = tmp_path / "other.org"
    other_file.write_text(
        "* Other\nCLOCK: [2026-07-31 Fri 10:00]--[2026-07-31 Fri 10:20] =>  0:20\n",
        encoding="utf-8",
    )
    reader = OrgReader(
        [OrgFileConfig(id="work", path=work_file), OrgFileConfig(id="other", path=other_file)],
        timezone="Europe/Vienna",
    )
    work = reader.list_clocks(start=_at(0), end=_at(23), file_ids=["work"])[0][0]

    appended = OrgWriter().append_clock(
        reader, work.id, expected_revision=work.revision, duration_minutes=30
    )

    assert (appended.start, appended.end) == (_at(10, 20), _at(10, 50))


def test_append_clock_rejects_a_full_day_and_leaves_the_file_unchanged(tmp_path: Path) -> None:
    text = (
        "* Work\n"
        "CLOCK: [2026-07-31 Fri 09:00]--[2026-07-31 Fri 10:00] =>  1:00\n"
        "* Late\n"
        "CLOCK: [2026-07-31 Fri 10:00]--[2026-07-31 Fri 23:45] => 13:45\n"
    )
    reader, org_file = _reader(tmp_path, text)
    clocks, _ = reader.list_clocks(start=_at(0), end=_at(23))
    work = next(c for c in clocks if c.heading_title == "Work")

    with pytest.raises(NoFreeSlotError):
        OrgWriter().append_clock(
            reader, work.id, expected_revision=work.revision, duration_minutes=30
        )

    assert org_file.read_text(encoding="utf-8") == text
