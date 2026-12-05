import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Relative base so the same build works inside the Android WebView,
// on GitHub Pages under a sub-path, and from a local preview server.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', sourcemap: false },
  // The table-link limit sweeps simulate hundreds of messages; give them room on a slow laptop.
  test: { include: ['tests/engine/**/*.test.ts'], environment: 'node', testTimeout: 60_000 },
});
