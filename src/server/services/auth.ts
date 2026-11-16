import { timingSafeEqual } from "node:crypto";
import * as oidc from "openid-client";
import { z } from "zod";
import type { ShelfUser } from "../../shared/index.js";
import { getDb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { randomToken, readCookie, seal, unseal } from "../lib/session.js";

export interface ShelfSession {
  sub: string;
  email?: string;
  displayName?: string;
  csrfToken: string;
}

export interface OidcTransaction {
  state: string;
  nonce: string;
  verifier: string;
}

export const SESSION_COOKIE = "paprashelf_session";
export const OIDC_TRANSACTION_COOKIE = "paprashelf_oidc";
export const SESSION_TTL_SECONDS = 8 * 60 * 60;
export const OIDC_TTL_SECONDS = 10 * 60;

const sessionPayloadSchema = z.object({
  kind: z.literal("session"),
  sub: z.string().min(1).max(512),
  email: z.string().email().max(320).optional(),
  displayName: z.string().min(1).max(255).optional(),
  csrfToken: z.string().min(32).max(256),
});

const oidcTransactionPayloadSchema = z.object({
  kind: z.literal("oidc"),
  state: z.string().min(16).max(512),
  nonce: z.string().min(16).max(512),
  verifier: z.string().min(43).max(128),
});

const oidcClaimsSchema = z.object({
  sub: z.string().min(1).max(512),
  email: z.string().email().max(320).optional(),
  name: z.string().trim().min(1).max(255).optional(),
  preferred_username: z.string().trim().min(1).max(255).optional(),
});

let oidcConfiguration: Promise<oidc.Configuration> | null = null;

export async function createOidcTransaction(
  state: string,
  nonce: string,
  verifier: string,
): Promise<string> {
  return seal({ kind: "oidc", state, nonce, verifier }, OIDC_TTL_SECONDS);
}

export async function readOidcTransaction(headers: { cookie?: string }): Promise<OidcTransaction | null> {
  const token = readCookie(headers.cookie, OIDC_TRANSACTION_COOKIE);
  if (!token) return null;
  try {
    const parsed = oidcTransactionPayloadSchema.safeParse(await unseal(token));
    if (!parsed.success) return null;
    return {
      state: parsed.data.state,
      nonce: parsed.data.nonce,
      verifier: parsed.data.verifier,
    };
  } catch {
    return null;
  }
}

export async function issueSession(user: ShelfUser): Promise<{ session: ShelfSession; token: string }> {
  await getDb()
    .insertInto("users")
    .values({ sub: user.sub, email: user.email ?? null, display_name: user.displayName ?? null })
    .onConflict((oc) =>
      oc.column("sub").doUpdateSet((eb) => ({
        email: eb.ref("excluded.email"),
        display_name: eb.ref("excluded.display_name"),
      })),
    )
    .execute();

  const session: ShelfSession = {
    sub: user.sub,
    ...(user.email ? { email: user.email } : {}),
    ...(user.displayName ? { displayName: user.displayName } : {}),
    csrfToken: randomToken(),
  };
  const token = await seal(
    {
      kind: "session",
      sub: session.sub,
      ...(session.email ? { email: session.email } : {}),
      ...(session.displayName ? { displayName: session.displayName } : {}),
      csrfToken: session.csrfToken,
    },
    SESSION_TTL_SECONDS,
  );
  return { session, token };
}

export async function readSession(headers: { cookie?: string }): Promise<ShelfSession | null> {
  const token = readCookie(headers.cookie, SESSION_COOKIE);
  if (!token) return null;
  try {
    const parsed = sessionPayloadSchema.safeParse(await unseal(token));
    if (!parsed.success) return null;
    return {
      sub: parsed.data.sub,
      ...(parsed.data.email ? { email: parsed.data.email } : {}),
      ...(parsed.data.displayName ? { displayName: parsed.data.displayName } : {}),
      csrfToken: parsed.data.csrfToken,
    };
  } catch {
    return null;
  }
}

export function validCsrf(headers: { [key: string]: string | string[] | undefined }, session: ShelfSession): boolean {
  const raw = headers["x-csrf-token"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || value.length > 256) return false;
  const actual = Buffer.from(value);
  const expected = Buffer.from(session.csrfToken);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function callbackUrl(): URL {
  const url = new URL(env.appBaseUrl);
  const basePath = url.pathname.replace(/\/+$/, "");
  url.pathname = `${basePath}/auth/callback`;
  url.search = "";
  url.hash = "";
  return url;
}

export function getOidcConfiguration(): Promise<oidc.Configuration> {
  if (oidcConfiguration) return oidcConfiguration;
  const issuer = new URL(env.pocketId.baseUrl ?? "");
  const clientId = env.pocketId.clientId;
  const clientSecret = env.pocketId.clientSecret;
  if (!clientId || !clientSecret) throw new Error("PocketID client configuration is missing");
  const execute: Array<(configuration: oidc.Configuration) => void> = [oidc.enableNonRepudiationChecks];
  if (issuer.protocol === "http:" && process.env.NODE_ENV !== "production") execute.push(oidc.allowInsecureRequests);
  oidcConfiguration = oidc
    .discovery(issuer, clientId, clientSecret, undefined, { execute, timeout: 8 })
    .then((configuration) => {
      if (!configuration.serverMetadata().supportsPKCE("S256")) {
        throw new Error("PocketID does not advertise S256 PKCE");
      }
      return configuration;
    })
    .catch((error: unknown) => {
      oidcConfiguration = null;
      throw error;
    });
  return oidcConfiguration;
}

export function shelfUserFromClaims(claims: unknown): ShelfUser {
  const parsed = oidcClaimsSchema.parse(claims);
  const displayName = parsed.name ?? parsed.preferred_username;
  return {
    sub: parsed.sub,
    ...(parsed.email ? { email: parsed.email } : {}),
    ...(displayName ? { displayName } : {}),
  };
}