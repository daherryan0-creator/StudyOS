import { describe, expect, it } from "vitest";
import {
  addDays,
  countStatuses,
  daysBetween,
  masteryOf,
  nextStatus,
  parseOutline,
  resourceCreateSchema,
} from "../src/shared/domain";

describe("mastery", () => {
  it("weights statuses 0, 1/3, 2/3, 1", () => {
    const c = countStatuses(["not_started", "learning", "reviewing", "confident"]);
    expect(masteryOf(c)).toBeCloseTo(0.5);
  });
  it("is 0 with no topics", () => {
    expect(masteryOf(countStatuses([]))).toBe(0);
  });
  it("cycles statuses in order", () => {
    expect(nextStatus("not_started")).toBe("learning");
    expect(nextStatus("confident")).toBe("not_started");
  });
});

describe("dates", () => {
  it("counts calendar days across month and DST boundaries", () => {
    expect(daysBetween("2026-11-21", "2026-11-21")).toBe(0);
    expect(daysBetween("2026-11-21", "2027-05-01")).toBe(161);
    expect(daysBetween("2027-03-27", "2027-03-29")).toBe(2);
    expect(daysBetween("2026-11-21", "2026-11-20")).toBe(-1);
  });
  it("adds days", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("parseOutline", () => {
  it("parses chapters with indented and bulleted topics", () => {
    const out = parseOutline(`Chapter 1: Integration
  - By parts
  - Substitution

Chapter 2. Series
\t1.1 Maclaurin series
• Taylor series`);
    expect(out).toEqual([
      { title: "Integration", topics: ["By parts", "Substitution"] },
      { title: "Series", topics: ["Maclaurin series", "Taylor series"] },
    ]);
  });
  it("treats unindented numbered lines as chapters and strips numbering", () => {
    expect(parseOutline("1. Kinematics\n2. Dynamics").map((c) => c.title)).toEqual(["Kinematics", "Dynamics"]);
  });
  it("treats a topic before any chapter as a chapter", () => {
    expect(parseOutline("- Orphan")).toEqual([{ title: "Orphan", topics: [] }]);
  });
  it("supports markdown headings", () => {
    expect(parseOutline("# Waves\n- Doppler")).toEqual([{ title: "Waves", topics: ["Doppler"] }]);
  });
});

describe("validation", () => {
  it("rejects non-http resource URLs", () => {
    expect(resourceCreateSchema.safeParse({ title: "x", url: "javascript:alert(1)" }).success).toBe(false);
    expect(resourceCreateSchema.safeParse({ title: "x", url: "https://example.com" }).success).toBe(true);
    expect(resourceCreateSchema.safeParse({ title: "x" }).success).toBe(true);
  });
});
