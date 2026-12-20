# AGENTS.md — PapraShelf contributor instructions

Read `architecture.md` first. It is the source of truth for stack, layout, and principles.
These instructions tell coding agents how to work in this repo. Keep both files in sync:
if a change contradicts `architecture.md`, update the plan there first or do not make the change.

## 1. Repo shape (one package, one process, one port)

* A single `package.json` at the repo root. No `pnpm-workspace.yaml`, no sub-packages.
* Three source folders, and the only rule that matters:
  * `src/server/` — Fastify, in three layers plus a composition root:
    `index.ts` (wiring only), `routes/` (HTTP), `services/` (domain + all SQL), `lib/`
    (infrastructure: db, env, migrate, papra-client, upload-stream, session, SPA serving)
  * `src/web/` — Vue + SVAR client, built by Vite into `dist/web`
  * `src/shared/` — models and Zod schemas used by both sides
* `src/shared` is imported as **source**, not as a package: `../shared/index.js` from
  `src/server/index.ts` and `../../shared/index.js` from any nested `src/server/*/` module
  (NodeNext), `../shared/index` from the client. Never copy-paste a model between the two sides,
  and never re-add a workspace/`types` package to share code.
* One `.env` at the repo root, loaded by `src/server/lib/env.ts`; `.env.example` documents it.
  `APP_BASE_URL` is always the origin the browser uses — the same in dev and production.
* Runtime: **Node.js 26** everywhere (Docker base, CI, `engines`).
* **One process serves everything.** Dev: `pnpm dev` boots Fastify with Vite in middleware mode
  (HMR included), so there is no second dev server and no proxy. Production: `pnpm build` emits
  `dist/web` (Vite) + `dist/server` (tsc) and `pnpm start` serves both from one port. No separate
  frontend deployment, no app→api CORS setup, no second port.
* **`src/server/index.ts` is the entry point** and must stay that one file: `pnpm dev`,
  `pnpm start` and the Docker `CMD` all name it. Layering must never split the boot path.
* **Layer direction, enforced when reviewing:**
  * `routes/` may import `services/`, `lib/`, `src/shared` and Fastify. It parses input with
    the shared schemas, calls one service, and maps domain errors to status codes. No SQL.
  * `services/` may import `lib/` and `src/shared` only. All Kysely queries live here, and it
    must not import `fastify` (declare a small structural logger type instead).
  * `lib/` imports neither `services/` nor `routes/`.
  * A service translates its own boundary into `services/errors.ts` types, so no route ever
    branches on a PostgreSQL SQLSTATE or a Papra HTTP status.

## 2. How to work

* Commands (pnpm, from repo root):
  * `pnpm install`
  * `pnpm dev` — Fastify on `PORT` (default 3000) with the Vue app and HMR on the same origin
  * `pnpm build` — `build:web` (Vite → `dist/web`) then `build:server` (tsc → `dist/server`)
  * `pnpm start` — production: serves `dist/web` + `/api/*` (run `pnpm build` first)
  * `pnpm typecheck` — `vue-tsc` for client+shared, then `tsc` for server+shared
* Two tsconfigs, on purpose: `tsconfig.json` (client, `Bundler` resolution, `vue-tsc`) and
  `tsconfig.server.json` (server, `NodeNext`, emits `dist/server`). Keep both in sync when a
  compiler option is added.
* The server tsconfig pins `"lib": ["ES2022"]` on purpose: without it TypeScript defaults to
  `lib.es2022.full` and gives the server DOM's `fetch` types, which lack `duplex` and reject
  Node streams as bodies (that is what breaks the streamed upload proxy). Do not "clean up" the
  explicit `lib` there, and keep DOM types in the client config only.
* The explorer loads live from the backend: `src/web` fetches the folder list from `/api/tree` on
  mount (see `architecture.md` §5). Do not reintroduce mock data; if the API is unreachable the UI
  still shows the permanent Universe & Unfiled folders.
* Branches are paged (100 rows, `hasMore`), never fetched whole: keep page cursors per opened
  branch in `src/web/App.vue`, and never append onto cached pages that a write invalidated (see
  `stale` there).
