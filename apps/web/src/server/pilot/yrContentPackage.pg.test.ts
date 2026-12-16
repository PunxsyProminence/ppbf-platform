// Lane YR (YR-b): the youth and recreational stage content added to a gym that
// already holds everything before it -- as staging and production do: the
// registries, the whole drill library, the FT1 track and its templates, and the
// Week 2 Monday script committed with no blocks.
//
// What this pins, each a way adding the 27 templates, the 53 tracks and the
// script's 13 blocks could have gone wrong:
//   - the new details column on the template files makes an EXISTING template
//     read as changed: every template and track from before stays unchanged;
//   - lane YR's rows are the only new ones (counted from the files), and the
//     Week 2 Monday script becomes version 2 with its blocks, version 1 kept;
//   - a Backbone JSON cell is stored as written;
//   - the USA Boxing line sits beside both frozen Thursday lines of DOC-154
//     (OD-2026-11-16-004 ruling 1), the sheet unchanged;
//   - a second plan over the loaded state finds nothing to do;
//   - lane PL2 (OD-2026-11-29-002 O1 A): on a gym that holds lane YR's DOC-154 row, DOC-154
//     sheets 3 and 4 plan as the track's next version and nothing else; version 2 is the one
//     current DOC-154 track the Library reads, and version 1 is kept with its two sheets.
//
// Spins up the same disposable, local-only embedded Postgres the other pg
// suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { applyImport } from './contentImport/apply';
import { readDatasetFiles } from './contentImport/cli';
import { readCsv, writeCsv } from './contentImport/csv';
import { type ImportPlan, planImport } from './contentImport/plan';
import { claimIdsFromChunksCsv, LOADED_RESEARCH_CHUNKS } from './contentImport/referenceSets';
import type { DatasetName } from './contentImport/types';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATABASE = 'content_yr';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-content-yr-pg-test-${Date.now()}`);
const WEB_DIR = path.resolve(__dirname, '../../..');
const SERVER_SCRIPT_PATH = path.join(WEB_DIR, 'scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(WEB_DIR, '../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.join(WEB_DIR, 'scripts/lib/full-schema.mjs');
const SEED_DATA_DIR = path.join(WEB_DIR, 'seed-data');


const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
/** A second connection: sees only what is COMMITTED. */
let observer: Client;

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

/**
 * Every claim id of the LOADED research package, as chunks of the shared
 * __platform__ library -- what referenceSetsDb.ts reads for every gym. The
 * drills cite 115 of them; without them each citation is an orphan.
 */
async function loadPlatformClaims(): Promise<void> {
  const ids = [...claimIdsFromChunksCsv(await fs.readFile(path.join(SEED_DATA_DIR, LOADED_RESEARCH_CHUNKS), 'utf8'))];
  await client.query(
    // ppbf_owned: the claims it stands in for are the research program's own
    // synthesis, and full text loads only under such a source (source rights).
    `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, url, rights_status)
     values ('src_yr_test', '__platform__', 'Loaded research claims (test)', 'peer_reviewed', 1, 'https://example.org/yr-test', 'ppbf_owned')`,
  );
  await client.query(
    `insert into pilot.shadow_library_documents (document_id, source_id, organization_id, document_name, content_sha256)
     values ('doc_yr_test', 'src_yr_test', '__platform__', 'Loaded research claims (test)', 'yr-test')`,
  );
  await client.query(
    `insert into pilot.shadow_library_chunks (chunk_id, document_id, source_id, organization_id, ordinal, text_content, metadata)
     select 'chunk_' || claim_id, 'doc_yr_test', 'src_yr_test', '__platform__', ordinal::int, 'Claim ' || claim_id,
            jsonb_build_object('claim_id', claim_id)
       from unnest($1::text[]) with ordinality as claim(claim_id, ordinal)`,
    [ids],
  );
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });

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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });
  // Keep draining the server's output: a full pipe would stall it.
  serverProcess.stdout.resume();

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = fullSchema.applyFullSchema as (c: Client, opts?: { infraDir?: string }) => Promise<unknown>;

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE}`);
  await admin.query(`create database ${DATABASE}`);
  await admin.end();

  client = new Client({ connectionString: connectionStringFor(DATABASE) });
  await client.connect();
  // Every migration in apply-migrations.yml's `all` order (scripts/lib/full-schema.mjs),
  // pilot_slice_postgres_drill_vocabulary_widening_migration.sql among them:
  // the committed CSVs carry literature_grounded_draft and warmup_decay, which
  // drill_library_v3's CHECK constraints refuse without it, whichever loader
  // writes them (drillSeedPrerequisite.test.ts).
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  observer = new Client({ connectionString: connectionStringFor(DATABASE) });
  await observer.connect();

  await loadPlatformClaims();
});

