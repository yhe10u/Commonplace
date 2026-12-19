# Commonplace (app source)

A local-first journal, habit tracker and second brain (Zettelkasten) for macOS. Built with Tauri 2 (Rust) and SolidJS. The app is about 7.6 MB.

See [../docs/PLAN.md](../docs/PLAN.md) for the plan, [../docs/MODULES.md](../docs/MODULES.md) for the collection format, and [../docs/CLAUDE.md](../docs/CLAUDE.md) for connecting Claude.

## Run it

```bash
npm install
npm run tauri dev                      # development, hot reload
npm run tauri build -- --bundles app   # builds src-tauri/target/release/bundle/macos/Commonplace.app
```

Needs Rust (`rustup`), Node 20+, and Xcode Command Line Tools.

## Where your data lives

Everything is plain files in the vault folder you choose on first launch:

```
Your Vault/
├─ Journal/2026/12/2026-12-14.md   one file per day: mood, energy, tags in frontmatter
├─ Notes/Atomic notes.md           one file per idea: type, tags, source, seq in frontmatter
├─ Calendar/2026-12-16 Study group.md  one file per event: date, start, end, repeat (RRULE), calendar
├─ Habits/Gym.md                   one file per habit: settings + your notes
├─ Habits/_log/2026-12.csv         check-ins: date,habit,value,note
├─ Templates/*.md                  journal templates ({{date}}, {{weekday}}, {{yesterday}}…)
└─ .commonplace/                          index.db (rebuildable), layouts/home.json, modules/, trash/
```

Pick an empty folder for a vault; the app warns if a folder looks like a code project. `node_modules`, `target`, `dist` and `build` folders are never indexed.

`.commonplace/index.db` is only a SQLite index. Delete it and the app rebuilds it from your files. Edits made in Obsidian, VS Code or a spreadsheet are picked up live.

## Code map

| Path | What |
|---|---|
| `src-tauri/src/markdown.rs` | frontmatter parse/write (keeps unknown keys and order), `[[wikilinks]]`, rename rewriting |
| `src-tauri/src/index.rs` | SQLite schema, incremental indexing, full-text search, backlinks |
| `src-tauri/src/vault.rs` | atomic file writes, file watcher, app config |
| `src-tauri/src/journal.rs` | entries, templates, streaks, search |
| `src-tauri/src/notes.rs` | notes, unlinked mentions, local graph, Luhmann sequences |
| `src-tauri/src/calendar.rs` | events, recurrence (RRULE subset), iCal subscriptions, calendar layers |
| `src-tauri/src/modules.rs` | collections: manifests, records, option renames |
| `src-tauri/src/habits.rs` | habit files, CSV check-ins, streak/rate/heatmap engine |
| `src-tauri/src/seed.rs` | default templates, module manifests, Home layout, sample data |
| `src-tauri/src/mcp.rs` | MCP server for Claude (`commonplace mcp --vault <folder>`) |
| `src-tauri/src/desktop.rs` | global quick-capture shortcut, capture window, menu-bar icon |
| `src-tauri/src/lookup.rs` | Open Library, AniList, TVmaze, TMDB/Wikipedia lookups and cover downloads |
| `src-tauri/src/lib.rs` | Tauri commands (the API the UI calls) |
| `src/lib/api.ts` | typed wrappers for those commands |
| `src/views/` | Home (grid canvas), Journal, Notes, Habits, Settings, Welcome |
| `src/components/Dialog.tsx` | in-app confirm/text dialogs (the macOS web view ignores `window.confirm`/`prompt`) |
| `src/widgets/` | Home widgets, including the Launchpad with nested folders |

## Tests

```bash
cd src-tauri && cargo test
```

24 tests cover frontmatter round-trips, link rewriting, indexing and rebuilds, journal streaks, habit streaks for every schedule type, notes (rename, unlinked mentions, graph, sequences), collections, calendar recurrence and iCal parsing, and an end-to-end sample vault.

A throwaway sample vault for experiments:

```bash
cd src-tauri && cargo run --example sample_vault -- "/tmp/Test Vault"
```
