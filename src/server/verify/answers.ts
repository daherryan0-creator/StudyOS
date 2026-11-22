/**
 * Deterministic answer verification (mathjs, on this Mac). Never trusts a model's
 * verdict: a student's final answer is compared with a reference by calculation.
 *
 * - numeric: values with units; unit conversion, dimension check, tolerance from
 *   significant figures; a reference may carry `check="expr: …"` (a calculation from
 *   the givens) which is evaluated to confirm the reference's own arithmetic.
 * - expression: symbolic equivalence by evaluating both at sample points; with
 *   `check="derivative: f"` / `check="integral: f"` the answer is checked against
 *   mathjs's own derivative, needing no trusted reference at all.
 * - roots: a set of values; with `check="equation: lhs = rhs"` each value is
 *   substituted back in.
 * - text: explanations can't be checked by calculation: always "review".
 *
 * Verdicts: "correct", "incorrect" or "review". Anything uncertain (unreadable input,
 * a reference whose arithmetic doesn't check out, disagreement with an unchecked tutor
 * reference, a missing unit, 1 s.f.) is "review", never "incorrect".
 */
import { all, create, type MathNode, type Unit } from "mathjs";

const math = create(all!, { number: "number" });
// Chemistry: "M" is mol dm^-3 (prefixed units like MJ still mean mega-).
math.createUnit("M", "1 mol/dm^3");

export type ReferenceKind = "numeric" | "expression" | "roots" | "text";
export interface ReferenceAnswer {
  part: string;
  kind: ReferenceKind;
  /** The reference answer as written, e.g. "7.69 km/s", "3x^2 cos(x^3)", "2, -3". */
  value: string;
  /** Optional independent check: "expr: …", "derivative: f", "integral: f", "equation: lhs = rhs". */
  check?: string;
  /** Variable for expression/roots answers (default x). */
  variable?: string;
  /** Significant figures the reference is quoted to (numeric). */
  sf?: number;
  /** Marking points for written answers (definitions, explanations, methods), e.g. ["work done per unit mass", "from infinity"]. */
  points?: string[];
  /** Who supplied it: the tutor (model output) or the student (answer key / mark scheme). */
  source: "tutor" | "student";
}

export type Verdict = "correct" | "incorrect" | "review";
export interface PartCheck {
  part: string;
  verdict: Verdict;
  /** Plain-language reasons shown to the student. */
  reasons: string[];
  /** Whether the comparison rested on something independently confirmed (calculation or the student's answer key). */
  referenceChecked: boolean;
}

// ------------------------------------------------------------------ parsing

const SUP: Record<string, string> = {
  "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-",
};

