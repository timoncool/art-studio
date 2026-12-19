import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Единый источник версии — tauri.conf.json (бампается при релизе). Прокидываем в бандл как __APP_VERSION__.
const appVersion = JSON.parse(readFileSync(new URL("../desktop/src-tauri/tauri.conf.json", import.meta.url), "utf-8")).version;

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./", // portable: assets load from any path (FastAPI-served / file://)
  server: {
    port: 5173,
    // The embedded editor exposes its layer API only to a same-origin parent.
    proxy: { "/editor/files/": { target: process.env.VITE_API || "http://127.0.0.1:8798", changeOrigin: true } },
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), fileURLToPath(new URL("../CHANGELOG.md", import.meta.url))] },
  },
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  build: {
    // `/assets/...` is the service's API for model files: the window's own files must not share that prefix
    assetsDir: "static",
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 3 },
            { name: "vendor", test: /node_modules[\\/]/, priority: 2 },
            { name: "locales", test: /src[\\/]locales[\\/]/, priority: 1, maxSize: 400 * 1024 },
            { name: "create", test: /src[\\/]components[\\/]create[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
});
