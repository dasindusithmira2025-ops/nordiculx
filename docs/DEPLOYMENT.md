# Deployment

## Local development

```bash
cp .env.example .env
docker compose up -d postgres valkey mailpit
npm ci
npm run db:migrate
npm run db:seed
npm run dev
```

- App: http://localhost:3000
- Mailpit inbox: http://localhost:8025
- Postgres: 5432
- Valkey: **6380** (not the stock 6379 — see below)

### Why Valkey is on 6380

A Redis already running on the host would both block the container from binding
and silently accept the app's connection, mixing Nordic Lux cache and
rate-limit keys into an unrelated datastore. Publishing on 6380 makes the
collision impossible. `REDIS_URL` in `.env.example` matches.

## Verification

```bash
npm run verify     # format:check, lint, typecheck, unit + integration tests
npm run build      # production build
npm run test:e2e   # Playwright, desktop + mobile
```

`npm run verify` must be clean before anything is considered done.

E2E runs with `workers: 2`. The single Next dev server is the bottleneck, not
the browsers; one worker per core makes route first-compile exceed the expect
timeout and produces failures unrelated to the app.

## Production build

```bash
npm run build
npm run start
```

`output: 'standalone'` is set, so `Dockerfile` ships only the traced runtime.

### Pterodactyl / older Linux x64 CPUs

Use a Node.js 22 or 24 server image and install dependencies inside the Linux
container. Run from the persistent application directory (typically
`/home/container`):

```bash
npm ci --include=dev --include=optional
npm run typecheck
npm run build
cp -a public .next/standalone/
mkdir -p .next/standalone/.next
cp -a .next/static .next/standalone/.next/
```

Set the Pterodactyl startup command to:

```bash
HOSTNAME=0.0.0.0 PORT="${SERVER_PORT:-3000}" node .next/standalone/server.js
```

Set `STORAGE_DRIVER=local` and use an **absolute, persistent, writable**
`STORAGE_LOCAL_PATH` such as `/home/container/storage`. Keep that same path
across builds and restarts. Make the production environment available to both
the build and the startup command. If using an env file to start Node, pass its
absolute path with `node --env-file=/home/container/.env`.

The install selects WebAssembly when the Linux x64 CPU lacks x86-64-v2. Keep
npm lifecycle scripts enabled so the selection happens on every clean install.
If building on a different machine for an older server, use
`NORDICLUX_SHARP_WASM=1 npm ci --include=dev --include=optional`, or pass
`--build-arg NORDICLUX_SHARP_WASM=1` to the Docker build. Standalone output
includes the fallback for both uploads and Next.js image optimization.
Keep `sharp` and `@img/sharp-wasm32` on the same version when upgrading.

Node's WASM SIMD support can require SSE4.1 on x64. If the host also lacks
SSE4.1, the app runs without Sharp: the admin browser shrinks photos before
upload, the server stores them without re-encoding, and Next.js image
optimization is off. Build the app on the CPU that will serve it so this is
detected. To keep server-side processing on such a host, build a custom server
image with
`--build-arg NORDICLUX_SHARP_BASELINE=1`. This compiles Sharp for baseline x64
against the distribution's libvips and keeps the runtime libraries in the image.
Use that image as the Pterodactyl server image on a host that permits custom images.
Mount the build environment as a Docker build secret. The prerendered sitemap
needs to connect to a migrated database during the build:

```bash
docker build --secret id=build_env,src=.env \
  --build-arg NORDICLUX_SHARP_BASELINE=1 -t nordic-lux:baseline .
```

Note: production **startup** validates cross-field environment invariants
(HTTPS, real payment driver, real mail driver). `next build` deliberately skips
them — it evaluates server modules with `NODE_ENV=production` before deployment
credentials exist, so enforcing them at build time would make the build
impossible to run anywhere but production.

## Required production configuration

Every variable is documented in `.env.example` and validated by
`src/lib/env.ts`. The ones that will refuse to boot if wrong:

| Variable                                  | Requirement                                       |
| ----------------------------------------- | ------------------------------------------------- |
| `APP_URL`                                 | Must be `https://`                                |
| `SESSION_SECRET`                          | ≥32 random bytes; rotating invalidates sessions   |
| `DATABASE_URL`                            | Required                                          |
| `PAYMENT_DRIVER`                          | Must not be `mock`                                |
| `PAYHERE_MERCHANT_ID` / `_SECRET`         | Required when `PAYMENT_DRIVER=payhere`            |
| `MAIL_DRIVER`                             | Must not be `log`                                 |
| `SMTP_HOST`                               | Required when `MAIL_DRIVER=smtp`                  |
| `S3_BUCKET`                               | Required when `STORAGE_DRIVER=s3`                 |
| `REDIS_URL`                               | Not enforced, but required for durable rate limiting |

## Release checklist

1. `npm run verify` clean.
2. `npm run build` succeeds.
3. `npm run test:e2e` green against the built app.
4. Migrations applied: `npm run db:migrate`.
5. `REDIS_URL` set — otherwise rate limiting is per-process and resets on
   deploy.
6. Real payment and SMTP credentials in place.
7. Legal pages reviewed (they are seeded placeholders).
8. Product photography replaced (current imagery is generated placeholder art).

## Scripts that do not exist yet

`package.json` declares five commands whose scripts were never written. They
fail with "module not found" if run:

| Command                | Needed for                                   |
| ---------------------- | -------------------------------------------- |
| `npm run staff:create` | Bootstrapping the first admin account         |
| `npm run db:reset`     | Dev convenience — drop, migrate, reseed       |
| `npm run backup`       | Pre-migration database dump                   |
| `npm run restore`      | Restoring a dump                              |
| `npm run search:reindex` | Only relevant when `SEARCH_DRIVER=meilisearch` |

Until then, take backups with `pg_dump` directly:

```bash
docker exec nordiclux-postgres pg_dump -U nordiclux nordiclux > backup.sql
```

Take a backup before every migration that drops or rewrites a column.
