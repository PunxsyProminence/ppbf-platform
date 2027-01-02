// The FT1 track content (lane FT1b) added to a database that already holds the
// committed library, against the full migrated schema.
//
// What this pins, each a way adding the 131 drills, 33 templates and the track
// could have gone wrong:
//   - the three label columns now on the drill and template files make an
//     EXISTING row read as changed (a blank label cell means "none", so a
//     database holding labels on existing items would show it; one that never
//     had them must not): every row that was loaded from the files WITHOUT
//     the columns stays unchanged;
//   - the Backbone rows are the only new ones: the FT1 set (131 drills, 33
//     templates, the track with its 8 blocks and 40 block sessions), lane 2's
//     drills and lane YR's templates, tracks, blocks and block sessions, every
//     count but FT1's read from the files;
//   - a drill the Backbone left without setup and steps loads as '' (the
//     columns are text not null), never as NULL;
//   - a second plan over the loaded state finds everything unchanged.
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
const DATABASE = 'content_ft1';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-content-ft1-pg-test-${Date.now()}`);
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
     values ('src_ft1_test', '__platform__', 'Loaded research claims (test)', 'peer_reviewed', 1, 'https://example.org/ft1-test', 'ppbf_owned')`,
  );
  await client.query(
    `insert into pilot.shadow_library_documents (document_id, source_id, organization_id, document_name, content_sha256)
     values ('doc_ft1_test', 'src_ft1_test', '__platform__', 'Loaded research claims (test)', 'ft1-test')`,
  );
  await client.query(
    `insert into pilot.shadow_library_chunks (chunk_id, document_id, source_id, organization_id, ordinal, text_content, metadata)
     select 'chunk_' || claim_id, 'doc_ft1_test', 'src_ft1_test', '__platform__', ordinal::int, 'Claim ' || claim_id,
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
const DRILLS_CSV = 'drill-library/seed_drill_library.csv';
const CUES_CSV = 'drill-library/seed_drill_cues.csv';
const STOPS_CSV = 'drill-library/seed_drill_stop_rules.csv';
const TEMPLATES_CSV = 'workout-templates/seed_workout_templates.csv';
const ITEMS_CSV = 'workout-templates/seed_workout_template_items.csv';
const TRACKS_CSV = 'training-tracks/seed_training_tracks.csv';
const BLOCKS_CSV = 'training-tracks/seed_track_blocks.csv';
const SESSIONS_CSV = 'training-tracks/seed_track_block_sessions.csv';
const LABEL_COLUMNS = ['field_labels', 'evidence', 'stage_keys'];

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

const FT1_PACKAGES: readonly DatasetName[] = ['drill-library', 'workout-templates', 'training-tracks'];
// The stages a stage_keys cell names must be loaded: the pathway catalog comes with the registries.
const REGISTRIES: readonly DatasetName[] = ['disciplines', 'competence-levels', 'cohort-definitions', 'pathway-catalog'];
/**
 * Lane HW (OD-2026-11-19-005) came after this lane, so its rows are left out here, as a later lane's are:
 * its six home templates and their items, the six drills it wrote with their child rows, and the cue (and
 * that cue's label) it added to one existing drill. Its own checks are hwContentPackage.test.ts.
 */
const HW_MARK = '"draft":"AI draft, lane HW, 2026-11-19';
const HW_SOURCE = 'research finding 2026-11-19-ppbf-home-week-six-sessions-draft.md';
function withoutLaneHw(files: Record<string, string>): Record<string, string> {
  const hwDrillIds = new Set(rowsOf(files[DRILLS_CSV]).filter((row) => row.content_class.startsWith('AI DRAFT - lane HW')).map((row) => row.drill_id));
  const hwTemplateIds = new Set(rowsOf(files[TEMPLATES_CSV]).filter((row) => row.field_labels.includes(HW_MARK)).map((row) => row.template_id));
  const rewrite = (text: string, keep: (row: Row) => boolean, edit: (row: Row) => Row = (row) => row) => {
    const header = readCsv(text).header;
    return writeCsv(header, rowsOf(text).filter(keep).map(edit).map((row) => header.map((name) => row[name] ?? '')));
  };
  const out = { ...files };
  // The one existing drill lane HW touched carries only lane HW's label; before lane HW it had none.
  out[DRILLS_CSV] = rewrite(files[DRILLS_CSV], (row) => !hwDrillIds.has(row.drill_id),
    (row) => (row.field_labels.includes(HW_MARK) ? { ...row, field_labels: '' } : row));
  for (const name of [CUES_CSV, STOPS_CSV, 'drill-library/seed_drill_scale_levels.csv']) {
    out[name] = rewrite(files[name], (row) => !hwDrillIds.has(row.drill_id) && !(row.source_ref ?? '').startsWith(HW_SOURCE));
  }
  out[TEMPLATES_CSV] = rewrite(files[TEMPLATES_CSV], (row) => !hwTemplateIds.has(row.template_id));
  // A P1CONTENT-1 page (2026-12-14, after lane HW) that links a lane HW drill does so by its own choice, labelled by
  // its items draft mark; the drill goes with lane HW, so that step goes too: the easy run page (wtp_3fddf4d7eaf797)
  // links the Wall calf raise as its step 3 (and PR a's Strength page the Glute bridge as its step 2). The First 90 Days
  // Friday page (lane WORKOUTS-1) links three lane HW drills the same way.
  out[ITEMS_CSV] = rewrite(files[ITEMS_CSV], (row) => !hwTemplateIds.has(row.template_id)
    && !((P1CONTENT_PAGES.includes(row.template_id) || WORKOUTS_PAGES.includes(row.template_id)) && hwDrillIds.has(row.drill_id)));
  return out;
}
/**
 * Lane RS (#2008) came after this lane too: one cue each, and that cue's label, on three existing drills
 * (OD-2026-11-15-011 ruling 3: a new version). Left out of this lane's set the same way; the first case below
 * plans them on top and finds exactly those three drills as new versions. committedTemplateIssueSweep.test.ts
 * checks what they change.
 */
const RS_MARK = '"draft":"AI selection, lane RS, 2026-11-20';
const RS_SOURCE = '(AI selection, lane RS)';
const LANE_RS_DRILLS = ['drl_146f4afdc88839', 'drl_39ed71de8c14cd', 'drl_af8541eacc70e5'];
function withoutLaneRs(files: Record<string, string>): Record<string, string> {
  const rewrite = (text: string, keep: (row: Row) => boolean, edit: (row: Row) => Row = (row) => row) => {
    const header = readCsv(text).header;
    return writeCsv(header, rowsOf(text).filter(keep).map(edit).map((row) => header.map((name) => row[name] ?? '')));
  };
  return {
    ...files,
    // Each of the three carries only lane RS's label; before lane RS it had none.
    [DRILLS_CSV]: rewrite(files[DRILLS_CSV], () => true, (row) => (row.field_labels.includes(RS_MARK) ? { ...row, field_labels: '' } : row)),
    [CUES_CSV]: rewrite(files[CUES_CSV], (row) => !(row.source_ref ?? '').endsWith(RS_SOURCE)),
  };
}
/**
 * Lane N72 (2026-12-17, the owner's "All 72" pages, batch 1) rewrote 12
 * existing class pages after this lane. The first four steps are N72's own
 * links to Backbone drills (a youth drill, a Long Road drill and two FT1
 * drills), which a library loaded before this lane did not hold, so the
 * stripped files drop them, as for CONTENT-1. The lane's PR carries its
 * own content proof.
 */
const LANE_N72_ITEMS: Record<string, string> = {
  wti_80871fcbdacf7a: 'wtp_b35f1273aa79bd', // step 7
  wti_fed770855af0c4: 'wtp_f35ff87b3529ab', // step 7
  wti_6045605db77dcb: 'wtp_46173e84b09d7c', // step 6
  wti_0f45d1e7ddb402: 'wtp_46173e84b09d7c', // step 8
  wti_8ae81213d2cec0: 'wtp_46173e84b09d7c', // step 5: Mirror Slip Drill in place of a parked drill (parkedDrills.ts, 2026-12-28)
};
// Lane N72 (2026-12-17, batch 1) rewrote exactly these twelve pre-Backbone pages.
const LANE_N72_PAGES = [
  'wtp_1123d6411a2e60',
  'wtp_216dfa4227233d',
  'wtp_46173e84b09d7c',
  'wtp_7d4394c5d4fe32',
  'wtp_98af8ee68020d0',
  'wtp_b35f1273aa79bd',
  'wtp_cfb86f25abfa16',
  'wtp_d15fb20ba517cf',
  'wtp_e3c1f50475379b',
  'wtp_f35ff87b3529ab',
  'wtp_f4f4d54c39a219',
  'wtp_ff74bd014f77b2',
];

function withoutLaneN72(files: Record<string, string>): Record<string, string> {
  const rewrite = (text: string, keep: (row: Row) => boolean, edit: (row: Row) => Row = (row) => row) => {
    const header = readCsv(text).header;
    return writeCsv(header, rowsOf(text).filter(keep).map(edit).map((row) => header.map((name) => row[name] ?? '')));
  };
  const items = rowsOf(files[ITEMS_CSV]);
  const drills = rowsOf(files[DRILLS_CSV]);

  for (const [itemId, templateId] of Object.entries(LANE_N72_ITEMS)) {
    const matches = items.filter((row) => row.item_id === itemId);
    const step = matches[0];
    if (matches.length !== 1 || !step || step.template_id !== templateId) {
      throw new Error(`Lane N72: expected exactly one item ${itemId} on template ${templateId}`);
    }
    const drillId = step.drill_id;
    if (!drillId?.trim() || !drills.some((row) => row.drill_id === drillId && (row.stage_keys ?? '').trim() !== '')) {
      throw new Error(`Lane N72: expected item ${itemId} on template ${templateId} to link an existing Backbone drill with non-blank stage_keys`);
    }
  }

  return {
    ...files,
    [ITEMS_CSV]: rewrite(files[ITEMS_CSV], (row) => !Object.prototype.hasOwnProperty.call(LANE_N72_ITEMS, row.item_id)),
  };
}
/**
 * Lane W4-8 (OD-2026-11-19-030; #2162) came after this lane too: AI-drafted library drills for the typed steps
 * of the mixed templates, with their child rows, and the steps it linked to them. Left out the same way: the drills
 * go, each linked step gets its typed line back (each drill quotes its line word for word in its source_ref; a
 * line a scripted step held only as its block title stays there), and its template's 'items' label loses the
 * lane's 'drill_id' part (only that part: a template can hold an owner's top-level 'items.drill_id', D-OQ99). A step
 * that took its own stated time as its duration (#2177; its block_time range, its title's minutes or its details.time, #2162) gets its blank duration back, and the template's 'items' label
 * loses the lane's 'duration_minutes' part; no assertion here depends on that part of the restore (those templates are
 * not in this package's plan), which keeps the stripped files equal to the pre-lane files. typedLinesContent.test.ts
 * checks the lane's rows, and reads block times the same way. A step whose contact level the lane changed by a ruling
 * (LANE_W48_CONTACT: Phase 1 step 1, light_technical as D-OQ94; App Overwatch on #2201) gets its pre-lane level back,
 * and its template's 'items' label loses the lane's 'contact_level' part; its 'contact_structure' label loses the
 * lane's note (a source starting 'lane W4-8').
 */
/**
 * The approved Weeks 1-8 pilot rewrite (lane CONTENT-1, 2026-12-11, PR 2651) came after lane W4-8 and reuses two of its
 * warm-up drills as step 1 of 12 Monday-Thursday workouts. Those links are the rewrite's own choice, not W4-8's, so
 * their template holds the rewrite's draft label on 'items' (not the lane's 'drill_id' part), and the check that an
 * AI-drafted link is labelled still stands for them: such a template must carry it or the load throws. The drills go
 * with the rest of lane W4-8, so the stripped files drop each such step (the pre-lane files had no such link).
 */
const CONTENT1_DRAFT = 'AI draft, lane CONTENT-1';
const P1CONTENT_DRAFT = 'AI draft, lane P1CONTENT-1';
/**
 * Lane BT-1 (2026-12-17; App Overwatch's answer A on BT-1) rewrote these 14 Block Templates pages in place.
 * Nine reuse lane W4-8 drills as the lane's own choice. Their items labels carry BT's mark and no drill_id label.
 * Strip them as for Y48-1, pinning the nine linked pages apart from the full set of rewritten pages.
 */
const BT_DRAFT = 'AI draft, lane BT';
const BT_PAGES = [
  'wtp_4d509fa48087ab', 'wtp_52f7e4342df818', 'wtp_53b2fb2632b55b', 'wtp_66e85b0fc287ea',
  'wtp_7db7ce1a5c11d8', 'wtp_9cd67911f6c526', 'wtp_a6af9b142437ca', 'wtp_a7b1f9ac59530e',
  'wtp_b368e0355b3bbb', 'wtp_bdb23cdf150b86', 'wtp_ca384cb3b5581a', 'wtp_d6eb362e8eca13',
  'wtp_f581f36db0076e', 'wtp_fe550473f8a412',
];
const BT_REUSE_PAGES = [
  'wtp_4d509fa48087ab', 'wtp_52f7e4342df818', 'wtp_53b2fb2632b55b', 'wtp_a6af9b142437ca',
  'wtp_b368e0355b3bbb', 'wtp_bdb23cdf150b86', 'wtp_d6eb362e8eca13', 'wtp_f581f36db0076e',
  'wtp_fe550473f8a412',
];
/**
 * Lane CAMP-1 (2026-12-17; App Overwatch's answer A on CAMP-1) added 18 eight-week camp pages and rewrote the camp's bout-day
 * page in place (docs/content-review/camp/CAMP1_IDS.md). Sixteen reuse lane W4-8 drills as the lane's own choice. Their items
 * labels carry the camp's mark and no drill_id label. Strip them as for BT-1, pinning the sixteen linked pages apart from all 19.
 */
const CAMP_DRAFT = 'AI draft, lane CAMP';
const CAMP_PAGES = [
  'wtp_00341d6779d8a3', 'wtp_04a930e185b4b4', 'wtp_138c9303388f12', 'wtp_139e12d5ddd3c4',
  'wtp_48cc724a1f156c', 'wtp_583ad018ccd5a5', 'wtp_6ac2062d547071', 'wtp_8ba57eef012922',
  'wtp_99da235b7b650d', 'wtp_a17754a392a3b2', 'wtp_aa7a1b3eb97990', 'wtp_b60f8ac7591265',
  'wtp_bc317f14c880d9', 'wtp_c0c9286e8bc870', 'wtp_cab1866257f7c6', 'wtp_d73185e2f7d8b8',
  'wtp_d965c3e8b300a5', 'wtp_e4f283a353a62f', 'wtp_f84dd525569400',
];
const CAMP_REUSE_PAGES = [
  'wtp_00341d6779d8a3', 'wtp_04a930e185b4b4', 'wtp_138c9303388f12', 'wtp_48cc724a1f156c',
  'wtp_583ad018ccd5a5', 'wtp_6ac2062d547071', 'wtp_8ba57eef012922', 'wtp_99da235b7b650d',
  'wtp_a17754a392a3b2', 'wtp_aa7a1b3eb97990', 'wtp_b60f8ac7591265', 'wtp_bc317f14c880d9',
  'wtp_cab1866257f7c6', 'wtp_d73185e2f7d8b8', 'wtp_d965c3e8b300a5', 'wtp_e4f283a353a62f',
];
/**
 * Lanes WORKOUTS-1 to -4 (2026-12-28 and 29) rewrote 28 of these pages in place: First 90 Days weeks 1 to 4, Phase 1
 * Scenario A, and the Phase 3 and Phase 4 weeks. WORKOUTS-5 added 14 new pages, First 90 Days weeks 5 to 12. The ones pinned second reuse lane W4-8 drills as those lanes' own choice.
 * Their items labels carry the lanes' mark and no drill_id label. Strip them as for BT-1.
 */
const WORKOUTS_DRAFT = 'AI draft, lane WORKOUTS';
const WORKOUTS_PAGES = [
  'wtp_010bb6fbf7c731', 'wtp_05c50a65c2eb91', 'wtp_060d401d23d474', 'wtp_06679961df65bb',
  'wtp_08589f20aec776', 'wtp_08e72f7394aefe', 'wtp_10c6082f9d5089', 'wtp_15fd46693aae7e',
  'wtp_1745f8a78ac098', 'wtp_1881d8b08576e5', 'wtp_1e77dabdfa54f8', 'wtp_23849b29f8592f',
  'wtp_266f4dd4cdb8fa', 'wtp_2759a2e4865091', 'wtp_305c9d8653ae3c', 'wtp_588adc80b308df',
  'wtp_58f38298573058', 'wtp_5df3589b9085d2', 'wtp_650f015252583e', 'wtp_66bc4949709320',
  'wtp_6bd117a9ae1263', 'wtp_7010aae52d458a', 'wtp_703311c81d5b11', 'wtp_70dc2415bd2c93',
  'wtp_74c5efd8087f6d', 'wtp_780bd8e26a8410', 'wtp_7a25b80deaf1ad', 'wtp_7b5ca4387d2337',
  'wtp_7e4b1fcacf2a9b', 'wtp_84cb2cf887a94a', 'wtp_8d73089cbffe40', 'wtp_aa6e79d35d0ec7',
  'wtp_b52e6a56afea4b', 'wtp_c90799996823b7', 'wtp_cfa42f86002f98', 'wtp_dc039c192304f8',
  'wtp_dc5dd23d5a0049', 'wtp_de140e471eb5a4', 'wtp_df6bc214c71bf4', 'wtp_e33a4f20bca215',
  'wtp_e87b916182739e', 'wtp_f448464103ec0a',
];
const WORKOUTS_REUSE_PAGES = [
  'wtp_010bb6fbf7c731', 'wtp_060d401d23d474', 'wtp_06679961df65bb', 'wtp_08589f20aec776',
  'wtp_10c6082f9d5089', 'wtp_15fd46693aae7e', 'wtp_266f4dd4cdb8fa', 'wtp_2759a2e4865091',
  'wtp_588adc80b308df', 'wtp_58f38298573058', 'wtp_650f015252583e', 'wtp_6bd117a9ae1263',
  'wtp_70dc2415bd2c93', 'wtp_74c5efd8087f6d', 'wtp_7e4b1fcacf2a9b', 'wtp_8d73089cbffe40',
  'wtp_b52e6a56afea4b', 'wtp_cfa42f86002f98', 'wtp_dc5dd23d5a0049', 'wtp_de140e471eb5a4',
  'wtp_e33a4f20bca215', 'wtp_e87b916182739e', 'wtp_f448464103ec0a',
];
/**
 * The P1CONTENT-1 pages whose lane W4-8 (and lane HW) links are the lane's own choice, new pages and rewrites alike:
 * exactly PR a's four rewrites (#2748) joined with the 24 of PR d and its part 2 (the new ones mapped in
 * docs/content-review/phase1/PHASE1_PAGES_D_IDS.md; NEW_PAGES and REWRITTEN in phase1PagesD.test.ts).
 * A new page did not exist before lane W4-8 at all: it has stage_keys, so beforeFiles() leaves it out and the first case
 * counts it among the new templates (backboneTemplateIds, read from the files); only its steps on lane W4-8 drills are
 * dropped here, so the rest of the page plans as written. A rewritten page is a T1 Backbone template, counted the same way.
 */
const P1CONTENT_PAGES = [
  'wtp_040289603033b6', 'wtp_363e43d4f3f870', 'wtp_6de6cb7607bb2b', 'wtp_f76a229c0ca26a', // PR a, rewritten
  'wtp_13859f719dd656', 'wtp_2a46bb0b7f2b98', 'wtp_42fb02a15e1899', 'wtp_5d852e1b01bd44', 'wtp_98ea97d14080c3', // new
  'wtp_df6a83de907263', 'wtp_f56ec03e8566f4', // new
  'wtp_43010f10a6b0b3', 'wtp_5303f3ce867b0c', 'wtp_6664906527b540', 'wtp_d359ba85193b3b', // rewritten
  'wtp_0ee1b32c5dfe03', 'wtp_2b55206c7f8e1d', 'wtp_3fddf4d7eaf797', 'wtp_4d757fca541c2b', 'wtp_9271c7076030f2', // part 2, new
  'wtp_b07ddcabcb0af1', 'wtp_c4ec35325a9042', 'wtp_ebc31b98ac5c5f', // part 2, new
  'wtp_000d2b85b29bbb', 'wtp_485b1e28f6cf9a', 'wtp_73621edf20014a', 'wtp_996aa8be552ed0', 'wtp_c4ce7036fc104d', // part 2, rewritten
].sort();
/**
 * The 48-session youth manual's 12 weekly pages (lane Y48-1; docs/content-review/y48/Y48_IDS.md): their lane W4-8 links
 * are that lane's own choice, as the P1CONTENT-1 pages' are. Weeks 1, 5 and 9 are the TL-1b templates rewritten in
 * place (they keep the lane's drill_id label, as provenance of version 1); the other nine are new. Stripped the same way.
 */
const Y48_DRAFT = 'AI draft, lane Y48-1';
const Y48_PAGES = [
  'wtp_43c793b8f90e77', 'wtp_ed57bea28de0f7', 'wtp_d861f584584788', // rewritten
  'wtp_81f0ab5581a3b3', 'wtp_2b7c8ac59ea433', 'wtp_8bfa845493a84f', 'wtp_f217d6d136229b', 'wtp_bc55dbbcbf167d', // new
  'wtp_b94816e33f8881', 'wtp_710a694c45709c', 'wtp_fa12736d4b250c', 'wtp_2c8a405f33ba20', // new
].sort();
const LANE_W48_CONTACT: Record<string, Record<number, string>> = { wtp_c2c4bec001a56b: { 1: 'none' } };
const LANE_W48_LINE = /typed line of (?:wtp_[0-9a-f]{14} step \d+)(?:, wtp_[0-9a-f]{14} step \d+)*: '([^]*)'$/;
function withoutLaneW48(files: Record<string, string>): Record<string, string> {
  const laneDrills = new Map(rowsOf(files[DRILLS_CSV]).filter((row) => row.content_class.startsWith('AI DRAFT - lane W4-8')).map((row) => [row.drill_id, row]));
  const rewrite = (text: string, keep: (row: Row) => boolean, edit: (row: Row) => Row = (row) => row) => {
    const header = readCsv(text).header;
    return writeCsv(header, rowsOf(text).filter(keep).map(edit).map((row) => header.map((name) => row[name] ?? '')));
  };
  const laneTimed = new Set(rowsOf(files[TEMPLATES_CSV])
    .filter((row) => String(JSON.parse(row.field_labels || '{}').items?.duration_minutes?.basis ?? '').startsWith('lane W4-8'))
    .map((row) => row.template_id));
  const blockMinutes = (blockTime: unknown): string => {
    const match = /^(\d{1,2}):(\d{2})\s*(?:–|-|to)\s*(\d{1,2}):(\d{2})$/.exec(typeof blockTime === 'string' ? blockTime : '');
    if (!match) return '';
    const [a, b, c, d] = match.slice(1).map(Number);
    const inBound = (minutes: number) => Number.isInteger(minutes) && minutes >= 1 && minutes <= 90;
    if (a <= 23 && c <= 23 && b < 60 && d < 60 && inBound(c * 60 + d - (a * 60 + b))) return String(c * 60 + d - (a * 60 + b));
    if (b < 60 && d < 60 && inBound((c * 60 + d - (a * 60 + b)) / 60)) return String((c * 60 + d - (a * 60 + b)) / 60);
    return '';
  };
  const typedAgain = (row: Row): Row => {
    const drill = laneDrills.get(row.drill_id);
    if (!drill) return row;
    const line = LANE_W48_LINE.exec(drill.source_ref)?.[1];
    if (line === undefined) throw new Error(`${drill.drill_id}: source_ref quotes no typed line`);
    const details = row.details !== '' ? JSON.parse(row.details) : {};
    const heldInTitle = details.block_title === line;
    const titleMinutes = [...String(details.block_title ?? '').matchAll(/\((\d{1,2}) MIN\)/g)].map((match) => match[1]);
    const timeMinutes = /^(\d{1,2}) min$/.exec(String(details.time ?? ''))?.[1];
    const stated = [blockMinutes(details.block_time), ...(titleMinutes.length === 1 ? titleMinutes : []), ...(timeMinutes ? [timeMinutes] : [])];
    const timed = laneTimed.has(row.template_id) && row.duration_minutes !== '' && stated.includes(row.duration_minutes);
    const contact = LANE_W48_CONTACT[row.template_id]?.[Number(row.ordinal)] ?? row.contact_level;
    return { ...row, drill_id: '', free_text_drill: heldInTitle ? '' : line, duration_minutes: timed ? '' : row.duration_minutes, contact_level: contact };
  };
  // The Phase 1 pages (lane P1CONTENT-1) whose lane W4-8 links that lane chose, not lane W4-8: they carry the lane's
  // items label and no lane drill_id label. A page that also keeps the lane's drill_id label (Boxing skill, once #2748
  // is in: its linked steps are still the ones the lane drills name) is stripped the lane's way, below.
  const isRewrite = (labels: { items?: { draft?: unknown; drill_id?: unknown } }) => {
    const draft = String(labels.items?.draft ?? '');
    return draft.startsWith(CONTENT1_DRAFT) || (draft.startsWith(P1CONTENT_DRAFT) && labels.items?.drill_id === undefined)
      || draft.startsWith(Y48_DRAFT) || draft.startsWith(BT_DRAFT) || draft.startsWith(CAMP_DRAFT)
      || draft.startsWith(WORKOUTS_DRAFT);
  };
  const content1Templates = new Set(rowsOf(files[TEMPLATES_CSV])
    .filter((row) => isRewrite(JSON.parse(row.field_labels || '{}')))
    .map((row) => row.template_id));
  const p1Matched = [...content1Templates].filter((id) => String(JSON.parse(rowsOf(files[TEMPLATES_CSV]).find((row) => row.template_id === id)!.field_labels).items?.draft ?? '').startsWith(P1CONTENT_DRAFT)).sort();
  if (JSON.stringify(p1Matched) !== JSON.stringify(P1CONTENT_PAGES)) {
    throw new Error(`P1CONTENT-1 pages stripped the lane's way: ${p1Matched.join(', ')}; expected ${P1CONTENT_PAGES.join(', ')}`);
  }
  const y48Matched = [...content1Templates].filter((id) => String(JSON.parse(rowsOf(files[TEMPLATES_CSV]).find((row) => row.template_id === id)!.field_labels).items?.draft ?? '').startsWith(Y48_DRAFT)).sort();
  if (JSON.stringify(y48Matched) !== JSON.stringify(Y48_PAGES)) {
    throw new Error(`Y48-1 pages stripped the lane's way: ${y48Matched.join(', ')}; expected ${Y48_PAGES.join(', ')}`);
  }
  const linkedTemplates = new Set(rowsOf(files[ITEMS_CSV]).filter((row) => laneDrills.has(row.drill_id)).map((row) => row.template_id));
  const btMarked = [...content1Templates].filter((id) => String(JSON.parse(rowsOf(files[TEMPLATES_CSV]).find((row) => row.template_id === id)!.field_labels).items?.draft ?? '').startsWith(BT_DRAFT)).sort();
  if (JSON.stringify(btMarked) !== JSON.stringify(BT_PAGES)) {
    throw new Error(`BT-1 marked pages: ${btMarked.join(', ')}; expected ${BT_PAGES.join(', ')}`);
  }
  // Five of the rewritten pages do not reuse the lane's drills; only the nine linked pages belong in this pin.
  const btMatched = btMarked.filter((id) => linkedTemplates.has(id));
  if (JSON.stringify(btMatched) !== JSON.stringify(BT_REUSE_PAGES)) {
    throw new Error(`BT-1 pages stripped the lane's way: ${btMatched.join(', ')}; expected ${BT_REUSE_PAGES.join(', ')}`);
  }
  const campMarked = [...content1Templates].filter((id) => String(JSON.parse(rowsOf(files[TEMPLATES_CSV]).find((row) => row.template_id === id)!.field_labels).items?.draft ?? '').startsWith(CAMP_DRAFT)).sort();
  if (JSON.stringify(campMarked) !== JSON.stringify(CAMP_PAGES)) {
    throw new Error(`CAMP-1 marked pages: ${campMarked.join(', ')}; expected ${CAMP_PAGES.join(', ')}`);
  }
  // Three of the camp's pages (the Day 7 page, the competition simulation page and the bout day) do not reuse the lane's drills.
  const campMatched = campMarked.filter((id) => linkedTemplates.has(id));
  if (JSON.stringify(campMatched) !== JSON.stringify(CAMP_REUSE_PAGES)) {
    throw new Error(`CAMP-1 pages stripped the lane's way: ${campMatched.join(', ')}; expected ${CAMP_REUSE_PAGES.join(', ')}`);
  }
  const workoutsMarked = [...content1Templates].filter((id) => String(JSON.parse(rowsOf(files[TEMPLATES_CSV]).find((row) => row.template_id === id)!.field_labels).items?.draft ?? '').startsWith(WORKOUTS_DRAFT)).sort();
  if (JSON.stringify(workoutsMarked) !== JSON.stringify(WORKOUTS_PAGES)) {
    throw new Error(`WORKOUTS marked pages: ${workoutsMarked.join(', ')}; expected ${WORKOUTS_PAGES.join(', ')}`);
  }
  const workoutsMatched = workoutsMarked.filter((id) => linkedTemplates.has(id));
  if (JSON.stringify(workoutsMatched) !== JSON.stringify(WORKOUTS_REUSE_PAGES)) {
    throw new Error(`WORKOUTS pages stripped the lane's way: ${workoutsMatched.join(', ')}; expected ${WORKOUTS_REUSE_PAGES.join(', ')}`);
  }
  const unlabelled = (row: Row): Row => {
    if (!linkedTemplates.has(row.template_id)) return row;
    const labels = JSON.parse(row.field_labels);
    if (content1Templates.has(row.template_id)) return row; // labelled by the rewrite (checked above); its links are dropped from the items
    if (!String(labels.items?.drill_id?.draft ?? '').startsWith('AI draft, lane W4-8')) {
      throw new Error(`${row.template_id}: links lane W4-8 drills but holds no lane label`);
    }
    delete labels.items.drill_id;
    if (String(labels.items.duration_minutes?.basis ?? '').startsWith('lane W4-8')) delete labels.items.duration_minutes;
    if (String(labels.items.contact_level?.basis ?? '').startsWith('lane W4-8')) delete labels.items.contact_level;
    const structure = labels.contact_structure?.sources;
    if (Array.isArray(structure)) labels.contact_structure.sources = structure.filter((source: unknown) => !String(source).startsWith('lane W4-8'));
    return { ...row, field_labels: JSON.stringify(labels) };
  };
  const out = { ...files };
  for (const name of [DRILLS_CSV, CUES_CSV, STOPS_CSV, 'drill-library/seed_drill_scale_levels.csv']) {
    out[name] = rewrite(files[name], (row) => !laneDrills.has(row.drill_id));
  }
  out[ITEMS_CSV] = rewrite(files[ITEMS_CSV], (row) => !(content1Templates.has(row.template_id) && laneDrills.has(row.drill_id)), typedAgain);
  out[TEMPLATES_CSV] = rewrite(files[TEMPLATES_CSV], () => true, unlabelled);
  return out;
}
const committedWithLaneRs = withoutLaneN72(withoutLaneHw(withoutLaneW48(readDatasetFiles(SEED_DATA_DIR, FT1_PACKAGES))));
const committed = withoutLaneRs(committedWithLaneRs);
const ft1DrillIds = new Set(rowsOf(committed[DRILLS_CSV]).filter((row) => row.stage_keys === 'FT1').map((row) => row.drill_id));
const ft1TemplateIds = new Set(rowsOf(committed[TEMPLATES_CSV]).filter((row) => row.stage_keys === 'FT1').map((row) => row.template_id));
// Every Backbone template (stage_keys not blank): FT1's 33 plus lane YR's youth and recreational ones.
const backboneTemplateIds = new Set(rowsOf(committed[TEMPLATES_CSV]).filter((row) => row.stage_keys !== '').map((row) => row.template_id));
// Every Backbone drill (stage_keys not blank): FT1's 131 plus lane L2b's 256, all new to a library loaded before them.
const backboneDrillIds = new Set(rowsOf(committed[DRILLS_CSV]).filter((row) => row.stage_keys !== '').map((row) => row.drill_id));
const existingDrills = rowsOf(committed[DRILLS_CSV]).filter((row) => !backboneDrillIds.has(row.drill_id));
const existingTemplates = rowsOf(committed[TEMPLATES_CSV]).filter((row) => !backboneTemplateIds.has(row.template_id));
/** The pre-Backbone drills lane R7 drafted (their labels carry its marker): the only existing drills that plan as new versions. */
const R7_EXISTING_DRILLS = existingDrills.filter((row) => row.field_labels.includes('AI draft, lane R7, 2026-11-30')).map((row) => row.drill_id).sort();
// Every committed track, block and block session: FT1's and lane YR's (counted from the files, never pinned).
const committedTracks = rowsOf(committed[TRACKS_CSV]);

