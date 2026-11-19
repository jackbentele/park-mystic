import { defineConfig } from 'vitest/config';

// Served from https://<user>.github.io/park-mystic/
export default defineConfig({
  base: '/park-mystic/',
  // MapLibre alone is ~1 MB minified (300 KB gzipped); splitting it buys nothing for a one-screen app.
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['tests/**/*.test.ts'] },
});
