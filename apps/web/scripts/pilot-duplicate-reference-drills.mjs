#!/usr/bin/env node

/**
 * The 119 reference drills held twice in production (OD-2026-10-03-002 section 8,
 * Jason: "Confirm witch one is in use delete the other"; ACTIVE_WORK row "The 119
 * reference drills held twice in production"). Two modes, as
 * pilot-cleanup-audit-test-records.mjs:
 *
 * REPORT (default, read-only). For each drill id held by both organizations, what
 * reads each copy: rows in every table with a foreign key to pilot.drill_library
 * (adopted drills = pilot.drills.reference_drill_id, template steps, script
 * blocks, transfer claims, supersedes) and the rows that reference those adopted
 * drills (assignments and the rest), found from pg_catalog, never a fixed list.
 * Counts and drill ids only. Which copy is in use is never assumed.
 *
 * APPLY. Needs --keep <organization> (the copy Jason names as the gym's set),
 * PPBF_DRILL_DUPLICATES_APPLY=true, the phrase in PPBF_DRILL_DUPLICATES_CONFIRM and
 * the plan_fingerprint of a report of the same two organizations and the same
 * --keep in PPBF_DRILL_DUPLICATES_EXPECT_FINGERPRINT. In one transaction: lock the
 * tables, recompute the fingerprint, refuse on any difference, delete only the
 * other organization's copy of each pair that nothing reads, check the counts,
 * write one audit row, commit. A pair read on both sides, or read on the side to
 * be deleted, is refused and reported, never guessed, and its copies are left
 * alone. A drill held by one organization only is never touched. Any foreign key
 * to the library this tool does not know refuses the apply.
 *
 *   npm run pilot:duplicate-reference-drills -- --copy-a <org> --copy-b <org> [--keep <org>]
 */

import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

export const CONFIRM_PHRASE = 'DELETE DUPLICATE REFERENCE DRILLS';
export const FINGERPRINT_PATTERN = /^sha256:[0-9a-f]{64}$/;
export const AUDIT_ENTITY_TYPE = 'duplicate_reference_drills';
// Foreign keys into pilot.drill_library that belong to the drill itself and go with it
// (on delete cascade): its own detail rows, not readers.
export const OWNED_FOREIGN_KEYS = Object.freeze([
  'pilot_drill_scale_drill_fk', 'pilot_drill_stop_drill_fk', 'pilot_drill_cues_drill_fk', 'pilot_drill_secondary_skills_drill_fk',
]);
// Cascading, but each row is a coach's record per gym that a drill passed floor testing
// (OD-2026-10-06-026): counted as a reader, so a copy that has one is never deleted.
export const CASCADING_READER_FOREIGN_KEYS = Object.freeze(['pilot_drill_floor_validations_drill_fk']);
const RULINGS = Object.freeze(['OD-2026-10-03-002 section 8: establish which copy is in use, then delete the other']);
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;
const refusal = (log, reason, detail = {}) => {
  log('refused', { reason, ...detail });
  return { status: 'refused', reason, ...detail };
};
const refused = (reason) => ({ ok: false, refusal: { reason } });

function defaultLog(event, payload) {
  const line = JSON.stringify({ event: `duplicate_reference_drills.${event}`, ...payload }, null, event === 'report' ? 2 : 0);
  if (event === 'refused' || event === 'failed') console.error(line);
  else console.log(line);
}

/** Pure checks before any database statement. Null when usable, else the refusal code. */
export function validateOptions(options) {
  const { copyA, copyB, keep, apply, confirm, expectFingerprint } = options ?? {};
  if (![copyA, copyB].every((org) => typeof org === 'string' && ORG_ID.test(org))) return 'ORGANIZATIONS_REQUIRED';
  if (copyA === copyB) return 'ORGANIZATIONS_NOT_DIFFERENT';
  if (keep !== undefined && keep !== copyA && keep !== copyB) return 'KEEP_NOT_ONE_OF_THE_TWO';
  if (apply !== true) return null;
  if (keep === undefined) return 'APPLY_WITHOUT_KEEP';
  if (confirm !== CONFIRM_PHRASE) return 'APPLY_WITHOUT_CONFIRM_PHRASE';
  if (!expectFingerprint) return 'APPLY_WITHOUT_EXPECTED_FINGERPRINT';
  if (!FINGERPRINT_PATTERN.test(String(expectFingerprint))) return 'INVALID_EXPECTED_FINGERPRINT';
  return null;
}

