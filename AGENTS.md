This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Repository layout

This is an npm workspaces monorepo:

- `apps/mobile` — the Expo app (`@unicore/mobile`). All Expo and EAS paths below are relative to it.
- `packages/shared` — `@unicore/shared`: domain models, catalog, invite validation and error codes. Shipped as TypeScript sources without a build step; the server uses it too, so it must not depend on Expo, React Native or Nest. The built server runs these files with Node's type stripping, so relative imports end in `.ts`, types are imported with `import type`, and only erasable syntax is allowed (no `enum`, `namespace` or parameter properties).
- `apps/api` — the NestJS 12 server (`@unicore/api`), being built stage by stage (see "Backend migration" below).
- Root `supabase/`, `scripts/seed*.mjs` and `tests/` — the current Supabase backend and its tests; they stay until stage 9 of the migration.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

Run Expo commands from `apps/mobile`:

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

`npx expo install` looks packages up in the npm registry, so it cannot add a workspace package: add it to `package.json` as `"@unicore/shared": "*"` and run `npm install` from the repository root.

Run from the repository root:

```bash
npm ci          # install all workspaces; there is a single package-lock.json at the root
npm start       # start the app (forwards to apps/mobile)
npm run check   # typecheck, lint and tests in every workspace, plus the Supabase tests

# app releases, from the owner's machine (signing key, SSH as deploy): deploy/README.md, step 9
npm run release:ota -- --message "…"           # over-the-air update of the JS code and assets
npm run release:apk -- --changes changes.txt   # the latest finished EAS preview build as the current APK
```

