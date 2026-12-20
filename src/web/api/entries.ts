// Entry writes (moves, deletes) against the Shelf backend (same-origin /api/*).
// These speak in placement/folder ids resolved from the loaded rows: documents
// move by placement, folders delete by folder id. See explorerAdapter for how
// backend identity rides on the SVAR items.
import {
  DeleteEntriesResponseSchema,
  FileUnfiledDocumentsResponseSchema,
  MoveEntriesResponseSchema,
  type DeleteEntriesInput,
  type DeleteEntriesResponse,
  type MoveEntriesInput,
  type MoveEntriesResponse,
} from "../../shared/index";
import { apiError, apiFetch } from "./client";

export async function fileUnfiledDocuments(papraDocumentIds: string[], folderId: string): Promise<string[]> {
  const res = await apiFetch("/folders/file-unfiled", {
    method: "POST",
    body: JSON.stringify({ papraDocumentIds, folderId }),
  });
  if (!res.ok) throw await apiError(res, `POST /api/folders/file-unfiled failed: ${res.status}`);
  return FileUnfiledDocumentsResponseSchema.parse(await res.json()).filedDocumentIds;
}

export async function moveEntries(input: MoveEntriesInput): Promise<MoveEntriesResponse> {
  const res = await apiFetch("/move", { method: "POST", body: JSON.stringify(input) });
  if (!res.ok) throw await apiError(res, `POST /api/move failed: ${res.status}`);
  return MoveEntriesResponseSchema.parse(await res.json());
}

export async function deleteEntries(input: DeleteEntriesInput): Promise<DeleteEntriesResponse> {
  const res = await apiFetch("/delete", { method: "POST", body: JSON.stringify(input) });
  if (!res.ok) throw await apiError(res, `POST /api/delete failed: ${res.status}`);
  return DeleteEntriesResponseSchema.parse(await res.json());
}