export function parseOptions(env = process.env, argv = process.argv.slice(2)) {
  const found = {};
  const flags = { '--copy-a': 'copyA', '--copy-b': 'copyB', '--keep': 'keep' };
  const args = [...argv];
  while (args.length > 0) {
    const flag = args.shift();
    const name = flags[flag];
    const value = args.shift();
    if (!name || found[name] !== undefined) return refused(name ? 'ARGUMENT_REPEATED' : 'UNKNOWN_ARGUMENT'); // not echoed: operator input
    if (value === undefined || value.startsWith('--')) return refused('INVALID_ARGUMENT');
    found[name] = value;
  }
  const options = env.PPBF_DRILL_DUPLICATES_APPLY === 'true'
    ? {
      ...found, apply: true, confirm: env.PPBF_DRILL_DUPLICATES_CONFIRM ?? '',
      expectFingerprint: (env.PPBF_DRILL_DUPLICATES_EXPECT_FINGERPRINT ?? '').trim(),
    }
    : found;
  const invalid = validateOptions(options);
  return invalid ? refused(invalid) : { ok: true, options };
}

const sortedEntries = (map) => Object.entries(map).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
// A track block names optional drills inside its details json (no foreign key).
const TRACK_BLOCK_READS = `select b.organization_id::text as org, e->>'drill_id' as id, count(*)::int as n
  from pilot.track_blocks b, jsonb_array_elements(case when jsonb_typeof(b.details->'optional_drill_refs') = 'array'
    then b.details->'optional_drill_refs' else '[]'::jsonb end) e
 where b.organization_id = any($1::text[]) and e->>'drill_id' is not null group by 1, 2`;
const total = (readers) => readers.adopted + sortedEntries(readers.direct).reduce((s, [, n]) => s + n, 0);

/**
 * Pure. snapshot = { ids: {org: [drill_id]}, readers: {org: {drill_id: {adopted, direct: {table: n}, downstream: {table: n}}}} }.
 * Reads of a pair: `read` is rows that read the copy directly (adopted drills included); downstream
 * (assignments and the rest) is shown but only follows from an adopted drill.
 */
export function classifyPairs(snapshot, { copyA, copyB, keep }) {
  const empty = () => ({ adopted: 0, direct: {}, downstream: {} });
  const idsA = new Set(snapshot.ids[copyA]);
  const idsB = new Set(snapshot.ids[copyB]);
  const both = [...idsA].filter((id) => idsB.has(id)).sort();
  const pairs = both.map((id) => {
    const sides = { [copyA]: snapshot.readers[copyA][id] ?? empty(), [copyB]: snapshot.readers[copyB][id] ?? empty() };
    const content_same = snapshot.content?.[copyA]?.[id] === snapshot.content?.[copyB]?.[id];
    const readA = total(sides[copyA]) > 0;
    const readB = total(sides[copyB]) > 0;
    let status;
    let deleteFrom = null;
    if (readA && readB) status = 'refused-read-both-sides';
    else if (keep === undefined) status = readA || readB ? (readA ? 'read-copy-a-only' : 'read-copy-b-only') : 'read-neither';
    else {
      deleteFrom = keep === copyA ? copyB : copyA;
      if (total(sides[deleteFrom]) > 0) { status = 'refused-delete-side-is-read'; deleteFrom = null; } else status = 'deletable';
    }
    return { drill_id: id, status, delete_from: deleteFrom, content_same, readers: sides };
  });
  return {
    pairs,
    only_in_copy_a: [...idsA].filter((id) => !idsB.has(id)).sort(),
    only_in_copy_b: [...idsB].filter((id) => !idsA.has(id)).sort(),
  };
}

