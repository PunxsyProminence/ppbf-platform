import {
  DEV_SESSION_DOOR_MARGIN_MS,
  MAX_EXPIRY_AHEAD_MS,
  devSessionMethod,
  devSignInSecretMatches,
  isStagingRuntime,
  readDevSignInConfig,
} from './devSignIn';

const NOW = new Date('2026-12-22T12:00:00Z');
const SECRET = 'fixture-secret-of-forty-characters-00000';
const STAGING_DB = 'postgresql://u:p@ppbf-pg-staging-ab12cd.postgres.database.azure.com:5432/ppbf_staging?sslmode=require';
const PRODUCTION_DB = 'postgresql://u:p@ppbf-pg-195892.postgres.database.azure.com:5432/postgres?sslmode=require';

const DOOR = {
  PPBF_DEV_SIGNIN_ENABLED: 'true',
  PPBF_DEV_SIGNIN_SECRET: SECRET,
  PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-29T12:00:00Z',
  PPBF_DEV_SIGNIN_ACCOUNT_IDS: 'zz_test_athlete, zz_test_coach',
};
const STAGING = { CONTAINER_APP_NAME: 'app-ppbf-staging', AZURE_POSTGRES_CONNECTION_STRING: STAGING_DB, ...DOOR };

function reasonFor(env: Record<string, string | undefined>): string | null {
  const read = readDevSignInConfig(env, NOW);
  return read.ok ? null : read.reason;
}

describe('staging is identified by the container app name AND the staging database', () => {
  test('staging passes', () => {
    expect(isStagingRuntime(STAGING)).toBe(true);
  });

  test.each([
    ['an upper-case host (the same server: DNS ignores case)', 'postgresql://u:p@PPBF-PG-STAGING-AB12CD.POSTGRES.DATABASE.AZURE.COM/ppbf_staging'],
    ['ordinary query parameters', 'postgresql://u:p@ppbf-pg-staging-ab12cd.postgres.database.azure.com:5432/ppbf_staging?sslmode=require&application_name=web'],
  ])('%s passes', (_label, connection) => {
    expect(isStagingRuntime({ ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: connection })).toBe(true);
  });

  // pg reads the target with pg-connection-string, where ?host= and ?port=
  // override the URL. Each of these named staging in the URL and connected,
  // or could connect, somewhere else (review round 2 on #2968).
  const STAGING_URL = 'postgresql://u:p@ppbf-pg-staging-ab12cd.postgres.database.azure.com:5432/ppbf_staging';
  test.each([
    ['?host= naming production', `${STAGING_URL}?sslmode=require&host=ppbf-pg-195892.postgres.database.azure.com`],
    ['?host= naming staging itself', `${STAGING_URL}?host=ppbf-pg-staging-ab12cd.postgres.database.azure.com`],
    ['?HOST= in capitals', `${STAGING_URL}?HOST=ppbf-pg-195892.postgres.database.azure.com`],
    ['?host= percent-encoded in the name', `${STAGING_URL}?h%6Fst=ppbf-pg-195892.postgres.database.azure.com`],
    ['?hostaddr=', `${STAGING_URL}?hostaddr=10.0.0.5`],
    ['?port=', `${STAGING_URL}?port=6432`],
    ['?database=', `${STAGING_URL}?database=postgres`],
    ['?dbname=', `${STAGING_URL}?dbname=postgres`],
    ['a doubled slash before the database (pg reads /ppbf_staging)', 'postgresql://u:p@ppbf-pg-staging-ab12cd.postgres.database.azure.com//ppbf_staging'],
    ['a leading space (pg reads the host as base)', ` ${STAGING_URL}`],
    ['a trailing space (pg keeps it in the database name)', `${STAGING_URL} `],
    ['a trailing dot on the host', 'postgresql://u:p@ppbf-pg-staging-ab12cd.postgres.database.azure.com./ppbf_staging'],
    ['a unix socket path', '/var/run/postgresql ppbf_staging'],
  ])('%s is refused', (_label, connection) => {
    expect(isStagingRuntime({ ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: connection })).toBe(false);
  });

  test.each([
    ['production, with every door variable copied onto it', { ...STAGING, CONTAINER_APP_NAME: 'app-ppbf-production', AZURE_POSTGRES_CONNECTION_STRING: PRODUCTION_DB }],
    ['the production app name over the staging database', { ...STAGING, CONTAINER_APP_NAME: 'app-ppbf-production' }],
    ['the staging app name over the production database', { ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: PRODUCTION_DB }],
    ['no container app name (a laptop, CI)', { ...STAGING, CONTAINER_APP_NAME: undefined }],
    ['the staging database name on another server', { ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: 'postgresql://u:p@ppbf-pg-195892.postgres.database.azure.com/ppbf_staging' }],
    ['a staging-looking server with the production database name', { ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: 'postgresql://u:p@ppbf-pg-staging-ab12cd.postgres.database.azure.com/postgres' }],
    ['a look-alike host under another domain', { ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: 'postgresql://u:p@ppbf-pg-staging-x.postgres.database.azure.com.evil.test/ppbf_staging' }],
    ['a loopback database', { ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: 'postgresql://u:p@127.0.0.1:5432/ppbf_staging' }],
    ['no connection string', { ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: undefined }],
    ['a connection string that is not a URL', { ...STAGING, AZURE_POSTGRES_CONNECTION_STRING: 'host=ppbf-pg-staging-ab12cd dbname=ppbf_staging' }],
  ])('%s is refused as not_staging', (_label, env) => {
    expect(isStagingRuntime(env)).toBe(false);
    expect(reasonFor(env)).toBe('not_staging');
  });

  test('not_staging wins over every other gate: production is refused before the door variables are read', () => {
    expect(reasonFor({ CONTAINER_APP_NAME: 'app-ppbf-production', AZURE_POSTGRES_CONNECTION_STRING: PRODUCTION_DB })).toBe('not_staging');
  });
});

