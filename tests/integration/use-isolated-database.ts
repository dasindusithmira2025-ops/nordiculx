import { isolatedDatabaseUrl } from '../../scripts/test-services';

process.env.DATABASE_URL = isolatedDatabaseUrl(
  process.env.NORDICLUX_INTEGRATION_DATABASE_URL,
  'nordiclux_integration',
).toString();
