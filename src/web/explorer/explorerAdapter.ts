// Maps Shelf TreeItems (from src/shared) to SVAR FileManager items.
// SVAR is UI only: the backend stays the source of truth (AGENTS.md §3.6).
//
// SVAR derives each row's display name and parent from its path-like `id`
// (`FilemanagerStore.parseId`: parent = id up to the last "/", name = the leaf),
// so the adapter builds path ids out of Shelf names: real folders nest under
// their parent path, documents nest under their folder path, and the two
// permanent virtual folders always live at /Universe and /Unfiled.
// Backend identity (folder UUIDs, Papra document ids) and Papra links ride along
// as extra props for menus and for resolving `request-data` back to /api/tree.
//
// Loading is lazy: boot feeds only the root listing (folders marked `lazy`),
// and opening a folder fires `request-data`, which App.vue answers by fetching
// that branch and exec'ing `provide-data`. Every folder open is an API request.
import type { ShelfLinks, TreeItem, TreeResponse } from "../../shared/index";
import { UNFILED_FOLDER_ID, UNIVERSE_FOLDER_ID } from "../../shared/index";

export interface SvarItem {
  id: string;
  type: "folder" | "file";
  date?: Date;
  size?: number;
  links?: ShelfLinks;
  /** Set on folders: children are not loaded yet, opening fires `request-data`. */
  lazy?: boolean;
  /** Backend identity: folder UUID, Papra document id, or virtual sentinel. */
  shelfId?: string;
  shelfKind?: "folder" | "document" | "virtual";
  /** Backend parent scope: parent UUID, virtual sentinel, or null at root. */
  shelfFolderId?: string | null;
  /** Placement scoping a filed document (moves/unplaces exactly this filing). */
  placementId?: string;
}

export const UNIVERSE_SVAR_ID = "/Universe";
export const UNFILED_SVAR_ID = "/Unfiled";

/** Minimal SVAR Filemanager api surface used by App.vue (see `init`). */
export interface FilemanagerApi {
  intercept: (action: string, cb: (ev: any) => boolean | void) => void;
  on: (action: string, cb: (ev: any) => unknown) => void;
  exec: (action: string, ev: unknown) => Promise<unknown>;
  getFile: (id: string) => (SvarItem & Record<string, unknown>) | null;
  getState: () => {
    activePanel: 0 | 1;
    panels: Array<{ selected: string[] }>;
  };
}

/** SVAR splits ids on "/": sanitize one path segment. */
function segment(name: string): string {
  const clean = name.trim().replace(/\//g, "-");
  return clean === "" ? "Untitled" : clean;
}

function splitFileName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) {
    return { stem: name.slice(0, dot), ext: name.slice(dot) };
  }
  return { stem: name, ext: "" };
}

/** Claim a unique path id under parentPath, deduplicating siblings ("name (2)"). */
function claimId(used: Set<string>, parentPath: string, name: string, isFile: boolean): string {
  const base = segment(name);
  const prefix = parentPath === "/" ? "" : parentPath;
  const candidate = (leaf: string): string => `${prefix}/${leaf}`;
  let leaf = base;
  let n = 2;
  while (used.has(candidate(leaf))) {
    if (isFile) {
      const { stem, ext } = splitFileName(base);
      leaf = `${stem} (${n})${ext}`;
    } else {
      leaf = `${base} (${n})`;
    }
    n += 1;
  }
  const id = candidate(leaf);
  used.add(id);
  return id;
}

function toDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function toSvarFolder(
  used: Set<string>,
  parentPath: string,
  item: TreeItem,
  shelfKind: SvarItem["shelfKind"],
): SvarItem {
  return {
    id: claimId(used, parentPath, item.name, false),
    type: "folder",
    date: toDate(item.updatedAt),
    links: item.links,
    lazy: true,
    shelfId: item.id,
    shelfKind,
    shelfFolderId: item.folderId,
  };
}

function toSvarFile(used: Set<string>, parentPath: string, item: TreeItem): SvarItem {
  return {
    id: claimId(used, parentPath, item.name, true),
    type: "file",
    date: toDate(item.updatedAt),
    links: item.links,
    shelfId: item.id,
    shelfKind: "document",
    shelfFolderId: item.folderId,
    placementId: item.placementId,
  };
}

/** Guarantee the two permanent virtual folders exist (Universe + Unfiled). */
export function ensureVirtualFolders(items: SvarItem[], used?: Set<string>): SvarItem[] {
  const seen = used ?? new Set(items.map((item) => item.id));
  if (!items.some((item) => item.id === UNIVERSE_SVAR_ID)) {
    seen.add(UNIVERSE_SVAR_ID);
    items.push({
      id: UNIVERSE_SVAR_ID,
      type: "folder",
      lazy: true,
      shelfId: UNIVERSE_FOLDER_ID,
      shelfKind: "virtual",
      shelfFolderId: null,
    });
  }
  if (!items.some((item) => item.id === UNFILED_SVAR_ID)) {
    seen.add(UNFILED_SVAR_ID);
    items.push({
      id: UNFILED_SVAR_ID,
      type: "folder",
      lazy: true,
      shelfId: UNFILED_FOLDER_ID,
      shelfKind: "virtual",
      shelfFolderId: null,
    });
  }
  return items;
}

/** Boot listing: real root folders (lazy) plus the two permanent virtuals.
 *  Virtual paths are claimed first so a real folder literally named "Universe"
 *  or "Unfiled" dedupes to "/Universe (2)" instead of hijacking the virtuals. */
export function toRootSvarItems(root: TreeResponse, used: Set<string>): SvarItem[] {
  const items: SvarItem[] = [];
  ensureVirtualFolders(items, used);
  for (const item of root.items) {
    if (item.kind === "folder") {
      if (!item.virtual) items.push(toSvarFolder(used, "/", item, "folder"));
    } else {
      items.push(toSvarFile(used, "/", item));
    }
  }
  return items;
}

/** Children of one opened branch (real folder or virtual), under parentPath.
 *  Subfolders stay lazy; documents are leaf rows. */
export function toBranchSvarItems(
  tree: TreeResponse,
  parentPath: string,
  used: Set<string>,
): SvarItem[] {
  const items: SvarItem[] = [];
  for (const item of tree.items) {
    if (item.kind === "folder") {
      items.push(toSvarFolder(used, parentPath, item, item.virtual ? "virtual" : "folder"));
    } else {
      items.push(toSvarFile(used, parentPath, item));
    }
  }
  return items;
}
