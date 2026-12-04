#!/usr/bin/env node

/**
 * Redacts the intake file name where the athlete intake upload copies it,
 * outside pilot.audit_events. The rows stay; the copied text goes.
 *
 * WHY THIS EXISTS
 *
 * Every POST /api/pilot/shadow/upload writes the uploader's file name -- often
 * a child's name, as the form was saved -- into five places
 * (app/api/pilot/shadow/upload/route.ts). Jason ruled 2026-11-09, "Redact the
 * names" (OD-2026-11-09-003), for the old upload audit rows, which
 * pilot-redact-intake-upload-audit.mjs redacts. App Overwatch applied the same
 * principle to the same text where it is copied (lane REDACT-2, PR #2398,
 * Q1 A and Q2 A): the SHADOW event payload, the authority-check metadata and
 * the intake tables' copies, at any date. The document's own name,
 * pilot.intake_documents.file_name, stays: reviewers open the document by it.
 *
 * WHICH ROWS (by structure, never a text match on a name)
 *
 *   shadow_events            event_name SHADOW_UPLOAD_CLASSIFIED_AND_ROUTED,
 *                            entity_type shadow_intake, payload holds file_name
 *                            or research_requirement ("Review <type> (<name>)
 *                            and validate routing to <queue>.", shadow.ts)
 *   shadow_authority_checks  action intake.shadow_upload, metadata holds
 *                            file_name (allowed and refused checks alike)
 *   intake_cases             source_shadow_intake_id set, payload holds
 *                            file_name; the summary also counts as a copy when
 *                            it is exactly 'SHADOW upload: ' || that file_name
 *   shadow_intake            every row whose file_name is not the marker (the
 *                            upload is its only writer)
 * A jsonb must be an object (`?` on an array tests its elements), and one
 * already holding redacted_at is done.
 *
 * WHAT IT COUNTS AND LEAVES (Q4 A)
 *
 * From 2026-07-13 to 2026-07-24 the route stored each upload at
 * `<intake id>/<file name>` (git show 77a5ac7e), not under quarantine/. That
 * path is the stored file's key (the document link signs its URL from
 * blob_path), so the tool never changes it. It counts, by structure:
 * shadow_intake.file_path and intake_documents.blob_path not under
 * quarantine/, and pilot.documents rows whose storage_path is one of those
 * blob_paths (promoting a case copies it, src/server/pilot/intake.ts).
 * Renaming the stored files is separate work.
 *
 * WHAT IT PRINTS
 *
 * Counts per table (with the path counts above) and the plan fingerprint, nothing else: no id, no
 * organization, no date, no text. The repository and its workflow logs are
 * public. The SQL that plans returns ids and booleans, never a text value, and
 * the ids go only into the fingerprint. The fingerprint is sha256 over the
 * selection, the marker and every planned row (table, organization, id, the
 * keys it holds), sorted.
 *
 *   TARGET GUARD   PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE must match
 *                  AZURE_POSTGRES_CONNECTION_STRING, before a client exists.
 *   READ ONLY      one repeatable-read, read-only transaction: the plan, roll back.
 *   REPORT ONLY    This version has no apply. PPBF_INTAKE_COPIES_REDACT_APPLY
 *                  set to exactly 'true' is refused (APPLY_NOT_AVAILABLE).
 *
 * Usage: npm run pilot:redact-intake-file-name-copies (no arguments: the scope
 * is always every organization).
 */

import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';
// The same marker, byte for byte, as the audit-row redaction (OD-2026-11-09-003).
import { REDACTION_MARKER } from './pilot-redact-intake-upload-audit.mjs';

export { REDACTION_MARKER };
export const UPLOAD_EVENT_NAME = 'SHADOW_UPLOAD_CLASSIFIED_AND_ROUTED';
export const UPLOAD_ENTITY_TYPE = 'shadow_intake';
export const UPLOAD_AUTHORITY_ACTION = 'intake.shadow_upload';
export const CASE_SUMMARY_PREFIX = 'SHADOW upload: ';
const EVENT_PREFIX = 'intake.file_name_copies_redaction';

export const SELECTION = {
  shadow_events: { event_name: UPLOAD_EVENT_NAME, entity_type: UPLOAD_ENTITY_TYPE, keys: ['file_name', 'research_requirement'] },
  shadow_authority_checks: { action: UPLOAD_AUTHORITY_ACTION, keys: ['file_name'] },
  intake_cases: { source_shadow_intake_id: 'set', keys: ['file_name'], summary_prefix: CASE_SUMMARY_PREFIX },
  shadow_intake: { column: 'file_name' },
};

/*
 * One entry per table: `rows` (with `params`) returns the planned rows: id,
 * organization and the flags named in `flags`. `done` (with `doneParams`)
 * counts the rows already redacted. Neither selects a text value.
 */
