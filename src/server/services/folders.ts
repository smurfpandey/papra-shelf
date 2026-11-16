// Folder organization: creating, renaming, moving and deleting folders, plus
// the entries filed in them. Every statement against `folders`/`placements` for
// the explorer lives here; routes only translate these calls into HTTP.
//
// Two failure modes are translated at this boundary (services/errors.ts): an
// unknown parent/target folder, and a name or placement that already exists.
import { getDb } from "../lib/db.js";
import type {
  CreateFolderInput,
  DeleteEntriesInput,
  DeleteEntriesResponse,
  Folder,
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
