-- M3 schema. Mirrors architecture.md §7.
-- Shelf owns organization only: folders, placements, Papra references. No file bytes.
-- Access follows Papra: all org users share all files AND all folders.
-- users is login identity only and owns nothing.

CREATE TABLE IF NOT EXISTS users (
  sub TEXT PRIMARY KEY,
  email TEXT,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID REFERENCES folders (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (parent_id, name)
);
CREATE INDEX IF NOT EXISTS folders_parent_idx ON folders (parent_id);
-- Postgres treats NULLs as distinct, so the UNIQUE above does not stop
-- duplicate root names; enforce those explicitly.
CREATE UNIQUE INDEX IF NOT EXISTS folders_root_name_idx ON folders (name) WHERE parent_id IS NULL;

CREATE TABLE IF NOT EXISTS papra_documents (
  papra_document_id TEXT PRIMARY KEY,
  papra_org_id TEXT NOT NULL,
  cached_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS placements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id TEXT NOT NULL REFERENCES papra_documents (papra_document_id) ON DELETE CASCADE,
  folder_id UUID NOT NULL REFERENCES folders (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (document_id, folder_id)
);
CREATE INDEX IF NOT EXISTS placements_folder_idx ON placements (folder_id);
