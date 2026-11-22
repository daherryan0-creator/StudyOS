/** Deterministic answer verification: units, s.f., symbolic equivalence, roots, hidden tags. */
import { describe, expect, it } from "vitest";
import {
  detectKind,
  extractReferenceTags,
  overallVerdict,
  parseQuantity,
  referenceArithmetic,
  sigFigs,
  slipHint,
  streamSafeText,
  verifyAnswer,
  type ReferenceAnswer,
} from "../src/server/verify/answers";

const tutor = (r: Partial<ReferenceAnswer>): ReferenceAnswer => ({ part: "", kind: "numeric", value: "", source: "tutor", ...r });
const key = (r: Partial<ReferenceAnswer>): ReferenceAnswer => ({ ...tutor(r), source: "student" });

// Orbital speed at 400 km: v = sqrt(g0 R^2 / (R + h)), g0 = 9.81, R = 6400 km.
const ORBIT = tutor({ value: "7.69 km/s", check: "expr: sqrt(9.81 m/s^2 * (6400 km)^2 / (6800 km))", sf: 3 });

describe("reading answers", () => {
  it("reads values with units written in many ways", () => {
    for (const s of ["7.69 km/s", "7690 m/s", "7.69 × 10^3 m s^-1", "7.69x10^3 m s⁻¹", "v = 7.69e3 m/s", "$7.69 \\times 10^{3}\\,\\mathrm{m\\,s^{-1}}$"]) {
      const q = parseQuantity(s);
      expect(q?.unit?.toNumber("m/s"), s).toBeCloseTo(7690, 0);
    }
    expect(parseQuantity("pi/3 rad")?.unit?.toNumber("rad")).toBeCloseTo(Math.PI / 3);
    expect(parseQuantity("\\frac{3}{4}")?.value).toBe(0.75);
    expect(parseQuantity("-286 kJ mol⁻¹")?.unit?.toNumber("J/mol")).toBe(-286000);
    expect(parseQuantity("banana split")).toBeNull();
  });

  it("counts significant figures the way exams do", () => {
    expect(["7.69", "0.00250", "7700", "7.0e3", "3", "0.5"].map(sigFigs)).toEqual([3, 3, 2, 2, 1, 1]);
  });
});

describe("numeric answers", () => {
  it("accepts correct values in any unit or form, within rounding", () => {
    expect(referenceArithmetic(ORBIT)).toBe(true);
    for (const s of ["7.69 km/s", "7690 m s^-1", "7.7 × 10^3 m/s", "7.687 km s⁻¹"]) {
      const c = verifyAnswer(s, ORBIT);
      expect(c.verdict, s).toBe("correct");
      expect(c.referenceChecked).toBe(true);
    }
  });

  it("marks a wrong value incorrect only when the reference was checked; otherwise flags it", () => {
    // Classic error: using h instead of R + h.
    expect(verifyAnswer("31.4 km/s", ORBIT)).toMatchObject({ verdict: "incorrect" });
    const unchecked = tutor({ value: "7.69 km/s", sf: 3 });
    const r = verifyAnswer("31.4 km/s", unchecked);
    expect(r.verdict).toBe("review");
    expect(r.reasons.join(" ")).toMatch(/flagged for review, not marked wrong/);
    expect(verifyAnswer("31.4 km/s", key({ value: "7.69 km/s" })).verdict).toBe("incorrect");
  });

  it("flags rather than fails: missing units, 1 s.f., unreadable input, a doubtful reference", () => {
    expect(verifyAnswer("7690", ORBIT)).toMatchObject({ verdict: "review" });
    expect(verifyAnswer("7690", ORBIT).reasons[0]).toMatch(/no unit/);
    expect(verifyAnswer("8 km/s", ORBIT).verdict).toBe("review");
    expect(verifyAnswer("about seven", ORBIT).verdict).toBe("review");
    const bad = tutor({ value: "7.20 km/s", check: "expr: sqrt(9.81 m/s^2 * (6400 km)^2 / (6800 km))" });
    expect(referenceArithmetic(bad)).toBe(false);
    expect(verifyAnswer("7.20 km/s", bad).verdict).toBe("review");
  });

  it("catches a unit of the wrong kind", () => {
    expect(verifyAnswer("7.69 km", ORBIT)).toMatchObject({ verdict: "incorrect" });
    expect(verifyAnswer("7.69 km", tutor({ value: "7.69 km/s" })).verdict).toBe("review");
  });

  it("handles chemistry quantities", () => {
    const dH = key({ value: "-286 kJ mol^-1" });
    expect(verifyAnswer("-286000 J/mol", dH).verdict).toBe("correct");
    expect(verifyAnswer("+286 kJ mol⁻¹", dH).verdict).toBe("incorrect"); // sign error
    expect(verifyAnswer("0.0250 mol dm^-3", key({ value: "0.025 mol dm^-3" })).verdict).toBe("correct");
  });
});

