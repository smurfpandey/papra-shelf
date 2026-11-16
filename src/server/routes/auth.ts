import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as oidc from "openid-client";
import {
  callbackUrl,
  createOidcTransaction,
  getOidcConfiguration,
  issueSession,
  OIDC_TTL_SECONDS,
  OIDC_TRANSACTION_COOKIE,
  readOidcTransaction,
  readSession,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  shelfUserFromClaims,
  validCsrf,
} from "../services/auth.js";
import { env } from "../lib/env.js";
import { FixedWindowRateLimiter } from "../lib/rate-limit.js";
import { clearCookie, setCookie } from "../lib/session.js";

async function authRateLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!limiter.take(request.ip)) {
    await reply.code(429).send({ error: "too many requests" });
  }
}

const limiter = new FixedWindowRateLimiter(20, 10 * 60 * 1000);

function callbackRequestUrl(request: FastifyRequest): URL {
  const requestUrl = new URL(request.raw.url ?? "/auth/callback", "http://localhost");
  for (const key of ["code", "state"]) {
    if (requestUrl.searchParams.getAll(key).length > 1) throw new Error("duplicate callback parameter");
  }
  const url = callbackUrl();
  for (const [key, value] of requestUrl.searchParams) url.searchParams.append(key, value);
  return url;
}

/** Both auth routes answer with a bare status and nothing else, so a failure here
 *  is otherwise undiagnosable from the log. Record which step failed and the
 *  error's name and message only — never the request, the tokens, or the
 *  transaction — since this handler is on the unauthenticated path. */
function logAuthFailure(request: FastifyRequest, stage: string, error: unknown): void {
  const details = error as { name?: unknown; message?: unknown } | null;
  request.log.warn(
    {
      stage,
      errorName: typeof details?.name === "string" ? details.name : "Error",
      errorMessage: typeof details?.message === "string" ? details.message : "unknown",
    },
    "authentication step failed",
  );
}

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/auth/login", { preHandler: authRateLimit }, async (request, reply) => {
    try {
      const configuration = await getOidcConfiguration();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const challenge = await oidc.calculatePKCECodeChallenge(verifier);
      const redirectUri = callbackUrl().toString();
      const transaction = await createOidcTransaction(state, nonce, verifier);
      setCookie(reply, OIDC_TRANSACTION_COOKIE, transaction, OIDC_TTL_SECONDS);
      const authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
        response_type: "code",
        redirect_uri: redirectUri,
        scope: "openid profile email",
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      return reply.redirect(authorizationUrl.toString());
    } catch (error) {
      logAuthFailure(request, "login", error);
      return reply.code(503).send({ error: "authentication unavailable" });
    }
  });

  app.get("/auth/callback", { preHandler: authRateLimit }, async (request, reply) => {
    const transaction = await readOidcTransaction(request.headers);
    clearCookie(reply, OIDC_TRANSACTION_COOKIE);
    if (!transaction) return reply.code(400).send({ error: "invalid authentication callback" });

    try {
      const currentUrl = callbackRequestUrl(request);
      const configuration = await getOidcConfiguration();
      const tokens = await oidc.authorizationCodeGrant(configuration, currentUrl, {
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        pkceCodeVerifier: transaction.verifier,
        idTokenExpected: true,
      });
      const user = shelfUserFromClaims(tokens.claims());
      const { token } = await issueSession(user);
      setCookie(reply, SESSION_COOKIE, token, SESSION_TTL_SECONDS);
      return reply.code(303).redirect(env.appBaseUrl);
    } catch (error) {
      logAuthFailure(request, "callback", error);
      return reply.code(400).send({ error: "authentication failed" });
    }
  });

  app.post("/auth/logout", async (request, reply) => {
    const session = await readSession(request.headers);
    if (session && !validCsrf(request.headers, session)) {
      return reply.code(403).send({ error: "invalid csrf token" });
    }
    clearCookie(reply, SESSION_COOKIE);
    clearCookie(reply, OIDC_TRANSACTION_COOKIE);
    return reply.code(204).send();
  });
}
