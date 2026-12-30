import { isolatedServiceSettings } from '../scripts/test-services';

// NODE_ENV is typed read-only, so it is assigned through the index signature.
const mutableEnv = process.env as Record<string, string | undefined>;
Object.assign(mutableEnv, {
  NODE_ENV: 'test',
  ...isolatedServiceSettings,
  DATABASE_URL: 'postgres://127.0.0.1:1/nordiclux_unit',
});
