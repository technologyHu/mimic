import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const repoRoot = new URL(".", import.meta.url).pathname;

export default defineConfig({
  root: "apps/desktop-ui",
  plugins: [react()],
  server: {
    host: "127.0.0.1"
  },
  build: {
    outDir: "../../apps/desktop-ui/dist",
    emptyOutDir: true
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: [`${repoRoot}tests/ut/**/*.test.ts`, `${repoRoot}tests/ut/**/*.test.tsx`],
    setupFiles: `${repoRoot}apps/desktop-ui/src/test/setup.ts`
  }
});
