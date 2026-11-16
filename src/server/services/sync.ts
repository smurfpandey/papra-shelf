// Papra → Shelf sync: caches the org's document references (id, org, name)
// into papra_documents so Universe/Unfiled can serve them. Upsert only, never
// delete: deleting a row would cascade its placements and silently unfile
// documents. New Papra documents surface in Unfiled automatically (no placement).
import { getDb } from "../lib/db.js";
import { listPapraDocuments, type PapraDocSummary } from "../lib/papra-client.js";

const SYNC_COOLDOWN_MS = 30_000;
const UPSERT_CHUNK_SIZE = 500;
let syncInFlight: Promise<void> | null = null;
let lastSyncStartedAt = 0;

/** Upsert Papra document references so placements can point at them. Cache
 *  refresh only (name/org); never delete — deleting would cascade placements
 *  and silently unfile documents. Shared by the periodic refresh (Universe/
 *  Unfiled reads) and the import path, keeping both idempotent. */
export async function upsertPapraDocumentRefs(docs: PapraDocSummary[]): Promise<void> {
  const db = getDb();
  for (let index = 0; index < docs.length; index += UPSERT_CHUNK_SIZE) {
    const chunk = docs.slice(index, index + UPSERT_CHUNK_SIZE);
    await db
      .insertInto("papra_documents")
      .values(
        chunk.map((d) => ({
          papra_document_id: d.id,
          papra_org_id: d.organizationId,
          cached_name: d.name,
        })),
      )
      .onConflict((oc) =>
        oc.column("papra_document_id").doUpdateSet((eb) => ({
          papra_org_id: eb.ref("excluded.papra_org_id"),
          cached_name: eb.ref("excluded.cached_name"),
        })),
      )
      .execute();
  }
}

/** The only part of a logger this service uses, declared structurally so that
 *  services/ never imports Fastify: index.ts still passes `app.log` directly. */
export interface SyncLogger {
  info(message: string): void;
  info(details: Record<string, unknown>, message: string): void;
}

export function syncPapraDocuments(log: SyncLogger): Promise<void> {
  if (syncInFlight) return syncInFlight;
  if (Date.now() - lastSyncStartedAt < SYNC_COOLDOWN_MS) return Promise.resolve();
  lastSyncStartedAt = Date.now();
  syncInFlight = (async () => {
    const docs = await listPapraDocuments();
    if (docs.length === 0) {
      log.info("papra sync: no documents found");
      return;
    }
    await upsertPapraDocumentRefs(docs);
    log.info({ count: docs.length }, "papra sync: documents cached");
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}