* Keep changes scoped to one folder per step: change `src/shared` first when the API contract
  changes, then `src/server`, then `src/web`.
* Verify by running `pnpm typecheck` and `pnpm build`. If Node/pnpm is unavailable in the sandbox,
  say what you ran and what the reviewer should run.

## 3. Binding rules (from architecture.md)

1. **Papra owns documents; Shelf owns organization.** Never store file bytes in Postgres, in the
   image, or in `src/shared`. Only Papra document IDs, org IDs, cached names, folders, placements.
2. **Frontend talks only to Fastify.** No Papra calls, no `PAPRA_API_TOKEN` in `src/web`. No OIDC
   logic in Vue beyond redirect-on-401 and showing the session user.
3. **PocketID OIDC is the only auth.** No local passwords. Backend owns login/callback/logout,
   session cookie, and the `/api/*` guard. Auth proves org membership only — there is no
   per-user data scoping; any authenticated user sees all shared folders and files.
4. **Zod at boundaries.** Every Fastify input/output DTO validates against a schema in
   `src/shared`. Keep TS interfaces and Zod schemas side by side and named identically.
5. **Kysely, small schema.** Tables: `users`, `folders`, `papra_documents`, `placements`
   (see architecture.md §7). Plain SQL migrations in `migrations/` at the repo root. No ORM, no
   new tables without updating architecture.md.
6. **SVAR is UI only.** Explorer behavior goes through `api.intercept()` / provider wiring and
   the `/api/*` contract. `src/web` holds no authoritative state; TreeItems are adapted to the
   SVAR shape in `src/web/explorer/explorerAdapter.ts` and there is no mock data in `src/web/`.
7. **One image, one process, one port.** Do not add services, sidecars, extra ports, or a second
   dev server. Real deployment (reverse proxy, Postgres, Papra, HTTPS) lives in another repo;
   this repo ships the image (`Containerfile`), GHCR workflow, env docs, and a reference-only
   `compose.example.yml` for people running it.
8. **Stay small.** Folders, placements, upload/import/open/download proxy. Nothing that turns
   Shelf into a document manager.

## 4. Do not

* Add Turbo, Nx, Lerna, a pnpm workspace, or any other multi-package tooling.
* Re-introduce a second dev server (standalone Vite + proxy) or a separate frontend deployment.
* Import server modules from `src/web` (Node built-ins would land in the browser bundle) or web
  modules from `src/server`.
* Add a second auth mechanism or accept Papra tokens from the browser.
* Call Papra from `src/web`, or leak `PAPRA_*` / `SESSION_SECRET` / `POCKETID_CLIENT_SECRET` into
  frontend code, logs, or the image layers unnecessarily.
* Commit `node_modules/`, `dist/`, `.env`, or IDE state (see `.gitignore`).
* Add real deployment manifests (live Compose overrides, reverse-proxy configs, homelab docs) here — that remains the deploy repo's job; `compose.example.yml` is reference-only.

## 5. Env vars (reference; deployment repo owns values)

`PORT`, `APP_BASE_URL`, `DATABASE_URL`, `SESSION_SECRET`, `POCKETID_BASE_URL`,
`POCKETID_CLIENT_ID`, `POCKETID_CLIENT_SECRET`, `PAPRA_API_URL`, `PAPRA_API_TOKEN`, `PAPRA_ORG_ID`,
optional `TRUST_PROXY` (proxy IPs/CIDRs for correct client IPs behind a reverse proxy).
`NODE_ENV` is set by the scripts (`pnpm dev` / `pnpm start`), not by hand: it picks the client
strategy (Vite middleware vs `dist/web`).
New server env requires: code default/dev handling, Containerfile/CI pass-through if needed, and a
one-line doc touch in `architecture.md` §10.

## 6. Definition of done for a change

* `pnpm typecheck` and `pnpm build` pass, or are explicitly reported as unrunnable here with the
  exact command for the reviewer.
* No rule in §3 violated; `architecture.md` updated if topology, schema, API, or env changed.
* No secrets committed; no mock data in `src/web/`; one-process serving still intact.
