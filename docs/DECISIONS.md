# Design decisions

Short records of the choices that shaped StudyOS: what was decided, why, and what it costs.
Most of them came from a concrete problem during real use.

### 1. Local-first, no accounts
**Decision:** One SQLite file on my machine, with the server bound to `127.0.0.1`. No cloud
sync, analytics or login.
**Why:** The materials are copyrighted and private, and I'm the only user. A server would add
risk and running costs for no benefit.
**Cost:** No access from my phone and no sharing. Backups are my responsibility, so the app
exports them and snapshots the database before every migration.

### 2. The model never marks an answer
**Decision:** Final answers are checked by calculation with mathjs: units, significant figures,
symbolic equivalence by random sampling, derivatives and integrals, roots by substitution.
"Correct" needs an independent basis. Anything else is "review" and I decide.
**Why:** A language model's "that's right" is not evidence: models can agree confidently with a
wrong answer. A false "correct" is worse than no mark.
**Cost:** Written explanations and proofs aren't auto-marked, and some valid answers land in
review.

### 3. Mastery needs evidence
**Decision:** Reading and self-rating can only reach "learning". "Reviewing" needs one checked
unaided solve; "confident" needs two on different days. A mistake resolves after two unaided
correct retests on different days.
**Why:** Feeling confident after reading an explanation doesn't predict exam performance.
Spacing across days tests retention rather than short-term memory.
**Cost:** Progress looks slower, which is the point.

### 4. Citations are validated by the server
**Decision:** Excerpts are numbered `[S#]` and sent as data, not instructions. Any citation in
the reply that the server didn't supply is removed before display.
**Why:** Models invent plausible references. A citation I can't click through to the page is
worse than none.

### 5. Consent and a spending guard on every hosted AI call
**Decision:** Consent is recorded per scope (chat, materials, images), and only matching
excerpts are sent, never whole files. Paid API billing is off by default. Every call is
checked against daily and monthly limits using its worst-case cost before it is sent. There is
no silent fallback to another provider.
**Why:** I need to know exactly what leaves my machine and what it can cost.

### 6. SABIS and Cambridge never mix
**Decision:** Every course has exactly one curriculum. The only bridge is an explicit
"also use when tutoring" link on a document, which widens retrieval but never affects progress
or exam statistics, and every linked source is labelled with its curriculum.
**Why:** The exam styles, notation and syllabus boundaries differ, and an answer in the wrong
exam's style loses marks.

### 7. Extract maths from evidence, never guess
**Decision:** E-book pages are rebuilt from positioned text, and the page image decides
structure: a fraction only where a bar is drawn, a root only where a root sign is drawn.
Unknown glyphs stay marked as unknown. Low-confidence pages stay searchable but are excluded
from AI retrieval and flagged.
**Why:** An early version stacked rows into fractions that didn't exist. Wrong maths in a
revision source is worse than missing maths.
**Cost:** About a quarter to a third of maths-heavy pages still need a look at the original,
which the document view shows side by side.

### 8. Notes are checked before they're saved
**Decision:** Generated notes go through local checks for coverage of every in-scope
subsection, excluded content, KaTeX errors, undefined symbols, missing units, repetition,
solutions left visible and text copied from sources. The report is saved with the note.
**Why:** The first version summarised rather than taught. It also covered a section that isn't
on my exam and filed end-of-chapter exercises under the last topic.

### 9. Inject the clock and the database
**Decision:** `createApp({ db, now })`. Tests use an in-memory database, a pinned date and
scripted fake providers.
**Why:** Most of the logic is date-dependent (countdowns, spaced repetition, "different days"
rules). Fast, deterministic tests let changes be made safely.
