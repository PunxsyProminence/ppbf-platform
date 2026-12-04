// Contract tests for the fixture write-target guard.
//
// The guard's whole value is that it FAILS. A suite that only asserted the happy
// path would pass equally against a guard that never throws -- which is the state
// that let production accumulate 361 orphaned rows. So most of what is asserted
// here is refusal.
//
// The module under test is real ESM (.mjs), and the default jest runner has no
// ESM loader (`npm test` does not pass --experimental-vm-modules; only the
// .pg.test.ts scripts do). Rather than convert the module or exclude it from the
// default suite, every case is evaluated in one real `node` child process, whose
// loader is the same one the migration workflows use. That also means these
// tests exercise the module exactly as the scripts consume it, not a transpiled
// copy of it.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// A file:// URL, not a bare path. The subprocess below imports this as an ESM
// specifier, and Node refuses a Windows absolute path there:
//   ERR_UNSUPPORTED_ESM_URL_SCHEME: On Windows, absolute paths must be valid
//   file:// URLs. Received protocol 'c:'
// A POSIX absolute path happens to be a legal specifier, so this suite passed
// in CI (ubuntu) and failed every run on a Windows machine -- which reads as
// "main is broken" to anyone developing there. pathToFileURL is correct on
// both.
const MODULE_URL = pathToFileURL(
  path.resolve(__dirname, '../../../scripts/lib/postgres-write-target.mjs'),
).href;
// pg itself, resolved from this file as the scripts resolve it, so the query
// cases below can show where pg would really connect.
const PG_URL = pathToFileURL(require.resolve('pg')).href;

const STAGING = 'postgres://u:p@ppbf-pg-staging.postgres.database.azure.com:5432/postgres';
const PRODUCTION = 'postgres://u:p@ppbf-pg-example.postgres.database.azure.com:5432/postgres';
const STAGING_HOST = 'ppbf-pg-staging.postgres.database.azure.com';
const PRODUCTION_HOST = 'ppbf-pg-example.postgres.database.azure.com';

type Outcome = { ok: true; value: unknown } | { ok: false; message: string };

