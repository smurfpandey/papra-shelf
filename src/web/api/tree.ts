// Folder-list fetching against the Shelf backend (same-origin /api/*, no CORS).
// The explorer calls this for the root listing and for each folder branch;
// Universe & Unfiled are virtual branches served by the same endpoint.
// Branches are paged: offset 0 on open, then the next offset when the user
// reaches the end of the loaded rows.
import { TreeResponseSchema, type TreeResponse } from "../../shared/index";
import { apiFetch } from "./client";

export async function fetchTree(folderId: string | null, offset = 0): Promise<TreeResponse> {
  const query = new URLSearchParams();
  if (folderId !== null) query.set("folderId", folderId);
  if (offset > 0) query.set("offset", String(offset));
  const search = query.toString();
  const path = `/tree${search ? `?${search}` : ""}`;
  const res = await apiFetch(path);
  if (!res.ok) {
    throw new Error(`GET /api${path} failed: ${res.status} ${res.statusText}`);
  }
  return TreeResponseSchema.parse(await res.json());
}
