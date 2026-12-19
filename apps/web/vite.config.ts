import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = process.env.MINDCORE_API_URL ?? "http://localhost:8787";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/v1": { target: api, changeOrigin: false },
      "/mcp": { target: api, changeOrigin: false },
      "/health": { target: api, changeOrigin: false },
    },
  },
  build: { outDir: "dist", sourcemap: false },
});