/** Turn typed / LaTeX / Unicode maths into mathjs syntax. */
export function normalize(input: string): string {
  let s = input
    .trim()
    .replace(/^\$+|\$+$/g, "")
    .replace(/\\,|\\;|\\!|\\ /g, " ")
    .replace(/\^\{([^{}]*)\}/g, "^($1)");
  for (let i = 0; i < 3; i++)
    s = s
      .replace(/\\(?:d|t)?frac\{([^{}]*)\}\{([^{}]*)\}/g, "(($1)/($2))")
      .replace(/\\sqrt\[([^\]]*)\]\{([^{}]*)\}/g, "nthRoot($2,$1)")
      .replace(/\\sqrt\{([^{}]*)\}/g, "sqrt($1)");
  s = s
    .replace(/\\left|\\right|\\displaystyle|\\,|\\;|\\!|\\ /g, " ")
    .replace(/\\(?:text|mathrm|operatorname|mathit)\{([^{}]*)\}/g, " $1 ")
    .replace(/\\(times|cdot)/g, "*")
    .replace(/\\div/g, "/")
    .replace(/\\pi/g, "pi")
    .replace(/\\(sin|cos|tan|sec|csc|cot|ln|log|exp|arcsin|arccos|arctan)\b/g, "$1")
    .replace(/\\theta/g, "theta")
    .replace(/\\(?:mu|micro)/g, "u")
    .replace(/\\Omega/g, "ohm")
    .replace(/\^\{([^{}]*)\}/g, "^($1)")
    .replace(/[{}]/g, (c) => (c === "{" ? "(" : ")"));
  s = s
    .replace(/[×·⋅]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–]/g, "-")
    .replace(/π/g, "pi")
    .replace(/√\s*\(/g, "sqrt(")
    .replace(/√\s*([0-9.a-z]+)/gi, "sqrt($1)")
    .replace(/Ω/g, "ohm")
    .replace(/[μµ]/g, "u")
    .replace(/°\s*C\b/g, "degC")
    .replace(/°/g, " deg")
    .replace(/([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (m) => "^" + [...m].map((c) => SUP[c]).join(""));
  s = s.replace(/(\d)\s*[xX]\s*10\s*\^/g, "$1*10^"); // 7.7 x 10^3
  s = s.replace(/\b(dm|cm|mm|km|m)([23])\b/g, "$1^$2"); // dm3, cm3, m2 (unit shorthand)
  s = s.replace(/\bln\s*\(/g, "log("); // natural log
  return s.replace(/\s+/g, " ").trim();
}

/** Drop a leading "v =" / "answer:" label. */
function stripLabel(s: string): string {
  return s
    .replace(/^\s*(?:answer|ans)\s*[:=]\s*/i, "")
    .replace(/^\s*[A-Za-z][A-Za-z0-9_]*(?:\s*\([^)]*\))?\s*(?:'|′)?\s*=\s*(?=[^=]+$)/, "");
}

/** Significant figures of the first number written in a string (null if none). */
export function sigFigs(raw: string): number | null {
  const m = /(\d*\.?\d+)/.exec(stripLabel(raw));
  if (!m) return null;
  let digits = m[1]!;
  const hasPoint = digits.includes(".");
  digits = digits.replace(".", "").replace(/^0+/, "");
  if (!digits) return 1;
  if (!hasPoint) digits = digits.replace(/0+$/, "") || "0"; // trailing zeros of an integer are ambiguous: not counted
  return digits.length;
}

interface Quantity {
  /** Magnitude (when unit is null). */
  value: number;
  unit: Unit | null;
}

const isDimensionless = (u: Unit) => u.dimensions.every((d) => d === 0);

/**
 * Parse "value [unit]". The unit is split off first so "pi/3 rad" and "2/3 m" mean what
 * they say. Returns null when it can't be read.
 */
export function parseQuantity(raw: string): Quantity | null {
  const s = normalize(stripLabel(raw)).replace(/(\d)([a-zA-Z])/g, (_m, d: string, c: string) => (c === "e" || c === "E" ? `${d}${c}` : `${d} ${c}`));
  const tokens = s.split(" ");
  for (let k = tokens.length; k >= 1; k--) {
    const num = tokens.slice(0, k).join(" ");
    const unit = tokens.slice(k).join(" ");
    let n: unknown;
    try {
      n = math.evaluate(num);
    } catch {
      continue;
    }
    if (typeof n !== "number" || !Number.isFinite(n)) continue;
    if (!unit) return { value: n, unit: null };
    try {
      const u = math.evaluate(`1 ${unit}`);
      if (math.isUnit(u)) return { value: n, unit: math.multiply(u as Unit, n) as Unit };
    } catch {
      /* try a shorter number part */
    }
  }
  // Last resort: the whole thing as one unit expression, e.g. "7.69*10^3 m/s".
  try {
    const whole = math.evaluate(s);
    if (math.isUnit(whole)) return { value: NaN, unit: whole as Unit };
  } catch {
    /* unreadable */
  }
  return null;
}

/** Magnitude of q in like's units; null when the dimensions differ. */
function valueIn(q: Quantity, like: Quantity): number | null {
  if (!q.unit && !like.unit) return q.value;
  if (q.unit && like.unit) {
    if (!q.unit.equalBase(like.unit)) return null;
    return q.unit.toNumber(like.unit.formatUnits()) as number;
  }
  if (q.unit) return isDimensionless(q.unit) ? (q.unit.toNumber() as number) : null;
  return q.value; // bare number compared with a unit: compared as a number in that unit
}

const magnitude = (q: Quantity) => (q.unit ? (q.unit.toNumber(q.unit.formatUnits()) as number) : q.value);

/** Half a unit in the last significant place of x at n s.f. */
function halfUlp(x: number, n: number): number {
  if (x === 0) return 0.5 * 10 ** -n;
  const exp = Math.floor(Math.log10(Math.abs(x)));
  return 0.5 * 10 ** (exp - n + 1);
}

// ------------------------------------------------------------- numeric checks

function exprOf(ref: ReferenceAnswer): string | null {
  return /^\s*expr\s*:\s*(.+)$/i.exec(ref.check ?? "")?.[1] ?? null;
}

/** Evaluate a reference's "expr: …": the exact value in the reference's units, or null if unreadable. */
function referenceExact(ref: ReferenceAnswer, r: Quantity): number | null {
  const e = exprOf(ref);
  if (!e) return null;
  try {
    const v = math.evaluate(normalize(e));
    const q: Quantity | null = typeof v === "number" ? { value: v, unit: null } : math.isUnit(v) ? { value: NaN, unit: v as Unit } : null;
    if (!q) return null;
    const x = valueIn(q, r);
    return x !== null && Number.isFinite(x) ? x : null;
  } catch {
    return null;
  }
}

/** true/false when the reference's own calculation confirms/contradicts its value; null without a readable check. */
export function referenceArithmetic(ref: ReferenceAnswer): boolean | null {
  const r = parseQuantity(ref.value);
  if (!r || !exprOf(ref)) return null;
  const exact = referenceExact(ref, r);
  if (exact === null) return false;
  const n = ref.sf ?? sigFigs(ref.value) ?? 3;
  const rv = magnitude(r);
  return Math.abs(exact - rv) <= halfUlp(rv, n) * 1.0001 + 1e-12;
}

function checkNumeric(student: string, ref: ReferenceAnswer): PartCheck {
  const reasons: string[] = [];
  const out = (verdict: Verdict, referenceChecked: boolean): PartCheck => ({ part: ref.part, verdict, reasons, referenceChecked });
  const r = parseQuantity(ref.value);
  if (!r) {
    reasons.push("The reference answer couldn't be read as a number, so this needs checking by eye.");
    return out("review", false);
  }
  const arithmetic = referenceArithmetic(ref);
  const checked = ref.source === "student" || arithmetic === true;
  if (arithmetic === false) reasons.push("The tutor's reference answer doesn't match its own calculation, so it isn't trusted.");
  const s = parseQuantity(student);
  if (!s) {
    reasons.push("Your answer couldn't be read as a number. Write it like 7.69 km/s or 7.69 × 10^3 m s^-1.");
    return out("review", checked);
  }
  if (s.unit && r.unit && !s.unit.equalBase(r.unit)) {
    reasons.push(`Your unit (${s.unit.formatUnits()}) measures a different kind of quantity from the answer's (${r.unit.formatUnits()}).`);
    return out(checked ? "incorrect" : "review", checked);
  }
  const rv = (arithmetic === true ? referenceExact(ref, r) : null) ?? magnitude(r);
  const sv = valueIn(s, r);
  if (sv === null || !Number.isFinite(sv)) {
    reasons.push("Your answer couldn't be converted to the answer's units.");
    return out("review", checked);
  }
  const sSf = sigFigs(student);
  const rSf = ref.sf ?? sigFigs(ref.value) ?? 3;
  // Accept rounding at whichever precision is coarser (yours or the reference's).
  const tol = Math.max(halfUlp(rv, rSf), sSf ? halfUlp(rv, sSf) : 0) * 1.0001 + Math.abs(rv) * 1e-9;
  const close = Math.abs(sv - rv) <= tol;
  const missingUnit = !!r.unit && !s.unit && !isDimensionless(r.unit);
  if (missingUnit && !close) {
    // A bare number may be in SI units rather than the reference's: never mark it wrong.
    const si = r.unit!.toSI();
    const rSi = (si.toNumber(si.formatUnits()) as number) * (rv / magnitude(r));
    const okSi = Math.abs(s.value - rSi) <= Math.max(halfUlp(rSi, rSf), sSf ? halfUlp(rSi, sSf) : 0) * 1.0001;
    reasons.push(
      okSi
        ? `The value is right in ${si.formatUnits()} but has no unit. Exams usually require it.`
        : `No unit given, and the number doesn't match in ${r.unit!.formatUnits()} or ${si.formatUnits()}. Add the unit you used.`,
    );
    return out("review", checked);
  }

  if (!close) {
    if (Math.abs(sv - rv) <= Math.abs(rv) * 0.02) reasons.push("Close, but not within rounding of the answer: check your rounding or an intermediate value.");
    else {
      reasons.push("This value doesn't match the answer.");
      const hint = slipHint(sv, rv);
      if (hint) reasons.push(hint);
    }
    if (!checked) reasons.push("The tutor's reference wasn't independently checked, so this is flagged for review, not marked wrong.");
    return out(checked ? "incorrect" : "review", checked);
  }
  if (missingUnit) {
    reasons.push(`The value is right in ${r.unit!.formatUnits()} but has no unit. Exams usually require it.`);
    return out("review", checked);
  }
  if (sSf !== null && sSf < 2 && Math.abs(sv - rv) > Math.abs(rv) * 1e-9) {
    reasons.push("You gave 1 significant figure; A-Level answers usually need 2–3. The value is right to that precision.");
    return out("review", checked);
  }
  if (sSf !== null && rSf >= 3 && sSf < rSf - 1) reasons.push(`Note: you gave ${sSf} s.f.; the answer is quoted to ${rSf}.`);
  if (arithmetic === false) {
    reasons.push("Your answer matches that reference, but since the reference is doubtful, check it against the working.");
    return out("review", false);
  }
  if (!checked) {
    reasons.push(
      "Matches the tutor's answer, but the tutor didn't give a calculation StudyOS could re-check, so confirm it against the working or a mark scheme.",
    );
    return out("review", false);
  }
  reasons.push(ref.source === "student" ? "Matches your answer key." : "Matches the reference, whose calculation was re-checked.");
  return out("correct", checked);
}

/** A likely slip, from the ratio of the student's value to the correct one (null if nothing stands out). */
export function slipHint(student: number, correct: number): string | null {
  if (!correct || !student) return null;
  const ratio = student / correct;
  const near = (x: number, t: number) => Math.abs(x / t - 1) < 0.01;
  if (near(ratio, -1)) return "It has the right size but the wrong sign: check the direction or sign convention.";
  for (const [f, text] of [
    [2, "It's exactly twice the answer: look for a missing factor of ½ (e.g. in ½mv², ½GMm/r or an average)."],
    [0.5, "It's exactly half the answer: look for a factor of 2 you dropped, or a ½ you shouldn't have used."],
    [Math.PI, "It's π times the answer: check where π belongs."],
    [1 / Math.PI, "It's the answer divided by π: check where π belongs."],
  ] as const)
    if (near(ratio, f)) return text;
  const p = Math.log10(Math.abs(ratio));
  if (Math.abs(p - Math.round(p)) < 0.004 && Math.round(p) !== 0)
    return `It's off by a factor of 10^${Math.round(p)}: check unit prefixes (km, g, cm, dm³…) and powers of ten.`;
  return null;
}

// ---------------------------------------------------------- symbolic checks

const SAMPLE_POINTS = [0.37, 0.81, 1.23, 1.71, 2.29, -0.53, -1.17, 2.83, 0.29, 3.11];

function parseExpr(raw: string): MathNode | null {
  try {
    const s = normalize(stripLabel(raw))
      .replace(/\+\s*[cCkK]\s*$/, "") // an arbitrary constant
      .replace(/(\d)\s*([a-zA-Z(])/g, (_m, d: string, c: string) => (c === "e" ? `${d}*e` : `${d}*${c}`)); // 3x -> 3*x
    return math.parse(s);
  } catch {
    return null;
  }
}

/** Equal at every sample point (or differing by one constant). null if too few points could be evaluated. */
function equivalent(a: MathNode, b: MathNode, variable: string, uptoConstant = false): boolean | null {
  let ca, cb;
  try {
    ca = a.compile();
    cb = b.compile();
  } catch {
    return null;
  }
  const diffs: number[] = [];
  for (const x of SAMPLE_POINTS) {
    try {
      const va = ca.evaluate({ [variable]: x });
      const vb = cb.evaluate({ [variable]: x });
      if (typeof va !== "number" || typeof vb !== "number" || !Number.isFinite(va) || !Number.isFinite(vb)) continue;
      diffs.push(va - vb);
      if (!uptoConstant && Math.abs(va - vb) > 1e-7 * Math.max(1, Math.abs(va), Math.abs(vb))) return false;
    } catch {
      /* outside the domain: skip this point */
    }
  }
  if (diffs.length < 6) return null; // too few points in the domain to be sure
  if (!uptoConstant) return true;
  const c = diffs[0]!;
  return diffs.every((d) => Math.abs(d - c) <= 1e-7 * Math.max(1, Math.abs(c)));
}

function checkExpression(student: string, ref: ReferenceAnswer): PartCheck {
  const reasons: string[] = [];
  const v = ref.variable || "x";
  const out = (verdict: Verdict, referenceChecked: boolean): PartCheck => ({ part: ref.part, verdict, reasons, referenceChecked });
  const s = parseExpr(student);
  if (!s) {
    reasons.push("Your answer couldn't be read as an expression. Write it like 3x^2 cos(x^3) or (1/2)e^(2x).");
    return out("review", false);
  }
  const check = /^\s*(derivative|integral)\s*:\s*(.+)$/i.exec(ref.check ?? "");
  if (check) {
    const f = parseExpr(check[2]!);
    if (f) {
      try {
        if (check[1]!.toLowerCase() === "derivative") {
          const eq = equivalent(s, math.derivative(f, v), v);
          if (eq !== null) {
            reasons.push(eq ? "Checked by calculation: this is the derivative." : "Checked by calculation: this isn't the derivative.");
            return out(eq ? "correct" : "incorrect", true);
          }
        } else {
          const eq = equivalent(math.derivative(s, v), f, v);
          if (eq !== null) {
            if (!eq) reasons.push("Checked by calculation: differentiating your answer doesn't give the integrand.");
            else if (!/\+\s*[cCkK]\s*$/.test(student.trim()))
              reasons.push("Checked by calculation: differentiating your answer gives the integrand. Add + c for an indefinite integral.");
            else reasons.push("Checked by calculation: differentiating your answer gives the integrand.");
            return out(eq ? "correct" : "incorrect", true);
          }
        }
      } catch {
        /* fall back to the reference below */
      }
    }
  }
  const r = parseExpr(ref.value);
  if (!r) {
    reasons.push("The reference couldn't be read, so this needs checking by eye.");
    return out("review", false);
  }
  const checked = ref.source === "student";
  const eq = equivalent(s, r, v);
  if (eq === null) {
    reasons.push("Couldn't evaluate the expressions to compare them.");
    return out("review", checked);
  }
  if (eq) {
    if (!checked) {
      reasons.push("Equivalent to the tutor's answer, but that answer couldn't be independently checked: confirm it against the working.");
      return out("review", false);
    }
    reasons.push("Equivalent to your answer key.");
    return out("correct", checked);
  }
  reasons.push("Not equivalent to the reference expression.");
  if (!checked) reasons.push("The tutor's reference wasn't independently checked, so this is flagged for review, not marked wrong.");
  return out(checked ? "incorrect" : "review", checked);
}

function splitValues(raw: string): string[] {
  return normalize(raw)
    .replace(/\b[a-zA-Z]\s*=\s*/g, "")
    .split(/\s*(?:,|;|\bor\b|\band\b)\s*/i)
    .map((t) => t.trim())
    .filter(Boolean);
}

function checkRoots(student: string, ref: ReferenceAnswer): PartCheck {
  const reasons: string[] = [];
  const v = ref.variable || "x";
  const out = (verdict: Verdict, referenceChecked: boolean): PartCheck => ({ part: ref.part, verdict, reasons, referenceChecked });
  const num = (t: string) => {
    try {
      const x = math.evaluate(t);
      return typeof x === "number" && Number.isFinite(x) ? x : null;
    } catch {
      return null;
    }
  };
  const sv = splitValues(student).map(num);
  if (!sv.length || sv.some((x) => x === null)) {
    reasons.push("Your values couldn't be read. Write them like x = 2 or x = -3.");
    return out("review", false);
  }
  const svals = sv as number[];
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(b));
  // Independent check: substitute each value into the equation.
  const eqm = /^\s*equation\s*:\s*(.+?)\s*=\s*(.+)$/i.exec(ref.check ?? "");
  let satisfy: boolean[] | null = null;
  if (eqm) {
    const l = parseExpr(eqm[1]!);
    const r = parseExpr(eqm[2]!);
    if (l && r) {
      try {
        const cl = l.compile();
        const cr = r.compile();
        satisfy = svals.map((x) => {
          const a = cl.evaluate({ [v]: x }) as number;
          const b = cr.evaluate({ [v]: x }) as number;
          return Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a), Math.abs(b));
        });
      } catch {
        satisfy = null;
      }
    }
  }
  if (satisfy?.some((x) => !x)) {
    reasons.push("Checked by substitution: at least one of your values doesn't satisfy the equation.");
    return out("incorrect", true);
  }
  const rv = splitValues(ref.value).map(num);
  const refOk = rv.length > 0 && rv.every((x) => x !== null);
  if (refOk) {
    const rvals = rv as number[];
    const refChecked = ref.source === "student" || !!satisfy;
    const missing = rvals.filter((r) => !svals.some((s) => close(s, r)));
    const extra = svals.filter((s) => !rvals.some((r) => close(s, r)));
    if (!missing.length && !extra.length) {
      if (!refChecked) {
        reasons.push("Matches the tutor's values, but they couldn't be checked by substitution: confirm against the working.");
        return out("review", false);
      }
      reasons.push(satisfy ? "Checked by substitution, and you found every solution." : "Matches your answer key.");
      return out("correct", true);
    }
    if (satisfy && missing.length && !extra.length) {
      reasons.push(`Your values are right, but ${missing.length} solution${missing.length > 1 ? "s are" : " is"} missing (check the range, or a factor you divided by).`);
      return out(ref.source === "student" ? "incorrect" : "review", ref.source === "student");
    }
    reasons.push("These values don't match the reference.");
    if (ref.source !== "student") reasons.push("The reference wasn't independently checked, so this is flagged for review.");
    return out(ref.source === "student" ? "incorrect" : "review", ref.source === "student");
  }
  if (satisfy) {
    reasons.push("Each value satisfies the equation, but without a reference it isn't known whether any are missing.");
    return out("review", false);
  }
  reasons.push("Couldn't check these values.");
  return out("review", false);
}

/** Guess the kind of a student-typed answer key: "x = 2, -3" → roots, "7.7 km/s" → numeric, "(1/2)e^(2x)" → expression. */
export function detectKind(value: string): ReferenceKind {
  if (/^\s*[a-z]\s*=.*(,|;|\bor\b)/i.test(value)) return "roots";
  if (parseQuantity(value)) return "numeric";
  const node = parseExpr(value);
  if (!node) return "text";
  // Words read as implicit multiplication ("because it is…"): only single letters, constants and functions count.
  const KNOWN = new Set(["e", "pi", "theta", "sqrt", "sin", "cos", "tan", "sec", "csc", "cot", "log", "exp", "asin", "acos", "atan", "abs", "nthRoot"]);
  const symbols = node.filter((n) => (n as { isSymbolNode?: boolean }).isSymbolNode === true).map((n) => (n as unknown as { name: string }).name);
  return symbols.every((n) => n.length === 1 || KNOWN.has(n)) ? "expression" : "text";
}

const STOP = new Set("the a an of to in on at by for from and or is are be it its this that with as which per into when".split(" "));
const stems = (t: string) =>
  new Set(
    t
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => w.slice(0, 5)),
  );

/** Which marking points a written answer seems to mention. A guide for the student, never a mark. */
export function writtenAnswerReasons(student: string, ref: ReferenceAnswer): string[] {
  const out = ["Written answers (definitions, explanations, methods) aren't marked automatically: compare with the model answer or mark scheme."];
  const points = (ref.points ?? []).map((p) => p.trim()).filter(Boolean);
  if (!points.length) return out;
  const have = stems(student);
  const covered: string[] = [];
  const missing: string[] = [];
  for (const p of points) {
    const need = [...stems(p)];
    const hit = need.filter((w) => have.has(w)).length;
    (need.length && hit / need.length >= 0.67 ? covered : missing).push(p);
  }
  if (covered.length) out.push(`Seems to mention: ${covered.join("; ")}.`);
  if (missing.length) out.push(`Check you've covered: ${missing.join("; ")}.`);
  out.push("This is a word-match guide only, not official marking.");
  return out;
}

/** Verify one part. Never throws: anything unexpected becomes "review". */
export function verifyAnswer(student: string, ref: ReferenceAnswer): PartCheck {
  try {
    if (!student.trim()) return { part: ref.part, verdict: "review", reasons: ["No answer given for this part."], referenceChecked: false };
    if (ref.kind === "numeric") return checkNumeric(student, ref);
    if (ref.kind === "expression") return checkExpression(student, ref);
    if (ref.kind === "roots") return checkRoots(student, ref);
    return { part: ref.part, verdict: "review", reasons: writtenAnswerReasons(student, ref), referenceChecked: false };
  } catch {
    return { part: ref.part, verdict: "review", reasons: ["Something went wrong checking this answer, so it needs checking by eye."], referenceChecked: false };
  }
}

/**
 * Every part correct → correct; every part definitely incorrect → incorrect; anything else
 * (partly right, or a part waiting for review) → review: partial credit is the student's call.
 */
export function overallVerdict(checks: PartCheck[]): Verdict {
  if (!checks.length) return "review";
  if (checks.every((c) => c.verdict === "correct")) return "correct";
  if (checks.every((c) => c.verdict === "incorrect")) return "incorrect";
  return "review";
}

// ------------------------------------------------- hidden reference tags

const TAG_RE = /<answer\b([^>]*?)\/?>(?:\s*<\/answer>)?/gi;
const ATTR_RE = /(\w+)\s*=\s*"([^"]*)"/g;

