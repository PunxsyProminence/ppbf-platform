// Real PostgreSQL-backed test for the cohort sign-off (lane COHORT-1 PR a,
// outside review finding 25F-F2; plan #2627, OVERWATCH GO 2026-12-11): the
// pilot.cohort_signoffs migration, its runner, and recordCohortSignoff /
// withdrawCohortSignoff / getAthleteCohortReport in competenceCohorts.ts.
//
// What only a real database can prove:
// 1. The migration applies in the full deploy chain, re-applies through its
//    runner, and the runner refuses a table whose athlete key does not cascade.
// 2. One standing sign-off per athlete per cohort, and an all-or-nothing
//    withdraw, are held by the table itself.
// 3. A coach of the athlete's gym or an organization admin records a sign-off,
//    with who, role and when and one audit row; the report then carries it.
// 4. Every refusal writes nothing: a room the athlete does not fit, a room that
//    needs no sign-off, a retired or unknown room, another gym, a parent or an
//    athlete, a deleted athlete, a failed audit write.
// 5. A withdraw keeps the row (history, D6), and signing off again adds one.
// 6. Two records at once leave one standing row; a sign-off never makes a room
//    fit; deleting the athlete removes their sign-offs.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { staffDisplayNameFor } from '@/src/shared/coachDisplayName';

import * as access from './access';
import type { ActorIdentity } from './access';
import {
  getAthleteCohortReport,
  parseCohortSignoffBody,
  recordCohortSignoff,
  withdrawCohortSignoff,
} from './competenceCohorts';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';

jest.setTimeout(240_000);

let activeClient: Client | null = null;
let databaseUrl = '';

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  // A FRESH connection per transaction, as the pool gives production, so two
  // concurrent records really are two sessions contending for the same lock.
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    const { Client: PgClient } = jest.requireActual('pg') as typeof import('pg');
    const tx = new PgClient({ connectionString: databaseUrl });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      const result = await fn(tx);
      await tx.query('COMMIT');
      return result;
    } catch (error) {
      await tx.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await tx.end();
    }
  }),
}));

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-cohort-signoffs-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-cohort-signoffs-migration.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_cohort_signoffs_migration.sql';
const DATABASE = 'ppbf_test_cohort_signoffs';
const NEGATIVE_DATABASE = 'ppbf_test_cohort_signoffs_not_ready';

const ORG = 'org-cso-a';
const OTHER_ORG = 'org-cso-b';
const COACH = 'acct-cso-coach';
const OTHER_COACH = 'acct-cso-coach-2';
const ADMIN = 'acct-cso-admin';
const OTHER_GYM_COACH = 'acct-cso-coach-b';
const OTHER_ADMIN = 'acct-cso-admin-b';
const PARENT = 'acct-cso-parent';
const ATH = 'ath-cso-1';
const COACH_EMAIL = 'pat.example@example.invalid';

const coach: ActorIdentity = { accountId: COACH, role: 'coach', organizationId: ORG, athleteId: null };
const otherCoach: ActorIdentity = { accountId: OTHER_COACH, role: 'coach', organizationId: ORG, athleteId: null };
const orgAdmin: ActorIdentity = { accountId: ADMIN, role: 'organization_admin', organizationId: ORG, athleteId: null };
const otherGymCoach: ActorIdentity = { accountId: OTHER_GYM_COACH, role: 'coach', organizationId: OTHER_ORG, athleteId: null };
const otherGymAdmin: ActorIdentity = { accountId: OTHER_ADMIN, role: 'organization_admin', organizationId: OTHER_ORG, athleteId: null };
const parent: ActorIdentity = { accountId: PARENT, role: 'parent', organizationId: ORG, athleteId: null };
const athleteSelf: ActorIdentity = { accountId: 'acct-cso-athlete', role: 'athlete', organizationId: ORG, athleteId: ATH };

// Rooms: one that needs approval and the athlete fits; one above the athlete;
// one that needs no approval; one retired.
const FITS = 'coh-cso-fits';
const TOO_HIGH = 'coh-cso-high';
const NO_APPROVAL = 'coh-cso-open';
const RETIRED = 'coh-cso-retired';

