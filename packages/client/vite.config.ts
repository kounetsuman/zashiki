import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // The landing page's feature clips, shared with the welcome tour rather than copied.
      "@site-media": fileURLToPath(
        new URL("../../site/media", import.meta.url),
      ),
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        mermaidProbe: fileURLToPath(
          new URL("./mermaid-probe.html", import.meta.url),
        ),
        mermaidRender: fileURLToPath(
          new URL("./mermaid-render.html", import.meta.url),
        ),
      },
    },
  },
  test: {
    setupFiles: ["./src/test-setup.ts"],
  },
});
