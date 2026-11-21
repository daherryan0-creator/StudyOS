import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema";

export type DB = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "migrations");

function pendingMigrations(sqlite: Database.Database): number {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8")) as {
    entries: unknown[];
  };
  const hasTable = sqlite
    .prepare("select 1 from sqlite_master where type='table' and name='__drizzle_migrations'")
    .get();
  const applied = hasTable
    ? (sqlite.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number }).n
    : 0;
  return journal.entries.length - applied;
}

/**
 * Consistent snapshot of the database (safe while it is open, WAL included).
 * Returns the backup file path.
 */
export function backupDatabase(sqlite: Database.Database, backupDir: string, label: string): string {
  mkdirSync(backupDir, { recursive: true });
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  // Local time, so file names match the clock on your Mac.
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const file = join(backupDir, `studyos-${stamp}-${label.replace(/[^a-z0-9-]/gi, "")}.db`);
  sqlite.prepare("VACUUM INTO ?").run(file);
  return file;
}

/**
 * Open (or create) the SQLite database and apply pending migrations.
 * If an existing database has pending migrations, it is backed up first to
 * <dataDir>/backups. Pass ":memory:" for tests.
 */
export function openDatabase(file: string, opts: { log?: (msg: string) => void } = {}): DB {
  const isFile = file !== ":memory:";
  const existed = isFile && existsSync(file);
  if (isFile) mkdirSync(dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 3000");
  if (existed && pendingMigrations(sqlite) > 0) {
    const backup = backupDatabase(sqlite, join(dirname(file), "backups"), "pre-migration");
    opts.log?.(`Backed up database before migrating: ${backup}`);
  }
  const db = drizzle(sqlite, { schema }) as DB;
  migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return db;
}

export { schema };
