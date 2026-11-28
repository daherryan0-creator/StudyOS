# StudyOS

A local-first study workspace I built for my own final school year: SABIS Grade 12
(Calculus II, Physics, Chemistry, Economics, English) alongside Cambridge International
AS & A Levels (Mathematics 9709, Physics 9702, Chemistry 9701).

It runs entirely on my Mac. My textbooks, class notes and study history stay in a local SQLite
database; nothing leaves the machine unless I approve a specific AI request in the UI.

> **Status:** in daily use since November 2026. Single user, macOS, not deployed anywhere.

![StudyOS dashboard: an "Up next" row with flashcards due, mistakes to retest, the next exam and a weak topic, then course progress and exam countdowns](docs/screenshots/dashboard.png)

<sub>Screenshots use the built-in demo data (`npm run demo`): original sample content, not my real materials.</sub>

---

## The problem

I study two curricula at once, with different exam styles, from a mix of sources: publisher
e-books, PDF textbooks, handwritten notebooks, worksheets and past questions. General AI chat
tools didn't fit:

- They don't know **which chapters are on my next exam** or which topics I'm weak on.
- They **mark answers by opinion**. A model saying "correct" isn't evidence I can solve it.
- They **invent citations** and mix up the two syllabuses.
- Using them means **uploading private, copyrighted course material** to a third party.

StudyOS is my answer: a planner and tutor that is grounded in my own materials, honest about
what it can check, and private by default.

## What it does

| Area | What it does |
|------|--------------|
| **Today** | An "Up next" row with what's worth doing now (flashcards due, mistakes to retest, the next exam and its readiness, the weakest topic near an exam), and **⌘K** to jump to any page, course or topic. |
| **Courses & exams** | Courses → chapters → topics, with a status ladder (not started → learning → reviewing → confident). Exams link to the topics they cover, so the dashboard shows real coverage and countdowns. |
| **Library** | Imports PDFs and e-books, extracts page text (pdf.js), keeps printed page numbers and chapter/section structure from bookmarks, and makes everything searchable with SQLite FTS5. Scanned pages are read on-device with Apple Vision OCR and flagged as lower confidence. |
| **AI tutor** | Four modes (Explain, Guided Solve, Exam Practice, Review My Mistakes). Answers cite the excerpts they used as `[S#]`; the server removes any citation it didn't supply. Each course has its own curriculum rules, so SABIS and Cambridge never mix. |
| **Answer checking** | Final answers are checked by **calculation on the Mac** (mathjs): units and dimensions, significant-figure tolerance, symbolic equivalence by sampling, derivatives checked by differentiation, roots by substitution. Anything it can't verify goes to "review" and I decide. It is never marked wrong on a guess. |
| **Evidence-based mastery** | Reading or self-rating only ever reaches "learning". "Reviewing" needs an independent, checked, correct solve; "confident" needs two on different days. Mistakes resolve only after two unaided correct retests on different days. |
| **Exam Tomorrow** | A revision plan built from the exam's chapters, hours available and weak spots, adapting to confidence and time left. |
| **Revision notes** | Chapter-wide notes in four modes (full explanation, last-minute, formula sheet, weakness review) with subject-specific teaching styles. Each note is **checked locally before saving**: topic coverage, excluded content, KaTeX errors, undefined symbols, missing units, repetition, copying from sources. Sections can be regenerated, expanded, turned into flashcards or opened in the tutor. |
| **Flashcards** | Spaced repetition (SM-2 style) with intervals capped before the next exam. Suggestions are never saved until I accept them. |
| **Guided solving & mistakes** | Hints one level at a time (idea → set-up → next step → full solution). The outcome is recorded honestly (solved alone / with hints / solution shown), and unfinished solves go to a mistake notebook with retests. |

<table>
<tr>
<td><img src="docs/screenshots/note.png" alt="A revision note with formula, key idea, worked example, common mistake and a plotted graph"></td>
<td><img src="docs/screenshots/exams.png" alt="Exams with countdowns and readiness bars per exam"></td>
</tr>
<tr>
<td align="center"><sub>Revision note: callouts, KaTeX, plots, hidden solutions</sub></td>
<td align="center"><sub>Exams: readiness from the topics each one covers</sub></td>
</tr>
</table>