Run `npm run check` from the repository root before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `apps/mobile/src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Run EAS CLI from `apps/mobile`, where `eas.json` lives. EAS uploads the whole repository and reads `.easignore` only from the repository root; it replaces every `.gitignore`, so add new ignore rules to both files.
Docs: https://docs.expo.dev/eas/index.md

## Server (`apps/api`, NestJS 12)

NestJS 12 is likely newer than your training data: it moved to ESM, validates with Standard Schema (zod) instead of class-validator, and changed its builders. Read the docs before writing server code — https://docs.nestjs.com/llms.txt indexes them with a markdown page per chapter. Check Nest's first-party packages (config, throttler, schedule, drizzle, mail, storage, terminus…) before adding another library.

- The project is ESM: relative imports end in `.js`, there is no `__dirname` (use `import.meta.dirname`), mocks are `vi.fn()`.
- Validate input with `@Body({ schema })`, `@Query({ schema })` and `@Param('id', { schema })` using schemas from `packages/shared/src/api` (a failed check is 422 `UNICORE_INVALID_INPUT`). Schemas check the shape and single-field limits; a rule with its own error code (`UNICORE_WEAK_PASSWORD`, `UNICORE_INVALID_TAGS`, `UNICORE_PAST`…) or one that needs the database belongs in the service.
- A new error code goes to `errorStatus` in `packages/shared/src/api/errors.ts` and gets a Russian text in `packages/shared/src/errors.ts` (the typecheck fails without it).
- Services throw `new DomainError('UNICORE_…')` from `src/common/domain-error.ts`, never an `HttpException`; the global `ApiExceptionFilter` answers `{ error: { code, message } }` with the status from `errorStatus`, and any other error becomes 500 `UNICORE_INTERNAL` with the stack only in the log.
- Send mail with `Mailer` from `@nestjs/mail` (first-party, configured in `src/mail/mail.options.ts`: SMTP, or the log in development).
- Log with Nest's `Logger` (it writes JSON through pino). Don't log request bodies or tokens: the redaction paths in `src/common/logger.params.ts` catch only `password`, `refreshToken` and `token` in the first two levels of a logged object.
- Every route needs `Authorization: Bearer <access token>` (the global `AuthGuard`) unless it is marked `@Public()` from `src/common/public.decorator.ts`; read the user with `@CurrentUser()` (`{ userId }`) from `src/common/current-user.decorator.ts`. A new open route must be added to `expectedOpenRoutes` in `test/auth-guard.e2e-spec.ts`. Probe controllers of tests that check something other than access are `@Public()`.
- `/v1/auth/*` is rate limited by IP and by the email in the body (`src/auth/rate-limits.ts`, `AuthThrottlerGuard` on `AuthController`, counters in memory per app): a test that sends more than a few auth requests from one address needs an app of its own, as in `test/rate-limit.e2e-spec.ts`.
- `src/app.setup.ts` holds the HTTP setup shared by `main.ts` and the tests; add global pipes, filters and middleware there, not in `main.ts`.
- Environment variables are validated by the zod schema in `src/config/env.ts`; add new ones there and to `apps/api/.env.example`.
- The database is Drizzle 1.0 (an RC: read https://orm.drizzle.team/llms.txt, the 0.x API differs) on Postgres when `DATABASE_URL` is set, otherwise on PGlite in `apps/api/.local/pgdata`. The schema is `src/db/schema.ts`; after changing it run `db:generate` and commit the new folder in `apps/api/drizzle/`, never edit an applied migration. Services take the database with `@InjectDrizzle()` from `@nestjs/drizzle`, typed as `Db` from `src/db/database.ts`.
- The server applies pending migrations at startup. PGlite allows one process per data folder: run `db:migrate` and the CLI commands against it only while the server is stopped.
- CLI commands (`admin:grant`, `photos:cleanup`, `seed`…) live in `src/cli/`: a `Command` (`usage`, `parse`, `run`) in a `*.commands.ts` file, run by `runCommand()` from `src/cli/cli.ts` (it starts `AppModule` without HTTP, prints the database and returns the exit code; an `OfflineCommand` such as `seed:preview` runs without the app), and an entry file with one line `process.exitCode = await runCommand(…)`. Their npm scripts run the built `dist/cli/*.js`: Node can't strip the decorators of the sources.
- The seeder (`src/seed/`, sets in `apps/api/seed/`) writes the rows of its sets itself, marked with `seed_key`, in one transaction, and refuses any row under its ids that isn't its own. The passwords of seeded accounts go to `SEED_ACCOUNTS_DIR/<set>.accounts.json`, never to the console. The list of groups comes from a migration filled from `starterGroups`: a change in `catalog.ts` needs a new custom migration (`db:generate -- --custom`), and `src/db/database.spec.ts` fails until there is one.
- E2E tests (`apps/api/test/*.e2e-spec.ts`) build the app with `createTestApp()` from `test/app.ts` (probe controllers and provider overrides are options) and add users with `createUser()` and sign their requests with `.set(await authHeader(user))`, both from `test/users.ts`; partner codes come from `createPartnerCode()` in `test/partner-codes.ts`; every app gets its own in-memory PGlite with the migrations applied, and its mail goes to `mailbox` (an `InMemoryMailTransport`: `mailbox.assertSent({ to })`, `.link(...)`), never out, and its files to `files` (a `MemoryFileStorage` in place of `FileStorage`: `files.keys()`), never to disk. Mail goes out in the background, so wait for it with `vi.waitFor`. A file that needs another environment variable sets it in `vi.hoisted()`: `ConfigModule` reads the environment when `AppModule` is imported.
- `@electric-sql/pglite` stays on 0.5.x (PostgreSQL 18) in every workspace: 0.6 ships PostgreSQL 19 and can't open a 0.5 data folder.

```bash
npm -w apps/api run start:dev   # watch mode with SWC; needs apps/api/.env (copy .env.example)
npm -w apps/api run build       # SWC build to apps/api/dist
npm -w apps/api run start       # run the build
npm -w apps/api run check       # typecheck, oxlint, unit and e2e tests
npm -w apps/api run db:generate # SQL migration from changes in src/db/schema.ts
npm -w apps/api run db:migrate  # apply migrations (PGlite: only with the server stopped)
npm -w apps/api run db:check    # consistency of the migration history
npm -w apps/api run admin:grant -- <email>   # make a user an administrator (runs dist: build or start:dev first)
npm -w apps/api run admin:revoke -- <email>  # take the admin role away
npm -w apps/api run photos:cleanup           # delete photos not attached for a day (the server does it hourly)
npm -w apps/api run account:delete -- <email> # delete an account and all that is the person's (-- --id <id> after a restore)
npm -w apps/api run seed                     # add the missing records of the starter set (apps/api/seed/starter.json)
npm -w apps/api run seed:preview             # check the set and list its events, without the database
npm -w apps/api run seed:refresh             # seed, and move the dates of the set's events to today
#   all three take -- --file <set.json> --start-date YYYY-MM-DD; seed and seed:refresh need the server stopped on PGlite

# optional Postgres 18 on 127.0.0.1:5432 (user, password and database: unicore)
docker compose -f apps/api/docker-compose.dev.yml up -d --wait
# with it, the tests also check concurrent joins (skipped otherwise); they make and drop a throwaway database
TEST_DATABASE_URL=postgres://unicore:unicore@localhost:5432/unicore npm -w apps/api test

# the server and Postgres in Docker for testers, no Node needed (public secrets: local only)
docker compose -f apps/api/docker-compose.yml up -d --build --wait
```

`apps/api/Dockerfile` builds from the repository root and keeps `@unicore/shared` a symlink to `packages/shared` (Node won't strip types inside `node_modules`). A new workspace needs its `package.json` copied in the Dockerfile's `base` stage and allowed in the root `.dockerignore`, or `npm ci` finds the lock file out of sync.

## Production server (`deploy/`)

`deploy/docker-compose.prod.yml` runs the production VPS: `caddy` (TLS, the only published service; it also serves the app release files under `/releases/assets/*` and `/releases/apk/*`), `api`, `postgres` and `ops` (busybox crond with the nightly restic backup and a heartbeat to Tracker.ru sent only while the disks have room and the last backup is fresh, and `restore`; scripts in `deploy/ops/`; Tracker.ru also checks `/v1/health` from outside — Healthchecks.io blocks Russian IPs). The steps are in `deploy/README.md`; the design is "Боевое окружение" in `docs/backend-architecture.md`.

- Settings and secrets live in `deploy/.env` on the server only; a new variable goes to `deploy/.env.example` and the compose file. Never publish ports of `api` or `postgres`: the api trusts `X-Forwarded-For` from the Docker network (`TRUST_PROXY=uniquelocal`).
- Shell scripts and the crontab must stay LF (`.gitattributes`). Check a change of the stack in a separate compose project (`-p`, `UNICORE_DOMAIN=localhost`, own `HTTP_PORT`/`HTTPS_PORT`, a local `RESTIC_REPOSITORY`) and remove it afterwards.
- `deploy/releases` (gitignored, created on the server before `up`) holds the app releases: the release scripts write it over SSH, `api` (`RELEASES_DIR`) and Caddy mount it read-only. It is not backed up: updates are rebuilt from git.

## Backend migration (in progress)

The project is moving from Supabase to its own TypeScript server in a monorepo (`apps/mobile`, `apps/api`, `packages/shared`). Stages, tasks, progress and the verification step for each task live in `docs/backend-migration.md`; the target server architecture (NestJS modules, database schema, auth flows, diagrams) lives in `docs/backend-architecture.md`. Read both before touching backend or data-layer code, and update the architecture doc when a design decision changes. Tick a task only after its verification passes, then update the stage counter in the progress table and add a journal entry.

## Rules

- If `apps/mobile/ios/` and `apps/mobile/android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `apps/mobile/app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- The installed APK updates over the air from our own server (`expo-updates`, design in section 7.5 of `docs/backend-architecture.md`). An update reaches only the APKs with the same runtime version, the fingerprint of the native side. A new APK is needed after changing a dependency with native code or its version, the Expo SDK, `app.json`, a file `app.json` points to, or `apps/mobile/fingerprint.config.js`; say so when a change needs one. Never replace `apps/mobile/certs/certificate.pem` in place (a new certificate gets a new file name), and never put the private signing key into the repository or onto the server. Add an entry to `apps/mobile/src/data/changelog.ts` for a release people will notice.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
