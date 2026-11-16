import { z } from "zod";
import type { Readable } from "node:stream";
import type { ShelfLinks } from "../../shared/index.js";
import { env } from "./env.js";

const PapraDocumentSchema = z.object({
  id: z.string().min(1).max(512),
  name: z.string().max(1024).optional(),
  organizationId: z.string().min(1).max(512),
  mimeType: z.string().max(255).optional(),
});

const PapraDocumentsResponseSchema = z.object({
  documents: z.array(PapraDocumentSchema),
  documentsCount: z.number().int().nonnegative(),
});

const PapraDocumentResponseSchema = z.object({
  document: PapraDocumentSchema,
});

/** Metadata reads are small and must stay snappy; an upload is a whole file
 *  going through, so it gets its own (still bounded) timeout. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;

export interface PapraDocSummary {
  id: string;
  name: string;
  organizationId: string;
  mimeType?: string;
}

export class PapraUpstreamError extends Error {
  status: number;

  constructor(status: number, statusText: string) {
    super(`Papra request failed: ${status} ${statusText}`);
    this.name = "PapraUpstreamError";
    this.status = status;
  }
}

interface PapraConfig {
  baseUrl: string;
  token: string;
  orgId: string;
}

function papraConfig(): PapraConfig {
  const baseUrl = env.papra.apiUrl;
  const token = env.papra.apiToken;
  const orgId = env.papra.orgId;
  if (!baseUrl || !token || !orgId) {
    throw new Error("PAPRA_API_URL, PAPRA_API_TOKEN and PAPRA_ORG_ID must be set");
  }
  return { baseUrl, token, orgId };
}

function toSummary(document: z.infer<typeof PapraDocumentSchema>, expectedOrgId: string): PapraDocSummary {
  if (document.organizationId !== expectedOrgId) {
    throw new PapraUpstreamError(502, "unexpected organization");
  }
  return {
    id: document.id,
    name: document.name?.trim() || document.id,
    organizationId: document.organizationId,
    ...(document.mimeType ? { mimeType: document.mimeType } : {}),
  };
}

async function papraFetch(url: string, token: string): Promise<Response> {
  try {
    return await fetch(url, {
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new PapraUpstreamError(502, "network error");
  }
}

async function papraJson(url: string, token: string): Promise<unknown> {
  const response = await papraFetch(url, token);
  if (!response.ok) throw new PapraUpstreamError(response.status, response.statusText);
  try {
    return await response.json();
  } catch {
    throw new PapraUpstreamError(502, "invalid response");
  }
}

export function papraDocumentLinks(orgId: string, docId: string): ShelfLinks {
  const base = env.papra.apiUrl;
  if (!base) return {};
  return {
    viewerUrl: `${base}/organizations/${encodeURIComponent(orgId)}/documents/${encodeURIComponent(docId)}/pdf-viewer`,
    detailUrl: `${base}/organizations/${encodeURIComponent(orgId)}/documents/${encodeURIComponent(docId)}?tab=info`,
  };
}

export async function listPapraDocuments(search?: string): Promise<PapraDocSummary[]> {
  const { baseUrl, token, orgId } = papraConfig();
  const documents: PapraDocSummary[] = [];
  const pageSize = 100;
  const maxPages = 100;
  const deadline = Date.now() + 30_000;
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    if (Date.now() >= deadline) throw new PapraUpstreamError(502, "document list timeout");
    let url =
      `${baseUrl}/api/organizations/${encodeURIComponent(orgId)}/documents` +
      `?pageIndex=${pageIndex}&pageSize=${pageSize}`;
    if (search) url += `&searchQuery=${encodeURIComponent(search)}`;
    const parsed = PapraDocumentsResponseSchema.safeParse(await papraJson(url, token));
    if (!parsed.success) throw new PapraUpstreamError(502, "invalid response");
    for (const document of parsed.data.documents) documents.push(toSummary(document, orgId));
    if (parsed.data.documents.length < pageSize || documents.length >= parsed.data.documentsCount) return documents;
  }
  throw new PapraUpstreamError(502, "document list too large");
}

export async function getPapraDocument(papraDocumentId: string): Promise<PapraDocSummary | null> {
  const { baseUrl, token, orgId } = papraConfig();
  const url = `${baseUrl}/api/organizations/${encodeURIComponent(orgId)}/documents/${encodeURIComponent(papraDocumentId)}`;
  const response = await papraFetch(url, token);
  if (response.status === 404) return null;
  if (!response.ok) throw new PapraUpstreamError(response.status, response.statusText);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new PapraUpstreamError(502, "invalid response");
  }
  const parsed = PapraDocumentResponseSchema.safeParse(body);
  if (!parsed.success) throw new PapraUpstreamError(502, "invalid response");
  return toSummary(parsed.data.document, orgId);
}

/** Create a document from the request's own multipart body, streamed straight
 *  through: Papra parses its `file` part out of the very same bytes (and the
 *  same boundary, so the original content type is forwarded as-is). Nothing is
 *  buffered or stored here. `signal` carries the caller's own abort (the byte
 *  cap in services/documents.ts trips it). */
export async function uploadPapraDocument({
  body,
  contentType,
  signal,
}: {
  body: Readable;
  contentType: string;
  signal: AbortSignal;
}): Promise<PapraDocSummary> {
  const { baseUrl, token, orgId } = papraConfig();
  const url = `${baseUrl}/api/organizations/${encodeURIComponent(orgId)}/documents`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
        "content-type": contentType,
      },
      body,
      // Required for a streamed request body.
      duplex: "half",
      redirect: "error",
      // Uploads move real bytes, so they get a much longer bound than the
      // metadata reads above.
      signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]),
    });
  } catch {
    throw new PapraUpstreamError(502, "network error");
  }
  if (!response.ok) throw new PapraUpstreamError(response.status, response.statusText);
  let parsedBody: unknown;
  try {
    parsedBody = await response.json();
  } catch {
    throw new PapraUpstreamError(502, "invalid response");
  }
  const parsed = PapraDocumentResponseSchema.safeParse(parsedBody);
  if (!parsed.success) throw new PapraUpstreamError(502, "invalid response");
  return toSummary(parsed.data.document, orgId);
}
