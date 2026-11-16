// Kysely database layer (wired up in M3). Tables mirror architecture.md §7.
// Plain SQL migrations live in migrations/ (repo root). No ORM.
import { Kysely, PostgresDialect, type ColumnType, type Generated } from "kysely";
import { Pool } from "pg";
import { env } from "./env.js";

export interface UsersTable {
  sub: string;
  email: string | null;
  display_name: string | null;
  created_at: ColumnType<Date, never, never>;
}

export interface FoldersTable {
  id: Generated<string>;
  parent_id: string | null;
  name: string;
  created_at: ColumnType<Date, never, never>;
}

export interface PapraDocumentsTable {
  papra_document_id: string;
  papra_org_id: string;
  cached_name: string | null;
  created_at: ColumnType<Date, never, never>;
}

export interface PlacementsTable {
  id: Generated<string>;
  document_id: string;
  folder_id: string;
  created_at: ColumnType<Date, never, never>;
}

export interface Database {
  users: UsersTable;
  folders: FoldersTable;
  papra_documents: PapraDocumentsTable;
  placements: PlacementsTable;
}

let db: Kysely<Database> | null = null;

export function getDb(): Kysely<Database> {
  const url = env.databaseUrl;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!db) {
    db = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: url,
          connectionTimeoutMillis: 5_000,
          idleTimeoutMillis: 30_000,
          max: 10,
        }),
      }),
    });
  }
  return db;
}
