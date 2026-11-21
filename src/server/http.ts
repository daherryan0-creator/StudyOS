/** Small shared helpers for route handlers. */
import { HTTPException } from "hono/http-exception";
import type { ZodType } from "zod";

export function notFound(what: string): never {
  throw new HTTPException(404, { message: `${what} not found` });
}

export function idParam(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HTTPException(400, { message: "Invalid id" });
  return n;
}

export async function body<T>(req: { json: () => Promise<unknown> }, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HTTPException(400, { message: "Body must be JSON" });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new HTTPException(400, {
      message: issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; "),
      cause: issues,
    });
  }
  return parsed.data;
}


import type { DB } from "./db/client";
import type { ExtractionQueue } from "./materials/store";
import type { AiRegistry } from "./ai/registry";

/** Everything a route module needs. */
export interface RouteContext {
  db: DB;
  dataDir: string;
  now: () => Date;
  today: () => string;
  queue: ExtractionQueue;
  ai: AiRegistry;
}