const into = (cohortId: string) => ({ athleteId: ATH, cohortId });

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let applyMigrationTransaction: (c: Client, sql: string) => Promise<void>;
let migrationSql = '';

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
      if (address === null || typeof address === 'string') {
        reject(new Error('Could not determine a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const fresh = new Client({ connectionString: connectionStringFor(name) });
  await fresh.connect();
  return fresh;
}

async function signoffRows() {
  return (await client.query<{
    signoff_id: string; cohort_id: string; signed_off_by_account_id: string; signed_off_by_role: string;
    signed_off_at: Date; withdrawn_by_account_id: string | null; withdrawn_by_role: string | null; withdrawn_at: Date | null;
  }>(
    `select signoff_id, cohort_id, signed_off_by_account_id, signed_off_by_role, signed_off_at,
            withdrawn_by_account_id, withdrawn_by_role, withdrawn_at
       from pilot.cohort_signoffs where organization_id = $1 and athlete_id = $2
      order by signed_off_at, signoff_id`,
    [ORG, ATH],
  )).rows;
}

async function auditRows() {
  return (await client.query<{ event_type: string; actor_account_id: string; actor_role: string; entity_id: string; details: Record<string, unknown> }>(
    `select event_type, actor_account_id, actor_role, entity_id, details from pilot.audit_events
      where entity_type = 'cohort_signoff' order by audit_id`,
  )).rows;
}

async function fitFor(cohortId: string) {
  const report = await getAthleteCohortReport(ORG, ATH);
  return report?.fits.find((fit) => fit.cohort_id === cohortId);
}

async function expectNothingWritten() {
  expect(await signoffRows()).toEqual([]);
  expect(await auditRows()).toEqual([]);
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

  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  // The whole deploy chain, in the workflow's order: the new migration included.
  client = await freshDatabase(DATABASE);
  databaseUrl = connectionStringFor(DATABASE);
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(client, { infraDir: INFRA_DIR });

  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1,$1,'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.competence_levels (organization_id, level_key, ordinal, display_name, observable_test)
       values ($1,'exploring',1,'Exploring','sees it'), ($1,'adapting',4,'Adapting','adapts under pressure')`,
      [org],
    );
    // cohort_definitions.discipline references the gym's disciplines.
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1,'boxing','boxing','striking','head_impact')`,
      [org],
    );
  }
  for (const [account, role, org, email] of [
    [COACH, 'coach', ORG, COACH_EMAIL], [OTHER_COACH, 'coach', ORG, null], [ADMIN, 'organization_admin', ORG, null],
    [OTHER_GYM_COACH, 'coach', OTHER_ORG, null], [OTHER_ADMIN, 'organization_admin', OTHER_ORG, null],
    [PARENT, 'parent', ORG, null],
  ]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email) values ($1,$2,$3,'microsoft',$4)`,
      [account, role, org, email],
    );
  }
  activeClient = client;
});

afterAll(async () => {
  activeClient = null;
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
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
});

beforeEach(async () => {
  await client.query('drop trigger if exists fail_signoff_audit on pilot.audit_events');
  await client.query('delete from pilot.audit_events');
  await client.query('delete from pilot.athletes'); // cascades athlete_competence and cohort_signoffs
  await client.query('delete from pilot.cohort_definitions');
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1,$2,'Test Athlete','2012-06-15','novice','active','n/a',true,$3,now(),now())`,
    [ORG, ATH, COACH],
  );
  // Assessed at level 1 in footwork, so a room taking levels 1-4 fits.
  await client.query(
    `insert into pilot.athlete_competence
       (organization_id, competence_id, athlete_id, domain, level_key, basis, assessed_by_account_id, assessed_on)
     values ($1,'comp-cso-1',$2,'footwork','exploring','coach_observation',$3,current_date)`,
    [ORG, ATH, COACH],
  );
  await client.query(
    `insert into pilot.cohort_definitions
       (organization_id, cohort_id, cohort_name, min_level_ordinal, max_level_ordinal, contact_permitted,
        requires_coach_approval, active_flag)
     values ($1,$2,'Fits',1,4,'controlled_sparring',true,true),
            ($1,$3,'Too high',4,null,'controlled_sparring',true,true),
            ($1,$4,'Open',1,4,'none',false,true),
            ($1,$5,'Retired',1,4,'none',true,false)`,
    [ORG, FITS, TOO_HIGH, NO_APPROVAL, RETIRED],
  );
});