/**
 * The state before this lane: the committed files with the FT1 rows taken out and the three
 * label columns removed from the two root files, as they were written before.
 */
function beforeFiles(): Record<string, string> {
  return {
    [DRILLS_CSV]: reshape(committed[DRILLS_CSV], (row) => !backboneDrillIds.has(row.drill_id), LABEL_COLUMNS),
    [CUES_CSV]: reshape(committed[CUES_CSV], (row) => !backboneDrillIds.has(row.drill_id)),
    [STOPS_CSV]: reshape(committed[STOPS_CSV], (row) => !backboneDrillIds.has(row.drill_id)),
    'drill-library/seed_drill_scale_levels.csv': reshape(committed['drill-library/seed_drill_scale_levels.csv'], (row) => !backboneDrillIds.has(row.drill_id)),
    'drill-library/seed_drill_secondary_skills.csv': committed['drill-library/seed_drill_secondary_skills.csv'],
    [TEMPLATES_CSV]: reshape(committed[TEMPLATES_CSV], (row) => !backboneTemplateIds.has(row.template_id), [...LABEL_COLUMNS, 'details']),
    [ITEMS_CSV]: reshape(committed[ITEMS_CSV], (row) => !backboneTemplateIds.has(row.template_id), ['details']),
  };
}

async function plan(organizationId: string, actorAccountId: string, files: Record<string, string>): Promise<ImportPlan> {
  return planImport({ client, organizationId, actorAccountId, files });
}

