// Real PostgreSQL-backed test for the pre-deploy schema verifier.
//
// The verifier replaces the one gate in this pipeline that nothing checks. Both
// deploy workflows ask an operator to attest `migrations_complete`, and both say
// in their own comments that it is an attestation rather than a check. It was
// attested ahead of the migration twice in two days, and on 2026-08-07 a
// production deploy went out that way -- the code shipped, the constraint it
// needed did not exist, and the only thing that prevented an incident was that
// the affected endpoint was already broken.
//
// A verifier that cannot actually detect a missing migration would be worse
// than the attestation, because it would look like a control. So the test that
// matters here is the negative one: drop something a migration created and
// confirm the verifier fails and names it.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { Client } from 'pg';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-schema-verify-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const VERIFY_SCRIPT = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_schema_verify';
const APPLY_ORDER_SCRIPT = path.resolve(__dirname, '../../../scripts/migration-apply-order.mjs');

// The .mjs modules are read in a child Node, since this suite runs as CommonJS.
function fromModule<T>(modulePath: string, expression: string): T {
  const script = `const m = await import(${JSON.stringify(pathToFileURL(modulePath).href)});`
    + ` process.stdout.write(JSON.stringify(${expression}));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, PPBF_SCHEMA_VERIFY_SKIP_MAIN: 'true' },
    maxBuffer: 10_000_000,
  }).toString()) as T;
}
let cachedOrder: string[] | undefined;
const applyOrder = (): string[] => {
  cachedOrder ??= fromModule<string[]>(APPLY_ORDER_SCRIPT, 'm.migrationApplyOrder()');
  return cachedOrder;
};

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

async function runVerifier(database = TEST_DB_NAME): Promise<{ code: number; result: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [VERIFY_SCRIPT],
      {
        maxBuffer: 10_000_000,
        env: {
          ...process.env,
          AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(database),
          PPBF_POSTGRES_DISABLE_SSL: 'true',
          PPBF_SCHEMA_VERIFY_SKIP_MAIN: 'false',
        },
      },
      (error, stdout, stderr) => {
        const combined = `${stdout}${stderr}`;
        const start = combined.indexOf('{');
        if (start === -1) {
          reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
          return;
        }
        const code = error && typeof (error as { code?: unknown }).code === 'number'
          ? (error as unknown as { code: number }).code
          : 0;
        resolve({ code, result: JSON.parse(combined.slice(start)) as Record<string, unknown> });
      },
    );
  });
}

// Builds a database in the order a rebuild applies the migrations -- the `all`
// list of apply-migrations.yml, read by migration-apply-order.mjs -- leaving out
// `skip` (file basenames). It used to apply them in filename order with retries,
// which builds a database no environment has: calibration-remark-pass creates a
// trigger only when pilot.calibration_adjudications already exists, and by
// filename it runs before the migration that creates that table, so the trigger
// was silently never made. The whole-statement reader (OPSCHECK-1) checks
// triggers and so reported it -- correctly, for that database. Failures are
// retried as before: a file left out may break the ones that need it, and what
// they would have made is then missing, which is what the verifier must see.
async function applyEverything(target: Client = client, skip: string[] = []): Promise<void> {
  const files = applyOrder().filter((file) => !skip.includes(path.basename(file)));
  let remaining = files;
  for (let pass = 0; pass < 10 && remaining.length > 0; pass += 1) {
    const failed: string[] = [];
    for (const file of remaining) {
      try {
        await target.query(await fs.readFile(file, 'utf8'));
      } catch {
        failed.push(file);
      }
    }
    if (failed.length === remaining.length) break;
    remaining = failed;
  }
}

beforeAll(async () => {
  PG_PORT = await findFreePort();

  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });

  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);

    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });

    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  await applyEverything();
});

afterAll(async () => {
  if (client) await client.end();

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
});

describe('the pre-deploy schema verifier', () => {
  test('passes against a database with every migration applied', async () => {
    const { code, result } = await runVerifier();
    expect(result.event).toBe('schema.verify.ok');
    expect(code).toBe(0);
  });

  test('the check is not vacuous -- it asserts a real number of objects', async () => {
    const { result } = await runVerifier();
    const checked = result.checked as Record<string, number>;

    // THE STRONGEST CLAUSE HERE, and the reason the others are floors rather
    // than the whole test. Since 2026-08-28 the expected set is built by
    // walking the migrations in the order apply-migrations.yml applies them,
    // read out of that workflow's `all` list. A parse that came back partial
    // would shrink the expected set in proportion, and a pre-deploy gate whose
    // expectations have shrunk PASSES a database missing everything it stopped
    // asking about -- while reporting green. So the number of files the run
    // actually read is asserted against the files on disk, computed here rather
    // than written down, so it cannot drift into agreement with a smaller list.
    const onDisk = (await fs.readdir(INFRA_DIR))
      .filter((name) => /^pilot_slice_postgres.*\.sql$/.test(name));
    expect(onDisk.length).toBeGreaterThan(100);
    expect(checked.sqlFiles).toBe(onDisk.length);

    // MEASURED FLOORS, taken from this commit (175 tables, 157 columns, 250
    // indexes, 144 constraints, 12 views). They are floors, not targets: adding
    // migrations only raises them, and a floor left behind by growth is stale
    // rather than wrong. The previous values -- 30 / 20 / 20 / 0 -- were an
    // order of magnitude below the real counts, so the expected set could have
    // lost five sixths of itself and still passed this test.
    //
    // LOWERING ONE IS NOT A WAY TO MAKE A RED RUN GREEN. A migration that
    // genuinely removes objects has to move the floor in the same change, with
    // the reason written down, exactly as safetyCriticalSuites.json requires of
    // its own minimums.
    expect(checked.tables).toBeGreaterThanOrEqual(170);
    expect(checked.columns).toBeGreaterThanOrEqual(150);
    expect(checked.indexes).toBeGreaterThanOrEqual(240);
    expect(checked.constraints).toBeGreaterThanOrEqual(140);
    // Views were unchecked until the research-triage migration exposed it. A
    // zero here would mean the parser stopped recognising `create view` and the
    // gate had quietly gone back to passing regardless.
    expect(checked.views).toBeGreaterThanOrEqual(12);
  });

  test('fails and names the object when a migration has not been applied', async () => {
    // Exactly the production situation on 2026-08-07: the code was deployed and
    // the column it depended on was not there.
    await client.query(`alter table pilot.athletes drop column deleted_at`);
    try {
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect(result.reason).toBe('MIGRATIONS_NOT_APPLIED');
      expect((result.missing as { columns: string[] }).columns).toContain('athletes.deleted_at');
      expect(code).not.toBe(0);
    } finally {
      // Restoring the column alone is NOT a restore. Dropping it cascaded to
      // idx_athletes_active_org, a partial index defined `where deleted_at is
      // null`, and re-adding the column does not bring the index back -- so
      // every test after this one ran against a permanently degraded schema.
      // Nothing caught it because no later test ran a full verifier pass
      // expecting OK, which is exactly the blind spot this suite exists to
      // close.
      await client.query(`alter table pilot.athletes add column deleted_at timestamptz null`);
      await client.query(
        `create index if not exists idx_athletes_active_org
           on pilot.athletes(organization_id, athlete_id)
           where deleted_at is null`,
      );
    }
  });

  test('fails when a view a migration created is missing', async () => {
    // On 2026-08-07 the research-triage migration created this repo's first
    // view, and the gate reported the identical object counts it reported
    // before the migration existed -- it would have passed against a database
    // that never ran it. This is that case, inverted into a test.
    await client.query(`drop view pilot.v_shadow_research_triage`);
    try {
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect((result.missing as { views: string[] }).views)
        .toContain('v_shadow_research_triage');
      expect(code).not.toBe(0);
    } finally {
      await client.query(
        await fs.readFile(
          path.join(INFRA_DIR, 'pilot_slice_postgres_research_triage_view_migration.sql'),
          'utf8',
        ),
      );
    }
  });

  test('a superseded constraint is not expected, but its replacement is', async () => {
    // Widening a vocabulary means dropping a constraint and adding it back
    // under a new name, in its own migration -- how the readiness `method`
    // check, the film-study review_state check and the correction check were
    // each widened. The verifier used to expect EVERY name ever added,
    // including the ones deliberately replaced, so a correctly migrated
    // database reported the superseded name as missing. Because this gate runs
    // before a deploy, that is a false failure that would have blocked every
    // deploy after the next widening.
    const rows = await client.query(
      `select conname from pg_constraint
       where conrelid = 'pilot.shadow_film_study_proposals'::regclass
         and conname like 'pilot_film_study_proposals_correction_check%'`,
    );
    const names = rows.rows.map((row) => row.conname as string);

    // The old name is genuinely gone from the database...
    expect(names).not.toContain('pilot_film_study_proposals_correction_check');
    expect(names).toContain('pilot_film_study_proposals_correction_check_v2');
    // ...and the verifier passes anyway, because it read the drop.
    const { result } = await runVerifier();
    expect(result.event).toBe('schema.verify.ok');
  });

  test('dropping the REPLACEMENT still fails -- supersession did not blind the gate', async () => {
    // The dangerous half of the fix above: removing names from the expected set
    // could have made the verifier stop noticing a constraint that genuinely
    // should exist. A verifier that cannot detect a missing migration is worse
    // than the attestation it replaced, because it looks like a control.
    await client.query(
      `alter table pilot.shadow_film_study_proposals
       drop constraint pilot_film_study_proposals_correction_check_v2`,
    );
    try {
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect((result.missing as { constraints: string[] }).constraints)
        .toContain('pilot_film_study_proposals_correction_check_v2');
      expect(code).not.toBe(0);
    } finally {
      await client.query(
        await fs.readFile(
          path.join(INFRA_DIR, 'pilot_slice_postgres_film_study_revisions_migration.sql'),
          'utf8',
        ),
      );
    }
  });

  test('a constraint dropped by a LATER migration is not expected, though its filename sorts FIRST', async () => {
    // The case that made this suite red on 2026-08-28, and the one supersession
    // alone could not answer. drill-library-v3 creates
    // pilot_drill_library_discipline_check; drill-library-check-drop removes it
    // and is LAST in the workflow's `all` list. Their filenames sort the other
    // way round:
    //
    //   pilot_slice_postgres_drill_library_check_drop_migration.sql   <- DROP
    //   pilot_slice_postgres_drill_library_v3_migration.sql           <- ADD
    //
    // Walked by filename the drop came first, hit nothing, and the add that
    // followed put the constraint into the expected set -- so the gate demanded
    // a constraint a correctly migrated database does not have, and every
    // deploy after this migration would have been blocked by it. The verifier
    // now walks the order apply-migrations.yml actually applies.
    const rows = await client.query(
      `select conname, contype from pg_constraint
       where conrelid = 'pilot.drill_library'::regclass
         and conname like 'pilot_drill_library_discipline%'`,
    );
    const names = rows.rows.map((row) => row.conname as string);

    // The check is genuinely gone from the database, and the registry key the
    // drop hands the column over to is genuinely there -- so this is a real
    // migrated state, not an unmigrated one the gate is being asked to excuse.
    expect(names).not.toContain('pilot_drill_library_discipline_check');
    expect(names).toContain('pilot_drill_library_discipline_fk');

    const { code, result } = await runVerifier();
    expect(result.event).toBe('schema.verify.ok');
    expect(code).toBe(0);
  });

  test('dropping the FK the check was retired in favour of still fails', async () => {
    // The dangerous half, the same shape as the supersession pair above:
    // teaching the verifier the apply order removes names from the expected
    // set, and could have removed the replacement's name with them. The column
    // is governed by exactly one authority now, and the gate has to notice when
    // that authority is missing.
    await client.query(
      `alter table pilot.drill_library drop constraint pilot_drill_library_discipline_fk`,
    );
    try {
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect((result.missing as { constraints: string[] }).constraints)
        .toContain('pilot_drill_library_discipline_fk');
      expect(code).not.toBe(0);
    } finally {
      await client.query(
        await fs.readFile(
          path.join(INFRA_DIR, 'pilot_slice_postgres_drill_library_discipline_fk_migration.sql'),
          'utf8',
        ),
      );
      // That file adds the key NOT VALID; discipline-fk-validation validates it.
      // Without this the suite's database kept an unvalidated key, which the
      // validated-state check (OPSCHECK-1 a2) reports, correctly.
      await client.query(
        await fs.readFile(
          path.join(INFRA_DIR, 'pilot_slice_postgres_discipline_fk_validation_migration.sql'),
          'utf8',
        ),
      );
    }
  });

  test('refuses out loud when a migration file is not in the workflow order', async () => {
    // The failure that would be worse than the one this change fixes. If the
    // order came back short, the verifier could carry on with a smaller
    // expected set -- a pre-deploy gate that has stopped checking, reporting
    // green. It refuses instead, and this is that refusal end to end: a real
    // migration file on disk that the `all` list does not name.
    const stray = path.join(
      INFRA_DIR,
      'pilot_slice_postgres_zzz_schema_verify_test_stray_migration.sql',
    );
    await fs.writeFile(stray, '-- temporary fixture; removed by the test that wrote it\n');
    try {
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect(result.reason).toBe('MIGRATION_ORDER_UNREADABLE');
      expect(String(result.detail)).toContain(
        'pilot_slice_postgres_zzz_schema_verify_test_stray_migration.sql',
      );
      expect(code).not.toBe(0);
    } finally {
      await fs.rm(stray, { force: true }).catch(() => {});
    }

    // And the gate is working again once the tree is consistent, so the fixture
    // cannot leave the rest of the suite verifying nothing.
    const { code, result } = await runVerifier();
    expect(result.event).toBe('schema.verify.ok');
    expect(code).toBe(0);
  });

  test('fails when a constraint the code writes against is missing', async () => {
    // The audit vocabulary case: the deploy went out, the widened constraint had
    // not been applied, and every write of the new event type failed.
    // Restored from its own definition, read first. It used to be restored
    // from a hard-coded, older vocabulary; the definition check (OPSCHECK-1 a2)
    // reported that, correctly, in every later case.
    const { rows } = await client.query(
      `select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = 'pilot.audit_events'::regclass and conname = 'audit_events_event_type_check'`,
    );
    const definition = rows[0].def as string;
    await client.query(`alter table pilot.audit_events drop constraint audit_events_event_type_check`);
    try {
      const { code, result } = await runVerifier();
      expect((result.missing as { constraints: string[] }).constraints)
        .toContain('audit_events_event_type_check');
      expect(code).not.toBe(0);
    } finally {
      await client.query(
        `alter table pilot.audit_events add constraint audit_events_event_type_check ${definition}`,
      );
    }
  });

  // ---------------------------------------------------------------------------
  // OPSCHECK-1 PR a1. At origin/main 6cd0b926, 38 of the 257 migrations could
  // be missing from a database while this check passed it (each left out of a
  // real build in turn). Each case below is a database the old check passed.
  // ---------------------------------------------------------------------------

  const migrationFile = (slug: string) => `pilot_slice_postgres_${slug}_migration.sql`;

  /** A second database with every migration but `slug`, in apply order. */
  async function databaseWithout(slug: string, database: string): Promise<void> {
    const admin = new Client({ connectionString: connectionStringFor('postgres') });
    await admin.connect();
    await admin.query(`drop database if exists ${database}`);
    await admin.query(`create database ${database}`);
    await admin.end();
    const other = new Client({ connectionString: connectionStringFor(database) });
    await other.connect();
    try {
      await applyEverything(other, [migrationFile(slug)]);
    } finally {
      await other.end();
    }
  }

  test.each([
    // a column and a unique index added inside a DO block
    ['scheduler_class_coaching_request', 'columns', 'scheduler_classes.coaching_request_id'],
    // a function and its trigger
    ['calibration_events_freeze_old_parent', 'triggers',
      'calibration_annotation_events.pilot_calibration_events_freeze_old_parent'],
    // two function bodies rewritten in place
    ['sparring_free_text_name_scrub', 'functionBodies', 'sparring_exposure_void_guard'],
    // comments only
    ['attendance_precedence', 'comments', 'relation:scheduler_attendance'],
    ['waiver_parent_fk', 'comments', 'constraint:waivers.pilot_waivers_parent_fk'],
    ['drill_long_road_label', 'comments', 'constraint:drill_library.pilot_drill_library_field_provenance_check'],
  ])('a database that never ran %s fails, naming %s %s', async (slug, list, object) => {
    await databaseWithout(slug, 'ppbf_test_schema_verify_without');
    const { code, result } = await runVerifier('ppbf_test_schema_verify_without');
    expect(result.event).toBe('schema.verify.failed');
    expect((result.missing as Record<string, string[]>)[list]).toContain(object);
    expect(code).not.toBe(0);
  }, 180_000);

  test.each([
    // OPSCHECK-1 PR a2: what a same-name redefinition changes.
    ['parent_hub_placement', 'constraintDefinitions', 'announcements.pilot_announcements_placement_check'],
    ['attendance_walk_in_method', 'constraintDefinitions', 'scheduler_attendance.pilot_scheduler_attendance_method_check'],
    ['board_role', 'constraintDefinitions', 'accounts.accounts_role_check'],
    ['progression_gap_recovery', 'constraintDefinitions', 'progression_gaps.progression_gaps_gap_type_check'],
    ['medical_restriction_issuer', 'constraintDefinitions', 'medical_restrictions.pilot_medical_restrictions_source_check'],
    ['workout_template_not_set', 'columnShapes', 'workout_templates.difficulty not null'],
    ['discipline_fk_validation', 'validated', 'drill_library.pilot_drill_library_discipline_fk'],
  ])('a database that never ran %s fails, naming %s %s', async (slug, list, object) => {
    await databaseWithout(slug, 'ppbf_test_schema_verify_without');
    const { code, result } = await runVerifier('ppbf_test_schema_verify_without');
    expect(result.event).toBe('schema.verify.failed');
    expect((result.missing as Record<string, string[]>)[list]).toContain(object);
    expect(code).not.toBe(0);
  }, 180_000);

  test('a key a migration validates only when the data allows it may stay NOT VALID', async () => {
    // pathway-catalog validates pilot_content_stage_links_stage_fkey only when
    // no row names a stage the gym's catalog lacks; otherwise it stays NOT VALID
    // by design. A correctly migrated database holding such a row must pass.
    const { rows } = await client.query(
      `select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = 'pilot.content_stage_links'::regclass and conname = 'pilot_content_stage_links_stage_fkey'`,
    );
    const definition = rows[0].def as string;
    await client.query(`alter table pilot.content_stage_links drop constraint pilot_content_stage_links_stage_fkey`);
    try {
      await client.query(
        `alter table pilot.content_stage_links add constraint pilot_content_stage_links_stage_fkey ${definition} not valid`,
      );
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.ok');
      expect(code).toBe(0);
    } finally {
      await client.query(`alter table pilot.content_stage_links drop constraint pilot_content_stage_links_stage_fkey`);
      await client.query(`alter table pilot.content_stage_links add constraint pilot_content_stage_links_stage_fkey ${definition}`);
    }
  });

  test('a foreign key redefined under the same name is compared by its actions', async () => {
    // waiver_parent_fk scoped ON DELETE SET NULL to parent_id; the unscoped
    // form, under the same name, is what an environment that never ran it has.
    await client.query(`alter table pilot.waivers drop constraint pilot_waivers_parent_fk`);
    await client.query(`alter table pilot.waivers add constraint pilot_waivers_parent_fk
      foreign key (organization_id, parent_id) references pilot.parents(organization_id, parent_id) on delete set null`);
    try {
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect((result.missing as { constraintDefinitions: string[] }).constraintDefinitions)
        .toContain('waivers.pilot_waivers_parent_fk');
      expect(code).not.toBe(0);
    } finally {
      await client.query(`alter table pilot.waivers drop constraint pilot_waivers_parent_fk`);
      await client.query(
        await fs.readFile(path.join(INFRA_DIR, migrationFile('waiver_parent_fk')), 'utf8'),
      );
    }
  });

  test('a database that never ran drill_library_check_drop fails: the dropped check is still there', async () => {
    await databaseWithout('drill_library_check_drop', 'ppbf_test_schema_verify_without');
    const { code, result } = await runVerifier('ppbf_test_schema_verify_without');
    expect(result.event).toBe('schema.verify.failed');
    expect((result.present as Record<string, string[]>).constraint)
      .toContain('drill_library.pilot_drill_library_discipline_check');
    expect(code).not.toBe(0);
  }, 180_000);

  test('a table dead_schema_removal drops, still there, fails', async () => {
    // No migration creates pilot.messages: it predates them, so only an old
    // environment that never ran the removal still has it. This is that one.
    await client.query(`create table pilot.messages (message_id text primary key)`);
    try {
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect((result.present as Record<string, string[]>).table).toContain('messages');
      expect(code).not.toBe(0);
    } finally {
      await client.query(`drop table pilot.messages`);
    }
  });

  test('a function body that differs by more than whitespace fails; line endings and edges do not', async () => {
    const { rows } = await client.query(
      `select pg_get_functiondef('pilot.sparring_incidents_guard'::regproc) as def`,
    );
    const def = rows[0].def as string;
    try {
      // Only CRLF and surrounding whitespace (OVERWATCH on #2707, item 2).
      await client.query(def.replace(/AS \$function\$\n/, 'AS $function$\r\n  \n').replace(/\n/g, '\r\n'));
      expect((await runVerifier()).result.event).toBe('schema.verify.ok');
      // A real change inside the body.
      await client.query(def.replace(/\breturn new;/i, 'return new; -- edited outside a migration'));
      const { code, result } = await runVerifier();
      expect(result.event).toBe('schema.verify.failed');
      expect((result.missing as { functionBodies: string[] }).functionBodies)
        .toContain('sparring_incidents_guard');
      expect(code).not.toBe(0);
    } finally {
      await client.query(def);
    }
  });

  /** Everything the catalog says about pilot, as one comparable list. */
  async function catalogOf(database: string): Promise<string[]> {
    const other = new Client({ connectionString: connectionStringFor(database) });
    await other.connect();
    try {
      const { rows } = await other.query(`
        select 'col ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
                 || ' ' || a.attnotnull || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') as item
          from pg_attribute a join pg_class c on c.oid = a.attrelid
          join pg_namespace n on n.oid = c.relnamespace
          left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
         where n.nspname = 'pilot' and a.attnum > 0 and not a.attisdropped
        union all
        select 'con ' || r.relname || '.' || c.conname || ' ' || pg_get_constraintdef(c.oid) || ' ' || c.convalidated
          from pg_constraint c join pg_class r on r.oid = c.conrelid
          join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'pilot'
        union all
        select 'idx ' || indexdef from pg_indexes where schemaname = 'pilot'
        union all
        select 'fn ' || p.proname || ' ' || p.prosrc from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'pilot'
        union all
        select 'trg ' || pg_get_triggerdef(t.oid) from pg_trigger t join pg_class r on r.oid = t.tgrelid
          join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'pilot' and not t.tgisinternal
        union all
        select 'rel ' || c.relname || ' ' || c.relkind::text || ' ' || coalesce(pg_get_viewdef(c.oid), '')
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'pilot' and c.relkind in ('r', 'p', 'v', 'm')
        union all
        select 'com ' || c.relname || ' ' || d.objsubid || ' ' || d.description
          from pg_description d join pg_class c on d.classoid = 'pg_class'::regclass and c.oid = d.objoid
          join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'pilot'
        union all
        select 'com ' || r.relname || '.' || c.conname || ' ' || d.description
          from pg_description d join pg_constraint c on d.classoid = 'pg_constraint'::regclass and c.oid = d.objoid
          join pg_class r on r.oid = c.conrelid
          join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'pilot'
         order by 1`);
      return rows.map((row) => row.item as string);
    } finally {
      await other.end();
    }
  }

  let fullBuild: string[] | undefined;
  // NOT_CHECKED entries whose absence leaves nothing behind: the base schema
  // or a later migration makes the same objects. The others in NOT_CHECKED
  // are data only (OVERWATCH on #2707, Q1).
  test.each([
    'scheduler_tables',
    'shadow_formula_foundation',
    'training_holds',
    'session_expiry',
    'coach_coverage',
    'research_requirement_subject',
    'attendance_parent_method',
    'safety_escalations',
    'drill_owner_authored_label',
    'sparring_exposure_void_reason_scrub',
  ])('NOT_CHECKED %s is a no-op on a current build: the catalog without it is the same', async (slug) => {
    // Compared with a fresh full build, not the suite's database, which the
    // cases above have altered and restored.
    if (!fullBuild) {
      await databaseWithout('none', 'ppbf_test_schema_verify_full');
      fullBuild = await catalogOf('ppbf_test_schema_verify_full');
    }
    await databaseWithout(slug, 'ppbf_test_schema_verify_without');
    expect(await catalogOf('ppbf_test_schema_verify_without')).toEqual(fullBuild);
  }, 180_000);

  test('every migration: a database without it fails, unless NOT_CHECKED names it -- and then it passes', async () => {
    // THE PROOF the static coverage test cannot give. A key the static walk
    // loses can still be in the database, made inline by a CREATE TABLE
    // elsewhere; the first, static count found 25 of the 38 on origin/main.
    // So every one of the migrations is left out of a real build in turn and
    // the verifier is run against it. To keep this to minutes, each build is
    // cloned from a template holding the migrations before the one left out,
    // then the rest are applied after it, as applyEverything does.
    const named = fromModule<string[]>(VERIFY_SCRIPT, 'Object.keys(m.NOT_CHECKED)');
    const files = applyOrder();
    const slugOf = (file: string) => path.basename(file)
      .replace(/^pilot_slice_postgres_?/, '').replace(/_migration\.sql$/, '');
    const admin = new Client({ connectionString: connectionStringFor('postgres') });
    await admin.connect();
    const wrong: string[] = [];
    try {
      await admin.query('drop database if exists ppbf_test_schema_verify_prefix');
      await admin.query('create database ppbf_test_schema_verify_prefix');
      for (let index = 0; index < files.length; index += 1) {
        const slug = slugOf(files[index]);
        await admin.query('drop database if exists ppbf_test_schema_verify_without');
        await admin.query(
          'create database ppbf_test_schema_verify_without template ppbf_test_schema_verify_prefix',
        );
        const without = new Client({ connectionString: connectionStringFor('ppbf_test_schema_verify_without') });
        await without.connect();
        try {
          await applyEverything(without, files.slice(0, index + 1).map((file) => path.basename(file)));
        } finally {
          await without.end();
        }
        const { result } = await runVerifier('ppbf_test_schema_verify_without');
        const passed = result.event === 'schema.verify.ok';
        // The base schema is not a migration a database can lack: everything
        // stands on it. Left out, the rest cannot apply and the build fails.
        // dead_schema_removal drops tables no migration creates (they predate
        // the migrations), so a fresh build never has them and passes without
        // it; the old environment that still has one fails, proven by "a table
        // dead_schema_removal drops, still there, fails" above.
        const expectedToPass = named.includes(slug) || slug === 'dead_schema_removal';
        if (index > 0 && passed !== expectedToPass) {
          wrong.push(`${slug}: ${passed ? 'passed without it, not named' : 'failed without it, but named'}`);
        }
        const prefix = new Client({ connectionString: connectionStringFor('ppbf_test_schema_verify_prefix') });
        await prefix.connect();
        try {
          await prefix.query(await fs.readFile(files[index], 'utf8'));
        } finally {
          await prefix.end();
        }
      }
    } finally {
      await admin.end();
    }
    expect(files.length).toBeGreaterThan(250);
    expect(wrong).toEqual([]);
  }, 1_200_000);

  test('the catalog comparison is not blind: leaving out a comment-only migration changes it', async () => {
    if (!fullBuild) {
      await databaseWithout('none', 'ppbf_test_schema_verify_full');
      fullBuild = await catalogOf('ppbf_test_schema_verify_full');
    }
    await databaseWithout('waiver_parent_fk', 'ppbf_test_schema_verify_without');
    expect(await catalogOf('ppbf_test_schema_verify_without')).not.toEqual(fullBuild);
  }, 180_000);

  test('every report names the migrations it did not check, pass or fail', async () => {
    const named = fromModule<string[]>(VERIFY_SCRIPT, 'Object.keys(m.NOT_CHECKED)');
    expect(named.length).toBeGreaterThan(0);
    const ok = await runVerifier();
    expect(ok.result.event).toBe('schema.verify.ok');
    await client.query(`alter table pilot.scheduler_classes drop column coaching_request_id`);
    try {
      const failed = await runVerifier();
      expect(failed.result.event).toBe('schema.verify.failed');
      for (const { result } of [ok, failed]) {
        const lines = result.notChecked as string[];
        for (const migration of named) expect(lines.some((line) => line.startsWith(`${migration}: `))).toBe(true);
      }
    } finally {
      await client.query(
        await fs.readFile(path.join(INFRA_DIR, migrationFile('scheduler_class_coaching_request')), 'utf8'),
      );
    }
  });

  test('the database is whole again after every case above', async () => {
    const { code, result } = await runVerifier();
    expect(result.event).toBe('schema.verify.ok');
    expect(code).toBe(0);
  });
});