afterAll(async () => {
  await observer?.end().catch(() => {});
  await client?.end().catch(() => {});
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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

// ---------------------------------------------------------------------------
// Fixtures

type Row = Record<string, string>;
const TEMPLATES_CSV = 'workout-templates/seed_workout_templates.csv';
const ITEMS_CSV = 'workout-templates/seed_workout_template_items.csv';
const TRACKS_CSV = 'training-tracks/seed_training_tracks.csv';
const BLOCKS_CSV = 'training-tracks/seed_track_blocks.csv';
const SESSIONS_CSV = 'training-tracks/seed_track_block_sessions.csv';
const SCRIPTS_CSV = 'session-scripts/seed_session_scripts.csv';
const SCRIPT_BLOCKS_CSV = 'session-scripts/seed_session_script_blocks.csv';
const LABEL_COLUMNS = ['field_labels', 'evidence', 'stage_keys'];
const SCRIPT = 'scr_e2ed38b1a19670';
const DOC154 = 'trk_98f1b755dce913';
const YR_STAGES = ['Y1', 'Y2', 'Y3', 'Y4', 'Y5', 'RC1'];

async function createGym(organizationId: string): Promise<string> {
  const accountId = `admin@${organizationId}`;
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [organizationId]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, is_platform_owner, active_flag) values ($1, 'organization_admin', $2, false, true)`,
    [accountId, organizationId],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'organization_admin', true)`,
    [accountId, organizationId],
  );
  return accountId;
}

function rowsOf(text: string): Row[] {
  const table = readCsv(text);
  return table.records.map((record) => Object.fromEntries(table.header.map((name, index) => [name, record.cells[index] ?? ''])));
}

/** A CSV text with `keep` rows only and `drop` columns removed, through the real reader and writer. */
function reshape(text: string, keep: (row: Row) => boolean, drop: string[] = []): string {
  const table = readCsv(text);
  const header = table.header.filter((name) => !drop.includes(name));
  return writeCsv(header, rowsOf(text).filter(keep).map((row) => header.map((name) => row[name] ?? '')));
}

const PACKAGES: readonly DatasetName[] = ['drill-library', 'workout-templates', 'session-scripts', 'training-tracks'];
const REGISTRIES: readonly DatasetName[] = ['disciplines', 'competence-levels', 'cohort-definitions', 'pathway-catalog'];
// The committed files as this lane left them: a later stage lane's rows (lane AP, amateur + pro: an
// amateur or pro stage, no youth or RC1 stage, not FT1 only) are left out here; lane AP's own suite
// (apContentPackage.pg.test.ts) adds them on top of these.
const LATER_STAGES = ['T1', 'T2', 'AM1', 'AM2', 'AM3', 'PR1', 'PR2', 'PR3', 'PR4', 'PR5'];
const allCommitted = readDatasetFiles(SEED_DATA_DIR, PACKAGES);
const ofLaterLane = (row: Row) => row.stage_keys !== 'FT1' && !row.stage_keys.split('|').some((key) => YR_STAGES.includes(key))
  && row.stage_keys.split('|').some((key) => LATER_STAGES.includes(key));