describe("symbolic answers", () => {
  it("checks derivatives by calculation, accepting equivalent forms", () => {
    const ref = tutor({ kind: "expression", value: "", check: "derivative: sin(x^3)" });
    expect(verifyAnswer("3x^2 cos(x^3)", ref)).toMatchObject({ verdict: "correct", referenceChecked: true });
    expect(verifyAnswer("cos(x^3) \\cdot 3x^{2}", ref).verdict).toBe("correct");
    expect(verifyAnswer("cos(x^3)", ref).verdict).toBe("incorrect");
  });

  it("checks integrals by differentiating the answer and reminds about + c", () => {
    const ref = tutor({ kind: "expression", value: "", check: "integral: x e^(2x)" });
    const ok = verifyAnswer("\\frac{1}{2}x e^{2x} - \\frac{1}{4}e^{2x} + c", ref);
    expect(ok.verdict).toBe("correct");
    const noC = verifyAnswer("(1/2)x e^(2x) - (1/4)e^(2x)", ref);
    expect(noC.verdict).toBe("correct");
    expect(noC.reasons[0]).toMatch(/\+ c/);
    expect(verifyAnswer("(1/2)x e^(2x)", ref).verdict).toBe("incorrect");
  });

  it("compares expressions with a reference: equivalent forms pass, others are flagged unless from an answer key", () => {
    // Equivalent to an unchecked AI reference: flagged, never automatically correct.
    expect(verifyAnswer("2sin(x)cos(x)", tutor({ kind: "expression", value: "sin(2x)" })).verdict).toBe("review");
    expect(verifyAnswer("2sin(x)cos(x)", key({ kind: "expression", value: "sin(2x)" })).verdict).toBe("correct");
    expect(verifyAnswer("2sin(x)", tutor({ kind: "expression", value: "sin(2x)" })).verdict).toBe("review");
    expect(verifyAnswer("2sin(x)", key({ kind: "expression", value: "sin(2x)" })).verdict).toBe("incorrect");
  });
});

describe("solutions of equations", () => {
  const ref = tutor({ kind: "roots", value: "x = 2 or x = -3", check: "equation: x^2 + x - 6 = 0" });
  it("substitutes each value back in", () => {
    expect(verifyAnswer("x = -3, x = 2", ref)).toMatchObject({ verdict: "correct", referenceChecked: true });
    expect(verifyAnswer("x = 2, x = 3", ref).verdict).toBe("incorrect");
  });
  it("flags a missing solution instead of failing it", () => {
    const r = verifyAnswer("x = 2", ref);
    expect(r.verdict).toBe("review");
    expect(r.reasons[0]).toMatch(/missing/);
  });
});

