// The explorer branch: one page of children plus placements, paged by the
// client-held cursor. Opening a virtual folder (Universe, Unfiled) first kicks a
// best-effort Papra sync so the listing is not served purely from cache.
import type { FastifyInstance } from "fastify";
import { TreeQuerySchema, TreeResponseSchema, isVirtualFolderId } from "../../shared/index.js";
import { getTree } from "../services/tree.js";
import { syncPapraDocuments } from "../services/sync.js";

export async function registerTreeRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/tree", async (request, reply) => {
    const parsed = TreeQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid tree query" });
    const { folderId = null, offset, limit } = parsed.data;
    if (isVirtualFolderId(folderId)) {
      try {
        await syncPapraDocuments(request.log);
      } catch {
        // A failed sync is not a failed request: the cached refs still list.
        request.log.warn("papra sync failed, serving cached documents");
      }
    }
    const tree = await getTree(folderId, offset, limit);
    return TreeResponseSchema.parse(tree);
  });
}