const laterTemplateIds = new Set(rowsOf(allCommitted[TEMPLATES_CSV]).filter(ofLaterLane).map((row) => row.template_id));
const laterTrackIds = new Set(rowsOf(allCommitted[TRACKS_CSV]).filter(ofLaterLane).map((row) => row.track_id));
// Lane HW's six home templates (OD-2026-11-19-005; blank stage keys, AI-draft labels) came after this lane
// and are left out the same way; hwContentPackage.test.ts checks them. Its track edit stays: that track is
// this lane's, and names the templates only inside details.
for (const row of rowsOf(allCommitted[TEMPLATES_CSV])) {
  if (row.field_labels.includes('"draft":"AI draft, lane HW, 2026-11-19')) laterTemplateIds.add(row.template_id);
}
const committed: Record<string, string> = {
  ...allCommitted,
  [TEMPLATES_CSV]: reshape(allCommitted[TEMPLATES_CSV], (row) => !laterTemplateIds.has(row.template_id)),
  [ITEMS_CSV]: reshape(allCommitted[ITEMS_CSV], (row) => !laterTemplateIds.has(row.template_id)),
  [TRACKS_CSV]: reshape(allCommitted[TRACKS_CSV], (row) => !laterTrackIds.has(row.track_id)),
  [BLOCKS_CSV]: reshape(allCommitted[BLOCKS_CSV], (row) => !laterTrackIds.has(row.track_id)),
  [SESSIONS_CSV]: reshape(allCommitted[SESSIONS_CSV], (row) => !laterTrackIds.has(row.track_id)),
};
const inLane = (row: Row) => row.stage_keys !== 'FT1' && row.stage_keys.split('|').some((key) => YR_STAGES.includes(key));
const yrTemplateIds = new Set(rowsOf(committed[TEMPLATES_CSV]).filter(inLane).map((row) => row.template_id));
const yrTrackIds = new Set(rowsOf(committed[TRACKS_CSV]).filter(inLane).map((row) => row.track_id));
const otherTemplates = rowsOf(committed[TEMPLATES_CSV]).filter((row) => !yrTemplateIds.has(row.template_id));
const otherTracks = rowsOf(committed[TRACKS_CSV]).filter((row) => !yrTrackIds.has(row.track_id));
const otherScripts = rowsOf(committed[SCRIPTS_CSV]).filter((row) => row.script_id !== SCRIPT);
const ofYrTemplate = (row: Row) => yrTemplateIds.has(row.template_id);
const ofYrTrack = (row: Row) => yrTrackIds.has(row.track_id);

/**
 * Production and staging before this lane: every committed row but lane YR's, the template files
 * without their details column, the script files without their label columns and without the
 * 13 blocks of the Week 2 Monday script (committed with none until now).
 */
function beforeFiles(): Record<string, string> {
  return {
    ...committed,
    [TEMPLATES_CSV]: reshape(committed[TEMPLATES_CSV], (row) => !ofYrTemplate(row), ['details']),
    [ITEMS_CSV]: reshape(committed[ITEMS_CSV], (row) => !ofYrTemplate(row), ['details']),
    [TRACKS_CSV]: reshape(committed[TRACKS_CSV], (row) => !ofYrTrack(row)),
    [BLOCKS_CSV]: reshape(committed[BLOCKS_CSV], (row) => !ofYrTrack(row)),
    [SESSIONS_CSV]: reshape(committed[SESSIONS_CSV], (row) => !ofYrTrack(row)),
    [SCRIPTS_CSV]: reshape(committed[SCRIPTS_CSV], () => true, LABEL_COLUMNS),
    [SCRIPT_BLOCKS_CSV]: reshape(committed[SCRIPT_BLOCKS_CSV], (row) => row.script_id !== SCRIPT),
  };
}

