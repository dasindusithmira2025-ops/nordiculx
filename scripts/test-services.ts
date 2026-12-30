export const isolatedServiceSettings = {
  SESSION_SECRET: 'synthetic_test_session_secret_not_for_deployment',
  ANALYTICS_ENABLED: 'false',
  PAYMENT_DRIVER: 'mock',
  MAIL_DRIVER: 'log',
  SEARCH_DRIVER: 'postgres',
  STORAGE_DRIVER: 'local',
  STORAGE_LOCAL_PATH: './.tmp/test-storage',
  REDIS_URL: '',
} as const;

export function isolatedDatabaseUrl(
  value: string | undefined,
  database: 'nordiclux_integration' | 'nordiclux_e2e' | 'nordiclux_upgrade',
): URL {
  const url = URL.canParse(value ?? '') ? new URL(value!) : null;
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== `/${database}` ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `An explicit loopback Postgres URL for ${database} is required.`,
    );
  }
  return url;
}
