<div align="center">

<img src="assets/stempelwerk_logo.png" alt="Stempelwerk" width="260">

# Stempelwerk

*Local-first calendar UI for Emacs Org mode clock entries.*

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Python 3.14](https://img.shields.io/badge/Python-3.14-3776AB?logo=python&logoColor=white)](pyproject.toml)
[![FastAPI](https://img.shields.io/badge/FastAPI-service-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Docker](https://img.shields.io/badge/Docker-supported-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![uv](https://img.shields.io/badge/uv-supported-DE5FE9)](https://docs.astral.sh/uv/)
[![Last commit](https://img.shields.io/github/last-commit/Embedded-Focus/stempelwerk?logo=github)](https://github.com/Embedded-Focus/stempelwerk/commits/main)

**[Architecture](#architecture)** ·
**[Development](#development)** ·
**[Demo](#demo)**

</div>

Local-first web application for viewing and editing Emacs Org mode
`CLOCK:` entries through an interactive calendar.

Org files remain the authoritative data store; the Python backend
exposes a local API and the frontend renders a FullCalendar-based
day/week view.

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        Calendar["FullCalendar UI"]
        ApiClient["TypeScript API client"]
    end

    subgraph Backend["FastAPI backend"]
        Routes["API routes"]
        Reader["Org reader"]
        Writer["Org writer"]
        CalDAVReader["CalDAV reader"]
        Config["Configuration"]
    end

    subgraph Storage["Local files"]
        ConfigFile["config.toml"]
        OrgFiles["Org files with CLOCK entries"]
        Backups["Optional backups"]
    end

    subgraph Remote["Remote services"]
        CalDAV["CalDAV servers"]
    end

    Calendar <--> ApiClient
    ApiClient <--> Routes
    Routes --> Config
    Config --> ConfigFile
    Routes --> Reader
    Routes --> Writer
    Reader --> OrgFiles
    Writer --> OrgFiles
    Writer --> Backups
    Routes --> CalDAVReader
    CalDAVReader --> CalDAV
```

The browser talks only to the local API. The backend CalDAV reader fetches
read-only events from explicitly configured remote CalDAV servers; the browser
never contacts them directly.

## Development

```bash
uv sync
uv run uvicorn stempelwerk.app:create_app --factory --reload --host 127.0.0.1 --port 8765
```

Frontend development will run separately from `frontend/`:

```bash
npm install
npm run dev
```

Configure Org files in `config.toml`:

```toml
timezone = "Europe/Vienna"

[[files]]
id = "work"
path = "/home/user/org/work.org"
color = "#2563eb"

[[files]]
id = "customers"
path = "/home/user/org/customers.org"
color = "#16a34a"
```

Use another config file with:

```bash
STEMPELWERK_CONFIG=./config.local.toml make dev-api
```

The browser only receives configured file IDs. Calendar filtering uses repeated
`file_id` query parameters, for example
`/api/v1/clocks?...&file_id=work&file_id=customers`.

The example configuration in `config.example.toml` shows every setting,
including `clock_in_logbook`, `first_day`, `snap_minutes`,
`working_hours_start`, and `working_hours_end`.

## Write modes

The `write_mode` setting in `config.toml` controls how the backend writes to
your Org files:

| Value | Behavior |
| --- | --- |
| `auto` (default) | Write directly to disk when it is safe. |
| `disk` | Always write directly to disk. |
| `read-only` | Disable all editing. The calendar shows entries, and the API rejects every change. |
| `emacs` | Not supported yet. The API rejects every change and reports `emacs_not_supported`. |

The server binds to `127.0.0.1` by default. Do not expose it to a network
without adding authentication first.

## Editing behavior

Stempelwerk treats your Org files as the only data store and changes them
in small, safe steps:

- The backend records a checksum of each Org file when the calendar loads.
  Before it writes, it compares the checksum with the file on disk. If Emacs
  or another program changed the file, the backend rejects the change and the
  calendar reloads. No change is written.
- The Org writer changes one exact `CLOCK:` line at a time. It never
  reformats the rest of the file, so text that you did not edit stays
  byte-for-byte identical.
- New clock entries go into the `:LOGBOOK:` drawer of the target heading.
  Stempelwerk creates the drawer when it is missing.
- Start and end times are stored at minute precision. Stempelwerk drops
  seconds before it writes.
- Overlapping entries are allowed. Stempelwerk does not check, block, or warn
  about them.
- Clock updates do not create backups. Use the "Create backup" button in the
  debug panel before you experiment. The Demo section explains how to enable
  the panel.

## CalDAV calendars (read-only)

Stempelwerk can display events from remote CalDAV calendars next to Org clock
entries. Each calendar is configured explicitly with a `[[caldav_calendars]]`
entry and an exact collection URL. There is no automatic discovery: copy the
collection URL from your CalDAV server.

You can configure any number of calendars. The backend reads credentials from
environment variables named in the configuration, so no credentials are stored
in `config.toml`. Multiple calendars can share the same username and password
environment variables.

```toml
caldav_timeout_seconds = 10
caldav_cache_seconds = 60

[[caldav_calendars]]
id = "team"
name = "Team calendar"
url = "https://caldav.example.com/dav/team/"
username_env = "STEMPELWERK_CALDAV_USERNAME"
password_env = "STEMPELWERK_CALDAV_PASSWORD"
color = "#d97706"

[[caldav_calendars]]
id = "holidays"
name = "Public holidays"
url = "https://caldav.example.com/dav/holidays/"
username_env = "STEMPELWERK_CALDAV_USERNAME"
password_env = "STEMPELWERK_CALDAV_PASSWORD"
color = "#7c3aed"
```

Set the environment variables before starting the backend:

```bash
export STEMPELWERK_CALDAV_USERNAME="your-username"
export STEMPELWERK_CALDAV_PASSWORD="your-password"
```

Behavior and limits:

- **Read-only.** CalDAV events cannot be created, edited, moved, or deleted.
  Double-clicking an event opens a details-only dialog. They also do not count
  in the work statistics, which are computed from Org clock entries only.
- **Visible fields.** The calendar shows the event title, its time, the
  calendar name, and the location when the server provides one.
- **Partial failure.** Calendars are fetched independently. If one server is
  unreachable, the remaining calendars still load and the status line shows a
  warning naming the unavailable calendars.
- **Cache and reload.** Responses are cached in memory for
  `caldav_cache_seconds` (default 60). Requests time out after
  `caldav_timeout_seconds` (default 10). Use the Reload button to bypass the
  cache and fetch fresh events.
- **TLS required.** URLs must use HTTPS and the server certificate must verify
  against the system trust store. OAuth and insecure or self-signed certificate
  bypass are not supported in this version.

## Keyboard shortcuts

You can use the whole calendar and the "Edit entry" dialog with the keyboard
only. Press `?` to see the shortcut list in the app.

Calendar:

| Key | Action |
| --- | --- |
| `t` | Jump to today |
| `n` / `p` | Next or previous period |
| `d` / `w` | Day or week view |
| `Tab` | Move between entries |
| `Enter` or `Space` | Open the focused entry |
| `Shift` + arrow keys | Move the focused entry by 15 minutes |
| `Alt+Shift+Up` / `Alt+Shift+Down` | Change the length of the focused entry |
| `+` | Append 30 min after the focused entry |

Edit entry dialog:

| Key | Action |
| --- | --- |
| `Alt+R` / `Alt+H` / `Alt+S` / `Alt+A` | Rename, change heading, split, append 30 min |
| `/` | Search headings, in change heading mode |
| `Ctrl+Enter` | Save |
| `Escape` | Leave the active mode, then close the dialog |

Heading tree in change heading mode:

| Key | Action |
| --- | --- |
| `ArrowDown` or `Enter` | Move from the search field to the first hit |
| `ArrowUp` / `ArrowDown` | Move between headings |
| `ArrowRight` / `ArrowLeft` | Open or close a heading with children |
| `Enter` | Select the focused heading, press again to save |
| `ArrowUp` on the top heading | Go back to the search field |

The heading search is fuzzy, similar to fzf. A heading is a hit when its own
title contains the letters of the search term in order, close together or at
the start of words: `labgrd` finds "Labgrid". Separate several terms with
spaces. Each term must match the heading or one of its parents, so `sre loki`
finds a "Loki" heading below an "SRE" heading. A term in lower case ignores
case. The tree shows the matched letters marked and the parents of each hit
dimmed.

Append 30 min (`+` in the calendar, `Alt+A` in the dialog) adds a new
clock entry to the same heading. The entry starts where the focused entry
ends. When other entries already use that time, it goes into the next gap
that holds 30 minutes on the same day. Entries from all configured Org files
count, CalDAV events do not. When the day has no such gap, nothing changes
and the status line says so.

The calendar navigation keys do nothing while you type in an input or while a
dialog is open. CalDAV events are read-only, so the move and resize keys work
on Org clock entries only, and only when the write mode allows editing.

## Demo

```bash
make demo-up
```

Then open `http://127.0.0.1:5173`.

Use `make demo-logs` to follow service output and `make demo-down` to stop the
environment.

The Compose demo defaults to Docker. To use Podman instead (requires the
`podman compose` plugin, e.g. `podman-compose` or `docker-compose`), run:

```bash
make demo-up CONTAINER_ENGINE=podman
```

The demo enables the debug panel, which offers a "Create backup" button per
configured file. Clock updates no longer create backups automatically; you
create them from this panel. The panel starts collapsed; click "Debug" to
expand it. In a dev setup you enable the panel with
`VITE_DEBUG_PANEL=1` in the environment of the dev server, or by opening the
frontend with `?debug=1` in the URL.