async function applyCommitted(organizationId: string, actorAccountId: string, files: Record<string, string>) {
  const hash = (await plan(organizationId, actorAccountId, files)).planHash;
  await client.query('BEGIN');
  try {
    const result = await applyImport({ client, organizationId, actorAccountId, files, expectedPlanHash: hash });
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

describe('FT1 content added to a loaded library', () => {
  const ORG = 'ft1_gym';
  let admin: string;

  beforeAll(async () => {
    admin = await createGym(ORG);
    await applyCommitted(ORG, admin, readDatasetFiles(SEED_DATA_DIR, REGISTRIES));
    // The library and templates as they were loaded before this lane: no label columns, no FT1 rows.
    await applyCommitted(ORG, admin, beforeFiles());
  });

  it('plans the whole committed set with every existing drill and template unchanged and only the FT1 rows new', async () => {
    const result = await plan(ORG, admin, committed);
    // Lane R7 (OD-2026-11-29-002) drafts exit_condition and correction_path on pre-Backbone drills too; each such drill carries the R7 marker
    // in its labels, which the "before" files leave out, so it plans as a new version (App Overwatch's answer A on #2295). Counted from the CSV.
    // + 68: lane N72 batch 3's drills (2026-12-17), new library rows with stage keys.
    // + 77: lane N72 batch 2's drills (2026-12-17), new library rows with stage keys.
    // + 12: lane BT-1's drills (2026-12-17; App Overwatch's answer A on BT-1), new library rows with stage keys.
    // + 28: lane CAMP-1's drills (2026-12-17; App Overwatch's answer A on CAMP-1), new library rows with stage keys.
    expect(result.counts['drill-library']).toEqual({ new: 387 + 68 + 77 + 12 + 28, new_version: R7_EXISTING_DRILLS.length, unchanged: 119 - R7_EXISTING_DRILLS.length, absent: 0, reject: 0 });
    expect(result.units.filter((unit) => unit.dataset === 'drill-library' && unit.outcome === 'new_version').map((unit) => unit.key).sort()).toEqual(R7_EXISTING_DRILLS);
    expect(backboneDrillIds.size).toBe(387 + 68 + 77 + 12 + 28);
    expect(existingDrills).toHaveLength(119);
    // Lane N72 (2026-12-17, batch 1) rewrote twelve pre-Backbone pages, each carrying N72's mark in its labels.
    // The "before" files leave those labels out, so these pages plan as new versions, as for lane R7's drills.
    expect(result.counts['workout-templates']).toEqual({ new: backboneTemplateIds.size, new_version: LANE_N72_PAGES.length, unchanged: existingTemplates.length - LANE_N72_PAGES.length, absent: 0, reject: 0 });
    expect(result.units.filter((unit) => unit.dataset === 'workout-templates' && unit.outcome === 'new_version').map((unit) => unit.key).sort()).toEqual(LANE_N72_PAGES);
    expect(LANE_N72_PAGES.every((id) => existingTemplates.some((row) => row.template_id === id))).toBe(true);
    expect(result.counts['training-tracks']).toEqual({ new: committedTracks.length, new_version: 0, unchanged: 0, absent: 0, reject: 0 });
    expect(committedTracks.filter((row) => row.stage_keys === 'FT1')).toHaveLength(1);
    expect(ft1DrillIds.size).toBe(131);
    expect(ft1TemplateIds.size).toBe(33);
    expect(result.blocking).toEqual([]);
    // With lane RS's rows on top, its three drills, and only they, plan as new versions of drills already loaded.
    const withLaneRs = await plan(ORG, admin, committedWithLaneRs);
    const withRsExpected = [...new Set([...LANE_RS_DRILLS, ...R7_EXISTING_DRILLS])].sort();
    expect(withLaneRs.counts['drill-library']).toEqual({ new: 387 + 68 + 77 + 12 + 28, new_version: withRsExpected.length, unchanged: 119 - withRsExpected.length, absent: 0, reject: 0 });
    expect(withLaneRs.units.filter((unit) => unit.dataset === 'drill-library' && unit.outcome === 'new_version').map((unit) => unit.key).sort())
      .toEqual(withRsExpected);
    expect(withLaneRs.blocking).toEqual([]);
  });

  it('loads it, stores a blank setup as an empty string, and finds the next plan unchanged', async () => {
    await applyCommitted(ORG, admin, committed);
    const { rows } = await observer.query<{ nulls: string; blanks: string; total: string }>(
      `select count(*) filter (where standard_setup is null or execution is null) as nulls,
              count(*) filter (where standard_setup = '' or execution = '') as blanks,
              count(*) as total
         from pilot.drill_library where organization_id = $1 and drill_id = any($2::text[])`,
      [ORG, [...ft1DrillIds]],
    );
    expect(Number(rows[0].total)).toBe(131);
    expect(Number(rows[0].nulls)).toBe(0);
    // No FT1 drill loads with a blank setup or steps: the drafts Jason approved fill them (OD-2026-11-12-005 ruling 3).
    expect(Number(rows[0].blanks)).toBe(0);
    const again = await plan(ORG, admin, committed);
    expect(again.blocking).toEqual([]);
    expect(again.changes).toBe(0);
  });

  it('keeps every committed track, block and block session, with the 8 blocks and 40 sessions of the FT1 track among them', async () => {
    const { rows } = await observer.query<{ blocks: string; sessions: string; ft1_blocks: string; ft1_sessions: string }>(
      `select (select count(*) from pilot.track_blocks where organization_id = $1) as blocks,
              (select count(*) from pilot.track_block_sessions where organization_id = $1) as sessions,
              (select count(*) from pilot.track_blocks where organization_id = $1 and track_id = 'trk_d104860a7eccef') as ft1_blocks,
              (select count(*) from pilot.track_block_sessions where organization_id = $1 and track_id = 'trk_d104860a7eccef') as ft1_sessions`,
      [ORG],
    );
    expect(rows[0]).toEqual({
      blocks: String(rowsOf(committed[BLOCKS_CSV]).length),
      sessions: String(rowsOf(committed[SESSIONS_CSV]).length),
      ft1_blocks: '8',
      ft1_sessions: '40',
    });
  });
});