/** Read the tutor's hidden <answer …/> tags and remove them from the visible text. */
export function extractReferenceTags(text: string): { content: string; refs: ReferenceAnswer[] } {
  const refs: ReferenceAnswer[] = [];
  const content = text.replace(TAG_RE, (_all, attrs: string) => {
    const a: Record<string, string> = {};
    for (const m of attrs.matchAll(ATTR_RE)) a[m[1]!.toLowerCase()] = m[2]!;
    const kind = (["numeric", "expression", "roots", "text"].includes(a.kind ?? "") ? a.kind : "numeric") as ReferenceKind;
    if (a.value || a.check) {
      const sf = Number(a.sf);
      refs.push({
        part: (a.part ?? "").trim().slice(0, 12),
        kind,
        value: (a.value ?? "").slice(0, 500),
        check: a.check?.slice(0, 500),
        variable: (a.var ?? a.variable)?.slice(0, 12) || undefined,
        sf: Number.isInteger(sf) && sf > 0 && sf < 10 ? sf : undefined,
        points: a.points ? a.points.split(";").map((x) => x.trim()).filter(Boolean).slice(0, 8) : undefined,
        source: "tutor",
      });
    }
    return "";
  });
  // A truncated tag at the very end must not leak either.
  return { content: content.replace(/<answer\b[^>]*$/i, "").trimEnd(), refs };
}

/**
 * The part of a partially streamed reply that can be shown: everything before the first
 * hidden tag, minus a trailing fragment that could be the start of one ("<", "<ans"…).
 */
export function streamSafeText(raw: string): string {
  const i = raw.search(/<answer\b/i);
  let s = i >= 0 ? raw.slice(0, i) : raw;
  const lt = s.lastIndexOf("<");
  if (lt >= 0 && "<answer".startsWith(s.slice(lt).toLowerCase())) s = s.slice(0, lt);
  return s;
}
