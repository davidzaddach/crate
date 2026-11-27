# Crate

**Dig through your music library.**

Local macOS app for producers: index your beat library, filter by BPM, key, genre, and mood, and find the right tracks fast.

Independent from [beats-cli](../beats-cli/) (Beat Analyzer) — that tool stays unchanged.

## Setup

```bash
git clone https://github.com/<dein-user>/crate.git
cd crate
uv sync --extra ml --extra gui
```

## GUI

```bash
uv run crate gui
```

Features:
- Empty state with macOS folder picker + import progress
- Library table (Track, BPM, Key, Genre, Mood, Notes, Date)
- Sidebar filters (BPM range, Key, Genre chips, Mood chips, Favorites)
- **Album Tracklists** — curate ordered beat lists per album
- `+ Add to Tracklist` from Library — add beats directly to an album
- **File actions** (selection bar): Save Tags, Rename Files, Save Changes, Remove Tags
- **Inline rename** — click a track name to rename files on disk (WAV + MP3 pair)
- Artist / Composer fields for tag writes (saved in GUI settings)
- Bottom player (play/pause, seek, volume) via secure local HTTP server
- Favorites stored in SQLite (`~/.crate/library.db`)

Filters query SQLite only — no analysis at browse time.

### Album Tracklists

1. In **Library**, click `+ Add to Tracklist` → beat is added to the active album
2. Use the dropdown (▾) to pick another album, create a new one, or choose a position
3. Open **Albums** → view the ordered tracklist, play beats, drag to reorder
4. Remove from album only removes the association — library files stay untouched

A beat can belong to multiple albums. Removing from an album does not delete library files.

Deleting a track from the Library moves files to Trash and removes them from all albums.

## CLI

```bash
uv run crate --help
uv run crate scan ~/Music/Beats --limit 20
uv run crate query --bpm-min 130 --genre trap
uv run crate reanalyze --missing ml
uv run crate save-tags --ids 1,2 --artist "Your Name"
uv run crate rename-files --ids 1
uv run crate rename-stem 1 "New Beat Title"
uv run crate remove-tags --ids 1,2
```

Database: `~/.crate/library.db`

## Docker (anderer Rechner / Linux)

Crate läuft in einem Container mit **noVNC**-Desktop (GUI im Browser). Beats werden read-only unter `/beats` gemountet, die Library-DB unter `/data`.

### Voraussetzungen

- Docker + Docker Compose
- Dein Beat-Ordner auf dem Zielrechner

### Schnellstart

```bash
# Beat-Ordner setzen (Pfad auf dem Host)
export BEATS_PATH="/pfad/zu/deinen/beats"

# Image bauen und GUI starten
docker compose up --build

# GUI im Browser öffnen
open http://localhost:6080/vnc.html
```

Im VNC-Desktop: Crate-Fenster öffnet sich automatisch. **Import Folder** nutzt in Docker direkt den gemounteten Beat-Ordner (`/beats`).

### Beats importieren (CLI, ohne GUI)

```bash
docker compose run --rm crate-scan
```

Oder mit Limit:

```bash
docker compose run --rm --entrypoint /entrypoint.sh crate scan -- --limit 50
```

### Daten persistent

- Library-DB + ML-Modelle: Docker-Volume `crate-data` (unter `/data` im Container)
- Beats: nur lesend gemountet (File-Ops in Docker derzeit nicht vorgesehen)

### Mit Cursor (Dev Container)

1. Repo auf dem anderen Rechner klonen
2. `BEATS_PATH` setzen oder Ordner `beats/` neben dem Repo anlegen
3. In Cursor: **Reopen in Container**
4. Port `6080` öffnen → `http://localhost:6080/vnc.html`
5. Im Container: `uv run crate gui` oder Code direkt bearbeiten

### Umgebungsvariablen

| Variable | Standard | Beschreibung |
|----------|----------|--------------|
| `BEATS_PATH` | `./beats` | Host-Pfad zu deinen Audio-Dateien |
| `CRATE_DATA_DIR` | `/data` | DB + Modelle im Container |
| `CRATE_BEATS_DIR` | `/beats` | Import-Quelle in Docker |

See [docs/MVP.md](docs/MVP.md) for scope and done criteria.
