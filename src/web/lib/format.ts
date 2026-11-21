import { CURRICULUM_LABEL, type Curriculum } from "@shared/domain";

export function pct(x: number): number {
  return Math.round(x * 100);
}

export function minutesLabel(m: number): string {
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

export function daysLeftLabel(d: number): string {
  if (d === 0) return "today";
  if (d === 1) return "tomorrow";
  if (d === -1) return "yesterday";
  return d > 0 ? `in ${d} days` : `${-d} days ago`;
}

/** Parse "YYYY-MM-DD" as a local calendar date (no timezone shift). */
export function localDate(iso: string): Date {
  return new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
}

export function formatDate(iso: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) {
  return localDate(iso).toLocaleDateString(undefined, opts);
}

export function relativeTime(isoTimestamp: string, now = Date.now()): string {
  const diff = (now - new Date(isoTimestamp).getTime()) / 1000;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
  const days = Math.floor(diff / 86_400);
  if (days < 7) return `${days}d ago`;
  return new Date(isoTimestamp).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function greeting(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return "Late night";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

export function courseLabel(c: { name: string; code: string; curriculum: Curriculum }): string {
  return `${CURRICULUM_LABEL[c.curriculum]} ${c.name}${c.code ? ` ${c.code}` : ""}`;
}
