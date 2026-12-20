// Folder organization endpoints: create, rename, move entries between folders,
// delete entries. The services own the SQL and the domain failures; this layer
// owns the request shape, the status codes, and the messages the client shows.
import type { FastifyInstance } from "fastify";
import {
  CreateFolderSchema,
  DeleteEntriesResponseSchema,
  DeleteEntriesSchema,
  FileUnfiledDocumentsResponseSchema,
  FileUnfiledDocumentsSchema,
  FolderSearchQuerySchema,
  FolderSearchResponseSchema,
  FolderParamsSchema,
  FolderSchema,
  MoveEntriesResponseSchema,
  MoveEntriesSchema,
  RenameFolderSchema,
} from "../../shared/index.js";
import { fileUnfiledDocuments } from "../services/documents.js";
import { createFolder, deleteEntries, moveEntries, renameFolder, searchFolders } from "../services/folders.js";

export async function registerFolderRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/folders/search", async (request, reply) => {
    const parsed = FolderSearchQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid folder search" });
    return FolderSearchResponseSchema.parse(await searchFolders(parsed.data.search));
  });

  app.post("/api/folders/file-unfiled", async (request, reply) => {
    const parsed = FileUnfiledDocumentsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid filing request" });
    const filedDocumentIds = await fileUnfiledDocuments(parsed.data);
    return FileUnfiledDocumentsResponseSchema.parse({ filedDocumentIds });
  });

  app.post("/api/folders", async (request, reply) => {
    const parsed = CreateFolderSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid folder" });
    return reply.code(201).send(FolderSchema.parse(await createFolder(parsed.data)));
  });

  app.patch("/api/folders/:id", async (request, reply) => {
    const params = FolderParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid folder id" });
    const body = RenameFolderSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid folder" });
    const folder = await renameFolder(params.data.id, body.data);
    if (!folder) return reply.code(404).send({ error: "folder not found" });
    return FolderSchema.parse(folder);
  });

  // A null targetFolderId unfiles, so the same endpoint covers both gestures.
  app.post("/api/move", async (request, reply) => {
    const parsed = MoveEntriesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid move" });
    return MoveEntriesResponseSchema.parse(await moveEntries(parsed.data));
  });

  app.post("/api/delete", async (request, reply) => {
    const parsed = DeleteEntriesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid delete" });
    const { placementIds = [], folderIds = [] } = parsed.data;
    if (placementIds.length === 0 && folderIds.length === 0) {
      return reply.code(400).send({ error: "nothing to delete" });
    }
    if (placementIds.length + folderIds.length > 500) return reply.code(400).send({ error: "too many entries" });
    return DeleteEntriesResponseSchema.parse(await deleteEntries({ placementIds, folderIds }));
  });
}
