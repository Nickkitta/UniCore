import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    // createTestApp() boots PGlite (Postgres in WASM) and runs the migrations. With every file
    // doing it at once on a cold start, two apps in one hook took more than the default 10 s.
    hookTimeout: 30_000,
    // The app never reads a developer's .env in tests (see app.module.ts).
    env: {
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-that-is-at-least-32-characters',
      FILES_SECRET: 'test-files-secret-that-is-at-least-32-characters',
      // Each app gets a fresh in-memory database with the migrations applied.
      PGLITE_DIR: 'memory://',
      DATABASE_URL: '',
      // createTestApp() keeps files in memory; the CLI tests start AppModule as it is, and
      // its photo folder goes to the system temp folder, not into the working copy.
      PHOTOS_DIR: path.join(tmpdir(), 'unicore-api-e2e-photos'),
      // The same for the passwords of seeded accounts.
      SEED_ACCOUNTS_DIR: path.join(tmpdir(), 'unicore-api-e2e-seed'),
      // Never a developer's .local/releases; releases.e2e-spec.ts sets a folder of its own.
      RELEASES_DIR: path.join(tmpdir(), 'unicore-api-e2e-releases'),
      // Keeps the output clean; logging.e2e-spec.ts reads the log through its own stream.
      LOG_LEVEL: 'silent',
    },
  },
});
