import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8787",
      "/mcp": "http://localhost:8787",
      "/health": "http://localhost:8787",
      "/robots.txt": "http://localhost:8787",
      "/sitemap.xml": "http://localhost:8787",
      "/llms.txt": "http://localhost:8787",
      "/llms-full.txt": "http://localhost:8787",
    },
  },
});
