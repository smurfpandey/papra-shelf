import { z } from "zod";
import {
  TREE_OFFSET_MAX,
  TREE_PAGE_SIZE,
  TREE_PAGE_SIZE_MAX,
  UNFILED_FOLDER_ID,
  UNIVERSE_FOLDER_ID,
} from "./shelf.js";

export const FolderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "Folder name contains control characters");

export const ShelfUserSchema = z.object({
  sub: z.string().min(1).max(512),
  email: z.string().email().max(320).optional(),
  displayName: z.string().min(1).max(255).optional(),
});

export const FolderSchema = z.object({
  id: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  name: FolderNameSchema,
  createdAt: z.string().datetime(),
});

export const PapraDocumentRefSchema = z.object({
  papraDocumentId: z.string().min(1).max(512),
  papraOrgId: z.string().min(1).max(512),
  cachedName: z.string().max(1024).optional(),
});

export const PlacementSchema = z.object({
  id: z.string().uuid(),
  documentId: z.string().min(1).max(512),
  folderId: z.string().uuid(),
});

export const ShelfLinksSchema = z.object({
  viewerUrl: z.string().url().max(2048).optional(),
  detailUrl: z.string().url().max(2048).optional(),
});

export const VirtualFolderIdSchema = z.enum([UNIVERSE_FOLDER_ID, UNFILED_FOLDER_ID]);

export const TreeItemSchema = z.object({
  id: z.string().min(1).max(1024),
  kind: z.enum(["folder", "document"]),
  name: z.string().min(1).max(1024),
  folderId: z.union([z.string().uuid(), VirtualFolderIdSchema]).nullable(),
  document: PapraDocumentRefSchema.optional(),
  links: ShelfLinksSchema.optional(),
  virtual: z.literal(true).optional(),
  placementId: z.string().uuid().optional(),
  inFolders: z.array(z.string().max(255)).max(500).optional(),
  updatedAt: z.string().datetime().optional(),
});

export const TreeResponseSchema = z.object({
  folderId: z.string().nullable(),
  items: z.array(TreeItemSchema),
  hasMore: z.boolean(),
});

export const TreeQuerySchema = z.object({
  folderId: z.union([z.string().uuid(), VirtualFolderIdSchema]).nullable().optional(),
  offset: z.coerce.number().int().min(0).max(TREE_OFFSET_MAX).default(0),
  limit: z.coerce.number().int().min(1).max(TREE_PAGE_SIZE_MAX).default(TREE_PAGE_SIZE),
});

export const CreateFolderSchema = z.object({
  parentId: z.string().uuid().nullable(),
  name: FolderNameSchema,
});

export const RenameFolderSchema = z.object({
  name: FolderNameSchema,
});

export const MoveEntriesSchema = z.object({
  placementIds: z.array(z.string().uuid()).min(1).max(500),
  targetFolderId: z.string().uuid().nullable(),
});

export const MoveEntriesResponseSchema = z.object({
  movedPlacementIds: z.array(z.string().uuid()).max(500),
});

export const DeleteEntriesSchema = z.object({
  placementIds: z.array(z.string().uuid()).max(500).optional(),
  folderIds: z.array(z.string().uuid()).max(500).optional(),
});

export const DeleteEntriesResponseSchema = z.object({
  deletedFolderIds: z.array(z.string().uuid()).max(500),
  deletedPlacementIds: z.array(z.string().uuid()).max(500),
});

export const FolderSearchQuerySchema = z.object({
  search: z.string().trim().min(1).max(200),
});

export const FolderPathNodeSchema = z.object({
  id: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  name: FolderNameSchema,
});

export const FolderSearchResponseSchema = z.object({
  matches: z.array(z.object({
    folderId: z.string().uuid(),
    path: z.array(FolderPathNodeSchema).min(1).max(1000),
  })).max(200),
  hasMore: z.boolean(),
});

export const FileUnfiledDocumentsSchema = z.object({
  papraDocumentIds: z.array(z.string().min(1).max(512)).min(1).max(200)
    .refine((ids) => new Set(ids).size === ids.length, "Duplicate document ids"),
  folderId: z.string().uuid(),
});

export const FileUnfiledDocumentsResponseSchema = z.object({
  filedDocumentIds: z.array(z.string().min(1).max(512)).max(200),
});

export const ImportDocumentSchema = z.object({
  papraDocumentId: z.string().min(1).max(512),
  folderId: z.string().uuid(),
});

export const ImportDocumentResponseSchema = z.object({
  placement: PlacementSchema,
});

export const UploadDocumentQuerySchema = z.object({
  folderId: z.string().uuid(),
});

/** Name of an uploaded file, i.e. the multipart part filename Papra stores as the
 *  document name and Shelf caches as `cached_name`. Checked before the bytes are
 *  forwarded, so a hostile or broken name never reaches Papra. */
export const UploadFileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "File name contains control characters");

export const PapraDocumentSummarySchema = z.object({
  papraDocumentId: z.string().min(1).max(512),
  name: z.string().min(1).max(1024),
  mimeType: z.string().max(255).optional(),
});

export const PapraDocumentListResponseSchema = z.object({
  documents: z.array(PapraDocumentSummarySchema).max(10_000),
});

export const PapraDocumentsQuerySchema = z.object({
  search: z.string().trim().min(1).max(200).optional(),
});

export const MeResponseSchema = z.object({
  authenticated: z.boolean(),
  user: ShelfUserSchema.optional(),
  csrfToken: z.string().min(32).max(256).optional(),
});

export const FolderParamsSchema = z.object({ id: z.string().uuid() });

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.literal("paprashelf-api"),
});
