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
        transformIndexHtml: (html) => {
          const csp = "default-src 'self'";
          if (!html.includes(csp)) throw new Error(`dev-inline-styles: "${csp}" not found in the CSP of index.html`);
          return html.replace(csp, `${csp}; style-src 'self' 'unsafe-inline'`);
        },
      },
    ],
  },
});
