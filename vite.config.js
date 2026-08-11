// Vite dev server + build for Whip Cracker.
// Port 1420 matches tauri.conf.json's devUrl so `npm run tauri dev` works.
import { defineConfig } from "vite";
import { cpSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

// The app uses classic scripts (so index.html runs from disk with zero
// tooling). Vite does not copy classic scripts into dist/, so copy src/ over.
function copyClassicScripts() {
  const copy = () => {
    const src = resolve(__dirname, "src");
    const dst = resolve(__dirname, "dist", "src");
    mkdirSync(dst, { recursive: true });
    cpSync(src, dst, { recursive: true });
  };
  return {
    name: "copy-classic-scripts",
    apply: "build",
    writeBundle() {
      copy();
    },
  };
}

export default defineConfig({
  clearScreen: false,
  plugins: [copyClassicScripts()],
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    target: "esnext",
    outDir: "dist",
    emptyOutDir: true,
  },
});
