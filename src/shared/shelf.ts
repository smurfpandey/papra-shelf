// Shared Shelf domain model — single source of truth for app + api.
// Rule: never add file bytes here. Only references (Papra IDs), folders, placements.

export interface ShelfUser {
  sub: string;
  email?: string;
  displayName?: string;
}

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  createdAt: string;
}

export interface PapraDocumentRef {
  papraDocumentId: string;
  papraOrgId: string;
  cachedName?: string;
}

export interface Placement {
  id: string;
  /** Papra document id (references PapraDocumentRef.papraDocumentId). */
  documentId: string;
  folderId: string;
}

/** Papra page links for one document, resolved server-side by the backend.
 *  The frontend never constructs Papra URLs — it only renders what the API serves. */
export interface ShelfLinks {
  /** Papra PDF-viewer page for this document (opened in a new tab). */
  viewerUrl?: string;
  /** Papra document detail page (opened in a new tab). */
  detailUrl?: string;
}

/** Permanent virtual folders are synthesized by the backend, never stored in the
 *  DB. Their ids are reserved, non-UUID sentinels, so they can never collide with
 *  real folder rows — and the UUID-only mutation schemas reject them automatically
 *  (see schemas.ts).
 *  - `universe`: every known Papra document, with the folder names it is filed in.
 *  - `unfiled`: only documents with no placement (filed nowhere). */
export const UNIVERSE_FOLDER_ID = "universe";
export const UNFILED_FOLDER_ID = "unfiled";

export const VIRTUAL_FOLDER_IDS = [UNIVERSE_FOLDER_ID, UNFILED_FOLDER_ID] as const;

export type VirtualFolderId = (typeof VIRTUAL_FOLDER_IDS)[number];

export const isVirtualFolderId = (id: string | null): id is VirtualFolderId =>
  id === UNIVERSE_FOLDER_ID || id === UNFILED_FOLDER_ID;

/** Explorer item as served to the UI (adapted to SVAR shape in app/). */
export interface TreeItem {
  /** Path-like shelf id, e.g. a folder UUID or a placement-scoped document id. */
  id: string;
  kind: "folder" | "document";
  name: string;
  folderId: string | null;
  document?: PapraDocumentRef;
  links?: ShelfLinks;
  /** True for permanent virtual root folders (see UNIVERSE_FOLDER_ID / UNFILED_FOLDER_ID). */
  virtual?: true;
  /** Placement id scoping this document row (set on folder-branch documents,
   *  so the UI can move/unplace exactly this filing without guessing). */
  placementId?: string;
  /** Names of folders a document is filed in (set on universe-branch documents). */
  inFolders?: string[];
  updatedAt?: string;
}

/** Explorer pages are fetched lazily: the first page comes on open, the next one
 *  when the user reaches the end of the list. */
export const TREE_PAGE_SIZE = 100;
export const TREE_PAGE_SIZE_MAX = 200;
export const TREE_OFFSET_MAX = 100_000;

export interface TreeResponse {
  /** Parent folder of this listing: null at root, sentinel id for virtual branches. */
  folderId: string | null;
  /** This page of the branch, ordered folders first, then documents by name. */
  items: TreeItem[];
  /** True when the branch has more items after this page. */
  hasMore: boolean;
}

export interface CreateFolderInput {
  parentId: string | null;
  name: string;
}

export interface RenameFolderInput {
  name: string;
}

export interface MoveEntriesInput {
  placementIds: string[];
  targetFolderId: string | null;
}

export interface MoveEntriesResponse {
  movedPlacementIds: string[];
}

export interface DeleteEntriesInput {
  placementIds?: string[];
  folderIds?: string[];
}

export interface DeleteEntriesResponse {
  deletedFolderIds: string[];
  deletedPlacementIds: string[];
}

export interface FolderPathNode {
  id: string;
  parentId: string | null;
  name: string;
}

export interface FolderSearchMatch {
  folderId: string;
  path: FolderPathNode[];
}

export interface FolderSearchResponse {
  matches: FolderSearchMatch[];
  hasMore: boolean;
}

export interface FileUnfiledDocumentsInput {
  papraDocumentIds: string[];
  folderId: string;
}

export interface FileUnfiledDocumentsResponse {
  filedDocumentIds: string[];
}

export interface ImportDocumentInput {
  papraDocumentId: string;
  folderId: string;
}

export interface ImportDocumentResponse {
  placement: Placement;
}

/** Upload is import's sibling: the file travels in the multipart body instead of
 *  an id. Shelf streams those bytes to Papra without storing them, so the only
 *  non-body part of the contract is the destination folder (query param — the
 *  body is forwarded byte for byte, boundary included). */
export interface UploadDocumentInput {
  folderId: string;
}

/** Multipart field carrying the uploaded file, on both sides of the proxy. */
export const UPLOAD_FILE_FIELD = "file";

/** Per-file cap on what one upload request may push through the process. Papra
 *  enforces its own organization-plan limit on top of this, and rejects what it
 *  cannot store; this one only keeps a single-process server from being used as
 *  a relay for unbounded payloads. */
export const UPLOAD_MAX_FILE_BYTES = 50 * 1024 * 1024;

/** One Papra document as listed for the import picker (references only). */
export interface PapraDocumentSummary {
  papraDocumentId: string;
  name: string;
  mimeType?: string;
}

export interface PapraDocumentListResponse {
  documents: PapraDocumentSummary[];
}

export interface MeResponse {
  authenticated: boolean;
  user?: ShelfUser;
  csrfToken?: string;
}

export interface HealthResponse {
  ok: boolean;
  service: "paprashelf-api";
}
