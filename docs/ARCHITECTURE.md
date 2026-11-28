# Architecture

StudyOS is one Node process serving a JSON API and a React single-page app, backed by one
SQLite file. Everything binds to `127.0.0.1`.

```
 Browser (React 19 + TanStack Query)
   │  fetch /api/*   (all calls go through src/web/lib/api.ts hooks)
   ▼
 Hono API  ──  zod schemas shared with the client (src/shared)
   │
   ├── services.ts        read-side aggregation (dashboard, coverage, streaks, attention)
   ├── routes/*           thin handlers: documents, ebooks, tutor, notes, revision, solve, mistakes…
   ├── materials/         file store (sha256 names), pdf.js text + page labels + bookmarks,
   │                      chunking, FTS5 search, Apple Vision OCR helper (Swift)
   ├── tutor.ts           retrieval → [S#] sources, prompts per mode and subject,
   │                      postProcess (citation validation, hidden answer tags, mistake tags)
   ├── verify/answers.ts  mathjs answer checking (units, s.f., equivalence, calculus)
   ├── notes/             gather (chapter-wide sources) → prompt → quality checks
   └── ai/                ModelProvider interface; ChatGPT plan, Anthropic, OpenAI, Ollama;
                          consent, usage ledger, spending guard
   │
   ▼
 SQLite (better-sqlite3 + Drizzle), WAL, FTS5; snapshot before migrations
```

## Layers

- **`src/shared`** is imported by both sides and depends only on zod. It holds the domain enums,
  progress maths, date helpers, request schemas and pure logic that both need: spaced
  repetition (`srs.ts`), retest rules (`retest.ts`), revision planning (`revision.ts`) and note
  block parsing (`notes.ts`).
- **`src/server/app.ts`** builds the app from `createApp({ db, now })`. Because the database and
  the clock are parameters, every route can be tested with `app.request()` against an
  in-memory database on a pinned date.
- **`src/web`** has no state store of its own. Server state lives in TanStack Query, and
  `localStorage` is only for per-device conveniences like the theme.

## Data model

Course (curriculum `sabis | cambridge`) → Chapter → Topic (status, notes). Exams link to topics
through `exam_topics`. Cambridge papers carry a status, and completed or not-sitting papers are
excluded from progress but never deleted. Documents → pages (text, printed label, section,
origin, confidence) → chunks (FTS5). Conversations → messages (model, tokens, cost, hint level).
Solve attempts, mistakes, revision notes (mode, coverage, quality report) and flashcards hang
off topics. `activity` is an append-only feed.

## Key flows

**Import.** File → sha256-named copy → pdf.js text per page, page labels and bookmark sections →
chunks → FTS5. Pages with no text layer are queued for on-device OCR. E-book pages are rebuilt
from positioned text plus page-image evidence, and low-confidence pages stay searchable but
are excluded from AI retrieval.

**Tutor reply.** Question → FTS5 retrieval scoped to the course (plus explicitly linked
documents) → excerpts as `[S#]` inside `<sources>`, marked as data → model stream (SSE) →
`postProcess` strips unknown citations and hidden reference answers → stored message. Final
answers typed by the student go to `verify/answers.ts`, not to the model.

**Revision note.** `gather` collects sources per subsection of the chapter (notebook and
worksheets first, then textbook pages by section heading), respecting the exam's topic scope.
`prompt` adds mode and subject instructions. The draft is checked by `quality.ts`, and
unsupported citations are dropped before saving. Preview (`POST /notes/preview`) shows coverage
without any AI call.

**AI boundary.** Every hosted call goes through one path that checks recorded consent for the
scope, the spending guard (worst-case cost against daily and monthly limits) and plan-limit
pauses, and logs usage. Local Ollama needs no consent. If the chosen provider is unavailable
there is no silent fallback.

## Testing

- `npm run check`: `tsc --noEmit`, 142 Vitest tests (domain logic, every API route, answer
  verifier, e-book decoding, notes gather and quality) and the production build.
- `npm run smoke`: starts the real server against a temporary data folder with blank keys and
  exercises the main routes.
- Tests use scripted fake providers, so no test makes a network call.
