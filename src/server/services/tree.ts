// Tree endpoint — shared folders plus the permanent virtual "Universe" and
// "Unfiled" branches.
//
// Universe (UNIVERSE_FOLDER_ID) is synthesized here, not a DB row: it lists every
// known Papra document with the folder names it is filed in (TreeItem.inFolders).
// Unfiled (UNFILED_FOLDER_ID) lists only documents with no placement at all.
// Virtual ids are reserved non-UUIDs, so the uuid-only mutation schemas already
// reject any write targeting them.
//
// Branches are paged: a branch is ordered folders first (name, id) then documents
// (cached name, id), and one page slices that order at `offset` with `limit`
// items. `hasMore` is derived from counted rows, so a client that appends pages
// until it flips always lands exactly on the end of the branch.
import type { Kysely } from "kysely";
import type { TreeItem, TreeResponse } from "../../shared/index.js";
import { UNFILED_FOLDER_ID, UNIVERSE_FOLDER_ID, isVirtualFolderId } from "../../shared/index.js";
import { getDb } from "../lib/db.js";
import type { Database } from "../lib/db.js";
import { env } from "../lib/env.js";
import { papraDocumentLinks } from "../lib/papra-client.js";

type Db = Kysely<Database>;

const UNIVERSE_ITEM: TreeItem = {
  id: UNIVERSE_FOLDER_ID,
  kind: "folder",
  name: "Universe",
  folderId: null,
  virtual: true,
};

const UNFILED_ITEM: TreeItem = {
  id: UNFILED_FOLDER_ID,
  kind: "folder",
  name: "Unfiled",
  folderId: null,
  virtual: true,
};

interface DocRow {
  papra_document_id: string;
  papra_org_id: string;
  cached_name: string | null;
  created_at: Date;
}

interface FolderRow {
  id: string;
  name: string;
  created_at: Date;
}

function toDocItem(
  d: DocRow,
  scope: string | null,
  inFolders?: string[],
  placementId?: string,
): TreeItem {
  return {
    id: d.papra_document_id,
    kind: "document",
    name: d.cached_name ?? d.papra_document_id,
    folderId: scope,
    document: {
      papraDocumentId: d.papra_document_id,
      papraOrgId: d.papra_org_id,
      cachedName: d.cached_name ?? undefined,
    },
    links: papraDocumentLinks(d.papra_org_id, d.papra_document_id),
    inFolders,
    placementId,
    updatedAt: d.created_at.toISOString(),
  };
}

function toFolderItem(row: FolderRow, parentId: string | null): TreeItem {
  return {
    id: row.id,
    kind: "folder",
    name: row.name,
    folderId: parentId,
    updatedAt: row.created_at.toISOString(),
  };
}

function childFolders(db: Db, parentId: string | null) {
  // Kysely compiles `= null` to `= $1` (param null), which matches nothing in
  // Postgres — so null must use the literal `is null` operator. `is $1` would
  // be a syntax error. Only these two spellings are safe.
  return db
    .selectFrom("folders")
    .where((eb) =>
      parentId === null ? eb("parent_id", "is", null) : eb("parent_id", "=", parentId),
    );
}

function countRows(row: { count: string } | undefined): number {
  const value = Number(row?.count ?? 0);
  return Number.isFinite(value) ? value : 0;
}

async function countSubfolders(db: Db, parentId: string | null): Promise<number> {
  const row = await childFolders(db, parentId)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirst();
  return countRows(row);
}

async function getSubfolders(
  db: Db,
  parentId: string | null,
  limit: number,
  offset: number,
): Promise<TreeItem[]> {
  const rows = await childFolders(db, parentId)
    .select(["id", "name", "created_at"])
    .orderBy("name", "asc")
    .orderBy("id", "asc")
    .limit(limit)
    .offset(offset)
    .execute();
  return rows.map((row) => toFolderItem(row, parentId));
}

async function countPlacedDocuments(db: Db, folderId: string, orgId: string): Promise<number> {
  const row = await db
    .selectFrom("placements as p")
    .innerJoin("papra_documents as pd", "pd.papra_document_id", "p.document_id")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("pd.papra_org_id", "=", orgId)
    .where("p.folder_id", "=", folderId)
    .executeTakeFirst();
  return countRows(row);
}

async function getPlacedDocuments(
  db: Db,
  folderId: string,
  orgId: string,
  limit: number,
  offset: number,
): Promise<TreeItem[]> {
  const rows = await db
    .selectFrom("placements as p")
    .innerJoin("papra_documents as pd", "pd.papra_document_id", "p.document_id")
    .select([
      "p.id as placement_id",
      "pd.papra_document_id",
      "pd.papra_org_id",
      "pd.cached_name",
      "pd.created_at",
    ])
    .where("pd.papra_org_id", "=", orgId)
    .where("p.folder_id", "=", folderId)
    .orderBy("pd.cached_name", "asc")
    .orderBy("pd.papra_document_id", "asc")
    .limit(limit)
    .offset(offset)
    .execute();
  return rows.map((d) => toDocItem(d, folderId, undefined, d.placement_id));
}

function orgDocuments(db: Db, orgId: string) {
  return db.selectFrom("papra_documents as pd").where("pd.papra_org_id", "=", orgId);
}

async function countOrgDocuments(db: Db, orgId: string): Promise<number> {
  const row = await orgDocuments(db, orgId)
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirst();
  return countRows(row);
}

