// Serves the Vue app from the same process and port as the API, so dev and
// production have the same shape: /api/* and /auth/* are Fastify routes,
// everything else is the SPA.
//   dev  (pnpm dev):  Vite runs in middleware mode (HMR, no second port)
//   prod (pnpm start): static files from dist/web, index.html for SPA routes
// Neither mode ever answers an /api, /auth or /healthz path: those belong to
// the router, and an unmatched one is a real 404, not the app shell.
import { existsSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";
import { env } from "./env.js";
import { isApiPath, isAuthPath, requestPath } from "./request-path.js";
import { repoRoot } from "./paths.js";

// The Vue build, at the repo root (see lib/paths.ts) — the same dist/web in dev
// (tsx, src/server) and in production (node, dist/server; the Dockerfile ships both).
const webDist = join(repoRoot(), "dist", "web");

function isServerPath(path: string): boolean {
  return isApiPath(path) || path === "/healthz" || isAuthPath(path);
}

export async function serveWeb(app: FastifyInstance): Promise<void> {
  if (env.dev) {
    // Imported lazily: Vite is a dev dependency and must not be needed in prod.
    const { createServer } = await import("vite");
    const vite = await createServer({
      root: repoRoot(),
      appType: "spa",
      // middlewareMode: no second HTTP server. HMR rides Fastify's socket, so
      // the browser only ever talks to this one port.
      server: { middlewareMode: true, hmr: { server: app.server } },
    });
    app.setNotFoundHandler((request, reply) => {
      if (isServerPath(requestPath(request))) {
        return reply.code(404).send({ error: "not found" });
      }
      // Vite writes to the raw socket; hijack tells Fastify to keep its hands
      // off the response.
      reply.hijack();
      vite.middlewares(request.raw, reply.raw, () => {
        reply.raw.destroy();
      });
    });
    app.addHook("onClose", () => vite.close());
    return;
  }

  if (!existsSync(webDist)) {
    throw new Error("dist/web is missing — run `pnpm build` before `pnpm start`");
  }
  await app.register(fastifyStatic, { root: webDist });
  app.setNotFoundHandler((request, reply) => {
    if (isServerPath(requestPath(request))) {
      return reply.code(404).send({ error: "not found" });
    }
    return reply.sendFile("index.html");
  });
}
