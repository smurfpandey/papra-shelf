import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// Client build only: the Vue app is emitted to dist/web and served by the
// Fastify process (see src/server/web.ts). In development Vite is not started
// as its own server either — it runs in middleware mode inside Fastify, so
// there is no proxy here and exactly one origin in dev and production.
export default defineConfig({
  plugins: [vue()],
  build: {
    outDir: "dist/web",
    emptyOutDir: true,
  },
  server: {
    allowedHosts: ["code.home.smurfville.app"],
  },
});
