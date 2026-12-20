// Filing documents: importing a Papra document that already exists, and
// uploading a new one. Both end in the same place — a cached Papra reference and
// a placement row in the destination folder — and neither stores file bytes:
// Papra owns them, and an upload only ever passes them through (see
// lib/upload-stream.ts and lib/papra-client.ts).
//
// This layer takes primitives (ids, a stream, headers as strings) and knows
// nothing about Fastify, so the HTTP layer stays free of SQL and of the byte
// accounting an upload needs.
import type { Readable } from "node:stream";
import { getDb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { getPapraDocument, listPapraDocuments, uploadPapraDocument, type PapraDocSummary } from "../lib/papra-client.js";
import { capUploadStream, readUploadFilePart, rejectOversizedUpload, UploadRejected } from "../lib/upload-stream.js";
import type { FileUnfiledDocumentsInput, ImportDocumentInput, Placement } from "../../shared/index.js";
import { UnknownFolderError, isUnknownFolder } from "./errors.js";
import { folderExists } from "./folders.js";
import { upsertPapraDocumentRefs } from "./sync.js";

/** Cache the Papra reference (so the explorer can show the document offline) and
 *  file it into `folderId`. Idempotent: uploading or importing the same Papra
 *  document into the same folder twice leaves one placement and returns it.
 *
 *  This is the only place a placement row is written, so it is also where a
 *  rejected folder id becomes a domain error — both callers (import, upload) then
 *  map it to their own status without knowing about SQLSTATE 23503. */
export async function placeDocument(document: PapraDocSummary, folderId: string): Promise<Placement> {
  try {
    await upsertPapraDocumentRefs([document]);
    const inserted = await getDb()
      .insertInto("placements")
      .values({ document_id: document.id, folder_id: folderId })
      .onConflict((oc) => oc.column("document_id").column("folder_id").doNothing())
      .returning(["id", "document_id", "folder_id"])
      .executeTakeFirst();
    if (inserted) return { id: inserted.id, documentId: inserted.document_id, folderId: inserted.folder_id };
    const existing = await getDb()
      .selectFrom("placements")
      .select(["id", "document_id", "folder_id"])
      .where("document_id", "=", document.id)
      .where("folder_id", "=", folderId)
      .executeTakeFirstOrThrow();
    return { id: existing.id, documentId: existing.document_id, folderId: existing.folder_id };
  } catch (error) {
    if (isUnknownFolder(error)) throw new UnknownFolderError("unknown destination folder");
    throw error;
  }
}

/** File an existing Papra document into a folder. Returns null when Papra does
 *  not know the id: a missing document is the caller's mistake, not an outage,
 *  so the route answers 404 while an upstream failure stays a 502. */
export async function importDocument(input: ImportDocumentInput): Promise<Placement | null> {
  const document = await getPapraDocument(input.papraDocumentId);
  if (!document) return null;
  return placeDocument(document, input.folderId);
}

/** Add a filing for cached Papra documents that are still Unfiled. */
export async function fileUnfiledDocuments(input: FileUnfiledDocumentsInput): Promise<string[]> {
  if (!(await folderExists(input.folderId))) throw new UnknownFolderError("unknown destination folder");
  const orgId = env.papra.orgId;
  if (!orgId) throw new Error("PAPRA_ORG_ID is not set");
  try {
    const inserted = await getDb()
      .insertInto("placements")
      .columns(["document_id", "folder_id"])
      .expression((eb) =>
        eb
          .selectFrom("papra_documents as pd")
          .leftJoin("placements as p", "p.document_id", "pd.papra_document_id")
          .select(["pd.papra_document_id", eb.val(input.folderId).as("folder_id")])
          .where("pd.papra_org_id", "=", orgId)
          .where("pd.papra_document_id", "in", input.papraDocumentIds)
          .where("p.id", "is", null),
      )
      .onConflict((oc) => oc.columns(["document_id", "folder_id"]).doNothing())
      .returning("document_id")
      .execute();
    return inserted.map((row) => row.document_id);
  } catch (error) {
    if (isUnknownFolder(error)) throw new UnknownFolderError("unknown destination folder");
    throw error;
  }
}

/** Search the org's documents in Papra; with no query, list them all. A thin
 *  pass-through today, and the place where any filtering or ordering Shelf wants
 *  to add would live. */
export async function searchDocuments(search?: string): Promise<PapraDocSummary[]> {
  return listPapraDocuments(search);
}

export interface UploadRequest {
  folderId: string;
  /** The request body, rewound by the peek in readUploadFilePart. */
  body: Readable;
  /** The original `content-type`, boundary included: Papra parses the very same bytes. */
  contentType: string;
  /** Declared length, when the client sent one; absent for chunked requests. */
  contentLength?: string;
}

/** Stream one uploaded file through to Papra and file it into `folderId`.
 *
 *  The byte cap and the abort belong together, and both live here: the cap trips
 *  mid-stream (a chunked request declares no length), so the only way to stop the
 *  relay — instead of waiting for the truncated connection to fail — is to abort
 *  the upstream fetch from the same place that counts the bytes. The abort reason
 *  is the UploadRejected itself, so the caller gets 413 rather than a network error.
 */
export async function uploadDocument(request: UploadRequest): Promise<{ placement: Placement; fileName: string }> {
  const { folderId, body, contentType, contentLength } = request;
  // Refuse before touching Papra: a declared-too-large body, then an unknown
  // destination (an upload must not cost bandwidth for a folder that is gone).
  rejectOversizedUpload(contentLength);
  if (!(await folderExists(folderId))) throw new UnknownFolderError("unknown destination folder");
  const abort = new AbortController();
  try {
    const part = await readUploadFilePart(body);
    const document = await uploadPapraDocument({
      body: capUploadStream(part.body, (error) => abort.abort(error)),
      contentType,
      signal: abort.signal,
    });
    return { placement: await placeDocument(document, folderId), fileName: part.fileName };
  } catch (error) {
    const reason: unknown = abort.signal.reason;
    if (reason instanceof UploadRejected) throw reason;
    if (error instanceof UploadRejected) throw error;
    throw error;
  }
}
