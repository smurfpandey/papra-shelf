// Folder organization: creating, renaming, moving and deleting folders, plus
// the entries filed in them. Every statement against `folders`/`placements` for
// the explorer lives here; routes only translate these calls into HTTP.
//
// Two failure modes are translated at this boundary (services/errors.ts): an
// unknown parent/target folder, and a name or placement that already exists.
import { getDb } from "../lib/db.js";
import { sql } from "kysely";
import type {
  CreateFolderInput,
  DeleteEntriesInput,
  DeleteEntriesResponse,
  Folder,
  FolderSearchMatch,
  MoveEntriesInput,
  MoveEntriesResponse,
  RenameFolderInput,
} from "../../shared/index.js";
import { ConflictError, UnknownFolderError, isConflict, isUnknownFolder } from "./errors.js";

function toFolder(row: { id: string; parent_id: string | null; name: string; created_at: Date }): Folder {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    createdAt: row.created_at.toISOString(),
  };
}

export async function createFolder(input: CreateFolderInput): Promise<Folder> {
  try {
    const row = await getDb()
      .insertInto("folders")
      .values({ parent_id: input.parentId, name: input.name })
      .returning(["id", "parent_id", "name", "created_at"])
      .executeTakeFirstOrThrow();
    return toFolder(row);
  } catch (error) {
    if (isUnknownFolder(error)) throw new UnknownFolderError("unknown parent folder");
    if (isConflict(error)) throw new ConflictError("a folder with this name already exists here");
    throw error;
  }
}

export async function searchFolders(search: string): Promise<{ matches: FolderSearchMatch[]; hasMore: boolean }> {
  const limit = 200;
  interface FolderPathRow {
    target_id: string;
    parent_id: string | null;
    path_ids: string[];
    path_names: string[];
  }
  const result = await sql<FolderPathRow>`
    WITH RECURSIVE folder_paths AS (
      SELECT
        id AS target_id,
        parent_id,
        ARRAY[id]::uuid[] AS path_ids,
        ARRAY[name]::text[] AS path_names
      FROM folders
      WHERE strpos(lower(name), lower(${search})) > 0
      UNION ALL
      SELECT
        folder_paths.target_id,
        parent.parent_id,
        ARRAY[parent.id] || folder_paths.path_ids,
        ARRAY[parent.name] || folder_paths.path_names
      FROM folders AS parent
      INNER JOIN folder_paths ON parent.id = folder_paths.parent_id
    )
    SELECT target_id, parent_id, path_ids, path_names
    FROM folder_paths
    WHERE parent_id IS NULL
    ORDER BY lower(path_names[array_length(path_names, 1)]), target_id
    LIMIT ${limit + 1}
  `.execute(getDb());

  return {
    matches: result.rows.slice(0, limit).map((row) => ({
      folderId: row.target_id,
      path: row.path_ids.map((id, index) => ({
        id,
        parentId: index === 0 ? null : row.path_ids[index - 1],
        name: row.path_names[index],
      })),
    })),
    hasMore: result.rows.length > limit,
  };
}

export async function renameFolder(id: string, input: RenameFolderInput): Promise<Folder | null> {
  try {
    const row = await getDb()
      .updateTable("folders")
      .set({ name: input.name })
      .where("id", "=", id)
      .returning(["id", "parent_id", "name", "created_at"])
      .executeTakeFirst();
    return row ? toFolder(row) : null;
  } catch (error) {
    if (isConflict(error)) throw new ConflictError("a folder with this name already exists here");
    throw error;
  }
}

/** Move placements between folders, or unfile them when the target is null. */
export async function moveEntries(input: MoveEntriesInput): Promise<MoveEntriesResponse> {
  const { placementIds, targetFolderId } = input;
  try {
    const moved =
      targetFolderId === null
        ? await getDb()
            .deleteFrom("placements")
            .where("id", "in", placementIds)
            .returning("id")
            .execute()
        : await getDb()
            .updateTable("placements")
            .set({ folder_id: targetFolderId })
            .where("id", "in", placementIds)
            .returning("id")
            .execute();
    return { movedPlacementIds: moved.map((row) => row.id) };
  } catch (error) {
    if (isUnknownFolder(error)) throw new UnknownFolderError("unknown target folder");
    if (isConflict(error)) throw new ConflictError("already filed in the target folder");
    throw error;
  }
}

/** Delete placements and folders together: a folder delete cascades to the
 *  placements inside it, so both go in one transaction. */
export async function deleteEntries(input: DeleteEntriesInput): Promise<DeleteEntriesResponse> {
  const placementIds = input.placementIds ?? [];
  const folderIds = input.folderIds ?? [];
  return getDb().transaction().execute(async (trx) => {
    const deletedPlacements =
      placementIds.length > 0
        ? await trx.deleteFrom("placements").where("id", "in", placementIds).returning("id").execute()
        : [];
    const deletedFolders =
      folderIds.length > 0
        ? await trx.deleteFrom("folders").where("id", "in", folderIds).returning("id").execute()
        : [];
    return {
      deletedFolderIds: deletedFolders.map((row) => row.id),
      deletedPlacementIds: deletedPlacements.map((row) => row.id),
    };
  });
}

/** Whether a folder exists, checked before an upload is streamed anywhere: an
 *  unknown destination must not cost a byte of bandwidth. */
export async function folderExists(folderId: string): Promise<boolean> {
  const folder = await getDb().selectFrom("folders").select("id").where("id", "=", folderId).executeTakeFirst();
  return folder !== undefined;
}