// Each case is a snippet evaluated against the imported module. Returning
// structured outcomes (rather than letting the child exit non-zero) keeps one
// spawn for the whole suite while still reporting per-case results.
const CASES: Record<string, string> = {
  parse_staging: 'g.parseConnectionTarget(C.STAGING)',
  parse_mixed_case:
    'g.parseConnectionTarget("postgres://u:p@PPBF-PG-STAGING.Postgres.Database.Azure.Com/postgres")',
  parse_not_a_url: 'g.parseConnectionTarget("not a url at all")',
  parse_wrong_protocol: 'g.parseConnectionTarget("mysql://u:p@host/db")',
  parse_no_database: 'g.parseConnectionTarget("postgres://u:p@host/")',
  parse_leaks_secret: 'g.parseConnectionTarget("mysql://user:sekrit@host/db")',

  assert_match: 'g.assertDeclaredWriteTarget(C.STAGING, {hostname: C.STAGING_HOST, database: "postgres"})',
  assert_production_when_staging_declared:
    'g.assertDeclaredWriteTarget(C.PRODUCTION, {hostname: C.STAGING_HOST, database: "postgres"})',
  assert_database_differs:
    'g.assertDeclaredWriteTarget(C.STAGING, {hostname: C.STAGING_HOST, database: "some_other_db"})',
  assert_no_expected_at_all: 'g.assertDeclaredWriteTarget(C.PRODUCTION)',
  assert_host_only: 'g.assertDeclaredWriteTarget(C.PRODUCTION, {hostname: C.PRODUCTION_HOST})',
  assert_whitespace_host:
    'g.assertDeclaredWriteTarget(C.PRODUCTION, {hostname: "   ", database: "postgres"})',
  assert_production_explicitly_declared:
    'g.assertDeclaredWriteTarget(C.PRODUCTION, {hostname: C.PRODUCTION_HOST, database: "postgres"})',

  env_match:
    'g.assertDeclaredWriteTargetFromEnv(C.STAGING, {PPBF_EXPECTED_POSTGRES_HOSTNAME: C.STAGING_HOST, PPBF_EXPECTED_POSTGRES_DATABASE: "postgres"})',
  env_mismatch:
    'g.assertDeclaredWriteTargetFromEnv(C.PRODUCTION, {PPBF_EXPECTED_POSTGRES_HOSTNAME: C.STAGING_HOST, PPBF_EXPECTED_POSTGRES_DATABASE: "postgres"})',
  env_empty: 'g.assertDeclaredWriteTargetFromEnv(C.PRODUCTION, {})',

  // pg takes the host, and the port, from the query when it sets them (Q5 A on
  // #2398, comment 7398684036).
  pg_follows_query_host: 'new pg.Client({connectionString: C.STAGING + "?host=" + C.PRODUCTION_HOST}).host',
  query_host: 'g.assertDeclaredWriteTarget(C.STAGING + "?host=" + C.PRODUCTION_HOST, C.DECLARED_STAGING)',
  query_host_encoded: 'g.assertDeclaredWriteTarget(C.STAGING + "?h%6Fst=" + C.PRODUCTION_HOST, C.DECLARED_STAGING)',
  query_host_after_another:
    'g.assertDeclaredWriteTarget(C.STAGING + "?sslmode=require&host=" + C.PRODUCTION_HOST, C.DECLARED_STAGING)',
  query_host_upper_case: 'g.assertDeclaredWriteTarget(C.STAGING + "?HOST=" + C.PRODUCTION_HOST, C.DECLARED_STAGING)',
  query_host_empty: 'g.assertDeclaredWriteTarget(C.STAGING + "?host=", C.DECLARED_STAGING)',
  query_hostaddr: 'g.assertDeclaredWriteTarget(C.STAGING + "?hostaddr=10.0.0.5", C.DECLARED_STAGING)',
  query_port: 'g.assertDeclaredWriteTarget(C.STAGING + "?port=6543", C.DECLARED_STAGING)',
  query_sslmode_only: 'g.assertDeclaredWriteTarget(C.STAGING + "?sslmode=require", C.DECLARED_STAGING)',
  // Whatever its value: the declared host itself, and a repeated key, where pg
  // keeps the last one.
  query_host_declared: 'g.assertDeclaredWriteTarget(C.STAGING + "?host=" + C.STAGING_HOST, C.DECLARED_STAGING)',
  pg_takes_last_host: 'new pg.Client({connectionString: C.STAGING + "?host=" + C.STAGING_HOST + "&host=" + C.PRODUCTION_HOST}).host',
  query_host_repeated:
    'g.assertDeclaredWriteTarget(C.STAGING + "?host=" + C.STAGING_HOST + "&host=" + C.PRODUCTION_HOST, C.DECLARED_STAGING)',
  query_port_repeated: 'g.assertDeclaredWriteTarget(C.STAGING + "?port=5432&port=6543", C.DECLARED_STAGING)',
  assert_not_a_url: 'g.assertDeclaredWriteTarget("not a url", C.DECLARED_STAGING)',

  // pg reads a string with whitespace around it, or a `//` path, differently
  // from the guard's URL parse (Q7 A on #2443, comment 7425831177).
  pg_leading_space_host: 'new pg.Client({connectionString: " " + C.STAGING}).host',
  pg_trailing_space_database: 'new pg.Client({connectionString: C.STAGING + " "}).database',
  pg_double_slash_database: 'new pg.Client({connectionString: C.STAGING_DOUBLE_SLASH}).database',
  // A space anywhere makes pg re-encode the string, so a leading tab sends it to `base` too.
  pg_leading_tab_host: 'new pg.Client({connectionString: "\\t" + C.STAGING + C.QUERY_WITH_SPACE}).host',
  space_leading: 'g.assertDeclaredWriteTarget(" " + C.STAGING, C.DECLARED_STAGING)',
  space_trailing: 'g.assertDeclaredWriteTarget(C.STAGING + " ", C.DECLARED_STAGING)',
  newline_trailing: 'g.assertDeclaredWriteTarget(C.STAGING + "\\n", C.DECLARED_STAGING)',
  path_double_slash: 'g.assertDeclaredWriteTarget(C.STAGING_DOUBLE_SLASH, C.DECLARED_STAGING)',
  tab_leading: 'g.assertDeclaredWriteTarget("\\t" + C.STAGING + C.QUERY_WITH_SPACE, C.DECLARED_STAGING)',

  // pg keeps a control character that the guard's URL parse drops, once a space
  // makes it re-encode the string (Q8 A on #2443, comment 7426413421).
  pg_leading_control_host: 'new pg.Client({connectionString: "\\x01" + C.STAGING + C.QUERY_WITH_SPACE}).host',
  pg_trailing_control_database: 'new pg.Client({connectionString: C.STAGING_SPACE_PASSWORD + "\\x01"}).database',
  pg_tab_in_database: 'new pg.Client({connectionString: C.STAGING_TAB_DATABASE + C.QUERY_WITH_SPACE}).database',
  pg_newline_in_host: 'new pg.Client({connectionString: C.STAGING_NEWLINE_HOST + C.QUERY_WITH_SPACE}).host',
  control_leading_x01: 'g.assertDeclaredWriteTarget("\\x01" + C.STAGING + C.QUERY_WITH_SPACE, C.DECLARED_STAGING)',
  control_leading_x1f: 'g.assertDeclaredWriteTarget("\\x1f" + C.STAGING + C.QUERY_WITH_SPACE, C.DECLARED_STAGING)',
  control_leading_nul: 'g.assertDeclaredWriteTarget("\\x00" + C.STAGING + C.QUERY_WITH_SPACE, C.DECLARED_STAGING)',
  control_in_user: 'g.assertDeclaredWriteTarget(C.STAGING.replace("u:p@", "u\\x01:p@"), C.DECLARED_STAGING)',
  control_trailing: 'g.assertDeclaredWriteTarget(C.STAGING_SPACE_PASSWORD + "\\x01", C.DECLARED_STAGING)',
  control_tab_in_database:
    'g.assertDeclaredWriteTarget(C.STAGING_TAB_DATABASE + C.QUERY_WITH_SPACE, C.DECLARED_STAGING)',
  control_newline_in_host:
    'g.assertDeclaredWriteTarget(C.STAGING_NEWLINE_HOST + C.QUERY_WITH_SPACE, C.DECLARED_STAGING)',
  space_in_password: 'g.assertDeclaredWriteTarget(C.STAGING_SPACE_PASSWORD, C.DECLARED_STAGING)',
  env_space_leading:
    'g.assertDeclaredWriteTargetFromEnv(" " + C.STAGING, {PPBF_EXPECTED_POSTGRES_HOSTNAME: C.STAGING_HOST, PPBF_EXPECTED_POSTGRES_DATABASE: "postgres"})',
  env_query_host:
    'g.assertDeclaredWriteTargetFromEnv(C.STAGING + "?host=" + C.PRODUCTION_HOST, {PPBF_EXPECTED_POSTGRES_HOSTNAME: C.STAGING_HOST, PPBF_EXPECTED_POSTGRES_DATABASE: "postgres"})',
  // Of these strings, each one the guard accepts for the declared staging target
  // must make pg connect to that host and database, on the URL's own port.
  // Lists the ones where it would not.
  // (verify-full, not require: pg warns on require when it builds a client.)
  accepted_but_pg_goes_elsewhere: `[...[
    "", "?sslmode=verify-full", "?host=" + C.PRODUCTION_HOST, "?h%6Fst=" + C.PRODUCTION_HOST,
    "?sslmode=verify-full&host=" + C.PRODUCTION_HOST, "?HOST=" + C.PRODUCTION_HOST, "?host=",
    "?hostaddr=10.0.0.5", "?port=6543", "?host=" + C.STAGING_HOST,
    "?host=" + C.STAGING_HOST + "&host=" + C.PRODUCTION_HOST, "?port=5432&port=6543",
  ].map((query) => C.STAGING + query),
    " " + C.STAGING, C.STAGING + " ", C.STAGING + "\\n", C.STAGING_DOUBLE_SLASH,
    "\\t" + C.STAGING + C.QUERY_WITH_SPACE,
    "\\x01" + C.STAGING + C.QUERY_WITH_SPACE, "\\x1f" + C.STAGING + C.QUERY_WITH_SPACE,
    "\\x00" + C.STAGING + C.QUERY_WITH_SPACE,
    C.STAGING_SPACE_PASSWORD + "\\x01", C.STAGING_TAB_DATABASE + C.QUERY_WITH_SPACE,
    C.STAGING_NEWLINE_HOST + C.QUERY_WITH_SPACE, C.STAGING_SPACE_PASSWORD,
  ].filter((connectionString) => {
    try { g.assertDeclaredWriteTarget(connectionString, C.DECLARED_STAGING); } catch { return false; }
    const client = new pg.Client({connectionString});
    return client.host.toLowerCase() !== C.STAGING_HOST || client.port !== 5432 || client.database !== "postgres";
  })`,
  // The three strings in that list that are meant to pass.
  meant_to_pass_accepted: `[C.STAGING, C.STAGING + "?sslmode=verify-full", C.STAGING_SPACE_PASSWORD].map((connectionString) =>
    g.assertDeclaredWriteTarget(connectionString, C.DECLARED_STAGING).hostname)`,
};

