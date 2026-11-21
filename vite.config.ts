import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const API_PORT = Number(process.env.STUDYOS_API_PORT ?? 4318);

export default defineConfig({
  root: "src/web",
  publicDir: "public",
  plugins: [react()],
  resolve: {
    alias: { "@shared": fileURLToPath(new URL("./src/shared", import.meta.url)) },
  },
  server: {
    port: 5173,
    host: "127.0.0.1",
    proxy: { "/api": `http://127.0.0.1:${API_PORT}` },
  },
  build: { outDir: "../../dist", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
