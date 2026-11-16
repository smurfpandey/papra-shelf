// Domain errors the services throw instead of leaking the database's or Papra's
// vocabulary upward. Routes map these to status codes; nothing below services/
// ever sees a Postgres SQLSTATE or an upstream HTTP status.
//
// The rule: a service translates at its own boundary (see isUnknownFolder /
// isDuplicate below) so that `routes/` can branch on `instanceof` and stay free
// of infrastructure detail.

/** A folder id that does not exist, or that Postgres rejected as a foreign key
 *  (SQLSTATE 23503) — a folder deleted between the check and the write. */
export class UnknownFolderError extends Error {
  constructor(message = "unknown folder") {
    super(message);
    this.name = "UnknownFolderError";
  }
}

/** The write conflicts with an existing row that the caller cannot see: a folder
 *  name already used under this parent (23505), or a placement that already
 *  exists in the target folder. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** Postgres rejected a referenced folder (SQLSTATE 23503). Recognises both
 *  Kysely's raw `code` and a wrapped cause, so a service can translate wherever
 *  the query was issued. */
export function isUnknownFolder(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } };
  return candidate?.code === "23503" || candidate?.cause?.code === "23503";
}

/** Unique-violation (SQLSTATE 23505). */
export function isConflict(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } };
  return candidate?.code === "23505" || candidate?.cause?.code === "23505";
}
