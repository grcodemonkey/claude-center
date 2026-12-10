import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  main: {},
  // A sandboxed preload cannot load ESM, so force CommonJS output.
  preload: {
    build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].js" } } },
  },
  renderer: {
    plugins: [
      react(),
      // Dev only: Vite injects CSS as inline <style> tags, which the strict CSP blocks. The build uses a CSS file.
      {
        name: "dev-inline-styles",
        apply: "serve",
        // The search string must match the CSP in src/renderer/index.html, or this silently does nothing.
        transformIndexHtml: (html) => html.replace("default-src 'self'\"", "default-src 'self'; style-src 'self' 'unsafe-inline'\""),
      },
    ],
  },
});
