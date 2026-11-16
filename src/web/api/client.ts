import { MeResponseSchema } from "../../shared/index";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class AuthRequiredError extends Error {
  constructor() {
    super("authentication required");
    this.name = "AuthRequiredError";
  }
}

let csrfToken: string | null = null;
let csrfRequest: Promise<string> | null = null;
let redirecting = false;

function redirectToLogin(): void {
  if (redirecting) return;
  redirecting = true;
  window.location.assign("/auth/login");
}

export function resetCsrfToken(): void {
  csrfToken = null;
}

async function getCsrfToken(): Promise<string> {
  if (csrfToken) return csrfToken;
  if (!csrfRequest) {
    csrfRequest = fetch("/api/me", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        if (response.status === 401) {
          redirectToLogin();
          throw new AuthRequiredError();
        }
        if (!response.ok) throw new Error(`GET /api/me failed: ${response.status}`);
        const me = MeResponseSchema.parse(await response.json());
        if (!me.authenticated || !me.csrfToken) throw new Error("authentication response is incomplete");
        csrfToken = me.csrfToken;
        return me.csrfToken;
      })
      .finally(() => {
        csrfRequest = null;
      });
  }
  return csrfRequest;
}

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !(typeof FormData !== "undefined" && init.body instanceof FormData)) {
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  if (!SAFE_METHODS.has(method)) headers.set("x-csrf-token", await getCsrfToken());
  const response = await fetch(`/api${path}`, {
    ...init,
    headers,
    credentials: "same-origin",
  });
  if (response.status === 401) {
    resetCsrfToken();
    redirectToLogin();
    throw new AuthRequiredError();
  }
  return response;
}

export async function logout(): Promise<void> {
  const token = await getCsrfToken();
  const response = await fetch("/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: { "x-csrf-token": token },
  });
  if (response.status === 401) {
    redirectToLogin();
    return;
  }
  if (!response.ok) throw new Error(`POST /auth/logout failed: ${response.status}`);
  redirectToLogin();
}

export async function apiError(response: Response, fallback: string): Promise<Error> {
  let message = fallback;
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error) message = body.error;
  } catch {
    message = fallback;
  }
  return new Error(message);
}
