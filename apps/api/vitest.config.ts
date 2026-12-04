import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json. Requires Vite 8.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['src/**/*.spec.ts'],
    // Many specs boot PGlite (Postgres in WASM) and run the migrations in beforeAll; with every
    // file doing it at once on a busy machine that took more than the default 10 s.
    hookTimeout: 30_000,
  },
});
