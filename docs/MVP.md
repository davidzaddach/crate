# Crate — MVP

**Tagline:** *Dig through your music library.*

## Hypothese

> Aus 1.000 Beats finde ich in Sekunden die richtigen 10.

Früher: 30 Minuten durch Ordner scrollen.  
Mit Crate: BPM, Key, Genre und Mood filtern — und später „Find Similar“.

## Aha-Moment

> „Ich beschreibe, was ich brauche, und bekomme fünf wirklich passende Beats.“

Phase 1 (MVP): strukturierte Filter (BPM, Key, Genre, Mood).  
Phase 2+: Similarity, Semantic Search, Album Intelligence.

## Metadaten-Prinzip (Hybrid)

- **Filter** lesen immer aus der App-DB (`~/.crate/library.db`) — nie live aus Dateien.
- **Import:** ID3-Tags in DB kopieren (wenn vorhanden); fehlende Felder per Essentia analysieren.
- **Kein** Parsen von Dateinamen (z.B. `140_Amin_beat.mp3`).
- **Kein** Zurückschreiben in Audio-Dateien.

## Done-Kriterien

### Schritt 5 — `crate scan`

- [ ] `crate scan <ordner> --limit 20` indexiert Tracks in SQLite
- [ ] Statistik: wie viele aus Tags, wie viele per Analyse (hybrid)
- [ ] Zweiter Scan überspringt unveränderte Dateien (`file_mtime`)

### Schritt 6 — `crate query`

- [ ] `crate query --bpm-min 130 --bpm-max 145 --genre trap` liefert passende Liste
- [ ] Filter liest **nur** aus DB

### Später — UI (Schritt 8)

- [ ] Library-Tabelle, Filter-Sidebar, einfacher Player

## Bewusst nicht in v0

- Similarity / „Find Similar“
- Semantic Search („dark melodic Deutschrap…“)
- Cloud, Accounts, Collaboration
- Waveform-Player
- Shortlists (Schritt 9)
- `music-analysis-core` als separates Paket

## Erfolgsmessung

Nicht: „Kann die App Musik verwalten?“  
Sondern: **„Spart mir Crate Zeit bei der Beat-Auswahl?“**
