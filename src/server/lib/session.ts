// Session cookies and their encryption: how a token is sealed (JWE, keyed from
// SESSION_SECRET) and written to a reply. The session *flows* — issuing,
// reading, CSRF, the OIDC transaction — live in services/auth.ts; this module
// is only the mechanism under them, which is also what routes/auth.ts needs to
// set and clear cookies.
import { createHash, randomBytes } from "node:crypto";
import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose";
import type { FastifyReply } from "fastify";
import { env } from "./env.js";

let sessionKey: Uint8Array | undefined;

function getSessionKey(): Uint8Array {
  if (!env.sessionSecret) throw new Error("SESSION_SECRET is not set");
  sessionKey ??= createHash("sha256").update(env.sessionSecret, "utf8").digest();
  return sessionKey;
}

export function isSecureCookie(): boolean {
  return new URL(env.appBaseUrl).protocol === "https:";
}

export function cookieHeader(name: string, value: string, maxAge: number, expires?: Date): string {
  const attributes = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
  ];
  if (expires) attributes.push(`Expires=${expires.toUTCString()}`);
  if (isSecureCookie()) attributes.push("Secure");
  return attributes.join("; ");
}

/** Append, never replace: the login and callback routes both write cookies, and
 *  `reply.header` would otherwise drop what the first one set. */
function appendSetCookie(reply: FastifyReply, value: string): void {
  const current = reply.getHeader("set-cookie");
  const values = Array.isArray(current) ? current.map(String) : current ? [String(current)] : [];
  reply.header("set-cookie", [...values, value]);
}

export function setCookie(reply: FastifyReply, name: string, value: string, maxAge: number): void {
  appendSetCookie(reply, cookieHeader(name, value, maxAge));
}

export function clearCookie(reply: FastifyReply, name: string): void {
  appendSetCookie(reply, cookieHeader(name, "", 0, new Date(0)));
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    const value = part.slice(separator + 1).trim();
    if (value.length > 4096) return undefined;
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function seal(payload: JWTPayload, ttlSeconds: number): Promise<string> {
  return new EncryptJWT(payload)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
    .encrypt(getSessionKey());
}

export async function unseal(token: string): Promise<JWTPayload> {
  const result = await jwtDecrypt(token, getSessionKey(), {
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  return result.payload;
}

export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}
