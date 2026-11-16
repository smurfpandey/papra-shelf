// Request-path helpers shared by the auth guard (index.ts) and the SPA
// fallback (web.ts): both must agree on what counts as a server path, or an
// /api route could be answered with the app shell (or skip the session check).
import type { FastifyRequest } from "fastify";

export function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}

export function isAuthPath(path: string): boolean {
  return path === "/auth" || path.startsWith("/auth/");
}

export function requestPath(request: FastifyRequest): string {
  // Absolute-form request targets (proxy-style "GET http://host/api/tree") are
  // normalized here so the guards below can match on a plain path.
  const raw = request.routeOptions.url ?? request.url;
  try {
    return new URL(raw, "http://paprashelf.invalid").pathname;
  } catch {
    return raw.split("?", 1)[0] ?? raw;
  }
}