async function getOrgDocumentPage(
  db: Db,
  orgId: string,
  limit: number,
  offset: number,
): Promise<DocRow[]> {
  return orgDocuments(db, orgId)
    .select(["pd.papra_document_id", "pd.papra_org_id", "pd.cached_name", "pd.created_at"])
    .orderBy("pd.cached_name", "asc")
    .orderBy("pd.papra_document_id", "asc")
    .limit(limit)
    .offset(offset)
    .execute();
}

async function folderNamesByDocument(
  db: Db,
  documentIds: string[],
): Promise<Array<{ document_id: string; folder_name: string }>> {
  if (documentIds.length === 0) return [];
  return db
    .selectFrom("placements as p")
    .innerJoin("folders as f", "f.id", "p.folder_id")
    .select(["p.document_id", "f.name as folder_name"])
    .where("p.document_id", "in", documentIds)
    .execute();
}

async function countUnfiledDocuments(db: Db, orgId: string): Promise<number> {
  const row = await orgDocuments(db, orgId)
    .leftJoin("placements as p", "p.document_id", "pd.papra_document_id")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("p.document_id", "is", null)
    .executeTakeFirst();
  return countRows(row);
}

async function getUnfiledDocumentPage(
  db: Db,
  orgId: string,
  limit: number,
  offset: number,
): Promise<DocRow[]> {
  return orgDocuments(db, orgId)
    .leftJoin("placements as p", "p.document_id", "pd.papra_document_id")
    .select(["pd.papra_document_id", "pd.papra_org_id", "pd.cached_name", "pd.created_at"])
    .where("p.document_id", "is", null)
    .orderBy("pd.cached_name", "asc")
    .orderBy("pd.papra_document_id", "asc")
    .limit(limit)
    .offset(offset)
    .execute();
}

async function getUniverseDocuments(
  db: Db,
  orgId: string,
  limit: number,
  offset: number,
): Promise<TreeItem[]> {
  const docs = await getOrgDocumentPage(db, orgId, limit, offset);
  const filed = await folderNamesByDocument(
    db,
    docs.map((doc) => doc.papra_document_id),
  );
  const inFoldersByDoc = new Map<string, Set<string>>();
  for (const row of filed) {
    const names = inFoldersByDoc.get(row.document_id) ?? new Set<string>();
    names.add(row.folder_name);
    inFoldersByDoc.set(row.document_id, names);
  }
  return docs.map((doc) => {
    const inFolders = [...(inFoldersByDoc.get(doc.papra_document_id) ?? [])].sort();
    return toDocItem(doc, UNIVERSE_FOLDER_ID, inFolders.length > 0 ? inFolders : undefined);
  });
}

interface PagePlan {
  folderTake: number;
  virtualFrom: number;
  virtualTake: number;
  docOffset: number;
  docTake: number;
  total: number;
}

/** Slice offsets across the branch order: folders, then the two virtual rows at
 *  the root, then documents. Pure so the page boundaries stay checkable. */
function planPage(
  folderTotal: number,
  virtualCount: number,
  docTotal: number,
  offset: number,
  limit: number,
): PagePlan {
  const folderTake = Math.max(0, Math.min(limit, folderTotal - offset));
  const virtualFrom = Math.max(0, offset - folderTotal);
  const virtualTake = Math.max(0, Math.min(virtualCount - virtualFrom, limit - folderTake));
  const docOffset = Math.max(0, offset - folderTotal - virtualCount);
  const docTake = Math.max(0, Math.min(limit - folderTake - virtualTake, docTotal - docOffset));
  return {
    folderTake,
    virtualFrom,
    virtualTake,
    docOffset,
    docTake,
    total: folderTotal + virtualCount + docTotal,
  };
}

export async function getTree(
  folderId: string | null,
  offset: number,
  limit: number,
): Promise<TreeResponse> {
  // DATABASE_URL is required at boot (see env.ts), so the DB is always present here.
  const db = getDb();
  const orgId = env.papra.orgId;
  if (!orgId) throw new Error("PAPRA_ORG_ID is not set");

  if (folderId === UNIVERSE_FOLDER_ID) {
    const total = await countOrgDocuments(db, orgId);
    const items = await getUniverseDocuments(db, orgId, limit, offset);
    return { folderId, items, hasMore: offset + items.length < total };
  }
  if (folderId === UNFILED_FOLDER_ID) {
    const total = await countUnfiledDocuments(db, orgId);
    const docs = await getUnfiledDocumentPage(db, orgId, limit, offset);
    return {
      folderId,
      items: docs.map((doc) => toDocItem(doc, UNFILED_FOLDER_ID)),
      hasMore: offset + docs.length < total,
    };
  }
  if (isVirtualFolderId(folderId)) {
    // Forward-compat: unknown virtual branches read as empty, never 500.
    return { folderId, items: [], hasMore: false };
  }

  const virtualItems = folderId === null ? [UNIVERSE_ITEM, UNFILED_ITEM] : [];
  const folderTotal = await countSubfolders(db, folderId);
  const docTotal = folderId === null ? 0 : await countPlacedDocuments(db, folderId, orgId);
  const plan = planPage(folderTotal, virtualItems.length, docTotal, offset, limit);

  const items: TreeItem[] = [];
  if (plan.folderTake > 0) {
    items.push(...(await getSubfolders(db, folderId, plan.folderTake, offset)));
  }
  items.push(...virtualItems.slice(plan.virtualFrom, plan.virtualFrom + plan.virtualTake));
  if (plan.docTake > 0 && folderId !== null) {
    items.push(...(await getPlacedDocuments(db, folderId, orgId, plan.docTake, plan.docOffset)));
  }
  return { folderId, items, hasMore: offset + items.length < plan.total };
}
