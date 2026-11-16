// Folder organization endpoints: create, rename, move entries between folders,
// delete entries. The services own the SQL and the domain failures; this layer
// owns the request shape, the status codes, and the messages the client shows.
import type { FastifyInstance } from "fastify";
import {
  CreateFolderSchema,
  DeleteEntriesResponseSchema,
  DeleteEntriesSchema,
  FolderParamsSchema,
  FolderSchema,
  MoveEntriesResponseSchema,
  MoveEntriesSchema,
  RenameFolderSchema,
} from "../../shared/index.js";
import { ConflictError, UnknownFolderError } from "../services/errors.js";
import { createFolder, deleteEntries, moveEntries, renameFolder } from "../services/folders.js";

export async function registerFolderRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/folders", async (request, reply) => {
    const parsed = CreateFolderSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid folder" });
    try {
      return reply.code(201).send(FolderSchema.parse(await createFolder(parsed.data)));
    } catch (error) {
      if (error instanceof ConflictError) {
        return reply.code(409).send({ error: "a folder with this name already exists here" });
      }
      if (error instanceof UnknownFolderError) return reply.code(400).send({ error: "unknown parent folder" });
      throw error;
    }
  });

  app.patch("/api/folders/:id", async (request, reply) => {
    const params = FolderParamsSchema.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid folder id" });
    const body = RenameFolderSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid folder" });
    try {
      const folder = await renameFolder(params.data.id, body.data);
      if (!folder) return reply.code(404).send({ error: "folder not found" });
      return FolderSchema.parse(folder);
    } catch (error) {
      if (error instanceof ConflictError) {
        return reply.code(409).send({ error: "a folder with this name already exists here" });
      }
      throw error;
    }
  });

  // A null targetFolderId unfiles, so the same endpoint covers both gestures.
  app.post("/api/move", async (request, reply) => {
    const parsed = MoveEntriesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid move" });
    try {
      return MoveEntriesResponseSchema.parse(await moveEntries(parsed.data));
    } catch (error) {
      if (error instanceof UnknownFolderError) return reply.code(400).send({ error: "unknown target folder" });
      if (error instanceof ConflictError) return reply.code(409).send({ error: "already filed in the target folder" });
      throw error;
    }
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
