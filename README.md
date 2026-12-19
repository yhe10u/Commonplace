# Commonplace

A local-first commonplace book for macOS: a journal, habit tracker, Zettelkasten notes, Notion-style collections, a calendar with a to-do list, and a Home page of widgets you arrange yourself.

Everything you write is a plain Markdown file in a folder you choose. No account, no cloud, no lock-in: open the same folder in any editor and it still makes sense.

## What's inside

- **Journal**: one file per day, with mood, energy, tags, templates and a reader view.
- **Notes**: atomic notes with `[[links]]`, backlinks, an inbox for fleeting ideas, and a graph that grows in the order you wrote them.
- **Habits**: daily or weekly habits, check-ins, streaks and a year heatmap.
- **Collections**: your own databases (Books, Projects, Budget…) shown as table, board, gallery, list, calendar, timeline or chart, with covers from image links.
- **Calendar**: year, month, week and day views, your own calendars and event colours, iCal and Google Calendar sync, and a to-do list kept in `Tasks.md`.
- **Home**: a grid of widgets (journal prompt, habits, charts, timelines, to-dos, launchpad…) with starter templates.

## Download

Download the latest `.dmg` from the [releases page](https://github.com/yhe10u/Commonplace/releases). It runs on Apple-silicon Macs with macOS 11 or later.

## Build it yourself

Needs Rust (`rustup`), Node 20+ and the Xcode Command Line Tools.

```bash
cd app
npm install
npm run tauri dev                      # run with hot reload
npm run tauri build -- --bundles dmg   # build the installer
```

More detail: [app/README.md](app/README.md), [docs/MODULES.md](docs/MODULES.md) for the collection format, and [docs/CLAUDE.md](docs/CLAUDE.md) for connecting an AI assistant through MCP.

## License

Copyright © 2026 yhe10u.

Commonplace is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).

It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

The sounds in `app/public/sounds/` are CC0 (public domain).
