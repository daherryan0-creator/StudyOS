/**
 * On-device text recognition for scanned/handwritten pages (macOS Vision via
 * a small Swift helper, ./ocr/vision-ocr.swift). Runs entirely on this Mac:
 * no network, no AI provider, no plan usage.
 *
 * The helper is compiled once with `swiftc` into <dataDir>/.bin (keyed by the
 * source hash). Recognised handwriting is approximate — pages are stored with
 * origin "ocr" and a confidence so the UI and tutor can treat them carefully.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface OcrPage {
  page: number;
  text: string;
  confidence: number;
  lines: number;
}

export interface OcrRunner {
  /** Recognise text on the given 1-based pages (all pages if omitted). */
  run(file: string, pages?: number[]): Promise<OcrPage[]>;
}

const SOURCE = resolve(import.meta.dirname, "ocr/vision-ocr.swift");

/** Below this (or with very little text) a page is flagged "check against the original". */
export const OCR_FLAG_CONFIDENCE = 0.6;

export function createVisionOcr(dataDir: string): OcrRunner | null {
  if (process.platform !== "darwin" || !existsSync(SOURCE)) return null;
  const hash = createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 12);
  const binDir = join(dataDir, ".bin");
  const bin = join(binDir, `studyos-ocr-${hash}`);
  let compiling: Promise<void> | null = null;

  const ensureBinary = () => {
    if (existsSync(bin)) return Promise.resolve();
    compiling ??= new Promise<void>((ok, fail) => {
      mkdirSync(binDir, { recursive: true });
      execFile("swiftc", ["-O", SOURCE, "-o", bin], { timeout: 180_000 }, (err) =>
        err ? fail(new Error("Couldn't build the on-device text reader (needs Xcode Command Line Tools)")) : ok(),
      );
    }).finally(() => (compiling = null));
    return compiling;
  };

  return {
    async run(file, pages) {
      await ensureBinary();
      return new Promise<OcrPage[]>((ok, fail) => {
        const child = spawn(bin, [file, pages?.length ? pages.join(",") : "all"], { stdio: ["ignore", "pipe", "ignore"] });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.once("error", fail);
        child.once("exit", (code) => {
          if (code !== 0) return fail(new Error("On-device text recognition failed for this file"));
          const results: OcrPage[] = [];
          for (const line of out.split("\n")) {
            if (!line.startsWith("{")) continue;
            try {
              const r = JSON.parse(line) as OcrPage;
              if (Number.isInteger(r.page) && typeof r.text === "string") results.push(r);
            } catch {
              /* skip malformed line */
            }
          }
          ok(results);
        });
      });
    },
  };
}

/** A machine-read page is "to check" if confidence is low or almost nothing was found. */
export function ocrNeedsCheck(text: string, confidence: number | null) {
  return confidence === null || confidence < OCR_FLAG_CONFIDENCE || text.trim().length < 40;
}