export function planFingerprint(options, foreignKeys, classified, database = null) {
  const key = (o) => JSON.stringify([o.adopted, sortedEntries(o.direct), sortedEntries(o.downstream)]);
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify({
    database, organizations: [options.copyA, options.copyB], keep: options.keep ?? null, foreign_keys: foreignKeys,
    pairs: classified.pairs.map((p) => [p.drill_id, p.status, p.content_same, key(p.readers[options.copyA]), key(p.readers[options.copyB])]),
    only_a: classified.only_in_copy_a, only_b: classified.only_in_copy_b,
  })).digest('hex')}`;
}

async function foreignKeysInto(client, table) {
  const { rows } = await client.query(
    `select cl.relname as tbl, c.conname, c.confdeltype as on_delete,
            (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
               join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as cols
       from pg_catalog.pg_constraint c join pg_catalog.pg_class cl on cl.oid = c.conrelid
      where c.contype = 'f' and c.confrelid = $1::regclass order by cl.relname, c.conname`, [table]);
  return rows;
}

async function counts(client, fk, orgs) {
  const [orgCol, idCol] = fk.cols;
  const { rows } = await client.query(
    `select ${ident(orgCol)}::text as org, ${ident(idCol)}::text as id, count(*)::int as n
       from pilot.${ident(fk.tbl)} where ${ident(orgCol)} = any($1::text[]) and ${ident(idCol)} is not null group by 1, 2`, [orgs]);
  return rows;
}

/** Every read the plan rests on, from one snapshot. `lock` takes share locks first (apply). */
export async function readSnapshot(client, options, { lock = false } = {}) {
  const orgs = [options.copyA, options.copyB];
  const found = (await client.query('select organization_id from pilot.organizations where organization_id = any($1::text[])', [orgs])).rows;
  if (found.length !== 2) return { refusal: 'ORGANIZATION_NOT_FOUND' };
  const libraryFks = await foreignKeysInto(client, 'pilot.drill_library');
  const unknown = libraryFks.filter((fk) => !OWNED_FOREIGN_KEYS.includes(fk.conname)
    && (fk.cols.length !== 2 || fk.cols[0] !== 'organization_id'
      || !(['a', 'r'].includes(fk.on_delete) || (fk.on_delete === 'c' && CASCADING_READER_FOREIGN_KEYS.includes(fk.conname)))))
    .map((fk) => `${fk.tbl}.${fk.conname}`);
  const drillFks = await foreignKeysInto(client, 'pilot.drills');
  const unknownDrill = drillFks.filter((fk) => fk.cols.length !== 2 || fk.cols[0] !== 'organization_id').map((fk) => `${fk.tbl}.${fk.conname}`);
  if (unknown.length + unknownDrill.length > 0) return { refusal: 'UNKNOWN_FOREIGN_KEY', foreign_keys: [...unknown, ...unknownDrill] };
  const readerFks = libraryFks.filter((fk) => !OWNED_FOREIGN_KEYS.includes(fk.conname));
  const hasTrackBlocks = (await client.query("select to_regclass('pilot.track_blocks') is not null as present")).rows[0]?.present === true;
  const lockTables = new Set(['drill_library', 'drills', ...libraryFks.map((fk) => fk.tbl), ...drillFks.map((fk) => fk.tbl),
    ...(hasTrackBlocks ? ['track_blocks'] : [])]);
  if (lock) {
    // Every table the delete can reach or that can hold a reader, the cascaded ones included.
    await client.query(`lock table ${[...lockTables].sort().map((t) => `pilot.${ident(t)}`).join(', ')} in share mode`);
  }
  // A row trigger that fires on delete could act on what the delete removes or cascades to (an insert
  // trigger, as pilot_drills_default_lineage_id, cannot). The report runs it too, so it shows early.
  const triggers = (await client.query(
      `select c.relname::text || '.' || t.tgname::text as name from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid = t.tgrelid
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'pilot' and not t.tgisinternal and (t.tgtype & 8) <> 0 and c.relname = any($1::text[]) order by 1`, [[...lockTables]])).rows;
  if (triggers.length > 0) return { refusal: 'UNKNOWN_TRIGGER', triggers: triggers.map((t) => t.name) };
  const ids = {};
  const readers = {};
  const content = {};
  for (const org of orgs) { ids[org] = []; readers[org] = {}; content[org] = {}; }
  const slot = (org, id) => (readers[org][id] ??= { adopted: 0, direct: {}, downstream: {} });
  for (const row of (await client.query(
    `select organization_id::text as org, drill_id::text as id,
            md5((to_jsonb(d) - 'organization_id')::text) as digest
       from pilot.drill_library d where organization_id = any($1::text[]) order by 1, 2`, [orgs])).rows) {
    ids[row.org].push(row.id);
    content[row.org][row.id] = row.digest;
  }
  if (hasTrackBlocks) {
    for (const row of (await client.query(TRACK_BLOCK_READS, [orgs])).rows) {
      const r = slot(row.org, row.id);
      r.direct.track_blocks = (r.direct.track_blocks ?? 0) + row.n;
    }
  }
  const adopted = new Map(); // `${org}\0${drills.drill_id}` -> reference_drill_id
  for (const row of (await client.query(
    'select organization_id::text as org, drill_id::text as id, reference_drill_id::text as ref from pilot.drills where organization_id = any($1::text[]) and reference_drill_id is not null', [orgs])).rows) {
    adopted.set(`${row.org}\u0000${row.id}`, row.ref);
    slot(row.org, row.ref).adopted += 1;
  }
  for (const fk of readerFks) {
    if (fk.tbl === 'drills') continue; // the adopted drills, counted above
    for (const row of await counts(client, fk, orgs)) slot(row.org, row.id).direct[fk.tbl] = (slot(row.org, row.id).direct[fk.tbl] ?? 0) + row.n;
  }
  for (const fk of drillFks) {
    for (const row of await counts(client, fk, orgs)) {
      const ref = adopted.get(`${row.org}\u0000${row.id}`);
      if (ref !== undefined) slot(row.org, ref).downstream[fk.tbl] = (slot(row.org, ref).downstream[fk.tbl] ?? 0) + row.n;
    }
  }
  const foreignKeys = [...libraryFks, ...drillFks].map((fk) => `${fk.tbl}.${fk.conname}:${fk.cols.join('+')}:${fk.on_delete}`).sort();
  const database = (await client.query('select current_database()::text as name')).rows[0]?.name ?? null;
  return { snapshot: { ids, readers, content }, foreignKeys, database };
}

async function plan(client, options, opts) {
  const read = await readSnapshot(client, options, opts);
  if (read.refusal) return read;
  const classified = classifyPairs(read.snapshot, options);
  return { classified, foreignKeys: read.foreignKeys, fingerprint: planFingerprint(options, read.foreignKeys, classified, read.database) };
}

const summary = (classified) => {
  const byStatus = {};
  for (const p of classified.pairs) (byStatus[p.status] ??= []).push(p.drill_id);
  return {
    pairs: classified.pairs.length, by_status: Object.fromEntries(Object.entries(byStatus).map(([s, ids]) => [s, ids.length])),
    content_differs: classified.pairs.filter((p) => !p.content_same).map((p) => p.drill_id),
    drill_ids: byStatus, only_in_copy_a: classified.only_in_copy_a, only_in_copy_b: classified.only_in_copy_b,
  };
};

export async function reportDuplicateReferenceDrills(client, options, { log = defaultLog } = {}) {
  const invalid = validateOptions({ ...options, apply: undefined });
  if (invalid) return refusal(log, invalid);
  let open = false;
  try {
    await client.query('begin isolation level repeatable read read only');
    open = true;
    const result = await plan(client, options, { lock: false });
    await client.query('rollback');
    open = false;
    if (result.refusal) return refusal(log, result.refusal, { ...(result.foreign_keys ? { foreign_keys: result.foreign_keys } : {}), ...(result.triggers ? { triggers: result.triggers } : {}) });
    const out = {
      status: 'report', organizations: { copy_a: options.copyA, copy_b: options.copyB }, keep: options.keep ?? null,
      plan_fingerprint: result.fingerprint, ...summary(result.classified),
      read_pairs: result.classified.pairs.filter((p) => total(p.readers[options.copyA]) + total(p.readers[options.copyB]) > 0)
        .map((p) => ({ drill_id: p.drill_id, status: p.status, content_same: p.content_same, copy_a: p.readers[options.copyA], copy_b: p.readers[options.copyB] })),
      note: 'Read-only. Nothing was written. Which copy is in use is not assumed: name it with --keep to bind a delete plan.',
    };
    log('report', out);
    return out;
  } catch (error) {
    if (open) await client.query('rollback').catch(() => {});
    throw error;
  }
}

export async function applyDuplicateReferenceDrills(client, options, { log = defaultLog } = {}) {
  const invalid = validateOptions({ ...options, apply: true });
  if (invalid) return refusal(log, invalid);
  let open = false;
  const refuseInside = async (reason, detail = {}) => {
    open = false;
    await client.query('rollback');
    return refusal(log, reason, detail);
  };
  try {
    await client.query('begin');
    open = true;
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '5min'");
    const result = await plan(client, options, { lock: true });
    if (result.refusal) return await refuseInside(result.refusal, { ...(result.foreign_keys ? { foreign_keys: result.foreign_keys } : {}), ...(result.triggers ? { triggers: result.triggers } : {}) });
    if (result.fingerprint !== options.expectFingerprint) {
      return await refuseInside('PLAN_FINGERPRINT_MISMATCH', {
        expected: options.expectFingerprint, note: 'run a fresh report with the same two organizations and the same --keep, and have it reviewed',
      });
    }
    const { classified } = result;
    const refusedPairs = classified.pairs.filter((p) => p.status.startsWith('refused'));
    const doomed = classified.pairs.filter((p) => p.status === 'deletable').map((p) => p.drill_id);
    const deleteFrom = options.keep === options.copyA ? options.copyB : options.copyA;
    if (doomed.length === 0) {
      await client.query('rollback');
      open = false;
      const none = { status: 'nothing-to-apply', plan_fingerprint: result.fingerprint, ...summary(classified) };
      log('nothing-to-apply', none);
      return none;
    }
    const keptBefore = (await client.query('select count(*)::int as n from pilot.drill_library where organization_id = $1', [options.keep])).rows[0].n;
    const deleted = (await client.query(
      'delete from pilot.drill_library where organization_id = $1 and drill_id = any($2::text[])', [deleteFrom, doomed])).rowCount ?? 0;
    const keptAfter = (await client.query('select count(*)::int as n from pilot.drill_library where organization_id = $1', [options.keep])).rows[0].n;
    if (deleted !== doomed.length || keptAfter !== keptBefore) {
      return await refuseInside('COUNT_MISMATCH', { planned: doomed.length, deleted, kept_before: keptBefore, kept_after: keptAfter });
    }
    await client.query(
      `insert into pilot.audit_events (event_type, organization_id, entity_type, entity_id, details)
       values ('data_purged', $1, $2, $1, $3::jsonb)`,
      [deleteFrom, AUDIT_ENTITY_TYPE, JSON.stringify({
        plan_fingerprint: result.fingerprint, kept_organization: options.keep, deleted_organization: deleteFrom,
        drill_ids_deleted: doomed, content_differed: classified.pairs.filter((p) => doomed.includes(p.drill_id) && !p.content_same).map((p) => p.drill_id), drill_ids_refused: refusedPairs.map((p) => p.drill_id), rulings: RULINGS,
      })],
    );
    await client.query('commit');
    open = false;
    const out = {
      status: 'applied', plan_fingerprint: result.fingerprint, kept_organization: options.keep, deleted_organization: deleteFrom,
      deleted, refused_pairs: refusedPairs.map((p) => ({ drill_id: p.drill_id, status: p.status })),
    };
    log('applied', out);
    return out;
  } catch (error) {
    if (open) await client.query('rollback').catch(() => {});
    throw error;
  }
}

export async function run(env = process.env, argv = process.argv.slice(2), {
  createClient = (connectionString) => new pg.Client({ connectionString }), log = defaultLog,
} = {}) {
  const parsed = parseOptions(env, argv);
  if (!parsed.ok) return refusal(log, parsed.refusal.reason);
  const connectionString = env.AZURE_POSTGRES_CONNECTION_STRING;
  if (!connectionString) return refusal(log, 'MISSING_CONNECTION_STRING');
  try {
    assertDeclaredWriteTargetFromEnv(connectionString, env);
  } catch (error) {
    return refusal(log, error instanceof Error ? error.message : 'UNKNOWN_TARGET_ERROR');
  }
  const client = createClient(connectionString);
  client.on?.('error', () => {});
  try {
    await client.connect();
    const act = parsed.options.apply === true ? applyDuplicateReferenceDrills : reportDuplicateReferenceDrills;
    return await act(client, parsed.options, { log });
  } catch (error) {
    // Name, code and constraint only: a database error's message can quote a row.
    const failure = {
      reason: error && typeof error === 'object' && error.code != null ? 'DATABASE_ERROR' : error instanceof Error ? error.name : 'UnknownError',
      code: error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
      constraint: error && typeof error === 'object' && error.constraint != null ? String(error.constraint) : undefined,
    };
    log('failed', failure);
    return { status: 'failed', ...failure };
  } finally {
    await client.end();
  }
}

export const exitCodeFor = (result) => (['report', 'applied', 'nothing-to-apply'].includes(result.status) ? 0 : 1);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = exitCodeFor(await run());
  } catch (error) {
    defaultLog('failed', { reason: error instanceof Error ? error.name : 'UnknownError' });
    process.exitCode = 1;
  }
}
