# StudyOS — guide for Claude Code sessions

StudyOS is a **personal, local-first study workspace** for one Grade 12 student preparing for
**SABIS** school exams (Calculus II, Physics, Chemistry, Economics, English) and **Cambridge
International AS & A Levels** (Mathematics 9709, Physics 9702, Chemistry 9701). It is a real tool
used daily, not a prototype: every button must work, data must never be lost, and the UI must stay
comfortable for long study sessions.

## Hard rules

- **SABIS and Cambridge stay separate.** Every course has exactly one `curriculum`
  (`"sabis" | "cambridge"`). Never merge or mix them in views, stats or generated content.
  The one sanctioned bridge: the student may link a document to another course
  (`document_course_links`, "Also use when tutoring"). The document stays filed under its own
  course; links only widen tutor retrieval and course material lists, every linked source is
  labelled with its origin curriculum, and links never affect progress, coverage or exam stats.
- **Local-first and private.** The server binds to `127.0.0.1` only. No analytics, accounts or
  remote services. **Never send the user's documents or notes to an external service without
  explaining the data flow and getting explicit approval in the UI** (relevant from Phase 3).
- **No hardcoded secrets.** API keys come from environment variables or a local, gitignored config.
  `.env` is gitignored; document new variables in `.env.example`.
- **No copyrighted exam-board material.** Don't copy or redistribute Cambridge/SABIS syllabus text,
  past papers or mark schemes. Short topic headings paraphrased by hand are fine (see `seed.ts`).
  Practice questions must be original.
- **Ask before** adding paid services, deploying anywhere, destructive data operations, or reading
  files outside this project.
- **Work in phases**, commit stable milestones, and keep `npm run check` green.

## Roadmap

| Phase | Scope | Status |
|------:|-------|--------|
| 1 | Project setup, dashboard, courses, chapters/topics, exams + coverage, study sessions, local persistence | ✅ done |
| 1b | Cambridge paper-level status (Completed / Not sitting papers kept for reference, excluded from active progress) | ✅ done |
| 2 | Library (upload, viewer, page text, FTS5 search), AI tutor (4 modes, streaming, citations, consent), images, mistake notebook | ✅ done (needs a real model connected by the user) |
| 2b | ChatGPT-plan sign-in, on-device OCR + page flags, cross-curriculum supporting links, local citation verification | ✅ done |
| 3a | **Exam Tomorrow** (`/revise`): plan from exam + chapters + hours + weak spots + goals; understand → practice per unit; adapts to confidence and time left; blocks open tutor conversations; progress saved (`src/shared/revision.ts`, `routes/revision.ts`) | ✅ done |
| 3b | **Revision notes** (`/notes`; AI draft from the course's materials with validated [S#] citations, or hand-written; always editable) and **flashcards** (`/cards`; suggested from a note on the Mac or with AI, saved only when accepted; SM-2-style review in `shared/srs.ts`, intervals capped before the course's next exam). Routes in `routes/notes.ts`, one-shot AI calls via `ai/generate.ts` | ✅ done |
| 3c | **Guided solving** (`/solve`): the student's own problem or an original exam-style question; a Guided Solve conversation with hints one level at a time (idea → set-up → next step → full solution, `hintLevel` on messages), "Check my working", honest outcome (solved alone / with hints / solution shown / stopped); topic status only moves up, only unaided solves count as reviewing (`shared/solve.ts`, `routes/solve.ts`, `SolvePanel`) | ✅ done |
| 3d | **Mistake retests** (`/mistakes` → Retest): a Guided Solve attempt with an original question aimed at one mistake (`solve_attempts.mistake_id`); only an unaided solve passes; 2 passes in a row resolve it, anything less resets it to tomorrow (`shared/retest.ts`). Guided solves not finished unaided are logged as mistakes (origin `solve`) | ✅ done |
| 3e | **Reliability**: calculation-based answer checking with review instead of guessing; attempt states (active/paused, review, finished, abandoned); evidence-based mastery and retests (see the rules above) | ✅ done |
| next | Ask the student. Candidate: exam practice scoring history built on checked answers | |
| later | Math answer verification (mathjs/nerdamer, not model output), richer exam practice + scoring history, revision plans from exam coverage, optional embeddings retrieval, school-platform import (only via permitted exports) | |

**Priorities:** SABIS Maths (Calculus II), Physics and Chemistry are equal in priority to their Cambridge
counterparts. The tutor always follows the selected course's curriculum and exam style.

**Live AI calls:** no ChatGPT requests "just to test". Use local automated tests; ask before any live call.