## Engineering highlights

- **Privacy as a design constraint.** The server binds to `127.0.0.1` only. There are no
  accounts or analytics. Hosted AI needs recorded consent per scope (chat, materials, images),
  and only matching excerpts are sent, never whole files. Paid API billing is off by default and
  sits behind daily and monthly spending guards. OAuth tokens are encrypted with a key held in
  the macOS Keychain, stored outside the repository, and never returned by any route.
- **Don't trust the model where you can check.** The answer verifier, citation validation and
  the note quality checks all run locally and deterministically. The model is a drafting tool,
  not a judge.
- **A hard extraction problem.** Maths e-books render many symbols as private-use font glyphs
  and draw fraction bars, roots and arrows as images. The importer rebuilds text from
  positioned spans, decodes glyphs with shape maps checked against the rendered page, and uses
  the page image as evidence: a fraction only where a bar is drawn, a root only where a root
  sign is drawn. Anything it can't resolve is flagged and kept out of AI retrieval rather than
  guessed. (The browser script that saves pages from the publisher's viewer, used with my
  school administrator's permission for a private copy, is kept out of this public repository.)
- **Testable by construction.** The clock and database are injected (`createApp({ db, now })`),
  so the 143 Vitest tests run against an in-memory SQLite with a pinned date and scripted fake
  AI providers. No test calls a paid API.
- **Data safety.** The database is snapshotted before every migration. Destructive actions need
  confirmation and say exactly what is lost, and archive is preferred over delete.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/DECISIONS.md](docs/DECISIONS.md)

## Stack

TypeScript throughout · React 19, React Router, TanStack Query, Vite · Hono on Node ·
SQLite (better-sqlite3) + Drizzle ORM · zod schemas shared by client and server ·
KaTeX · mathjs · pdf.js · Vitest · Swift (Apple Vision OCR helper).

About 21k lines of application code and 3k lines of tests.

## Running it

Requires Node 22+ (developed on Node 24). OCR needs macOS; everything else runs on any OS.

```bash
npm install
cp .env.example .env    # optional: AI providers; the app works in local-only mode without any
npm run dev             # API on :4318 + web on :5173, then open http://127.0.0.1:5173
npm run check           # typecheck + tests + production build
npm run smoke           # end-to-end smoke test against a temporary database
npm run demo            # try it with original sample data (separate demo-data/ folder)
```

A fresh database starts with starter course outlines and no materials. `npm run demo` builds a
separate database with original sample courses, progress, exams, mistakes, flashcards and a
revision note, and never touches `data/`. My own materials are not in the repository: the
textbooks are copyrighted, and `data/` is gitignored.

## Limitations

- Single user, single machine, by design. There is no sync and no multi-user auth.
- Handwritten-maths OCR is unreliable, so it is used for search only and the tutor is told not
  to quote formulas from it.
- Written explanations aren't auto-marked; only final answers that can be calculated are.
- Generated notes are only as good as the model and the sources. The local checks catch
  structural and form problems (missing topics, broken maths, missing units), not every error
  in reasoning.

## How it was built

I designed and directed StudyOS, and the code was written with an AI coding assistant
(Claude Code). Commits are co-authored accordingly, and that history is left as it is.

My part was the product and engineering decisions: what the tool should and shouldn't do, the
reliability rules (for example, "matching an unchecked AI answer is not evidence"), the privacy
constraints, and the requirements for each feature. I also tested every feature against my
real coursework and reported failures until they were fixed. Many rules in
[docs/DECISIONS.md](docs/DECISIONS.md) came from something going wrong in real use: fractions
invented in extracted maths, end-of-chapter exercises filed under the wrong topic, an exam
section I don't sit showing up in my notes. The project guide the assistant works from is
[CLAUDE.md](CLAUDE.md).

## Licence

All rights reserved. The `devkit/` folder is vendored from OpenAI's Sign in with ChatGPT DevKit
under its own Noncommercial License.