const TABLES = {
  shadow_events: {
    flags: ['file_name', 'research_requirement'],
    params: [SELECTION.shadow_events.event_name, SELECTION.shadow_events.entity_type],
    doneParams: [SELECTION.shadow_events.event_name, SELECTION.shadow_events.entity_type],
    rows: `select shadow_event_id::text as id, organization_id as org,
                  payload ? 'file_name' as file_name, payload ? 'research_requirement' as research_requirement
             from pilot.shadow_events
            where event_name = $1 and entity_type = $2 and jsonb_typeof(payload) = 'object'
              and (payload ? 'file_name' or payload ? 'research_requirement')
              and not (payload ? 'redacted_at')`,
    done: `select count(*)::int as n from pilot.shadow_events
            where event_name = $1 and entity_type = $2 and jsonb_typeof(payload) = 'object'
              and payload ? 'redacted_at'`,
  },
  shadow_authority_checks: {
    flags: [],
    params: [SELECTION.shadow_authority_checks.action],
    doneParams: [SELECTION.shadow_authority_checks.action],
    rows: `select authority_check_id::text as id, organization_id as org
             from pilot.shadow_authority_checks
            where action = $1 and jsonb_typeof(metadata) = 'object'
              and metadata ? 'file_name' and not (metadata ? 'redacted_at')`,
    done: `select count(*)::int as n from pilot.shadow_authority_checks
            where action = $1 and jsonb_typeof(metadata) = 'object' and metadata ? 'redacted_at'`,
  },
  intake_cases: {
    flags: ['summary_is_copy'],
    params: [SELECTION.intake_cases.summary_prefix],
    doneParams: [],
    // Compared inside the database: true only for the writer's own form.
    rows: `select intake_case_id::text as id, organization_id as org,
                  coalesce(summary = $1 || (payload->>'file_name'), false) as summary_is_copy
             from pilot.intake_cases
            where source_shadow_intake_id is not null and jsonb_typeof(payload) = 'object'
              and payload ? 'file_name' and not (payload ? 'redacted_at')`,
    done: `select count(*)::int as n from pilot.intake_cases
            where source_shadow_intake_id is not null and jsonb_typeof(payload) = 'object'
              and payload ? 'redacted_at'`,
  },
  shadow_intake: {
    flags: [],
    params: [REDACTION_MARKER],
    doneParams: [REDACTION_MARKER],
    rows: `select intake_id::text as id, organization_id as org
             from pilot.shadow_intake
            where file_name is distinct from $1`,
    done: 'select count(*)::int as n from pilot.shadow_intake where file_name = $1',
  },
};
export const TABLE_NAMES = Object.keys(TABLES);

/** Counted only, never planned or changed, and not part of the fingerprint (Q4 A). */
export const QUARANTINE_PREFIX = 'quarantine/';
const STORED_PATHS = `
  select (select count(*)::int from pilot.shadow_intake where not starts_with(file_path, $1::text)) as shadow_intake,
         (select count(*)::int from pilot.intake_documents where not starts_with(blob_path, $1::text)) as intake_documents,
         (select count(*)::int from pilot.documents d
           where exists (select 1 from pilot.intake_documents i
                          where i.blob_path = d.storage_path
                            and not starts_with(i.blob_path, $1::text))) as documents`;

function defaultLog(event, payload) {
  const line = JSON.stringify({ event: `${EVENT_PREFIX}.${event}`, ...payload }, null, event === 'report' ? 2 : 0);
  if (event === 'refused' || event === 'failed') console.error(line);
  else console.log(line);
}

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byRow = (a, b) => byText(String(a[0]), String(b[0])) || byText(String(a[1]), String(b[1]));

/**
 * sha256 over the selection, the marker and the planned rows. `rows` maps each
 * table to arrays of [id, organization, ...flags]; they are sorted here, so
 * the order the database returned them in does not matter.
 */
export function fingerprintFor(rows, marker = REDACTION_MARKER) {
  const material = JSON.stringify({
    tool: 'redact-intake-file-name-copies',
    selection: SELECTION,
    marker,
    rows: Object.fromEntries(TABLE_NAMES.map((table) => [
      table,
      (rows[table] ?? []).map(([id, org, ...flags]) => [org, id, ...flags]).sort(byRow),
    ])),
  });
  return `sha256:${crypto.createHash('sha256').update(material).digest('hex')}`;
}

/**
 * The plan: for each table, the rows to redact (id, organization, flags) and
 * the counts. The ids stay inside this object and the fingerprint.
 */
export async function readCopiesPlan(client) {
  const rows = {};
  const counts = {};
  for (const [table, spec] of Object.entries(TABLES)) {
    const planned = (await client.query(spec.rows, spec.params)).rows
      .map((row) => ({ id: row.id, org: row.org, ...Object.fromEntries(spec.flags.map((flag) => [flag, row[flag] === true])) }));
    const done = Number((await client.query(spec.done, spec.doneParams)).rows[0]?.n ?? 0);
    rows[table] = planned;
    counts[table] = { to_redact: planned.length, already_redacted: done };
    if (table === 'shadow_events') {
      counts[table].holding_file_name = planned.filter((row) => row.file_name).length;
      counts[table].holding_research_requirement = planned.filter((row) => row.research_requirement).length;
    }
    if (table === 'intake_cases') {
      counts[table].summary_other_form = planned.filter((row) => !row.summary_is_copy).length;
    }
  }
  const fingerprint = fingerprintFor(Object.fromEntries(
    TABLE_NAMES.map((table) => [table, rows[table].map((row) => [row.id, row.org, ...TABLES[table].flags.map((flag) => row[flag])])]),
  ));
  const storedPaths = (await client.query(STORED_PATHS, [QUARANTINE_PREFIX])).rows[0];
  return { fingerprint, rows, counts, storedPaths };
}