**Answer checking and mastery (2026-11-22, the student's reliability rules):**
- Final answers are checked by calculation on the Mac (`src/server/verify/answers.ts`, mathjs 15.2.0):
  units/dimensions, s.f.-based tolerance, symbolic equivalence by sampling, derivatives/integrals
  checked with mathjs's own derivative, roots by substitution, likely-slip hints (×2, ×10ⁿ, sign).
  Never use a model's verdict or confidence to mark an answer. The tutor records hidden
  `<answer …/>` reference tags (stripped from the stream, the stored message and the API while the
  attempt is active); a student-entered answer key overrides them. Disagreement with an unchecked
  tutor reference, a missing unit, 1 s.f. or anything unreadable → "review" (student decides), never "incorrect".
  "Correct" always needs an independent basis (answer key, re-computed tutor arithmetic, mathjs derivative/
  integral, substitution); merely matching an unchecked AI answer is "review". Partly-right multi-part answers
  are "review" (no partial marks). Written definitions/explanations/methods are never auto-marked: the tutor's
  `points="…; …"` only drive a word-match guide. Chemistry shorthand: M = mol dm⁻³, dm3/cm3.
- Attempts: `active` (in progress; shown as paused after 2 h, never expires or counts), `review`,
  `finished` (outcome correct_alone / correct_with_hints / correct_after_solution / incorrect), `abandoned`
  (discarded, no effect). Only checked outcomes have consequences.
- Mastery is evidence-based: self-ratings (Exam Tomorrow) and reading explanations only ever reach
  "learning"; an independent checked correct solve → "reviewing"; independent correct solves on two
  different days → "confident". A mistake resolves after 2 independent correct retests on different
  days; an incorrect retest is an occurrence, a correct one with help just resets the streak.

**Notes & flashcards rules:** AI drafts send only course/chapter/topic names, matching excerpts, the
student's focus and open mistakes on the topic, never the student's own `topics.notes` or whole files.
Every AI feature outside the chat goes through `generateOnce` (same model choice, consent, spending
guard, usage ledger and ChatGPT plan-limit pause as the tutor). Card suggestions are never saved
without the student accepting them; the on-device extractor (`cardsFromNotes`) is the default.

## Stack

- **TypeScript everywhere**, Node ≥ 22 (developed on Node 24), npm.
- **Web:** React 19, React Router 8 (`createBrowserRouter`), TanStack Query 5, Vite 8.
  Custom CSS design system (no Tailwind/UI kit) in `src/web/styles/app.css`.
  Maths: `react-markdown` + `remark-math` + `rehype-katex` (KaTeX). Icons: `lucide-react`.
  Fonts are bundled via `@fontsource-variable/*` (works offline): Fraunces (display), Geist (UI),
  JetBrains Mono (codes and numbers).
- **API:** Hono on `@hono/node-server`, run with `tsx`. Validation with **zod 4** schemas shared
  with the client.
- **DB:** SQLite (`better-sqlite3`) + **Drizzle ORM**. File: `data/studyos.db` (gitignored).
  Override the folder with `STUDYOS_DATA_DIR`.
- **Tests:** Vitest (`tests/*.test.ts`), using an in-memory DB and a pinned clock.

## Layout

```
src/
  shared/        # imported by BOTH server and web — keep dependency-free (zod only)
    domain.ts    # enums, labels, progress maths, date helpers, outline parser, zod request schemas
    api.ts       # response types for /api/*
  server/
    index.ts     # entry: opens DB, seeds, serves API (and dist/ in production)
    app.ts       # createApp({ db, now }) — all HTTP routes; pure, testable via app.request()
    services.ts  # read-side aggregation (overview, course detail, exams, streaks, attention list)
    http.ts      # body/idParam/notFound helpers + RouteContext
    routes/      # documents.ts (upload/library/search/transcribe), tutor.ts (AI status, consent,
                 #   conversations, SSE replies), mistakes.ts
    tutor.ts     # system prompts per mode, retrieval → [S#] sources, history, postProcess
                 #   (citation validation + <mistake> tag extraction)
    ai/          # types.ts (ModelProvider interface), anthropic.ts (official SDK), ollama.ts
                 #   (local HTTP API), registry.ts (active provider + consent in settings table)
    materials/store.ts  # file storage (sha256 names), pdf.js extraction, chunking, FTS5 search
    db/
      schema.ts  # Drizzle schema (source of truth)
      client.ts  # openDatabase(file) — pragmas + runs migrations
      seed.ts    # first-run courses + starter Cambridge outlines; insertOutline()
      migrations/# generated SQL — never edit applied migrations
  web/
    index.html, main.tsx (router + providers)
    lib/api.ts   # fetch wrapper + TanStack Query hooks (all API access goes through here)
    lib/format.ts, lib/theme.ts
    components/  # ui.tsx (primitives), Layout.tsx, dialogs.tsx, Markdown.tsx
    pages/       # Dashboard, CoursePage, TopicPage, ExamsPage, HistoryPage, SettingsPage
tests/           # domain.test.ts, api.test.ts
data/            # runtime data (gitignored)
```

## Commands

```bash
npm run dev          # API on :4318 (tsx watch) + Vite on :5173 (proxies /api). Open http://127.0.0.1:5173
npm start            # production build, then a single server on http://127.0.0.1:4317
npm test             # vitest
npm run typecheck    # tsc --noEmit
npm run check        # typecheck + tests + build; run before every commit
npm run demo         # rebuild demo-data/ with ORIGINAL sample content (scripts/demo.ts), then run the app on it
npm run db:generate  # after editing src/server/db/schema.ts → new migration in db/migrations
```

## Conventions

- **Domain model:** Course (curriculum, code, level, colour, archived) → Chapter (position) →
  Topic (status, Markdown notes, lastStudiedAt) → Resource (links). Exams belong to a course and
  link to topics via `exam_topics` (coverage). StudySessions log minutes per course/topic/date.
  `activity` is an append-only feed.
- **Topic status ladder:** `not_started → learning → reviewing → confident`, weighted 0, ⅓, ⅔, 1 for
  mastery (`masteryOf`). Drawn as a moon-phase glyph (`StatusGlyph`), never as generic badges.
- **Dates:** calendar dates are `YYYY-MM-DD` strings (exam dates, session dates). Use `todayISO`,
  `daysBetween` and `addDays` from `shared/domain.ts`; never `new Date("YYYY-MM-DD")`, which is
  parsed as UTC. Timestamps are ISO-8601 UTC strings.
- **Validation:** every write route parses its body with a zod schema from `shared/domain.ts`.
  400 responses look like `{ error, issues? }`.
- **Server code:** keep `app.ts` handlers thin; put aggregation in `services.ts`. The clock is
  injected (`now`) so tests can pin "today". Check that ids belong to the expected parent (e.g. exam
  topics must belong to the exam's course).
- **Client data:** all fetching goes through hooks in `lib/api.ts`. Mutations invalidate all queries
  (the data is tiny). Topic updates are optimistic, serialised (`scope`) and avoid flicker.
  Don't add a parallel state store. Keep unstable objects such as mutation results out of effect
  dependency arrays (store them in a ref, as `TopicPage` does for autosave).
- **Styling:** use the CSS tokens (`--bg`, `--surface`, `--text-2`, `--cc` course colour,
  `--cur` curriculum colour, `--st-*` statuses). Every colour must work in both `data-theme="dark"`
  and `"light"`. Course colour comes from `data-color="<name>"`, curriculum from
  `data-curriculum`. Layout must work at 375px with no horizontal scroll.
- **Dialogs** use the shared `<Modal>` (native `<dialog>`); destructive actions use `ConfirmDialog`
  and say exactly what is lost. Prefer archive over delete.
- **localStorage** is only for per-device conveniences (theme, open chapters, notes view mode). Wrap
  every access in try/catch. Real data lives in SQLite.
- **Markdown** never renders raw HTML. Links open in a new tab with `rel="noopener noreferrer"`.
- **Tests:** add API tests in `tests/api.test.ts` for new routes (in-memory DB + `app.request`).
  Verify UI changes in the browser at desktop and 375px widths and check the console for errors.
- **Commits:** small, descriptive messages; run `npm run check` and `npm run smoke` first; never commit `data/` or `.env`.
- **Papers:** `isPaperActive()` decides what counts. Completed/not-sitting papers never feed mastery,
  exam coverage, countdowns or "needs attention", but their topics and notes are never deleted.
- **Migrations:** `openDatabase()` snapshots the DB to `data/backups` before pending migrations. Stop
  `npm run dev` before generating migrations (tsx watch can apply a half-written custom migration).
  Data changes go in idempotent startup functions (see `ensureCambridgePapers`), not in SQL.

## AI rules (Phase 2+)

- The tutor only uses the `ModelProvider` interface. Add providers in `src/server/ai/` and register
  them in `registryFromEnv()`; configuration comes from `.env` (see `.env.example`), loaded with
  Node's `process.loadEnvFile`. Keys never reach the browser, the database or logs.
- **Consent:** non-local providers need recorded consent per scope (`chat`, `materials`, `images`)
  before any request. Routes return 409 `{consentRequired}` and the UI shows `ConsentDialog`.
  Local providers (Ollama on 127.0.0.1) need none. If the student chose a provider and it's
  unavailable, do not fall back to another one.
- **Citations:** excerpts are sent as `[S#]` inside `<sources>` and marked as data, not instructions.
  `postProcess` removes any `[S#]` that wasn't supplied, and answers are labelled
  `materials` or `general`. Never show a citation the server didn't validate.
- Only excerpts and attached images are sent; whole files never are.
- **Scanned/handwritten pages** are read on the Mac with Apple Vision (`materials/ocr.ts` +
  `ocr/vision-ocr.swift`, compiled once into `<dataDir>/.bin`; `STUDYOS_OCR=off` disables). It runs
  automatically after extraction for pages without a text layer and via `POST /documents/:id/ocr`.
  Pages get origin `ocr` + `confidence`; it never overwrites `manual`/`ai` pages. Handwritten maths
  comes out garbled, so OCR text is for search and locating pages only: `pagesToCheck` flags
  unreliable pages, and the tutor is told not to quote formulas from machine-read excerpts.
  Exact transcription (vision model) sends page images to the provider and needs `images` consent.
- **Connected notebooks** (`routes/notebooks.ts`, docs/connected-notebooks.md): one approved PDF at a time from
  a Notability/Goodnotes auto-backup folder on this Mac, refreshed in place every 30 s while the server runs; no
  duplicates (real path, sha256, adopt an identical Library PDF). Notability's MCP connector and Goodnotes'
  ChatGPT/Claude connector are not used (AI-app oriented / plan-dependent / write-only).
- **SABIS e-books** (`routes/ebooks.ts`, the capture script is kept private and is not in this repository; the student has their SABIS administrator's
  permission for a private local copy). The capture script pages through the SABIS® E-books viewer in the
  student's signed-in browser, rebuilds text from positioned spans (`^()`, `_()`), keeps page background images,
  and saves one capture file → `POST /api/ebooks/import` (the built-in browser blocks pages from reaching
  127.0.0.1, so the direct `post` mode only works in Chrome). One document per `ebook_key` (ID@version); pages
  keep the printed `label` and `section`. Don't read book text into the Claude conversation or send it to
  ChatGPT without the student's separate approval. Maths glyphs often sit at private-use codes whose
  meaning depends on the font, so capture format 2 keeps them as `⟦font:CODE⟧` tokens and the server decodes
  them with `data/ebooks/maps/<key>.json` (built by `scripts/ebook-glyphs.py` from shapes verified against
  the page as published; unknown shapes stay `⟨?⟩`, never guessed). Pages with `⟨?⟩` or stacked maths that
  couldn't be rebuilt get confidence < 0.6: still searchable and flagged for the student, but excluded from
  AI retrieval. The document view shows the original page (`/ebooks/:id/pages/:seq/view`, sandboxed, the
  book's own fonts in `data/ebooks/assets/<key>/`) beside the extracted text. Capture: reload the viewer
  first; the viewer has a hidden duplicate "next" button (clicking it stalls or double-turns pages).
  After importing, run `scripts/ebook-reextract.js` in a StudyOS tab (`{documentId, save: true}`): it rebuilds
  each page from the original view using the page image as evidence (fractions only where a bar is drawn,
  roots only where a root sign is drawn; overbars, drawn signs and root indexes keep the page flagged).
  A re-import overwrites this, so re-run it afterwards. Captures must include each page's `<style>`
  (format 2 + `style`), or the view and re-extraction have no layout.
  Check every import with `node scripts/ebook-validate.mjs <docId>` (counts and page numbers only; skipped
  printed pages, unresolved symbols, equation-search self-test) before importing the next book.
- **Revision notes** (`routes/notes.ts`, `server/notes/{gather,prompt,quality}.ts`, `shared/notes.ts`,
  `web/components/NoteGuide.tsx`): four modes (full / last-minute / formula sheet / weakness) × subject
  profiles. Sources are gathered across the whole chapter per subsection (notebook + worksheets first,
  then verified e-book pages by section heading, chapter exercises), respecting the next exam's topic
  scope and manual exclusions; unverified pages are reported as gaps, never sent. Output uses a block
  syntax (`## N.M` sections, `:::definition|formula|example|misconception|exam|practice(+solution)|details|missing`,
  ```` ```plot {json} ````) rendered as a revision guide; checked locally (coverage, excluded content, KaTeX,
  undefined symbols, units, repetition, unhidden solutions, copying) before saving. Sections can be
  regenerated / expanded individually; section actions open the tutor with that section as context.
  Legacy notes (mode "legacy") are kept; "Make an improved version" drafts a new note alongside.
- **PDF textbooks with bookmarks** (`materials/store.ts` `extractPdfMeta`): extraction stores each page's printed
  page number (`label`, from the PDF page labels) and `section` "Chapter N · Title › Section" (from the bookmarks;
  end-of-chapter material → "Summary & problems", "Economics in Practice" boxes stay with their section, appendices
  kept). `POST /documents/:id/outline {prefix}` builds chapters "<prefix> · Ch N Title" and numbered topics from
  them (idempotent). Notes gather these textbooks by chapter/section. Subject focus per course
  (`SUBJECT_FOCUS` in `tutor.ts`): Economics tutors concept-first, diagrams, elasticity, SABIS MCQ, attempt first.
- **Student's materials** live outside the repository; StudyOS keeps its own copies. Import only files the
  student approves, a batch at a time; never bulk-import, and never open school platforms or accounts without asking.
- **ChatGPT plan ("Continue with ChatGPT")** is the primary hosted option (`src/server/ai/chatgpt/`).
  It uses OpenAI's official Sign in with ChatGPT DevKit (`devkit/`, vendored from
  openai/sign-in-with-chatgpt-devkit under its Noncommercial License; files changed by StudyOS say
  so at the top). OAuth with PKCE runs in the server; the callback is `http://127.0.0.1:<port>/auth/callback`
  (`STUDYOS_CHATGPT_REDIRECT_PORT`, default 4319). Tokens are encrypted with an AES key stored in the
  macOS Keychain (`keychain.ts`, service `studyos.chatgpt-credentials`) and saved in
  `~/Library/Application Support/StudyOS/chatgpt` (`STUDYOS_CHATGPT_DIR`), outside the repo. No route
  ever returns tokens. Models are discovered per account (`GET /v1/models`, `visibility == "list"`)
  and exposed as `chatgpt:<slug>`; never hardcode a ChatGPT model. Requests: `POST /v1/responses`
  only, `store:false`, `stream:true`, no `max_output_tokens`/`temperature`/etc. (see the docs'
  preview limitations). On `subscription_sharing_usage_limit_exceeded`, StudyOS stores
  `chatgpt.limit` and refuses (429) until the student presses Resume; never guess a reset time and
  never fall back to paid billing. Nothing contacts OpenAI until the student presses Continue with ChatGPT.
- **Claude subscriptions are NOT used.** Anthropic's docs (Agent SDK overview; Claude Code legal &
  compliance, checked 2026-11-22) say third-party apps must use API keys and must not route requests
  through Pro/Max credentials. Don't add Claude.ai login or `CLAUDE_CODE_OAUTH_TOKEN` support.
- **Paid API keys are off by default** (`ai.paidApi` setting, Settings → AI tutor). While off,
  Anthropic/OpenAI API-key providers report unavailable and `resolveModel` refuses them (503), even
  if keys exist. The default model is chosen automatically (ChatGPT plan → Claude if paid is on →
  local) unless the student picks one.
- **Models** live in `src/shared/models.ts` (catalog + verified prices, verified 2026-11-21):
  Claude Sonnet 5.5 `claude-sonnet-5-5` (default), GPT-6.2 Sol `gpt-6.2-sol`, GPT-6.2 Astra
  `gpt-6.2-astra`, plus the local Ollama model. Re-verify IDs and prices against provider docs before
  changing them. Anthropic uses the official SDK with effort `medium`, prompt caching and server-side
  refusal fallback. OpenAI uses the official `openai` SDK and the **Responses API** with `store: false`.
- Each conversation stores its own `model` (null = default) and can switch at any time. History is
  provider-neutral, so switching keeps history, context, sources and mistakes. Each message records the
  model that served it, its tokens and its cost.
- **Costs and guards** (`src/server/ai/usage.ts`): every call is logged in `ai_usage` with tokens and
  estimated USD (`costOf`). `checkBudget` refuses (402) before sending if the worst case (estimated
  input plus max output) could exceed the daily/monthly per-provider limits. `maxOutputTokens` caps
  every request. Defaults: $2/day, $20/month, 8,000 tokens.
- With no provider configured the app is in **local-only mode**: everything except AI replies and
  transcription works. Each provider works independently; the app never needs both keys.
- Paid API calls need explicit approval from the student, every time. Smoke tests run with
  `STUDYOS_SKIP_DOTENV=1` and blank keys.
- Tests use scripted fake providers (`tests/phase2.test.ts`); never call a paid API from tests.
- Don't reproduce copyrighted textbook or past-paper content; practice questions must be original.
