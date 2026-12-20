# One Node app, one image, one port (see mise.toml, engines).
# Build: Vite emits the Vue app to dist/web, tsc emits the server to dist/server.
# Runtime: node dist/server/index.js serves /api/*, /auth/* and dist/web.

FROM node:26-slim AS build
RUN npm install -g pnpm@12
WORKDIR /srv
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

FROM node:26-slim AS runtime
ENV NODE_ENV=production
ENV PORT=3000
RUN npm install -g pnpm@12
WORKDIR /srv
# Runtime dependencies only: the Vue app is already bundled into dist/web, so
# vite/vue/@svar-ui stay out of the image.
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile && chown -R node:node /srv
COPY --from=build --chown=node:node /srv/dist ./dist
COPY --chown=node:node migrations ./migrations
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]