describe('the door variables on staging', () => {
  test('a fully configured staging door opens', () => {
    const read = readDevSignInConfig(STAGING, NOW);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect([...read.config.accountIds]).toEqual(['zz_test_athlete', 'zz_test_coach']);
      expect(read.config.expiresAt.toISOString()).toBe('2026-12-29T12:00:00.000Z');
      expect(read.config.organizationIds).toBeNull();
    }
  });

  test('an absent organization allowlist admits any gym (null); present but empty is covered below', () => {
    expect('PPBF_DEV_SIGNIN_ORGANIZATION_IDS' in STAGING).toBe(false);
    const read = readDevSignInConfig(STAGING, NOW);
    expect(read.ok && read.config.organizationIds).toBeNull();
  });

  test('the optional organization allowlist is read when set', () => {
    const read = readDevSignInConfig({ ...STAGING, PPBF_DEV_SIGNIN_ORGANIZATION_IDS: 'org-test, org-two' }, NOW);
    expect(read.ok && [...(read.config.organizationIds ?? [])]).toEqual(['org-test', 'org-two']);
  });

  test.each([
    ['disabled: unset', { PPBF_DEV_SIGNIN_ENABLED: undefined }, 'disabled'],
    ['disabled: 1 is not true', { PPBF_DEV_SIGNIN_ENABLED: '1' }, 'disabled'],
    ['disabled: false', { PPBF_DEV_SIGNIN_ENABLED: 'false' }, 'disabled'],
    ['expiry missing', { PPBF_DEV_SIGNIN_EXPIRES_AT: undefined }, 'expiry_unset'],
    ['expiry a date without a time', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-29' }, 'expiry_unset'],
    ['expiry without a zone', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-29T12:00:00' }, 'expiry_unset'],
    ['expiry not a date', { PPBF_DEV_SIGNIN_EXPIRES_AT: 'next week' }, 'expiry_unset'],
    ['expiry passed', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-22T11:59:59Z' }, 'expired'],
    ['expiry exactly now', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-22T12:00:00Z' }, 'expired'],
    // Round 3b: a dev session ends 60 minutes before the door, so a door within the hour is closed.
    ['expiry 59 minutes ahead', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-22T12:59:00Z' }, 'expiry_too_close'],
    ['expiry exactly 60 minutes ahead', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-22T13:00:00Z' }, 'expiry_too_close'],
    ['expiry more than 31 days ahead', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2027-01-23T12:00:01Z' }, 'expiry_too_far'],
    ['secret missing', { PPBF_DEV_SIGNIN_SECRET: undefined }, 'secret_unset'],
    ['secret 31 bytes', { PPBF_DEV_SIGNIN_SECRET: 'x'.repeat(31) }, 'secret_unset'],
    ['allowlist missing', { PPBF_DEV_SIGNIN_ACCOUNT_IDS: undefined }, 'allowlist_unset'],
    ['allowlist only commas', { PPBF_DEV_SIGNIN_ACCOUNT_IDS: ' , ,' }, 'allowlist_unset'],
    // Review of PR #2968, finding 4: set at all, it must name a gym.
    ['organization allowlist set empty', { PPBF_DEV_SIGNIN_ORGANIZATION_IDS: '' }, 'allowlist_unset'],
    ['organization allowlist set to only spaces', { PPBF_DEV_SIGNIN_ORGANIZATION_IDS: '   ' }, 'allowlist_unset'],
    ['organization allowlist set to only commas', { PPBF_DEV_SIGNIN_ORGANIZATION_IDS: ' ,' }, 'allowlist_unset'],
    ['organization allowlist set to only commas, no spaces', { PPBF_DEV_SIGNIN_ORGANIZATION_IDS: ',,' }, 'allowlist_unset'],
  ])('%s', (_label, change, reason) => {
    expect(reasonFor({ ...STAGING, ...change })).toBe(reason);
  });

  test('an expiry just over 60 minutes ahead is accepted', () => {
    expect(reasonFor({ ...STAGING, PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-22T13:00:01Z' })).toBeNull();
    expect(DEV_SESSION_DOOR_MARGIN_MS).toBe(60 * 60 * 1000);
  });

  test('an expiry 31 days ahead, with a zone offset, is accepted', () => {
    const ahead = new Date(NOW.getTime() + MAX_EXPIRY_AHEAD_MS).toISOString();
    expect(reasonFor({ ...STAGING, PPBF_DEV_SIGNIN_EXPIRES_AT: ahead })).toBeNull();
    expect(reasonFor({ ...STAGING, PPBF_DEV_SIGNIN_EXPIRES_AT: '2026-12-29T07:00:00-05:00' })).toBeNull();
  });
});

describe('the secret compare', () => {
  test('only the exact secret matches', () => {
    expect(devSignInSecretMatches(SECRET, SECRET)).toBe(true);
    expect(devSignInSecretMatches(` ${SECRET} `, SECRET)).toBe(true);
    expect(devSignInSecretMatches(SECRET.slice(0, -1), SECRET)).toBe(false);
    expect(devSignInSecretMatches(`${SECRET}0`, SECRET)).toBe(false);
    expect(devSignInSecretMatches(SECRET.toUpperCase(), SECRET)).toBe(false);
    expect(devSignInSecretMatches(null, SECRET)).toBe(false);
    expect(devSignInSecretMatches('', SECRET)).toBe(false);
    expect(devSignInSecretMatches('', '')).toBe(false);
  });
});

describe('the session records the method the account\'s own sign-in would', () => {
  test.each([
    ['local athlete', 'athlete', 'athlete', 'ppbf_local', 'pin'],
    ['Microsoft organization admin', 'organization_admin', 'organization_admin', 'microsoft', 'microsoft'],
    ['Microsoft board member', 'board', 'board', 'microsoft', 'microsoft'],
    ['coach provisioned as microsoft', 'coach', 'coach', 'microsoft', 'magic_link'],
    ['coach on magic_link', 'coach', 'coach', 'magic_link', 'magic_link'],
    ['parent: password, never magic_link (no lasting credential)', 'parent', 'parent', 'microsoft', 'password'],
    ['Microsoft admin acting as coach in its home gym', 'organization_admin', 'coach', 'microsoft', 'microsoft'],
  ] as const)('%s', (_label, role, membershipRole, authProvider, method) => {
    expect(devSessionMethod({ role, membershipRole, authProvider, isPlatformOwner: false })).toBe(method);
  });

  test.each([
    ['a local coach (privileged local sessions are revoked on use)', 'coach', 'coach', 'ppbf_local'],
    ['a local organization admin', 'organization_admin', 'organization_admin', 'ppbf_local'],
    ['an athlete that is not a local account', 'athlete', 'athlete', 'microsoft'],
    ['an organization admin on magic_link', 'organization_admin', 'organization_admin', 'magic_link'],
    ['a coach whose membership is organization admin', 'coach', 'organization_admin', 'microsoft'],
    ['a platform_owner membership on a non-owner account', 'organization_admin', 'platform_owner', 'microsoft'],
  ] as const)('refuses %s', (_label, role, membershipRole, authProvider) => {
    expect(devSessionMethod({ role, membershipRole, authProvider, isPlatformOwner: false })).toBeNull();
  });
});