let outcomes: Record<string, Outcome>;

beforeAll(() => {
  const constants = JSON.stringify({
    STAGING,
    PRODUCTION,
    STAGING_HOST,
    PRODUCTION_HOST,
    DECLARED_STAGING: { hostname: STAGING_HOST, database: 'postgres' },
    STAGING_DOUBLE_SLASH: STAGING.replace(':5432/', ':5432//'),
    QUERY_WITH_SPACE: '?application_name=a b',
    STAGING_SPACE_PASSWORD: STAGING.replace('u:p@', 'u:p q@'),
    STAGING_TAB_DATABASE: STAGING.replace(':5432/postgres', ':5432/post\tgres'),
    STAGING_NEWLINE_HOST: STAGING.replace('ppbf-pg-staging', 'ppbf-pg-stag\ning'),
  });
  const body = Object.entries(CASES)
    .map(
      ([name, expr]) =>
        `try { out[${JSON.stringify(name)}] = {ok: true, value: ${expr}}; }`
        + ` catch (e) { out[${JSON.stringify(name)}] = {ok: false, message: e.message}; }`,
    )
    .join('\n');

  const script = `
    import * as g from ${JSON.stringify(MODULE_URL)};
    import pg from ${JSON.stringify(PG_URL)};
    const C = ${constants};
    const out = {};
    ${body}
    process.stdout.write(JSON.stringify(out));
  `;

  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
  });
  outcomes = JSON.parse(stdout);
});

