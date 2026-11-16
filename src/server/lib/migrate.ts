// Boot-time migrations: applies migrations/*.sql in filename order before
// the server binds its port. Plain SQL only (AGENTS.md §3.5); there is no
// migration-state table, so every file must stay re-runnable (IF NOT EXISTS).
// That is enough because this image is a single process: one boot applies them
// exactly once, and a repeated boot is a harmless no-op.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Pool } from "pg";
import type { FastifyBaseLogger } from "fastify";
import { env } from "./env.js";
import { repoRoot } from "./paths.js";

// Migrations live at the repo root (see lib/paths.ts), never from cwd and never
// relative to this file: src/server in dev (tsx), dist/server in production,
// where the Dockerfile copies migrations/ next to dist/.
function migrationsDir(): string {
  return join(repoRoot(), "migrations");
}

export async function migrate(log: FastifyBaseLogger): Promise<void> {
  const url = env.databaseUrl;
  if (!url) throw new Error("DATABASE_URL is not set");
  // A missing directory is a packaging bug: fail fast instead of booting
  // against an unmigrated database.
  const files = (await readdir(migrationsDir())).filter((f) => f.endsWith(".sql")).sort();
  if (files.length === 0) {
    log.warn("no migrations found, skipping");
    return;
  }
  // Short-lived pool just for migrations (closed below; the Kysely pool in
  // db.ts is separate). Single-argument query() uses the simple query
  // protocol, so one file may contain multiple statements.
  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    max: 1,
  });
  try {
    for (const file of files) {
      const text = await readFile(join(migrationsDir(), file), "utf8");
      if (!text.trim()) continue;
      log.info({ migration: file }, "applying migration");
      await pool.query(text);
    }
  } finally {
    await pool.end();
  }
  log.info({ count: files.length }, "migrations applied");
}
