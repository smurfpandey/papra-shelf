import { config as loadDotEnvFile } from "dotenv";
import { isIP } from "node:net";
import { repoRoot } from "./paths.js";
import { join } from "node:path";

// One .env for the whole app, at the repo root (see lib/paths.ts): the same file
// in dev (tsx, src/server) and in a production run (node, dist/server), where it
// is unused anyway — the deploy repo injects real env vars and ships no file.
loadDotEnvFile({ path: join(repoRoot(), ".env"), quiet: true });

function readEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

const PROXY_RANGE_NAMES = new Set(["linklocal", "loopback", "uniquelocal"]);

function readTrustProxy(): boolean | string[] {
  const raw = readEnv("TRUST_PROXY");
  if (!raw) return false;
  if (raw === "true") return true;
  if (raw === "false") return false;
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) throw new Error("Invalid TRUST_PROXY: expected at least one entry");
  for (const entry of entries) {
    if (PROXY_RANGE_NAMES.has(entry)) continue;
    const [address, prefix, ...rest] = entry.split("/");
    if (rest.length > 0) throw new Error(`Invalid TRUST_PROXY entry: ${entry}`);
    const kind = isIP(address);
    if (kind === 0) throw new Error(`Invalid TRUST_PROXY entry: ${entry}`);
    if (prefix === undefined) continue;
    const max = kind === 4 ? 32 : 128;
    if (!/^\d{1,3}$/.test(prefix) || Number(prefix) > max) {
      throw new Error(`Invalid TRUST_PROXY entry: ${entry}`);
    }
  }
  return entries;
}

const appBaseUrl = readEnv("APP_BASE_URL") ?? "http://localhost:3000";
const papraApiUrl = readEnv("PAPRA_API_URL")?.replace(/\/+$/, "") ?? null;

export const env = {
  // NODE_ENV picks the client strategy: anything but "production" serves the
  // Vue app through Vite in middleware mode (see web.ts). Set by the scripts,
  // not by hand: `pnpm dev` / `pnpm start`.
  dev: process.env.NODE_ENV !== "production",
  port: Number(process.env.PORT ?? 3000),
  appBaseUrl,
  trustProxy: readTrustProxy(),
  databaseUrl: readEnv("DATABASE_URL"),
  sessionSecret: readEnv("SESSION_SECRET"),
  pocketId: {
    baseUrl: readEnv("POCKETID_BASE_URL"),
    clientId: readEnv("POCKETID_CLIENT_ID"),
    clientSecret: readEnv("POCKETID_CLIENT_SECRET"),
  },
  papra: {
    apiUrl: papraApiUrl,
    apiToken: readEnv("PAPRA_API_TOKEN"),
    orgId: readEnv("PAPRA_ORG_ID"),
  },
};

const REQUIRED_ENV_VARS = [
  "APP_BASE_URL",
  "DATABASE_URL",
  "SESSION_SECRET",
  "POCKETID_BASE_URL",
  "POCKETID_CLIENT_ID",
  "POCKETID_CLIENT_SECRET",
  "PAPRA_API_URL",
  "PAPRA_API_TOKEN",
  "PAPRA_ORG_ID",
] as const;

function requiredValue(name: (typeof REQUIRED_ENV_VARS)[number]): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function assertHttpUrl(name: string, value: string, allowPath = true): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${name}: expected an absolute URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Invalid ${name}: expected http or https`);
  }
  if (url.username || url.password || url.hash || url.search) {
    throw new Error(`Invalid ${name}: credentials, query, and fragment are not allowed`);
  }
  if (!allowPath && url.pathname !== "/") {
    throw new Error(`Invalid ${name}: path is not allowed`);
  }
  return url;
}

export function assertRequiredEnv(): void {
  const missing = REQUIRED_ENV_VARS.filter((name) => !readEnv(name));
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}. ` +
        `Copy .env.example to .env and fill it in (see architecture.md §10).`,
    );
  }

  if (!Number.isInteger(env.port) || env.port <= 0 || env.port > 65535) {
    throw new Error(`Invalid PORT: expected an integer between 1 and 65535`);
  }

  const appUrl = assertHttpUrl("APP_BASE_URL", requiredValue("APP_BASE_URL"), false);
  const pocketIdUrl = assertHttpUrl("POCKETID_BASE_URL", requiredValue("POCKETID_BASE_URL"));
  assertHttpUrl("PAPRA_API_URL", requiredValue("PAPRA_API_URL"), false);
  if (process.env.NODE_ENV === "production") {
    if (appUrl.protocol !== "https:") throw new Error("APP_BASE_URL must use https in production");
    if (pocketIdUrl.protocol !== "https:") {
      throw new Error("POCKETID_BASE_URL must use https in production");
    }
  }

  const databaseUrl = requiredValue("DATABASE_URL");
  if (!/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
    throw new Error("Invalid DATABASE_URL: expected a PostgreSQL connection URL");
  }

  const secret = requiredValue("SESSION_SECRET");
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 bytes");
  }
}
