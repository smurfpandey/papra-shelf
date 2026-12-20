// Folder writes against the Shelf backend (same-origin /api/*, no CORS).
import {
  FolderSchema,
  FolderSearchResponseSchema,
  type CreateFolderInput,
  type Folder,
  type FolderSearchResponse,
  type RenameFolderInput,
} from "../../shared/index";
import { apiError, apiFetch } from "./client";

export async function createFolder(input: CreateFolderInput): Promise<Folder> {
  const res = await apiFetch("/folders", { method: "POST", body: JSON.stringify(input) });
  if (!res.ok) throw await apiError(res, `POST /api/folders failed: ${res.status}`);
  return FolderSchema.parse(await res.json());
}

export async function renameFolder(id: string, input: RenameFolderInput): Promise<Folder> {
  const res = await apiFetch(`/folders/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await apiError(res, `PATCH /api/folders failed: ${res.status}`);
  return FolderSchema.parse(await res.json());
}

export async function searchFolders(search: string): Promise<FolderSearchResponse> {
  const res = await apiFetch(`/folders/search?search=${encodeURIComponent(search)}`);
  if (!res.ok) throw await apiError(res, `GET /api/folders/search failed: ${res.status}`);
  return FolderSearchResponseSchema.parse(await res.json());
}
