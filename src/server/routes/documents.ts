// Document endpoints: search Papra, file an existing document, and stream a new
// upload through to Papra. The last one is why this file touches request.log and
// nothing else — every byte of it is handled in services/documents.ts.
import type { FastifyInstance } from "fastify";
import {
  ImportDocumentResponseSchema,
  ImportDocumentSchema,
  PapraDocumentListResponseSchema,
  PapraDocumentsQuerySchema,
  UploadDocumentQuerySchema,
} from "../../shared/index.js";
import { PapraUpstreamError } from "../lib/papra-client.js";
import { importDocument, searchDocuments, uploadDocument } from "../services/documents.js";

export async function registerDocumentRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/papra/documents", async (request, reply) => {
    const parsed = PapraDocumentsQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid document query" });
    const documents = await searchDocuments(parsed.data.search);
    return PapraDocumentListResponseSchema.parse({
      documents: documents.map((document) => ({
        papraDocumentId: document.id,
        name: document.name,
        ...(document.mimeType ? { mimeType: document.mimeType } : {}),
      })),
    });
  });

  app.post("/api/import", async (request, reply) => {
    const parsed = ImportDocumentSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid import" });
    const placement = await importDocument(parsed.data);
    if (!placement) return reply.code(404).send({ error: "document not found in Papra" });
    return ImportDocumentResponseSchema.parse({ placement });
  });

  app.post("/api/upload", async (request, reply) => {
    const parsed = UploadDocumentQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid upload" });
    const { folderId } = parsed.data;
    const contentType = request.headers["content-type"] ?? "";
    try {
      const { placement, fileName } = await uploadDocument({
        folderId,
        // The parser above hands over the raw request: this is the same byte
        // stream Papra is meant to parse, boundary included.
        body: request.raw,
        contentType,
        contentLength: request.headers["content-length"],
      });
      request.log.info({ documentId: placement.documentId, folderId, fileName }, "papra upload filed");
      return ImportDocumentResponseSchema.parse({ placement });
    } catch (error) {
      if (error instanceof PapraUpstreamError) {
        // Papra refusing the file is a client-visible problem, not an outage.
        if (error.status === 413) return reply.code(413).send({ error: "Papra rejected the file: too large" });
        if (error.status >= 400 && error.status < 500) {
          return reply.code(400).send({ error: "Papra rejected the file" });
        }
      }
      throw error;
    }
  });
}
