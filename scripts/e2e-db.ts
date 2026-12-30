import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { isolatedDatabaseUrl, isolatedServiceSettings } from './test-services';

/**
 * Builds the end-to-end database.
 *
 * The suite buys real products and places real orders. Pointed at the
 * operating database it would permanently drain catalogue stock and file test
 * orders into the business's own order history, so E2E gets a database of its
 * own: same migrations and synthetic development seed — a
 * faithful copy nothing outside the suite reads.
 *
 * Runs as part of the Playwright web-server command, because the dev server
 * needs the database to exist before it boots.
 *
 *   npx tsx scripts/e2e-db.ts        rebuild
 *   E2E_REUSE_DB=1 npx tsx …         keep the existing one
 */
export const E2E_DATABASE = 'nordiclux_e2e';

export function e2eDatabaseUrl() {
  return isolatedDatabaseUrl(
    process.env.NORDICLUX_E2E_DATABASE_URL,
    E2E_DATABASE,
  ).toString();
}

function run(args: string[], databaseUrl: string) {
  execFileSync('npm', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      ...isolatedServiceSettings,
      DATABASE_URL: databaseUrl,
      NODE_ENV: 'development',
    },
  });
}

export async function buildE2eDatabase() {
  const databaseUrl = e2eDatabaseUrl();

  if (process.env.E2E_REUSE_DB === '1') return databaseUrl;

  // `postgres` is the maintenance database: DROP DATABASE cannot run from
  // inside the database being dropped.
  const admin = new URL(databaseUrl);
  admin.pathname = '/postgres';
  const client = postgres(admin.toString(), { max: 1 });
  try {
    await client.unsafe(
      `DROP DATABASE IF EXISTS "${E2E_DATABASE}" WITH (FORCE)`,
    );
    await client.unsafe(`CREATE DATABASE "${E2E_DATABASE}"`);
  } finally {
    await client.end();
  }

  // Reuses the shipped scripts rather than a second setup path that can drift.
  run(['run', 'db:migrate'], databaseUrl);
  run(
    [
      'run',
      'db:seed',
      '--',
      '--skip-demo-media-generation',
      '--quiet-credentials',
    ],
    databaseUrl,
  );
  run(['run', 'routine:rules'], databaseUrl);

  // Parallel checkout specs share the test catalogue. Leave zero-stock fixtures intact.
  const seeded = postgres(databaseUrl, { max: 1 });
  try {
    await seeded`UPDATE inventory_items SET on_hand = 500 WHERE on_hand > 0`;
  } finally {
    await seeded.end();
  }

  return databaseUrl;
}

// `import.meta.main` is true only when this file is the entry point, so the
// config can import `e2eDatabaseUrl` without building anything.
if (import.meta.main) await buildE2eDatabase();
