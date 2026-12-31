import { defineConfig } from "vite";

// The shell is static. Data is served beside it under /data (or from VITE_DATA_BASE).
export default defineConfig({
  root: import.meta.dirname,
  base: "/",
  build: {
    outDir: process.env.OPENTOWN_SITE_OUT ?? "../dist",
    emptyOutDir: false,
    target: "es2022",
    chunkSizeWarningLimit: 900,
  },
  // The chunk worker is a module worker, so the page and the worker share one format.
  worker: { format: "es" },
  server: { fs: { allow: [".."] } },
});
