# papra-shelf

A Google Drive-style virtual filesystem for organizing Papra documents into folders, without duplicating the underlying documents.

## Run it

One Node app, one port, no second dev server and no proxy.

```sh
pnpm install
cp .env.example .env   # fill it in; PocketID must have <APP_BASE_URL>/auth/callback registered
pnpm dev               # http://localhost:3000
```

Production is the same origin, just built:

```sh
pnpm build             # dist/web (Vite) + dist/server + dist/shared (tsc)
pnpm start
```

`src/server` (Fastify: `/api/*`, `/auth/*`, Papra) serves `src/web` (Vue + SVAR explorer) itself —
Vite in middleware mode in development, `dist/web` in production. `src/shared` holds the models and
Zod schemas both sides use.

Design, rules, and env vars: `architecture.md`. Agent rules: `AGENTS.md`.