/** Pure input checks, before any statement. null when usable, otherwise `{ reason }`. */
export function validateCopiesOptions(options) {
  const { apply } = options ?? {};
  if (apply !== undefined && typeof apply !== 'boolean') return { reason: 'INVALID_APPLY' };
  if (apply === true) return { reason: 'APPLY_NOT_AVAILABLE' };
  return null;
}

/** No arguments; the mode from PPBF_INTAKE_COPIES_REDACT_APPLY. */
export function parseCopiesOptions(env = process.env, argv = process.argv.slice(2)) {
  // Not echoed: an argument is operator input, and the refusal is printed.
  if (argv.length > 0) return { ok: false, refusal: { reason: 'UNKNOWN_ARGUMENT' } };
  // Exactly 'true'. Anything else, including 'TRUE' or '1', is a report.
  const options = { apply: env.PPBF_INTAKE_COPIES_REDACT_APPLY === 'true' };
  const refusal = validateCopiesOptions(options);
  return refusal ? { ok: false, refusal } : { ok: true, options };
}

/**
 * The report. `client` has pg's `query(text, values)` shape; the caller owns
 * connecting and ending it. Returns { status: 'refused' | 'report', ... };
 * throws (after rolling back) on an unexpected database error.
 */
export async function redactIntakeFileNameCopies(client, options = {}, { log = defaultLog } = {}) {
  const refusal = validateCopiesOptions(options);
  if (refusal) {
    log('refused', refusal);
    return { status: 'refused', ...refusal };
  }
  let open = false;
  try {
    // One snapshot for every table, so the counts and the fingerprint describe one moment.
    await client.query('begin transaction isolation level repeatable read, read only');
    open = true;
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '5min'");
    const plan = await readCopiesPlan(client);
    await client.query('rollback');
    open = false;
    const total = Object.values(plan.counts).reduce((sum, counts) => sum + counts.to_redact, 0);
    log('report', {
      mode: 'report',
      plan_fingerprint: plan.fingerprint,
      tables: plan.counts,
      stored_paths_outside_quarantine: plan.storedPaths,
      note: `${total === 0 ? 'nothing to redact' : 'report only: nothing was written'}; stored paths are counted, never changed`,
    });
    return { status: 'report', plan_fingerprint: plan.fingerprint, tables: plan.counts, stored_paths_outside_quarantine: plan.storedPaths };
  } catch (error) {
    if (open) await client.query('rollback').catch(() => {});
    throw error;
  }
}

function defaultCreateClient(connectionString) {
  return new pg.Client({ connectionString });
}

/** Command-line entry. Argument, mode and target refusals happen before a client is created. */
export async function run(env = process.env, argv = process.argv.slice(2), { createClient = defaultCreateClient, log = defaultLog } = {}) {
  const parsed = parseCopiesOptions(env, argv);
  if (!parsed.ok) {
    log('refused', parsed.refusal);
    return { status: 'refused', ...parsed.refusal };
  }
  const connectionString = env.AZURE_POSTGRES_CONNECTION_STRING;
  if (!connectionString) {
    log('refused', { reason: 'MISSING_CONNECTION_STRING' });
    return { status: 'refused', reason: 'MISSING_CONNECTION_STRING' };
  }
  try {
    assertDeclaredWriteTargetFromEnv(connectionString, env);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'UNKNOWN_TARGET_ERROR';
    log('refused', { reason });
    return { status: 'refused', reason };
  }

  const client = createClient(connectionString);
  // An idle connection dropping emits 'error'; reported by the catch below instead.
  client.on?.('error', () => {});
  try {
    await client.connect();
    return await redactIntakeFileNameCopies(client, parsed.options, { log });
  } catch (error) {
    // Name, code and constraint only: a database error's message or detail can quote a row's values.
    const field = (key) => (error && typeof error === 'object' && error[key] != null ? String(error[key]) : undefined);
    const failure = {
      reason: error instanceof Error ? error.name : 'UnknownError',
      code: field('code'),
      constraint: field('constraint'),
    };
    log('failed', failure);
    return { status: 'failed', ...failure };
  } finally {
    await client.end();
  }
}

/** Exit status: 0 for a report; 1 otherwise. */
export function exitCodeFor(result) {
  return result.status === 'report' ? 0 : 1;
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    process.exitCode = exitCodeFor(await run());
  } catch (error) {
    defaultLog('failed', { reason: error instanceof Error ? error.name : 'UnknownError' });
    process.exitCode = 1;
  }
}