describe("caution with AI references", () => {
  it("never marks correct against an unchecked tutor reference", () => {
    const r = verifyAnswer("7.69 km/s", tutor({ value: "7.69 km/s", sf: 3 }));
    expect(r.verdict).toBe("review");
    expect(r.reasons[0]).toMatch(/didn't give a calculation/);
    expect(verifyAnswer("x = 2, x = -3", tutor({ kind: "roots", value: "2, -3" })).verdict).toBe("review");
    expect(verifyAnswer("x = 2, x = -3", tutor({ kind: "roots", value: "2, -3", check: "equation: x^2 + x - 6 = 0" })).verdict).toBe("correct");
  });

  it("guides written answers with marking points but never marks them", () => {
    const def = tutor({
      kind: "text",
      value: "work done per unit mass bringing a small mass from infinity",
      points: ["work done per unit mass", "from infinity to the point"],
    });
    const r = verifyAnswer("The work done per unit mass to bring a small test mass to the point", def);
    expect(r.verdict).toBe("review");
    expect(r.reasons.join(" ")).toMatch(/Seems to mention: work done per unit mass/);
    expect(r.reasons.join(" ")).toMatch(/Check you've covered: from infinity/);
    expect(r.reasons.join(" ")).toMatch(/not official marking/);
  });
});

describe("chemistry notation", () => {
  it("reads M, dm3 and cm3 shorthand", () => {
    expect(verifyAnswer("0.100 M", key({ value: "0.100 mol dm^-3" })).verdict).toBe("correct");
    expect(verifyAnswer("25.0 cm3", key({ value: "0.0250 dm3" })).verdict).toBe("correct");
    expect(verifyAnswer("2.50 MJ", key({ value: "2500 kJ" })).verdict).toBe("correct");
  });
});

describe("likely slips", () => {
  it("names a missing ½, a power of ten or a sign error from the ratio alone", () => {
    expect(slipHint(8.53e9, 4.27e9)).toMatch(/factor of ½/);
    expect(slipHint(7.69, 7690)).toMatch(/10\^-3/);
    expect(slipHint(286, -286)).toMatch(/sign/);
    expect(slipHint(5.1, 4.27)).toBeNull();
    expect(verifyAnswer("8.53 × 10^9 J", key({ value: "4.27 × 10^9 J" })).reasons.join(" ")).toMatch(/twice the answer/);
  });
});

describe("answer keys typed by the student", () => {
  it("are recognised by kind", () => {
    expect(["x = 2, -3", "4.27e9 J", "(1/2)e^(2x)", "because it is attractive"].map(detectKind)).toEqual(["roots", "numeric", "expression", "text"]);
  });
});

describe("text answers and overall verdicts", () => {
  it("never auto-marks written explanations", () => {
    expect(verifyAnswer("Because work is done by the field", tutor({ kind: "text", value: "zero at infinity" })).verdict).toBe("review");
  });
  it("combines parts conservatively", () => {
    const c = (verdict: "correct" | "incorrect" | "review") => ({ part: "", verdict, reasons: [], referenceChecked: true });
    expect(overallVerdict([c("correct"), c("correct")])).toBe("correct");
    expect(overallVerdict([c("correct"), c("review")])).toBe("review");
    expect(overallVerdict([c("review"), c("incorrect")])).toBe("review"); // the reviewed part may be right
    expect(overallVerdict([c("correct"), c("incorrect")])).toBe("review"); // partial credit: the student's call
    expect(overallVerdict([c("incorrect"), c("incorrect")])).toBe("incorrect");
    expect(overallVerdict([])).toBe("review");
  });
});

describe("hidden reference tags", () => {
  it("are removed from what the student sees and parsed for checking", () => {
    const reply =
      'Here is your question: (a) Find v. [3]\n<answer part="a" kind="numeric" value="7.69 km/s" check="expr: sqrt(9.81 m/s^2 * (6400 km)^2 / (6800 km))" sf="3"/>\n<answer part="b" kind="expression" var="t" check="derivative: t^3"/>';
    const { content, refs } = extractReferenceTags(reply);
    expect(content).toBe("Here is your question: (a) Find v. [3]");
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({ part: "a", kind: "numeric", sf: 3, source: "tutor" });
    expect(refs[1]).toMatchObject({ part: "b", kind: "expression", variable: "t" });
    expect(extractReferenceTags('Question text <answer part="a" value="7').content).toBe("Question text");
  });
  it("are never streamed, even part-way through a tag", () => {
    expect(streamSafeText("Find v. [3]\n<ans")).toBe("Find v. [3]\n");
    expect(streamSafeText('Find v. <answer value="7.69 km/s"/> more')).toBe("Find v. ");
    expect(streamSafeText("x < 3 and y")).toBe("x < 3 and y");
  });
});
