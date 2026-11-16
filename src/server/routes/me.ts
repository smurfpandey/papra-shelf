// Who the caller is: the session behind the /api/* guard, plus the liveness
// probe. Both are pure reads of a cookie, so there is no service call here —
// services/auth.ts already exposes the session lookup.
import type { FastifyInstance } from "fastify";
import { HealthResponseSchema, MeResponseSchema } from "../../shared/index.js";
import { readSession } from "../services/auth.js";

export async function registerMeRoutes(app: FastifyInstance): Promise<void> {
  app.get("/healthz", async () => HealthResponseSchema.parse({ ok: true, service: "paprashelf-api" }));

  // The guard has already refused an unauthenticated request by the time this
  // runs; a missing session here means the cookie was dropped between the two.
  app.get("/api/me", async (request, reply) => {
    const session = await readSession(request.headers);
    if (!session) return reply.code(401).send({ authenticated: false });
    return MeResponseSchema.parse({
      authenticated: true,
      user: {
        sub: session.sub,
        ...(session.email ? { email: session.email } : {}),
        ...(session.displayName ? { displayName: session.displayName } : {}),
      },
      csrfToken: session.csrfToken,
    });
  });
}
