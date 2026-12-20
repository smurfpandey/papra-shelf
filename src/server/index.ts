// Composition root, and the only place that knows how the pieces fit together.
// It builds the Fastify instance, applies the cross-cutting concerns (security
// headers, the /api/* auth guard, rate limits, the error contract), registers
// the routes, and starts listening.
//
// Layer rules, and the reason this file stays small:
//   routes/   HTTP: parse with the shared Zod schemas, call one service, map
//             domain errors to status codes. No SQL, no Fastify-free logic.
//   services/ the domain: folder rules, document filing, the tree, sync, auth
//             flows. All SQL lives here, and no Fastify types are imported.
//   lib/      infrastructure: Postgres, env, migrations, the Papra client, the
//             upload stream utilities, cookies. Imports neither of the above.
// Nothing below this file imports anything from above it.
import Fastify, { type FastifyReply } from "fastify";
import { env, assertRequiredEnv } from "./lib/env.js";
import { getDb } from "./lib/db.js";
import { migrate } from "./lib/migrate.js";
import { serveWeb } from "./lib/web.js";
import { isApiPath, isAuthPath, requestPath } from "./lib/request-path.js";
import { FixedWindowRateLimiter } from "./lib/rate-limit.js";
import { readSession, validCsrf } from "./services/auth.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerMeRoutes } from "./routes/me.js";
import { registerTreeRoutes } from "./routes/tree.js";
import { registerFolderRoutes } from "./routes/folders.js";
import { registerDocumentRoutes } from "./routes/documents.js";
import { ConflictError, UnknownFolderError } from "./services/errors.js";
import { PapraUpstreamError } from "./lib/papra-client.js";
import { UploadRejected } from "./lib/upload-stream.js";

assertRequiredEnv();

const app = Fastify({
  // JSON body cap. Multipart uploads are not parsed here (they are proxied, see
  // the pass-through content type parser below) and are bounded by
  // UPLOAD_MAX_FILE_BYTES instead.
  bodyLimit: 128 * 1024,
  trustProxy: env.trustProxy,
  logger: {
    redact: {
      paths: [
        "req.headers.cookie",
        "req.headers.authorization",
        "req.headers.x-csrf-token",
        "res.headers.set-cookie",
        "req.url",
        "req.originalUrl",
        "req.raw.url",
        "req.query.code",
        "req.query.state",
      ],
      censor: "[REDACTED]",
    },
  },
});

await migrate(app.log);

// Multipart bodies are proxied to Papra byte for byte, so the parser hands the
// raw stream to the route untouched instead of reading it into memory. Only
// /api/upload accepts this content type; every other route keeps the JSON parser.
app.addContentTypeParser("multipart/form-data", (_request, payload, done) => done(null, payload));

const apiLimiter = new FixedWindowRateLimiter(300, 60 * 1000);

function isMutation(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

function applySecurityHeaders(reply: FastifyReply): void {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("X-Frame-Options", "DENY");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  reply.header("X-Permitted-Cross-Domain-Policies", "none");
  reply.header("Cross-Origin-Opener-Policy", "same-origin");
  reply.header("Cross-Origin-Resource-Policy", "same-origin");
  reply.header(
    "Content-Security-Policy",
    "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://cdn.svar.dev; img-src 'self' data: blob: https://cdn.svar.dev; font-src 'self' data: https://cdn.svar.dev; connect-src 'self'",
  );
  if (new URL(env.appBaseUrl).protocol === "https:") {
    reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

// The /api/* guard and the cache policy for everything that is not the SPA.
app.addHook("onRequest", async (request, reply) => {
  applySecurityHeaders(reply);
  const path = requestPath(request);
  if (isApiPath(path) || isAuthPath(path)) {
    reply.header("Cache-Control", "no-store");
    reply.header("Pragma", "no-cache");
  }
  if (isAuthPath(path)) {
    reply.header("X-Frame-Options", "DENY");
  }
  if (!isApiPath(path)) return;
  if (!apiLimiter.take(request.ip)) {
    await reply.code(429).send({ error: "too many requests" });
    return;
  }
  if (path === "/api/me") return;
  const session = await readSession(request.headers);
  if (!session) {
    await reply.code(401).send({ error: "authentication required" });
    return;
  }
  if (isMutation(request.method) && !validCsrf(request.headers, session)) {
    await reply.code(403).send({ error: "invalid csrf token" });
  }
});

// The error contract: domain errors map to their HTTP status, upstream
// statuses pass through as 502 by default, a 413 keeps its own message, and
// anything unexpected is logged and hidden behind a 500.
app.setErrorHandler((error, request, reply) => {
  if (error instanceof UploadRejected) return reply.code(error.status).send({ error: error.message });
  if (error instanceof UnknownFolderError) return reply.code(404).send({ error: error.message });
  if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
  if (error instanceof PapraUpstreamError) return reply.code(502).send({ error: "Papra unavailable" });
  const details = typeof error === "object" && error !== null
    ? (error as { statusCode?: unknown; name?: unknown; code?: unknown })
    : {};
  const statusCode = typeof details.statusCode === "number" ? details.statusCode : 500;
  if (statusCode === 413) return reply.code(413).send({ error: "request too large" });
  if (statusCode >= 400 && statusCode < 500) return reply.code(statusCode).send({ error: "invalid request" });
  request.log.error(
    { errorName: typeof details.name === "string" ? details.name : "Error", errorCode: details.code },
    "request failed",
  );
  return reply.code(500).send({ error: "internal server error" });
});

await registerAuthRoutes(app);
await registerMeRoutes(app);
await registerTreeRoutes(app);
await registerFolderRoutes(app);
await registerDocumentRoutes(app);

app.addHook("onClose", async () => {
  await getDb().destroy();
});

// Everything that is not an API/auth route is the Vue app: Vite in dev,
// dist/web in production. One port, one origin, both modes.
await serveWeb(app);

await app.listen({ port: env.port, host: "0.0.0.0" });

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "shutting down");
  try {
    await app.close();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error, signal }, "shutdown failed");
    process.exit(1);
  }
};

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