function expectThrew(name: string, token: string) {
  const outcome = outcomes[name];
  expect(outcome.ok).toBe(false);
  expect((outcome as { ok: false; message: string }).message).toBe(token);
}

function expectResolved(name: string, value: unknown) {
  const outcome = outcomes[name];
  if (outcome.ok !== true) {
    throw new Error(`${name} threw unexpectedly: ${(outcome as { message: string }).message}`);
  }
  expect(outcome.value).toEqual(value);
}

describe('parseConnectionTarget', () => {
  test('extracts a lowercased hostname and the database name', () => {
    expectResolved('parse_staging', { hostname: STAGING_HOST, database: 'postgres' });
  });

  test('lowercases a mixed-case hostname so comparison is case-insensitive', () => {
    expectResolved('parse_mixed_case', { hostname: STAGING_HOST, database: 'postgres' });
  });

  test('rejects a string that is not a URL', () => {
    expectThrew('parse_not_a_url', 'INVALID_POSTGRES_CONNECTION_STRING');
  });

  test('rejects a non-postgres protocol', () => {
    expectThrew('parse_wrong_protocol', 'INVALID_POSTGRES_PROTOCOL');
  });

  test('rejects a URL with no database in the path', () => {
    expectThrew('parse_no_database', 'INCOMPLETE_POSTGRES_TARGET');
  });

  test('never includes the connection string in the error message', () => {
    // These messages get printed by callers, and a connection string carries
    // credentials.
    const outcome = outcomes.parse_leaks_secret;
    expect(outcome.ok).toBe(false);
    const { message } = outcome as { ok: false; message: string };
    expect(message).toBe('INVALID_POSTGRES_PROTOCOL');
    expect(message).not.toContain('sekrit');
    expect(message).not.toContain('user');
  });
});

