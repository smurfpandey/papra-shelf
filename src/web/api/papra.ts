// Papra document list/import/upload against the Shelf backend (same-origin
// /api/*). Listing and importing move references only; an upload streams the
// file through the backend to Papra, which is where the bytes live.
import {
  ImportDocumentResponseSchema,
  PapraDocumentListResponseSchema,
  UPLOAD_FILE_FIELD,
  type PapraDocumentSummary,
} from "../../shared/index";
import { apiError, apiFetch } from "./client";

/** Search the org's Papra documents by Papra search query (names, content, and
 *  `tag:`/`name:` filters all work — the query is passed through untouched). */
export async function searchPapra(query: string): Promise<PapraDocumentSummary[]> {
  const res = await apiFetch(`/papra/documents?search=${encodeURIComponent(query)}`);
  if (!res.ok) throw await apiError(res, `GET /api/papra/documents failed: ${res.status}`);
  return PapraDocumentListResponseSchema.parse(await res.json()).documents;
}

/** File one Papra document into a folder, returning the placement id. */
export async function importDocument(
  papraDocumentId: string,
  folderId: string,
): Promise<{ placementId: string }> {
  const res = await apiFetch("/import", {
    method: "POST",
    body: JSON.stringify({ papraDocumentId, folderId }),
  });
  if (!res.ok) throw await apiError(res, `POST /api/import failed: ${res.status}`);
  return { placementId: ImportDocumentResponseSchema.parse(await res.json()).placement.id };
}

/** Send one file to Papra and file it into a folder. The browser posts the file
 *  as multipart straight to the backend, which forwards it to Papra, so the
 *  bytes never rest anywhere in between. The result is the new placement, same
 *  as an import — the caller only refreshes the branch. */
export async function uploadDocument(file: File, folderId: string): Promise<{ placementId: string }> {
  const body = new FormData();
  body.append(UPLOAD_FILE_FIELD, file, file.name);
  const res = await apiFetch(`/upload?folderId=${encodeURIComponent(folderId)}`, { method: "POST", body });
  if (!res.ok) throw await apiError(res, `POST /api/upload failed: ${res.status}`);
  return { placementId: ImportDocumentResponseSchema.parse(await res.json()).placement.id };
}
