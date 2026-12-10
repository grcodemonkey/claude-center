import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  main: {},
  // A sandboxed preload cannot load ESM, so force CommonJS output.
  preload: {
    build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].js" } } },
  },
  renderer: { plugins: [react()] },
});
