/**
 * Demo data: builds a separate, throwaway database in ./demo-data filled with ORIGINAL
 * sample content (outlines, progress, exams, sessions, mistakes, flashcards, a note and
 * a short class-notes document), so StudyOS can be shown or screenshotted without any
 * private or copyrighted material. It never touches ./data.
 *
 *   npm run demo        # rebuild demo-data, then start the app on it
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createApp } from "../src/server/app";
import { openDatabase } from "../src/server/db/client";
import { ensureCambridgePapers, seedIfEmpty } from "../src/server/db/seed";
import { addDays, todayISO } from "../src/shared/domain";
import type { CourseDetail, CourseSummary } from "../src/shared/api";

const ROOT = resolve(import.meta.dirname, "..");
const DIR = resolve(ROOT, "demo-data");
const MARK = resolve(DIR, ".studyos-demo");
if (existsSync(DIR)) {
  if (!existsSync(MARK)) throw new Error(`${DIR} exists but isn't a StudyOS demo folder; not touching it.`);
  rmSync(DIR, { recursive: true });
}
mkdirSync(DIR, { recursive: true });
writeFileSync(MARK, "Demo data made by scripts/demo.ts. Safe to delete.\n");

const db = openDatabase(resolve(DIR, "studyos.db"));
seedIfEmpty(db);
ensureCambridgePapers(db);
const app = createApp({ db, dataDir: DIR });
const today = todayISO(new Date());

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await app.request(`/api${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

// Original outlines (headings written for this demo, not copied from any syllabus or book).
const OUTLINES: Record<string, string> = {
  "Calculus II": `Limits and continuity
  - Limits from graphs and tables
  - Limits at infinity and asymptotes
  - Continuity and the intermediate value theorem
Differentiation
  - The derivative as a rate of change
  - Product, quotient and chain rules
  - Implicit differentiation
  - Derivatives of exponential and logarithmic functions
Applications of derivatives
  - Related rates
  - Maxima, minima and optimisation
  - Curve sketching with the first and second derivative
Integration
  - Antiderivatives and indefinite integrals
  - Integration by substitution
  - Integration by parts
  - The fundamental theorem of calculus
Applications of integrals
  - Area between curves
  - Volumes of revolution
  - Average value of a function`,
  Physics: `Kinematics
  - Displacement, velocity and acceleration
  - Motion graphs
  - Equations of uniformly accelerated motion
  - Projectile motion
Forces and Newton's laws
  - Free-body diagrams
  - Newton's second law in one and two dimensions
  - Friction and inclined planes
Work, energy and power
  - Work done by a force
  - Kinetic and potential energy
  - Conservation of energy
  - Power and efficiency
Modern physics
  - Blackbody radiation
  - The photoelectric effect
  - Wave–particle duality
  - Energy levels and spectra`,
  Chemistry: `Chemical equilibrium
  - Dynamic equilibrium
  - Le Chatelier's principle
  - The equilibrium constant Kc
Acids and bases
  - Brønsted–Lowry acids and bases
  - pH of strong and weak acids
  - Buffer solutions
Transition elements
  - Electronic configurations
  - Complex ions and ligands
  - Colour and oxidation states`,
  Economics: `Demand and supply
  - The law of demand
  - Shifts versus movements along a curve
  - Market equilibrium
Elasticity
  - Price elasticity of demand
  - Elasticity and total revenue
  - Income and cross elasticity
Market failure
  - Externalities
  - Public goods
  - Government intervention`,
  English: `Poetry
  - Imagery and figurative language
  - Structure and form
Prose
  - Narrative voice
  - Characterisation
Writing
  - Argumentative essays
  - Analytical paragraphs`,
};

const summaries = await call<CourseSummary[]>("GET", "/courses");
const byName = (name: string, cur: string) => summaries.find((c) => c.name === name && c.curriculum === cur)!;
for (const [name, text] of Object.entries(OUTLINES)) {
  const id = byName(name, "sabis").id;
  await call("POST", `/courses/${id}/outline`, { text });
  await call("PATCH", `/courses/${id}`, { description: "" }); // drop the "import your outline" hint
}

// Progress: a believable spread, deterministic.
const STATUS_PATTERN = ["confident", "reviewing", "reviewing", "learning", "learning", "confident", "not_started", "learning", "reviewing", "not_started"] as const;
const details: CourseDetail[] = [];
for (const c of await call<CourseSummary[]>("GET", "/courses")) {
  const d = await call<CourseDetail>("GET", `/courses/${c.id}`);
  details.push(d);
  const weight = c.curriculum === "sabis" ? 1 : 0.6; // Cambridge is further from its exams
  let i = c.id;
  for (const ch of d.chapters)
    for (const t of ch.topics) {
      i++;
      const s = STATUS_PATTERN[i % STATUS_PATTERN.length]!;
      if (s === "not_started" || (weight < 1 && i % 3 === 0)) continue;
      await call("PATCH", `/topics/${t.id}`, { status: s });
    }
}
const course = (name: string, cur = "sabis") => details.find((d) => d.name === name && d.curriculum === cur)!;
const topicsOf = (d: CourseDetail, chapterIdx: number[]) => chapterIdx.flatMap((i) => d.chapters[i]?.topics.map((t) => t.id) ?? []);
const findTopic = (d: CourseDetail, title: string) => d.chapters.flatMap((c) => c.topics).find((t) => t.title.startsWith(title))!;

const physics = course("Physics");
const calculus = course("Calculus II");
const econ = course("Economics");
const camPhysics = course("Physics", "cambridge");

// A weak topic close to an exam, so "Needs attention" has something real to show.
await call("PATCH", `/topics/${findTopic(physics, "The photoelectric effect").id}`, { status: "learning" });
await call("PATCH", `/topics/${findTopic(physics, "Energy levels").id}`, { status: "not_started" });

await call("POST", "/exams", { courseId: physics.id, title: "Physics Unit Test", kind: "test", date: addDays(today, 4), topicIds: topicsOf(physics, [2, 3]) });
await call("POST", "/exams", { courseId: calculus.id, title: "Calculus Midterm", kind: "midterm", date: addDays(today, 11), topicIds: topicsOf(calculus, [1, 2, 3]) });
await call("POST", "/exams", { courseId: econ.id, title: "Economics Quiz", kind: "quiz", date: addDays(today, 18), topicIds: topicsOf(econ, [0, 1]) });
const p4 = camPhysics.papers?.find((p) => p.short === "P4");
await call("POST", "/exams", { courseId: camPhysics.id, paperId: p4?.id ?? null, title: "9702 Paper 4 mock", kind: "mock", date: addDays(today, 26), topicIds: topicsOf(camPhysics, [0, 1]) });

// Two weeks of study sessions.
const MINUTES = [45, 0, 60, 35, 90, 0, 50, 40, 75, 25, 0, 55, 70, 40];
const ROTA = [physics, calculus, econ, camPhysics, course("Chemistry")];
for (let d = 13; d >= 0; d--) {
  const m = MINUTES[13 - d]!;
  if (!m) continue;
  const c = ROTA[d % ROTA.length]!;
  const t = c.chapters[d % c.chapters.length]?.topics[0];
  await call("POST", "/sessions", { courseId: c.id, topicId: t?.id ?? null, minutes: m, date: addDays(today, -d) });
}

// Mistakes (original).
await call("POST", "/mistakes", {
  courseId: physics.id,
  topicId: findTopic(physics, "The photoelectric effect").id,
  summary: "Used the light's intensity instead of its frequency to find the electrons' maximum kinetic energy",
  detail: "Max KE depends only on frequency: KE = hf − φ. Intensity changes the number of electrons, not their energy.",
});
await call("POST", "/mistakes", {
  courseId: calculus.id,
  topicId: findTopic(calculus, "Integration by parts").id,
  summary: "Chose u = eˣ in ∫x·eˣ dx, which made the integral harder",
  detail: "Pick u to be the factor that gets simpler when differentiated (here u = x).",
});
await call("POST", "/mistakes", {
  courseId: econ.id,
  topicId: findTopic(econ, "Shifts versus").id,
  summary: "Called a price change a shift of the demand curve",
  detail: "A change in the good's own price is a movement along the curve; other factors shift it.",
});

// Show them as due today (new mistakes are first due tomorrow).
db.$client.prepare("update mistakes set next_review_on = ?").run(today);

// Flashcards (original).
await call("POST", "/flashcards", {
  courseId: physics.id,
  topicId: findTopic(physics, "The photoelectric effect").id,
  cards: [
    { front: "What does the work function φ of a metal represent?", back: "The minimum energy needed to remove an electron from the metal's surface." },
    { front: "Photoelectric equation", back: "$hf = \\varphi + KE_{max}$" },
    { front: "Why does brighter light below the threshold frequency release no electrons?", back: "Each photon still has energy $hf < \\varphi$; intensity only increases the number of photons." },
    { front: "Threshold frequency $f_0$", back: "$f_0 = \\varphi / h$, the lowest frequency that releases electrons." },
  ],
});
await call("POST", "/flashcards", {
  courseId: calculus.id,
  topicId: findTopic(calculus, "Integration by parts").id,
  cards: [
    { front: "Integration by parts formula", back: "$\\int u\\,dv = uv - \\int v\\,du$" },
    { front: "How do you choose $u$?", back: "The factor that becomes simpler when differentiated (LIATE is a useful guide)." },
    { front: "$\\int x e^{x}\\,dx$", back: "$x e^{x} - e^{x} + C$" },
    { front: "Chain rule", back: "$\\frac{d}{dx} f(g(x)) = f'(g(x))\\,g'(x)$" },
  ],
});

// A hand-written revision note in the app's revision-guide format (original content).
const ibp = findTopic(calculus, "Integration by parts");
await call("POST", "/notes", {
  courseId: calculus.id,
  topicId: ibp.id,
  title: "Integration by parts",
  content: `# Integration by parts
Use it when the integrand is a **product** of two functions and substitution doesn't help.

## 4.3 Integration by parts

:::formula Integration by parts
$$\\int u\\,dv = uv - \\int v\\,du$$
where
- $u$: the factor you differentiate
- $dv$: the factor you integrate
Valid when: both $u$ and $v$ are differentiable on the interval.
:::

:::key Choosing u
Pick $u$ so that $du$ is *simpler* than $u$. A common order of preference: **L**ogarithms, **I**nverse trig, **A**lgebraic, **T**rig, **E**xponential.
:::

:::example ∫ x eˣ dx
1. $u = x$, so $du = dx$; $dv = e^{x}dx$, so $v = e^{x}$.
2. $\\int x e^{x}dx = x e^{x} - \\int e^{x}dx$.
3. $= x e^{x} - e^{x} + C$.
:::

:::misconception Choosing u = eˣ
Taking $u = e^{x}$ gives $\\int \\tfrac{x^2}{2} e^{x}dx$, which is harder than the original. If the new integral is worse, swap your choice.
:::

\`\`\`plot
{"fn":["x*exp(x)","x*exp(x)-exp(x)"],"x":[-3,1.5],"title":"Integrand and antiderivative","labels":["f(x) = x e^x","F(x) = x e^x − e^x"]}
\`\`\`

:::practice Try it
Find $\\int x\\ln x\\,dx$.
:::solution
$u = \\ln x$, $dv = x\\,dx$, so $v = \\tfrac{x^2}{2}$. Then $\\tfrac{x^2}{2}\\ln x - \\int \\tfrac{x}{2}dx = \\tfrac{x^2}{2}\\ln x - \\tfrac{x^2}{4} + C$.
:::
:::
`,
});

// A short class-notes document so the Library and search have something to show.
await call("POST", "/documents/text", {
  courseId: physics.id,
  chapterId: physics.chapters[3]!.id,
  title: "Modern physics — class notes (demo)",
  kind: "notes",
  source: "Demo",
  text: `The photoelectric effect
Light shining on a clean metal surface can release electrons, but only if its frequency is above a threshold frequency f0 that depends on the metal.
Each photon has energy E = hf. One photon gives all its energy to one electron. The work function φ is the minimum energy needed to free an electron, so the maximum kinetic energy of the emitted electrons is KEmax = hf − φ.
Increasing the intensity increases the number of photons per second, and so the current, but not the maximum kinetic energy.

Energy levels
Electrons in an atom can only have certain energies. When an electron drops from a higher level to a lower one, it emits a photon with energy equal to the difference: hf = E2 − E1. This is why each element has its own line spectrum.`,
});

db.$client.close();
console.log(`Demo data ready in ${DIR}`);
