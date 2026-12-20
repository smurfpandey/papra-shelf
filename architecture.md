# PapraShelf — Architecture

Source of truth for what PapraShelf is, how it is structured, and the rules every change must follow.
`AGENTS.md` points here; read both before writing code.

## 1. Purpose

PapraShelf is a lightweight filesystem-style organization and navigation layer for [Papra](https://papra.app/en/).
It provides a familiar file-explorer experience for organizing Papra documents into folders, while document
storage and document management stay with Papra.

> **Papra owns the documents. PapraShelf owns the organization.**

PapraShelf never becomes a second document store and never replaces Papra's document-management capabilities.

## 2. Technology stack

| Area              | Technology                  | Role                                            |
| ----------------- | --------------------------- | ----------------------------------------------- |
| Package           | single pnpm package         | One `package.json` at the repo root             |
| Runtime           | Node.js 26                  | One process serves the API and the UI          |
| Frontend          | Vue 3 + TypeScript          | File-explorer UI                                |
| File manager UI   | SVAR FileManager (Vue)      | Explorer UI only, not source of truth           |
| Backend           | Node.js 26 + Fastify        | App logic, auth, Papra integration, serves UI   |
| Validation        | Zod                         | Runtime validation at application boundaries    |
| Database          | PostgreSQL                  | Shelf-owned data only (no file bytes)           |
| Database access   | Kysely                      | Type-safe SQL query builder, no heavy ORM       |
| Authentication    | OIDC via PocketID (only)    | No local username/password                      |
| Document system   | Papra API (single token)    | Document storage and document operations        |
| Image             | Docker, published to GHCR   | This repo builds the image; deploy lives elsewhere |

TypeScript everywhere except infra/config. `strict: true`.

## 3. Layout (one package, one process)

```text
paprashelf/
├── index.html        # client entry: loads /src/web/main.ts
├── vite.config.ts    # client build only → dist/web (no dev server, no proxy)
├── tsconfig.json     # client + shared (Bundler resolution, vue-tsc)
├── tsconfig.server.json  # server + shared (NodeNext → dist/server)
├── .env.example      # copy to .env; the only env file in the repo
├── migrations/       # plain SQL, applied at boot in filename order
├── src/
│   ├── server/       # Fastify, layered: index.ts (composition root),
│   │                 #   routes/ (HTTP), services/ (domain + all SQL), lib/ (infra)
│   ├── web/          # Vue + SVAR explorer
│   └── shared/       # models + Zod schemas, imported as source by both sides
├── Containerfile     # multi-stage: build once, serve one app
├── compose.example.yml # reference-only example for running the image
└── .github/workflows/publish.yml  # build + push image to GHCR
```

Rules:

* One package, one `package.json`, one lockfile, one `.env`. No workspaces, no Turbo/Nx.
* `src/shared` is imported by relative path from both sides (`../shared/index.js` from
  `src/server/index.ts`, `../../shared/index.js` from a nested `src/server/*/` module,
  `../shared/index` in the client). It is never compiled as a separate package, so a contract
  change needs no build step to reach its consumers.
* **Build once, serve one app:** `pnpm build` emits `dist/web` (Vite) and `dist/server` (tsc);
  `pnpm start` runs `node dist/server/index.js`, which serves the API and the built UI from a
  single process on a single port. No separate frontend hosting, no CORS between app and API.
* **Dev has the same shape:** `pnpm dev` runs the same Fastify process with Vite in middleware
  mode, so the SPA, the API, the OIDC callback, and HMR all share one origin (`PORT`, 3000 by
  default). No second dev server, no proxy, and `APP_BASE_URL` means the same thing in both modes.
* **The server is layered, and the dependency direction never bends.** `index.ts` is the
  composition root and the only module that wires everything together:

```text
src/server/
├── index.ts        # builds Fastify, applies cross-cutting concerns (headers, the
│                   # /api/* guard, rate limits, the error contract), registers
│                   # routes, listens. No domain logic, no SQL.
├── routes/         # HTTP layer: parse with the shared Zod schemas, call one
│   │               # service, turn domain errors into status codes.
│   │               # Fastify only. No SQL, no infrastructure calls beyond
│   │               # the error types it maps (PapraUpstreamError, UploadRejected)
│   │               # and the auth route's cookies and rate limiter.
│   ├── services/    # the domain: folders, documents, tree, sync, auth flows, and
│   │               # services/errors.ts. All SQL lives here. No Fastify types.
│   └── lib/         # infrastructure: db, env, migrate, rate-limit, request-path,
│                   # paths, session (cookie/JWE mechanism), papra-client,
│                   # upload-stream, web (SPA serving). Imports neither layer above.
```

  Concretely: `lib/` must not import `services/` or `routes/`; `services/` must not import
  `fastify` (a service that wants to log takes a small structural logger type, see
  `SyncLogger` in `services/sync.ts`) nor `routes/`; `routes/` must not import `lib/db` or run
  SQL. A service translates its own boundary — a rejected folder id becomes
  `UnknownFolderError`, a duplicate name or placement a `ConflictError` — so no route reads a
  PostgreSQL SQLSTATE or a Papra HTTP status to decide a response.


## 4. Runtime topology

```text
                    ┌──────────────┐
                    │   PocketID   │  OIDC only
                    └──────┬───────┘
                           │ login (Code + PKCE, confidential client)
                           ▼
Browser ───────► Fastify (one process, one port: /api/* + /auth/* + the Vue app)
                    │  │  │
                    │  │  └──► Papra API (single service token, server-side only)
                    │  └─────► PostgreSQL via Kysely (organization state only)
                     └────────► Vue + SVAR FileManager (explorer UI, live from /api/tree)
```

* Vue never talks to Papra directly and never sees `PAPRA_API_TOKEN`.
* Fastify is the integration boundary: auth session, Shelf logic, Papra calls, and the UI itself
  (Vite in dev, `dist/web` in production — see `src/server/lib/web.ts`).
* PostgreSQL stores folders, placements, Papra references, user identity — never PDF bytes.
* Deployment (reverse proxy, Postgres, Papra, HTTPS) lives in a separate repo. This repo only
  publishes a runnable image plus documents required env vars.

## 5. Frontend — Vue + SVAR FileManager

* File-explorer metaphor: current folder view, breadcrumbs, tree, list/tiles, selection,
  context menus, and folder/document organization actions.
* SVAR FileManager (`@svar-ui/vue-filemanager`, Willow theme) is a pure UI component:
  props `data`, `drive`, `mode`, `panels`; events/actions `create-file`, `rename-file`,
  `move-files`, `copy-files`, `delete-files`, `open-file`, `download-file`, `request-data`,
  `provide-data`; extension via `api.intercept()` and `api.setNext(provider)`.
* Shelf model is adapted to the SVAR item shape (`{ id: "/path/like/id", type, size?, date? }`)
  in an adapter module; backend stays the source of truth.
* The explorer loads live from the backend: on mount `app` fetches the root folder
  list (`GET /api/tree`); opening a folder fetches that branch (`GET
  /api/tree?folderId=…`) via SVAR's `request-data` / `provide-data` flow, so every
  folder open is an API request. `TreeResponse` items are adapted to the SVAR item
  shape in `explorer/explorerAdapter.ts` and fed to `<Filemanager :data>`.
  Universe (`/Universe`) and Unfiled (`/Unfiled`) are always present, even if the
  API is unreachable. There is no mock data in `src/web/`.
* Branches are paged, never fetched whole: a page is `TREE_PAGE_SIZE` (100) rows,
  sliced by `offset` (`limit` up to `TREE_PAGE_SIZE_MAX`), and the response carries
  `hasMore`. `src/web` keeps one paging cursor per opened branch and appends the next
  page when the user scrolls to the end of the loaded rows (with a "Load more"
  button as the keyboard/fallback trigger, and a "loading more…" badge). Pages are
  ordered folders first, then documents, each by name with the row id as the stable
  tiebreaker; `hasMore` comes from counted rows, so appending pages walks the branch
  exactly once. Root pages keep Universe + Unfiled in the ordered stream.
* Navigation is in the URL (`?folder=<backend folder id or virtual sentinel>`,
  absent = root), so any folder is a shareable link: opening a folder pushes a
  history entry, back/forward restores it, and loading a link deep-opens that
  folder (nested folders resolve top-down on demand).
* Getting files in happens from inside a real folder only: an **Upload** button
  in the header and **Upload to this folder…** in the folder body menu open one
  hidden file input, and the picked files are posted to `/api/upload` one at a
  time (the header badge shows which one is in flight). Oversized files are
  skipped before the request, the branch is refreshed once at the end, and failed
  files are reported in the header notice. The same menu also offers
  **Import from Papra…**, which files a document that already exists in Papra.

## 6. Backend — Fastify (single app)

Owns: sessions (PocketID), folder CRUD, document placements, explorer state for SVAR's
`RestDataProvider` contract, and static serving.

Sketch of the API surface (authoritative contract evolves in `src/shared/`):

```text
GET  /healthz
GET  /auth/login  → PocketID      GET /auth/callback   POST /auth/logout
GET  /api/me
GET  /api/tree?folderId=&offset=&limit=
                                  # entries in a folder (uuid) or null=root, one page
                                  # (limit default 100, max 200) + hasMore;
                                  # "universe" = every Papra PDF + filing state (inFolders);
                                  # "unfiled" = documents with no placement
POST /api/folders  PATCH /api/folders/:id  POST /api/move  POST /api/delete
GET  /api/papra/documents?search=   # org's Papra documents for the import picker
                                    # (references only; Papra searchQuery syntax
                                    # passes through: plain text, tag:, name:, …)
POST /api/import {papraDocumentId, folderId}   # file an existing Papra doc into a
                                    # folder (folderId required; dupes silent)
POST /api/upload?folderId=  (multipart)  # create a document in Papra from an
                                    # uploaded file and file it into folderId;
                                    # one `file` part per request, streamed to
                                    # Papra without being stored (capped at
                                    # UPLOAD_MAX_FILE_BYTES); same placement
                                    # response as /api/import
```

All inputs validated with Zod schemas from `src/shared/`; all `/api/*` except the `/api/me`
session bootstrap require a valid session, and mutating requests also require the session
CSRF token. `/healthz` is public.

## 7. Database — PostgreSQL + Kysely

Small relational model, plain SQL migrations in `migrations/`, Kysely typed queries.
Migration files are applied automatically at boot (`migrate()` in `src/server/lib/migrate.ts`
runs before the port binds) and must stay re-runnable (`IF NOT EXISTS`): there is no
migration-state table, which is enough because the image is a single process.

```text
users(sub PK, email, display_name, created_at) — login identity only, owns nothing
folders(id PK, parent_id → folders NULL=root, name, created_at,
        UNIQUE(parent_id, name) + unique root names via partial index)
papra_documents(papra_document_id PK, papra_org_id, cached_name, created_at)
placements(id PK, document_id → papra_documents, folder_id → folders,
           created_at, UNIQUE(document_id, folder_id))
```

Access follows Papra: all users share one org, so folders, documents, and
placements are all org-wide — whoever creates a folder, everyone sees it.
`placements` is a junction so one Papra document can live in N folders without copies.
MVP may enforce one placement per document; the schema already allows many.

"Universe" and "Unfiled" are permanent virtual folders synthesized by the backend
(ids `universe` / `unfiled`, reserved non-UUIDs, never DB rows): Universe lists every
known Papra document with the folder names it is filed in, Unfiled lists only
documents with no placement. The root listing always includes both, and the UUID-only
mutation schemas reject any write targeting them. Both virtual branches page like
any other branch, so a large Universe is streamed 100 rows at a time.

## 8. Auth — PocketID OIDC only

* Standard Authorization Code + PKCE against PocketID discovery
  (`<POCKETID_BASE_URL>/.well-known/openid-configuration`), confidential client.
* Login state, nonce, and the PKCE verifier are held in a short-lived encrypted HttpOnly
  transaction cookie; the session is an encrypted, SameSite HttpOnly cookie with a
  separate CSRF token returned by `/api/me` and required for mutating API requests.
* PocketID client config (callback `<APP_BASE_URL>/auth/callback`, allowed groups) is ops concern.
* `sub` claim keys `users.sub`; there is no per-user data scoping: any authenticated org user
  sees all folders and files. PocketID client allowed groups are the access boundary.
* OIDC discovery/token requests have bounded timeouts, and the backend validates provider
  metadata, S256 PKCE support, state, nonce, and ID-token claims.
* Required env: `APP_BASE_URL` (the single-app origin, without a path), `POCKETID_BASE_URL`
  (issuer), `POCKETID_CLIENT_ID`, `POCKETID_CLIENT_SECRET`, `SESSION_SECRET`.

## 9. Papra integration — single service token

* Server-side `fetch` client using `PAPRA_API_URL` + `PAPRA_API_TOKEN` (+ `PAPRA_ORG_ID`).
  Requests use bounded timeouts, no redirects, and validate the configured organization
  and upstream response shapes; the service token never reaches `src/web/`.
* Reference sync: virtual-branch reads (`universe` / `unfiled`) first refresh the cached
  references via `GET /api/organizations/:id/documents` (id, org, name only — never
  file bytes), upserted into `papra_documents`, never deleted. Tree reads also filter
  cached references by `PAPRA_ORG_ID`. Refreshes are single-flight with a short
  cooldown; a Papra outage degrades to the cached rows instead of failing the request.
* Import picker: `GET /api/papra/documents?search=` proxies the same list endpoint with
  Papra's `searchQuery` (so `tag:`, `name:`, plain text all work). Import fetches the
  single document (404 if unknown), reuses the upsert so a row survives retries, and
  inserts a `placements` row with `ON CONFLICT DO NOTHING` — filing an already-filed
  document returns the existing placement untouched.
* Upload: `POST /api/upload?folderId=` streams the browser's multipart body to
  `POST /api/organizations/:id/documents` (Papra's `documents:create`) byte for byte, same
  boundary, so Papra parses its own `file` part and keeps the bytes. Shelf reads the first
  part's headers only — to require the `file` field and a usable file name — and never
  buffers or stores the content (`src/server/lib/upload-stream.ts`). One file per request, capped at
  `UPLOAD_MAX_FILE_BYTES` (declared length checked up front, stream counted as it flows,
  the cap aborting the upstream request), with a longer timeout than the metadata reads.
  The created document is filed with the same upsert + `ON CONFLICT DO NOTHING` as an
  import, so re-uploading a file Papra already has (it dedupes by content hash) just
  re-files the existing document. Papra's own limits and rejections are reported as-is.
* No download or file-byte-serving endpoint belongs in Shelf; the frontend only opens the
  server-provided Papra links. Per-user Papra tokens are explicitly out of scope.

## 10. Image and delivery

* Multi-stage `Containerfile` on Node 26: `pnpm build` (Vite → `dist/web`, tsc → `dist/server`),
  runtime installs production dependencies only and copies `dist` plus `migrations`; `CMD` runs
  `node dist/server/index.js`; `EXPOSE` one port; `HEALTHCHECK` on `/healthz`. The runtime runs as
  the unprivileged `node` user. Vue/Vite are build-time only and stay out of the runtime layer.
  The build copies the committed lockfile and `pnpm-workspace.yaml` (pnpm build approvals),
  installs with `--frozen-lockfile`, and the `.dockerignore` keeps local env files, VCS state,
  and build output out of the context.
* CI publishes to GHCR on main/workflow dispatch. `compose.example.yml` is a reference-only
  example for people running the image; real deployment manifests and reverse-proxy config stay
  in the deploy repo.
* Runtime env the image needs: `PORT`, `APP_BASE_URL`, `DATABASE_URL`,
  `SESSION_SECRET`, `POCKETID_*`, `PAPRA_API_URL`, `PAPRA_API_TOKEN`, `PAPRA_ORG_ID`.
  `PAPRA_API_URL` is the Papra server origin (no `/api` suffix); the backend client
  appends `/api/...` and authenticates with `Authorization: Bearer <PAPRA_API_TOKEN>`.
  Optional `TRUST_PROXY` (`true`, or comma-separated proxy IPs/CIDRs, or
  `loopback`/`linklocal`/`uniquelocal`) tells Fastify which hops set
  `X-Forwarded-For` so per-IP rate limits and `request.ip` stay correct behind a
  reverse proxy; it is off when unset.
* Fail fast: everything above except `PORT` (defaults to 3000) is required —
  `assertRequiredEnv()` in `src/server/lib/env.ts` validates URL shape, the app origin's
  root path, PostgreSQL URL, minimum session-secret length, and production HTTPS
  for the app and PocketID before the port binds. `APP_BASE_URL` is always the origin
  the browser uses, in dev and production alike, and PocketID must have
  `<APP_BASE_URL>/auth/callback` registered (dev and production can use different
  PocketID clients). `pnpm dev`/`pnpm start` set `NODE_ENV`, which only picks the client
  strategy (Vite middleware vs `dist/web`). Local dev loads the repo-root `.env` when
  present (dotenv; a missing file is a silent no-op, so production — real environment
  only, from the deploy repo — is unaffected).

## 11. Principles (binding)

1. Papra remains the document store — never persist file bytes in Postgres or the image (uploads
   stream through to Papra; nothing is buffered or written to disk).
2. Shelf owns organization — folders, placements, references, navigation.
3. Backend is the integration boundary — frontend talks only to Fastify.
4. PocketID OIDC is the only auth — no passwords, no Papra-token passthrough from clients.
5. Keep the backend one app and the DB small — Fastify + Kysely, no microservices, no ORM.
6. SVAR is UI only — all explorer mutations go through the API and Postgres.
7. Build once, serve one app — single image, single port, single process.
8. Stay small — organization/navigation layer, not a Papra replacement.