async function plan(organizationId: string, actorAccountId: string, files: Record<string, string>): Promise<ImportPlan> {
  return planImport({ client, organizationId, actorAccountId, files });
}

async function applyCommitted(organizationId: string, actorAccountId: string, files: Record<string, string>) {
  const shown = await plan(organizationId, actorAccountId, files);
  expect(shown.blocking).toEqual([]);
  await client.query('BEGIN');
  try {
    const result = await applyImport({ client, organizationId, actorAccountId, files, expectedPlanHash: shown.planHash });
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

describe('the youth and recreational content added to a gym that has everything before it', () => {
  const ORG = 'yr_gym';
  let admin: string;

  beforeAll(async () => {
    admin = await createGym(ORG);
    await applyCommitted(ORG, admin, readDatasetFiles(SEED_DATA_DIR, REGISTRIES));
    await applyCommitted(ORG, admin, beforeFiles());
  });

  it('plans only lane YR as new, the Week 2 Monday script as its next version, and everything else unchanged', async () => {
    // 27: the 6 DOC-136 templates are held out (OD-2026-10-02-013 2A; Overwatch, option B). 36 since lane Y48-1 added
    // nine Y1|Y2 weekly pages of the 48-session youth manual (backbone-export-youth-recreational.test.ts).
    expect([yrTemplateIds.size, yrTrackIds.size]).toEqual([36, 53]);
    const result = await plan(ORG, admin, committed);
    expect(result.blocking).toEqual([]);
    expect(result.counts['workout-templates']).toEqual({ new: 36, new_version: 0, unchanged: otherTemplates.length, absent: 0, reject: 0 });
    expect(result.counts['training-tracks']).toEqual({ new: 53, new_version: 0, unchanged: otherTracks.length, absent: 0, reject: 0 });
    expect(result.counts['session-scripts']).toEqual({ new: 0, new_version: 1, unchanged: otherScripts.length, absent: 0, reject: 0 });
    expect(result.counts['drill-library']).toEqual(expect.objectContaining({ new: 0, new_version: 0, reject: 0 }));
  });

  it('loads it: the 53 tracks with their 3 blocks and 48 block sessions, every Backbone field kept, and plans nothing more', async () => {
    await applyCommitted(ORG, admin, committed);
    const counts = await observer.query<{ tracks: string; blocks: string; sessions: string; templates: string; items: string }>(
      `select (select count(*) from pilot.training_tracks where organization_id = $1 and track_id = any($2::text[])) as tracks,
              (select count(*) from pilot.track_blocks where organization_id = $1 and track_id = any($2::text[])) as blocks,
              (select count(*) from pilot.track_block_sessions where organization_id = $1 and track_id = any($2::text[])) as sessions,
              (select count(*) from pilot.workout_templates where organization_id = $1 and template_id = any($3::text[])) as templates,
              (select count(*) from pilot.workout_template_items where organization_id = $1 and template_id = any($3::text[])) as items`,
      [ORG, [...yrTrackIds], [...yrTemplateIds]],
    );
    // 250 items since P1CONTENT-1 PR a rewrote four of these templates step by step (backbone-export-youth-recreational.test.ts);
    // 36 templates and 374 items since lane Y48-1: weeks 1, 5 and 9 rewritten (42 steps -> 41) and nine new pages (125 steps).
    expect(counts.rows[0]).toEqual({ tracks: '53', blocks: '3', sessions: '48', templates: '36', items: '374' });

    // Every Backbone field: a JSON cell is stored as the file has it.
    const files = new Map(rowsOf(committed[TRACKS_CSV]).filter(ofYrTrack).map((row) => [row.track_id, JSON.parse(row.details || '{}')]));
    const stored = await observer.query<{ track_id: string; details: unknown }>(
      `select track_id, details from pilot.training_tracks where organization_id = $1 and track_id = any($2::text[])`,
      [ORG, [...yrTrackIds]],
    );
    for (const row of stored.rows) expect({ track: row.track_id, details: row.details }).toEqual({ track: row.track_id, details: files.get(row.track_id) });
    const itemDetails = await observer.query<{ n: string }>(
      `select count(*) as n from pilot.workout_template_items where organization_id = $1 and template_id = any($2::text[]) and details <> '{}'::jsonb`,
      [ORG, [...yrTemplateIds]],
    );
    expect(Number(itemDetails.rows[0].n)).toBe(rowsOf(committed[ITEMS_CSV]).filter((row) => ofYrTemplate(row) && row.details !== '').length);

    const again = await plan(ORG, admin, committed);
    expect(again.blocking).toEqual([]);
    expect(again.changes).toBe(0);
  });

  it('shows the USA Boxing line beside both DOC-154 Thursday lines, the sheet as frozen, and links the track to Y2-Y5', async () => {
    const { rows } = await observer.query<{ details: { groups: { blocks: { text: string }[] }[]; beside_lines: { block_index: number; sheet_text: string; line_key: string }[] } }>(
      `select details from pilot.training_tracks where organization_id = $1 and track_id = $2`,
      [ORG, DOC154],
    );
    const { groups } = rows[0].details;
    // Lane YR's two; lane PL2's notes on sheets 3-4 (OD-2026-11-16-004 ruling 2) follow them.
    const beside = rows[0].details.beside_lines.slice(0, 2);
    expect(beside.map((line) => [line.block_index, line.line_key])).toEqual([[5, 'USAB-R11'], [10, 'USAB-R11']]);
    expect(groups[0].blocks[5].text).toBe(beside[0].sheet_text);
    expect(groups[1].blocks[10].text).toBe(beside[1].sheet_text);
    const links = await observer.query<{ stage_key: string }>(
      `select stage_key from pilot.content_stage_links
        where organization_id = $1 and target_kind = 'training_track' and target_lineage_id = $2 and superseded_at is null order by stage_key`,
      [ORG, DOC154],
    );
    expect(links.rows.map((row) => row.stage_key)).toEqual(['Y2', 'Y3', 'Y4', 'Y5']);
  });

  it('makes the Week 2 Monday script version 2 with its 13 blocks and its renderings, and keeps version 1 as it was', async () => {
    const { rows } = await observer.query<{ version: number; blocks: string; renderings: string }>(
      `select s.version,
              (select count(*) from pilot.session_script_blocks b where b.organization_id = s.organization_id and b.script_id = s.script_id) as blocks,
              (select count(*) from pilot.session_script_renderings r where r.organization_id = s.organization_id and r.script_id = s.script_id) as renderings
         from pilot.session_scripts s where s.organization_id = $1 and s.lineage_id = $2 order by s.version`,
      [ORG, SCRIPT],
    );
    expect(rows.map((row) => [row.version, row.blocks, row.renderings])).toEqual([[1, '0', '4'], [2, '13', '4']]);
  });
});

describe('lane PL2: DOC-154 sheets 3 and 4 on a gym that already holds lane YR (OD-2026-11-29-002 O1 A)', () => {
  const ORG = 'pl2_gym';
  let admin: string;
  /** The committed files with lane YR's DOC-154 row: the committed row without sheets 3-4 (the load pins it by hash). */
  let laneYrFiles: Record<string, string>;
  const committedDoc154 = rowsOf(committed[TRACKS_CSV]).find((row) => row.track_id === DOC154)!;
  const otherTrackCount = rowsOf(committed[TRACKS_CSV]).length - 1;

  beforeAll(async () => {
    const load = await nativeDynamicImport(pathToFileURL(path.join(WEB_DIR, 'scripts/doc154-weigh-in-sheets-load.mjs')).href);
    const withoutSheets = load.withoutSheets as (row: Row) => Row;
    const { header } = readCsv(committed[TRACKS_CSV]);
    laneYrFiles = {
      ...committed,
      [TRACKS_CSV]: writeCsv(header, rowsOf(committed[TRACKS_CSV]).map((row) => (row.track_id === DOC154 ? withoutSheets(row) : row)).map((row) => header.map((name) => row[name] ?? ''))),
    };
    admin = await createGym(ORG);
    await applyCommitted(ORG, admin, readDatasetFiles(SEED_DATA_DIR, REGISTRIES));
    await applyCommitted(ORG, admin, laneYrFiles);
  });

  it('plans the DOC-154 track as its next version and nothing else', async () => {
    const result = await plan(ORG, admin, committed);
    expect(result.blocking).toEqual([]);
    expect(result.counts['training-tracks']).toEqual({ new: 0, new_version: 1, unchanged: otherTrackCount, absent: 0, reject: 0 });
    expect(result.counts['workout-templates']).toEqual(expect.objectContaining({ new: 0, new_version: 0, reject: 0 }));
    expect(result.counts['session-scripts']).toEqual(expect.objectContaining({ new: 0, new_version: 0, reject: 0 }));
    expect(result.counts['drill-library']).toEqual(expect.objectContaining({ new: 0, new_version: 0, reject: 0 }));
    expect(result.changes).toBe(1);
  });

  it('loads it: version 2 with four sheets is the one current DOC-154 track, version 1 is kept with two, and nothing more is planned', async () => {
    await applyCommitted(ORG, admin, committed);
    const { rows } = await observer.query<{ version: number; current: boolean; active: boolean; sheets: number; details: unknown; supersedes: string | null; track_id: string }>(
      `select version, superseded_at is null as current, active, jsonb_array_length(details->'groups') as sheets, details,
              supersedes_track_id as supersedes, track_id
         from pilot.training_tracks where organization_id = $1 and lineage_id = $2 order by version`,
      [ORG, DOC154],
    );
    expect(rows.map((row) => [row.version, row.current, row.active, row.sheets])).toEqual([[1, false, false, 2], [2, true, true, 4]]);
    // Ruling 2's ten notes ride on version 2 only; version 1 keeps lane YR's two.
    const besideCount = (details: unknown) => (details as { beside_lines: unknown[] }).beside_lines.length;
    expect(rows.map((row) => besideCount(row.details))).toEqual([2, 12]);
    expect(rows[0].track_id).toBe(DOC154);
    expect(rows[1].supersedes).toBe(DOC154);
    expect(rows[1].details).toEqual(JSON.parse(committedDoc154.details));
    expect(rows[0].details).toEqual(JSON.parse(rowsOf(laneYrFiles[TRACKS_CSV]).find((row) => row.track_id === DOC154)!.details));

    // What the Library lists (classPlans.ts listLibraryTracks): current, active, no blocks. One DOC-154 track.
    const library = await observer.query<{ track_id: string; group_count: number }>(
      `select t.track_id, jsonb_array_length(t.details->'groups') as group_count from pilot.training_tracks t
        where t.organization_id = $1 and t.lineage_id = $2 and t.superseded_at is null and t.active
          and not exists (select 1 from pilot.track_blocks b where b.organization_id = t.organization_id and b.track_id = t.track_id)`,
      [ORG, DOC154],
    );
    expect(library.rows.map((row) => [row.track_id, row.group_count])).toEqual([[rows[1].track_id, 4]]);
    const links = await observer.query<{ stage_key: string }>(
      `select stage_key from pilot.content_stage_links
        where organization_id = $1 and target_kind = 'training_track' and target_lineage_id = $2 and superseded_at is null order by stage_key`,
      [ORG, DOC154],
    );
    expect(links.rows.map((row) => row.stage_key)).toEqual(['Y2', 'Y3', 'Y4', 'Y5']);

    const again = await plan(ORG, admin, committed);
    expect(again.blocking).toEqual([]);
    expect(again.changes).toBe(0);
  });
});