describe('assertDeclaredWriteTarget', () => {
  test('accepts a connection string matching the declared target', () => {
    expectResolved('assert_match', { hostname: STAGING_HOST, database: 'postgres' });
  });

  test('THE POINT: refuses production when staging was declared', () => {
    // The 2026-07-18 scenario -- a gate run holding a production connection
    // string. Before this guard existed it provisioned fixtures there without
    // complaint, which is how 361 orphaned rows got in.
    expectThrew('assert_production_when_staging_declared', 'POSTGRES_TARGET_MISMATCH');
  });

  test('refuses a matching host when the database differs', () => {
    expectThrew('assert_database_differs', 'POSTGRES_TARGET_MISMATCH');
  });

  test('fails closed when no expected target is given, rather than skipping', () => {
    // A guard that no-ops when unconfigured is no guard at all for the ad-hoc
    // run it exists to stop.
    expectThrew('assert_no_expected_at_all', 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME');
  });

  test('fails closed when only the hostname is given', () => {
    expectThrew('assert_host_only', 'MISSING_PPBF_EXPECTED_POSTGRES_DATABASE');
  });

  test('treats a whitespace-only expected hostname as absent', () => {
    expectThrew('assert_whitespace_host', 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME');
  });

  test('allows production when production is what was explicitly declared', () => {
    // The guard enforces intent, not an environment blocklist -- a deliberate
    // production fixture run stays possible, but only by naming it.
    expectResolved('assert_production_explicitly_declared', {
      hostname: PRODUCTION_HOST,
      database: 'postgres',
    });
  });
});

describe('assertDeclaredWriteTargetFromEnv', () => {
  test('reads the same variable names the migration runners use', () => {
    expectResolved('env_match', { hostname: STAGING_HOST, database: 'postgres' });
  });

  test('refuses a mismatch sourced from the environment', () => {
    expectThrew('env_mismatch', 'POSTGRES_TARGET_MISMATCH');
  });

  test('refuses an empty environment', () => {
    expectThrew('env_empty', 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME');
  });
});

describe('a connection string that names its target in the query (Q5 A)', () => {
  test('the premise: pg connects to the query\'s host, not the one the guard reads', () => {
    expectResolved('pg_follows_query_host', PRODUCTION_HOST);
  });

  test('refuses a host query parameter, however it is spelled or placed', () => {
    expectThrew('query_host', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('query_host_encoded', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('query_host_after_another', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('query_host_upper_case', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('query_host_empty', 'POSTGRES_TARGET_MISMATCH');
  });

  test('refuses it whatever its value: the declared host itself, or a key given twice (pg keeps the last)', () => {
    expectResolved('pg_takes_last_host', PRODUCTION_HOST);
    expectThrew('query_host_declared', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('query_host_repeated', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('query_port_repeated', 'POSTGRES_TARGET_MISMATCH');
  });

  test('a string that is not a URL keeps its own token', () => {
    expectThrew('assert_not_a_url', 'INVALID_POSTGRES_CONNECTION_STRING');
  });

  test('refuses a hostaddr or port query parameter', () => {
    expectThrew('query_hostaddr', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('query_port', 'POSTGRES_TARGET_MISMATCH');
  });

  test('refuses it when the expected target comes from the environment', () => {
    expectThrew('env_query_host', 'POSTGRES_TARGET_MISMATCH');
  });

  test('still accepts other query parameters, such as sslmode', () => {
    expectResolved('query_sslmode_only', { hostname: STAGING_HOST, database: 'postgres' });
  });

  test('refuses a string pg reads differently: whitespace around it, or a `//` path (Q7 A)', () => {
    expectResolved('pg_leading_space_host', 'base');
    expectResolved('pg_trailing_space_database', 'postgres ');
    expectResolved('pg_double_slash_database', '/postgres');
    expectResolved('pg_leading_tab_host', 'base');
    expectThrew('space_leading', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('space_trailing', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('tab_leading', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('newline_trailing', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('path_double_slash', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('env_space_leading', 'POSTGRES_TARGET_MISMATCH');
  });

  test('refuses a control character anywhere in the string; a space inside stays accepted (Q8 A)', () => {
    expectResolved('pg_leading_control_host', 'base');
    expectResolved('pg_trailing_control_database', 'postgres\u0001');
    expectResolved('pg_tab_in_database', 'post\tgres');
    expectResolved('pg_newline_in_host', 'ppbf-pg-stag\ning.postgres.database.azure.com');
    expectThrew('control_leading_x01', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('control_leading_x1f', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('control_leading_nul', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('control_in_user', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('control_trailing', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('control_tab_in_database', 'POSTGRES_TARGET_MISMATCH');
    expectThrew('control_newline_in_host', 'POSTGRES_TARGET_MISMATCH');
    expectResolved('space_in_password', { hostname: STAGING_HOST, database: 'postgres' });
  });

  test('THE POINT: of the strings listed, each one it accepts makes pg connect to the declared host and database, on the URL\'s port', () => {
    expectResolved('accepted_but_pg_goes_elsewhere', []);
    expectResolved('meant_to_pass_accepted', [STAGING_HOST, STAGING_HOST, STAGING_HOST]);
  });
});