describe('the migration and its runner', () => {
  test('the table stands in the full deploy chain, and re-applying through the runner is a clean no-op', async () => {
    const before = await client.query(`select to_regclass('pilot.cohort_signoffs')::text as t`);
    expect(before.rows[0].t).toBe('pilot.cohort_signoffs');
    await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
    await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
  });

  test('the runner refuses, and rolls back, a table whose athlete key does not cascade', async () => {
    const other = await freshDatabase(NEGATIVE_DATABASE);
    try {
      for (const file of [
        'pilot_slice_postgres.sql',
        'pilot_slice_postgres_activity_log_migration.sql',
        'pilot_slice_postgres_competence_cohorts_migration.sql',
      ]) {
        await other.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      }
      // The same table, but deleting an athlete would be refused rather than
      // take the sign-offs with it -- the retention purge would then fail.
      await other.query(migrationSql.replace(
        'references pilot.athletes(organization_id, athlete_id) on delete cascade',
        'references pilot.athletes(organization_id, athlete_id)',
      ));
      await expect(applyMigrationTransaction(other, migrationSql)).rejects.toThrow(
        'COHORT_SIGNOFFS_NOT_READY: constraints_ready',
      );
      // A real ROLLBACK: the session is usable and nothing it ran stayed.
      const after = await other.query(`select count(*)::int as n from pilot.cohort_signoffs`);
      expect(after.rows[0].n).toBe(0);
    } finally {
      await other.end();
    }
  });

  test('a second standing sign-off for the same athlete and room is refused by the table', async () => {
    const insert = (id: string) => client.query(
      `insert into pilot.cohort_signoffs (organization_id, signoff_id, athlete_id, cohort_id, signed_off_by_account_id, signed_off_by_role)
       values ($1,$2,$3,$4,$5,'coach')`,
      [ORG, id, ATH, FITS, COACH],
    );
    await insert('cso-a');
    await expect(insert('cso-b')).rejects.toMatchObject({ code: '23505', constraint: 'pilot_cohort_signoffs_standing' });
    await client.query(
      `update pilot.cohort_signoffs set withdrawn_by_account_id = $1, withdrawn_by_role = 'coach', withdrawn_at = now()
        where signoff_id = 'cso-a'`,
      [COACH],
    );
    await expect(insert('cso-b')).resolves.toBeDefined();
  });

  test('a half-withdrawn row is refused by the table', async () => {
    await expect(client.query(
      `insert into pilot.cohort_signoffs (organization_id, signoff_id, athlete_id, cohort_id, signed_off_by_account_id,
         signed_off_by_role, withdrawn_at)
       values ($1,'cso-half',$2,$3,$4,'coach',now())`,
      [ORG, ATH, FITS, COACH],
    )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_cohort_signoffs_withdrawn_check' });
  });
});

describe('recordCohortSignoff', () => {
  test('a coach of the gym signs an athlete off into a room that fits: who, role, when, one audit row, and the report shows it', async () => {
    expect((await fitFor(FITS))?.signoff).toBeNull();

    const result = await recordCohortSignoff(coach, into(FITS));

    expect(result).toEqual({ changed: true, signoff_id: expect.stringMatching(/^cso_/), cohort_id: FITS });
    const rows = await signoffRows();
    expect(rows).toEqual([expect.objectContaining({
      signoff_id: result.signoff_id, cohort_id: FITS,
      signed_off_by_account_id: COACH, signed_off_by_role: 'coach',
      withdrawn_by_account_id: null, withdrawn_by_role: null, withdrawn_at: null,
    })]);
    expect(Date.now() - rows[0].signed_off_at.getTime()).toBeLessThan(60_000);

    expect(await auditRows()).toEqual([{
      event_type: 'create', actor_account_id: COACH, actor_role: 'coach', entity_id: result.signoff_id,
      details: { athlete_id: ATH, cohort_id: FITS },
    }]);

    const fit = await fitFor(FITS);
    expect(fit).toMatchObject({ eligible: true, requires_coach_approval: true });
    expect(fit?.signoff).toEqual({
      signoff_id: result.signoff_id,
      signed_off_at: rows[0].signed_off_at.toISOString(),
      signed_off_by_name: staffDisplayNameFor(null, COACH_EMAIL),
    });
    expect(fit?.signoff?.signed_off_by_name).toBeTruthy();
    // Only that room carries it.
    expect((await fitFor(TOO_HIGH))?.signoff).toBeNull();
    expect((await fitFor(NO_APPROVAL))?.signoff).toBeNull();
  });

  test('another coach of the gym and the organization admin may sign off; their role is recorded', async () => {
    await recordCohortSignoff(otherCoach, into(FITS));
    await withdrawCohortSignoff(otherCoach, into(FITS));
    await recordCohortSignoff(orgAdmin, into(FITS));
    const rows = await signoffRows();
    expect(rows.map((r) => [r.signed_off_by_account_id, r.signed_off_by_role])).toEqual([
      [OTHER_COACH, 'coach'], [ADMIN, 'organization_admin'],
    ]);
    // A signer with no name to give reads as null, never as an invented name.
    expect((await fitFor(FITS))?.signoff?.signed_off_by_name).toBeNull();
  });

  test('the signer is named by the name the gym typed, and a deleted signer is not named', async () => {
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role) values ($1,$2,'coach')`,
      [OTHER_COACH, ORG],
    );
    await client.query(
      `insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1,$2,'Typed Name')`,
      [ORG, OTHER_COACH],
    );
    try {
      await recordCohortSignoff(otherCoach, into(FITS));
      expect((await fitFor(FITS))?.signoff?.signed_off_by_name).toBe(staffDisplayNameFor('Typed Name', null));
      expect(staffDisplayNameFor('Typed Name', null)).toContain('Typed Name');

      await client.query(`update pilot.accounts set deleted_at = now() where account_id = $1`, [OTHER_COACH]);
      const fit = await fitFor(FITS);
      expect(fit?.signoff).not.toBeNull();
      expect(fit?.signoff?.signed_off_by_name).toBeNull();
    } finally {
      await client.query(`update pilot.accounts set deleted_at = null where account_id = $1`, [OTHER_COACH]);
      await client.query(`delete from pilot.account_profiles where account_id = $1`, [OTHER_COACH]);
      await client.query(`delete from pilot.organization_memberships where account_id = $1`, [OTHER_COACH]);
    }
  });

  test('signing off again while a sign-off stands writes nothing', async () => {
    const first = await recordCohortSignoff(coach, into(FITS));
    const again = await recordCohortSignoff(otherCoach, into(FITS));
    expect(again).toEqual({ changed: false, signoff_id: first.signoff_id, cohort_id: FITS });
    expect(await signoffRows()).toHaveLength(1);
    expect(await auditRows()).toHaveLength(1);
  });

  test('a room the athlete does not fit is refused, and nothing is written', async () => {
    const refusal = recordCohortSignoff(coach, into(TOO_HIGH));
    await expect(refusal).rejects.toBeInstanceOf(ConflictError);
    await expect(recordCohortSignoff(coach, into(TOO_HIGH))).rejects.toMatchObject({ code: 'COHORT_NOT_FIT' });
    await expectNothingWritten();
  });

  test('the fit re-check applies the regulatory age bound on the gym day, and the tenure band', async () => {
    // Born 2012-06-15. A room from 15 years old, by a cited rule, and a room
    // that takes only established athletes (this athlete has logged nothing).
    await client.query(
      `insert into pilot.cohort_definitions
         (organization_id, cohort_id, cohort_name, min_level_ordinal, max_level_ordinal, min_age_regulatory,
          regulatory_basis, contact_permitted, requires_coach_approval)
       values ($1,'coh-cso-age','From 15',1,4,15,'Test rulebook s.1','none',true)`,
      [ORG],
    );
    await client.query(
      `insert into pilot.cohort_definitions
         (organization_id, cohort_id, cohort_name, min_level_ordinal, max_level_ordinal, tenure_bands,
          contact_permitted, requires_coach_approval)
       values ($1,'coh-cso-tenure','Established',1,4,'established','none',true)`,
      [ORG],
    );
    await expect(recordCohortSignoff(coach, into('coh-cso-tenure'))).rejects.toMatchObject({ code: 'COHORT_NOT_FIT' });

    // 03:00 UTC on the birthday is still the evening before at the gym: 14.
    const eveBefore = new Date('2027-06-15T03:00:00Z');
    await expect(recordCohortSignoff(coach, into('coh-cso-age'), { now: eveBefore })).rejects.toMatchObject({ code: 'COHORT_NOT_FIT' });
    await expectNothingWritten();

    // The birthday at the gym: 15, and the room fits.
    const birthday = new Date('2027-06-15T16:00:00Z');
    const result = await recordCohortSignoff(coach, into('coh-cso-age'), { now: birthday });
    expect(result.changed).toBe(true);
    expect((await signoffRows()).map((r) => r.cohort_id)).toEqual(['coh-cso-age']);
  });

  test('a delete that lands after the athlete guard is seen under the lock, and nothing is written', async () => {
    // The guard passes, then the athlete is deleted before the transaction
    // starts: only the re-check under the row lock can refuse it.
    const guard = jest.spyOn(access, 'assertActorCanAccessAthlete').mockImplementation(async () => {
      await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, ATH]);
    });
    try {
      await expect(recordCohortSignoff(coach, into(FITS))).rejects.toThrow(/Forbidden/);
      await expect(withdrawCohortSignoff(coach, into(FITS))).rejects.toThrow(/Forbidden/);
      expect(guard).toHaveBeenCalledTimes(2);
    } finally {
      guard.mockRestore();
    }
    await expectNothingWritten();
  });

  test('a room that needs no sign-off is refused, and nothing is written', async () => {
    await expect(recordCohortSignoff(coach, into(NO_APPROVAL))).rejects.toBeInstanceOf(ValidationError);
    await expectNothingWritten();
  });

  test('a retired room, an unknown room and another gym\'s room are refused alike, and nothing is written', async () => {
    await client.query(
      `insert into pilot.cohort_definitions (organization_id, cohort_id, cohort_name, requires_coach_approval)
       values ($1,'coh-cso-other-gym','Other gym',true)`,
      [OTHER_ORG],
    );
    for (const cohortId of [RETIRED, 'coh-cso-nope', 'coh-cso-other-gym']) {
      await expect(recordCohortSignoff(coach, into(cohortId))).rejects.toBeInstanceOf(NotFoundError);
    }
    await expectNothingWritten();
  });

  test('another gym\'s coach and admin are refused, and nothing is written', async () => {
    await expect(recordCohortSignoff(otherGymCoach, into(FITS))).rejects.toThrow(/Forbidden/);
    await expect(recordCohortSignoff(otherGymAdmin, into(FITS))).rejects.toThrow(/Forbidden/);
    await expectNothingWritten();
  });

  test('a parent and the athlete themselves are refused before the athlete guard, and nothing is written', async () => {
    await expect(recordCohortSignoff(parent, into(FITS))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(recordCohortSignoff(athleteSelf, into(FITS))).rejects.toBeInstanceOf(ForbiddenError);
    await expectNothingWritten();
  });

  test('a deleted athlete is refused, and nothing is written', async () => {
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, ATH]);
    await expect(recordCohortSignoff(coach, into(FITS))).rejects.toThrow(/Forbidden/);
    await expectNothingWritten();
  });

  test('a failed audit write rolls the sign-off back with it', async () => {
    await client.query(`create or replace function pg_temp_fail_audit() returns trigger language plpgsql as
      $$ begin raise exception 'audit refused'; end $$`);
    await client.query(`create trigger fail_signoff_audit before insert on pilot.audit_events
      for each row execute function pg_temp_fail_audit()`);
    await expect(recordCohortSignoff(coach, into(FITS))).rejects.toThrow('audit refused');
    expect(await signoffRows()).toEqual([]);
  });

  test('two sign-offs at once leave one standing row and one audit row', async () => {
    const results = await Promise.all([
      recordCohortSignoff(coach, into(FITS)),
      recordCohortSignoff(otherCoach, into(FITS)),
    ]);
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.signoff_id)).size).toBe(1);
    expect(await signoffRows()).toHaveLength(1);
    expect(await auditRows()).toHaveLength(1);
  });

  test('a sign-off never makes a room fit: when the rules move, the room reads Not yet and the sign-off stays on record', async () => {
    const { signoff_id } = await recordCohortSignoff(coach, into(FITS));
    await client.query(
      `update pilot.cohort_definitions set min_level_ordinal = 4 where organization_id = $1 and cohort_id = $2`,
      [ORG, FITS],
    );
    const fit = await fitFor(FITS);
    expect(fit?.eligible).toBe(false);
    expect(fit?.unmet.length).toBeGreaterThan(0);
    expect(fit?.signoff?.signoff_id).toBe(signoff_id);
  });

  test('deleting the athlete removes their sign-offs', async () => {
    await recordCohortSignoff(coach, into(FITS));
    await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [ORG, ATH]);
    const left = await client.query(`select count(*)::int as n from pilot.cohort_signoffs where athlete_id = $1`, [ATH]);
    expect(left.rows[0].n).toBe(0);
  });
});

describe('withdrawCohortSignoff', () => {
  test('any coach of the gym withdraws: the row is kept with who and when, one audit row, and the report clears', async () => {
    const recorded = await recordCohortSignoff(coach, into(FITS));
    const withdrawn = await withdrawCohortSignoff(otherCoach, into(FITS));

    expect(withdrawn).toEqual({ changed: true, signoff_id: recorded.signoff_id, cohort_id: FITS });
    const rows = await signoffRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      signoff_id: recorded.signoff_id, signed_off_by_account_id: COACH,
      withdrawn_by_account_id: OTHER_COACH, withdrawn_by_role: 'coach',
    });
    expect(rows[0].withdrawn_at).toBeInstanceOf(Date);

    const audit = await auditRows();
    expect(audit.map((a) => a.event_type)).toEqual(['create', 'update']);
    expect(audit[1]).toEqual({
      event_type: 'update', actor_account_id: OTHER_COACH, actor_role: 'coach', entity_id: recorded.signoff_id,
      details: { athlete_id: ATH, cohort_id: FITS, action: 'withdrawn' },
    });

    expect((await fitFor(FITS))?.signoff).toBeNull();
  });

  test('withdrawing when nothing stands writes nothing', async () => {
    expect(await withdrawCohortSignoff(coach, into(FITS))).toEqual({ changed: false, signoff_id: null, cohort_id: FITS });
    await expectNothingWritten();
  });

  test('signing off again after a withdraw adds a row: both stay readable', async () => {
    const first = await recordCohortSignoff(coach, into(FITS));
    await withdrawCohortSignoff(orgAdmin, into(FITS));
    const second = await recordCohortSignoff(coach, into(FITS));

    expect(second.changed).toBe(true);
    expect(second.signoff_id).not.toBe(first.signoff_id);
    const rows = await signoffRows();
    expect(rows.map((r) => [r.signoff_id, r.withdrawn_by_role])).toEqual([
      [first.signoff_id, 'organization_admin'], [second.signoff_id, null],
    ]);
    expect((await fitFor(FITS))?.signoff?.signoff_id).toBe(second.signoff_id);
    expect((await auditRows()).map((a) => a.event_type)).toEqual(['create', 'update', 'create']);
  });

  test('another gym, a parent and the athlete cannot withdraw, and the sign-off stands', async () => {
    const { signoff_id } = await recordCohortSignoff(coach, into(FITS));
    await expect(withdrawCohortSignoff(otherGymCoach, into(FITS))).rejects.toThrow(/Forbidden/);
    await expect(withdrawCohortSignoff(otherGymAdmin, into(FITS))).rejects.toThrow(/Forbidden/);
    await expect(withdrawCohortSignoff(parent, into(FITS))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(withdrawCohortSignoff(athleteSelf, into(FITS))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await signoffRows()).map((r) => [r.signoff_id, r.withdrawn_at])).toEqual([[signoff_id, null]]);
    expect(await auditRows()).toHaveLength(1);
  });
});

describe('parseCohortSignoffBody', () => {
  test('reads athlete_id and cohort_id, trimmed, and nothing else', () => {
    expect(parseCohortSignoffBody({ athlete_id: ' a1 ', cohort_id: 'c1', organization_id: 'other' }))
      .toEqual({ athleteId: 'a1', cohortId: 'c1' });
  });

  test('refuses a body that is not an object or lacks either id', () => {
    for (const body of [null, [], 'x', {}, { athlete_id: 'a1' }, { cohort_id: 'c1' }, { athlete_id: ' ', cohort_id: 'c1' }, { athlete_id: 1, cohort_id: 'c1' }]) {
      expect(() => parseCohortSignoffBody(body)).toThrow(ValidationError);
    }
  });
});
