# StudyOS

A private study workspace for SABIS Grade 12 and Cambridge AS & A Levels. It runs entirely on your
own computer.

## Start it

```bash
cd ~/Documents/Projects/StudyOS
npm install        # first time only
npm run dev
```

Open **http://127.0.0.1:5173**. Stop it with `Ctrl+C`.

For everyday use without dev tooling, `npm start` builds the app and serves everything from
**http://127.0.0.1:4317**.

## What you can do (Phase 1)

- **Today:** greeting and summary, streak, minutes this week, countdown to exams, the SABIS and
  Cambridge courses side by side with mastery, a 14-day study chart, topics that need attention,
  and recent activity.
- **Courses:** create, edit, recolour, archive or delete. Cambridge 9709, 9702 and 9701 come with
  starter topic outlines. SABIS courses start empty: paste your book's table of contents into
  **Import outline**.
- **Chapters and topics:** add, rename (double-click a chapter title), reorder, delete, search and
  filter. Click a topic's circle to step it through Not started → Learning → Reviewing → Confident.
- **Topic pages:** Markdown notes with LaTeX (`$x^2$`, `$$\int f(x)\,dx$$`), live preview and
  autosave, a focus timer, resource links and session history.
- **Exams:** dates, type, paper, notes, and the exact topics covered. Readiness is your mastery
  over those topics.
- **Study history:** log time (press **L** anywhere), see totals by course, delete mistakes.
- **Settings:** dark, light or system theme, and a JSON backup export.

## Your data

Everything is stored in `data/studyos.db` (SQLite) inside this folder. The server only listens on
127.0.0.1, so nothing is reachable from other devices or the internet. Back up from
**Settings → Export backup**, or copy the `data/` folder while the app is stopped.

## Development

See [CLAUDE.md](CLAUDE.md) for the architecture, conventions and roadmap. `npm run check` runs the
typecheck, tests and production build.
