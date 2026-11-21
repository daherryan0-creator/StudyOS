/**
 * OS-backed credential encryption for the ChatGPT sign-in (required by the
 * official DevKit store, which has no plaintext fallback).
 *
 * A random 256-bit key lives in the macOS login Keychain (generic password,
 * service "studyos.chatgpt-credentials"). Saved ChatGPT tokens are encrypted
 * with AES-256-GCM and written by the DevKit store as an owner-only file.
 * The key is passed to `security` over stdin (never argv, so it never appears in
 * the process list) and only ever lives in this server process's memory.
 */
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { CredentialEncryption } from "./devkit/types";

const SERVICE = "studyos.chatgpt-credentials";
const ACCOUNT = "encryption-key";

function run(args: string[], stdin?: string): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code: code ?? 1, stdout }));
    child.stdin.end(stdin ?? "");
  });
}

function aesGcm(getKey: () => Buffer | Promise<Buffer>, id: string, available: () => boolean): CredentialEncryption {
  return {
    id,
    isAvailable: available,
    async encrypt(plaintext) {
      const k = await getKey();
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", k, iv);
      const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return new Uint8Array(Buffer.concat([iv, cipher.getAuthTag(), body]));
    },
    async decrypt(ciphertext) {
      const k = await getKey();
      const buf = Buffer.from(ciphertext);
      const decipher = createDecipheriv("aes-256-gcm", k, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
}

export function createKeychainEncryption(): CredentialEncryption {
  let key: Buffer | undefined;
  let pending: Promise<Buffer> | undefined;

  async function loadKey(): Promise<Buffer> {
    if (key) return key;
    pending ??= (async () => {
      const found = await run(["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]);
      const hex = found.stdout.trim();
      if (found.code === 0 && /^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, "hex");
      if (found.code === 0) throw new Error("Keychain item has an unexpected format");
      // 44 = item not found: create it. `security -i` reads the command from stdin.
      if (found.code !== 44) throw new Error("Keychain is unavailable");
      const fresh = randomBytes(32).toString("hex");
      const added = await run(["-i"], `add-generic-password -s ${SERVICE} -a ${ACCOUNT} -l "StudyOS ChatGPT sign-in key" -w ${fresh}\n`);
      if (added.code !== 0) throw new Error("Could not save the key to the Keychain");
      const check = await run(["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]);
      if (check.stdout.trim() !== fresh) throw new Error("Keychain key could not be verified");
      return Buffer.from(fresh, "hex");
    })().finally(() => {
      pending = undefined;
    });
    key = await pending;
    return key;
  }

  // Availability is checked without touching the Keychain; the key is only read
  // when credentials are actually saved or loaded.
  return aesGcm(loadKey, "studyos-macos-keychain-aes256gcm", () => process.platform === "darwin");
}

/** In-memory key for tests only (never used by the real server). */
export function createTestEncryption(): CredentialEncryption {
  const k = randomBytes(32);
  return aesGcm(() => k, "studyos-test-aes256gcm", () => true);
}
