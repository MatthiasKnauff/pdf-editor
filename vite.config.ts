import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_"],
  resolve: {
    alias: {
      // Symbole direkt aus dem Paketordner (das Paket gibt die SVG-Dateien nicht frei)
      "tabler-svg": fileURLToPath(new URL("./node_modules/@tabler/icons/icons/outline", import.meta.url)),
    },
  },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 4000,
  },
  test: {
    environment: "node",
  },
} as any);
