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
 *   REPORT         the default: one repeatable-read, read-only transaction,
 *                  the plan, roll back.
 *   APPLY          PPBF_INTAKE_COPIES_REDACT_APPLY=true (exactly), the phrase
 *                  in PPBF_INTAKE_COPIES_REDACT_CONFIRM, and
 *                  PPBF_INTAKE_COPIES_REDACT_EXPECT_FINGERPRINT = the reviewed
 *                  report's plan_fingerprint; any one missing refuses before a
 *                  client exists. One repeatable-read transaction: the plan
 *                  again, its rows locked; PLAN_FINGERPRINT_MISMATCH before the
 *                  first write; each table updated with its selection restated
 *                  and its planned keys; the end state checked (the copies hold
 *                  the marker, each jsonb holds this run's redacted_at and
 *                  redacted_fields, every other key and column hashes as
 *                  before, nothing left in scope in its snapshot); one
 *                  pilot.audit_events row per affected organization (counts
 *                  and the fingerprint, no ids, no text); commit. Rows are
 *                  kept. It prints the plan's counts and fingerprint, then the
 *                  counts redacted.
 *
 * Usage: npm run pilot:redact-intake-file-name-copies (no arguments: the scope
 * is always every organization).
 */

import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';
// The same marker, byte for byte, as the audit-row redaction (OD-2026-11-09-003).
import { FINGERPRINT_PATTERN, REDACTION_MARKER } from './pilot-redact-intake-upload-audit.mjs';

export { REDACTION_MARKER };
export const UPLOAD_EVENT_NAME = 'SHADOW_UPLOAD_CLASSIFIED_AND_ROUTED';
export const UPLOAD_ENTITY_TYPE = 'shadow_intake';
export const UPLOAD_AUTHORITY_ACTION = 'intake.shadow_upload';
export const CASE_SUMMARY_PREFIX = 'SHADOW upload: ';
const EVENT_PREFIX = 'intake.file_name_copies_redaction';
export const CONFIRM_PHRASE = 'REDACT INTAKE FILE NAME COPIES';
export const AUDIT_EVENT_TYPE = 'update';
export const AUDIT_ENTITY_TYPE = 'intake_file_name_redaction';
const RULING = "Jason 2026-11-09, 'Redact the names' (OD-2026-11-09-003), applied by App Overwatch to the copies the intake upload makes, at any date (OD-2026-12-03-017 item 7; lane REDACT-2, Q1 A and Q2 A): the rows are kept and lose the copied file name";

export const SELECTION = {
  shadow_events: { event_name: UPLOAD_EVENT_NAME, entity_type: UPLOAD_ENTITY_TYPE, keys: ['file_name', 'research_requirement'] },
  shadow_authority_checks: { action: UPLOAD_AUTHORITY_ACTION, keys: ['file_name'] },
  intake_cases: { source_shadow_intake_id: 'set', keys: ['file_name'], summary_prefix: CASE_SUMMARY_PREFIX },
  shadow_intake: { column: 'file_name' },
};

/*
 * One entry per table. `scope` is the selection (with `params`), used by the
 * plan and restated by the update; `flagSql` adds the flags named in `flags`.
 * `done` (with `doneParams`) counts the rows already redacted. None selects a
 * text value. `column` is the jsonb that holds the copied `keys` and gets the
 * stamps; shadow_intake has none, and its file_name column is the copy.
 */
const TABLES = {
  shadow_events: {
    table: 'pilot.shadow_events', id: 'shadow_event_id', idType: 'bigint', column: 'payload', keys: ['file_name', 'research_requirement'],
    flags: ['file_name', 'research_requirement'],
    params: [SELECTION.shadow_events.event_name, SELECTION.shadow_events.entity_type],
    flagSql: ", payload ? 'file_name' as file_name, payload ? 'research_requirement' as research_requirement",
    scope: `event_name = $1 and entity_type = $2 and jsonb_typeof(payload) = 'object'
              and (payload ? 'file_name' or payload ? 'research_requirement')
              and not (payload ? 'redacted_at')`,
    doneParams: [SELECTION.shadow_events.event_name, SELECTION.shadow_events.entity_type],
    done: `select count(*)::int as n from pilot.shadow_events
            where event_name = $1 and entity_type = $2 and jsonb_typeof(payload) = 'object'
              and payload ? 'redacted_at'`,
  },
  shadow_authority_checks: {
    table: 'pilot.shadow_authority_checks', id: 'authority_check_id', idType: 'bigint', column: 'metadata', keys: ['file_name'],
    flags: [],
    params: [SELECTION.shadow_authority_checks.action],
    flagSql: '',
    scope: `action = $1 and jsonb_typeof(metadata) = 'object'
              and metadata ? 'file_name' and not (metadata ? 'redacted_at')`,
    doneParams: [SELECTION.shadow_authority_checks.action],
    done: `select count(*)::int as n from pilot.shadow_authority_checks
            where action = $1 and jsonb_typeof(metadata) = 'object' and metadata ? 'redacted_at'`,
  },
  intake_cases: {
    table: 'pilot.intake_cases', id: 'intake_case_id', idType: 'uuid', column: 'payload', keys: ['file_name'],
    flags: ['summary_is_copy'],
    // $1, the summary prefix: compared inside the database, true only for the writer's own form.
    params: [SELECTION.intake_cases.summary_prefix],
    summary: true,
    flagSql: ", coalesce(summary = $1 || (payload->>'file_name'), false) as summary_is_copy",
    scope: `source_shadow_intake_id is not null and jsonb_typeof(payload) = 'object'
              and payload ? 'file_name' and not (payload ? 'redacted_at')`,
    doneParams: [],
    done: `select count(*)::int as n from pilot.intake_cases
            where source_shadow_intake_id is not null and jsonb_typeof(payload) = 'object'
              and payload ? 'redacted_at'`,
  },
  shadow_intake: {
    table: 'pilot.shadow_intake', id: 'intake_id', idType: 'uuid', column: null, keys: ['file_name'],
    flags: [],
    params: [REDACTION_MARKER],
    flagSql: '',
    scope: 'file_name is distinct from $1',
    doneParams: [REDACTION_MARKER],
    done: 'select count(*)::int as n from pilot.shadow_intake where file_name = $1',
  },
};
const rowsSql = (spec, lock) => `select ${spec.id}::text as id, organization_id as org${spec.flagSql}
             from ${spec.table}
            where ${spec.scope}${lock ? '\n            for no key update' : ''}`;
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
  const line = JSON.stringify({ event: `${EVENT_PREFIX}.${event}`, ...payload }, null, event === 'report' || event === 'plan' ? 2 : 0);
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
 * the counts. The ids stay inside this object and the fingerprint. `lock`
 * adds FOR UPDATE (apply only).
 */
export async function readCopiesPlan(client, { lock = false } = {}) {
  const rows = {};
  const counts = {};
  for (const [table, spec] of Object.entries(TABLES)) {
    const planned = (await client.query(rowsSql(spec, lock), spec.params)).rows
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
  const { apply, confirm, expectFingerprint } = options ?? {};
  if (apply !== undefined && typeof apply !== 'boolean') return { reason: 'INVALID_APPLY' };
  if (apply === true && confirm !== CONFIRM_PHRASE) return { reason: 'APPLY_WITHOUT_CONFIRM_PHRASE' };
  if (apply === true && !expectFingerprint) return { reason: 'APPLY_WITHOUT_EXPECTED_FINGERPRINT' };
  if (apply === true && !FINGERPRINT_PATTERN.test(String(expectFingerprint))) return { reason: 'INVALID_EXPECTED_FINGERPRINT' };
  return null;
}

/** No arguments; the mode from PPBF_INTAKE_COPIES_REDACT_*. */
export function parseCopiesOptions(env = process.env, argv = process.argv.slice(2)) {
  // Not echoed: an argument is operator input, and the refusal is printed.
  if (argv.length > 0) return { ok: false, refusal: { reason: 'UNKNOWN_ARGUMENT' } };
  const options = {
    // Exactly 'true'. Anything else, including 'TRUE' or '1', is a report.
    apply: env.PPBF_INTAKE_COPIES_REDACT_APPLY === 'true',
    confirm: env.PPBF_INTAKE_COPIES_REDACT_CONFIRM ?? '',
    expectFingerprint: (env.PPBF_INTAKE_COPIES_REDACT_EXPECT_FINGERPRINT ?? '').trim(),
  };
  const refusal = validateCopiesOptions(options);
  return refusal ? { ok: false, refusal } : { ok: true, options };
}

/*
 * The apply's SQL, built from each table's entry. Ids reach the database as
 * arrays of (organization, id) pairs; no text value is ever selected.
 */
const quote = (key) => `'${key}'`;
// The planned rows, matched on organization and id (the primary key, or part of it).
const plannedRows = (spec, orgs, ids) => `(organization_id, ${spec.id}) in (select * from unnest(${orgs}::text[], ${ids}::${spec.idType}[]))`;
const summaryIsCopy = (spec) => `coalesce(summary = $1 || (${spec.column}->>'file_name'), false)`;
// The keys replaced, in a fixed order; intake_cases adds 'summary' when its summary was the copy.
function fieldsSql(spec, alias, copy) {
  const c = `${alias}${spec.column}`;
  return [
    ...spec.keys.map((key) => `case when ${c} ? ${quote(key)} then '["${key}"]'::jsonb else '[]'::jsonb end`),
    ...(spec.summary ? [`case when ${copy} then '["summary"]'::jsonb else '[]'::jsonb end`] : []),
  ].join(' || ');
}

// Params: [...spec.params, organizations, ids, marker, redacted_at (jsonb tables only)].
function updateSql(spec) {
  const n = spec.params.length;
  const [orgs, ids, marker, at] = [n + 1, n + 2, n + 3, n + 4].map((i) => `$${i}`);
  const where = `where ${plannedRows(spec, orgs, ids)}
          and ${spec.scope}`;
  if (!spec.column) return `update ${spec.table} set ${spec.keys[0]} = ${marker}::text ${where}`;
  const c = spec.column;
  const replaced = spec.keys.map((key) => `case when ${c} ? ${quote(key)} then jsonb_build_object(${quote(key)}, ${marker}::text) else '{}'::jsonb end`).join(' || ');
  const summary = spec.summary ? `,
          summary = case when ${summaryIsCopy(spec)} then $1::text || ${marker}::text else summary end` : '';
  return `update ${spec.table}
      set ${c} = ${c} || ${replaced}
            || jsonb_build_object('redacted_at', ${at}::text, 'redacted_fields', ${fieldsSql(spec, '', summaryIsCopy(spec))})${summary}
    ${where}`;
}

// Every column but the copies, and every key of the jsonb but the copied ones,
// hashed inside the database (the text never leaves it). After the update the
// two stamps are left out too; any other key or column changed, or a
// redacted_fields the row already held overwritten, makes the hashes differ.
function keptSql(spec, after) {
  const dropped = (keys) => keys.map((key) => ` - ${quote(key)}`).join('');
  const columns = `(to_jsonb(t)${dropped([spec.column ?? spec.keys[0], ...(spec.summary ? ['summary'] : [])])})::text`;
  if (!spec.column) return `md5(${columns})`;
  return `md5(${columns} || (t.${spec.column}${dropped([...spec.keys, ...(after ? ['redacted_at', 'redacted_fields'] : [])])})::text)`;
}

const keptBeforeSql = (spec) => `select t.organization_id as org, t.${spec.id}::text as id, ${keptSql(spec, false)} as h${spec.summary ? ', md5(t.summary) as s' : ''}
     from ${spec.table} t where ${plannedRows(spec, '$1', '$2')}`;

// Params: [before rows as json, marker, redacted_at (jsonb tables), summary prefix (intake_cases)].
function endStateSql(spec) {
  const c = spec.column ? `t.${spec.column}` : null;
  const textLeft = c
    ? spec.keys.map((key) => `(${c} ? ${quote(key)} and ${c}->>${quote(key)} is distinct from $2)`).join(' or ')
    : `t.${spec.keys[0]} is distinct from $2`;
  const checks = [
    `count(*) filter (where t.${spec.id} is null)::int as missing`,
    `count(*) filter (where ${textLeft})::int as text_left`,
    `count(*) filter (where b.h is distinct from ${keptSql(spec, true)})::int as other_changed`,
    ...(c ? [
      `count(*) filter (where ${c}->>'redacted_at' is distinct from $3)::int as wrong_stamp`,
      `count(*) filter (where ${c}->'redacted_fields' is distinct from ${fieldsSql(spec, 't.', 'b.copy')})::int as wrong_fields`,
    ] : []),
    ...(spec.summary ? [
      `count(*) filter (where case when b.copy then t.summary is distinct from $4::text || $2::text else md5(t.summary) is distinct from b.s end)::int as wrong_summary`,
    ] : []),
  ];
  return `with b as (select * from jsonb_to_recordset($1::jsonb) as x(org text, id text, h text, s text, copy boolean))
   select ${checks.join(',\n          ')}
     from b left join ${spec.table} t on t.organization_id = b.org and t.${spec.id}::text = b.id`;
}

/**
 * The report, or the apply. `client` has pg's `query(text, values)` shape; the
 * caller owns connecting and ending it. Returns { status: 'refused' | 'report'
 * | 'nothing-to-redact' | 'applied', ... }; throws (after rolling back) on an
 * unexpected database error.
 */
export async function redactIntakeFileNameCopies(client, options = {}, { log = defaultLog } = {}) {
  const refusal = validateCopiesOptions(options);
  if (refusal) {
    log('refused', refusal);
    return { status: 'refused', ...refusal };
  }
  const apply = options.apply === true;
  let open = false;

  async function refuseInside(reason, detail = {}) {
    await client.query('rollback');
    open = false;
    log('refused', { reason, ...detail });
    return { status: 'refused', reason, ...detail };
  }

  try {
    // One snapshot for every table, so the counts and the fingerprint describe one moment.
    await client.query(apply ? 'begin transaction isolation level repeatable read' : 'begin transaction isolation level repeatable read, read only');
    open = true;
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '5min'");
    const plan = await readCopiesPlan(client, { lock: apply });
    const total = Object.values(plan.counts).reduce((sum, counts) => sum + counts.to_redact, 0);
    if (!apply) {
      await client.query('rollback');
      open = false;
      log('report', {
        mode: 'report',
        plan_fingerprint: plan.fingerprint,
        tables: plan.counts,
        stored_paths_outside_quarantine: plan.storedPaths,
        note: `${total === 0 ? 'nothing to redact' : 'report only: nothing was written'}; stored paths are counted, never changed`,
      });
      return { status: 'report', plan_fingerprint: plan.fingerprint, tables: plan.counts, stored_paths_outside_quarantine: plan.storedPaths };
    }

    log('plan', { mode: 'apply', plan_fingerprint: plan.fingerprint, tables: plan.counts, stored_paths_outside_quarantine: plan.storedPaths });
    // The reviewed report is the plan Jason approved; anything changed since
    // changes the fingerprint and stops here, before any write.
    if (plan.fingerprint !== options.expectFingerprint) {
      return await refuseInside('PLAN_FINGERPRINT_MISMATCH', { expected: options.expectFingerprint, actual: plan.fingerprint });
    }
    if (total === 0) {
      await client.query('rollback');
      open = false;
      log('nothing-to-redact', { plan_fingerprint: plan.fingerprint });
      return { status: 'nothing-to-redact', plan_fingerprint: plan.fingerprint };
    }

    const redactedAt = (await client.query(
      `select to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`,
    )).rows[0].at;
    const rowsRedacted = {};
    const mismatches = [];
    for (const table of TABLE_NAMES) {
      const spec = TABLES[table];
      const planned = plan.rows[table];
      rowsRedacted[table] = 0;
      if (planned.length === 0) continue;
      const orgs = planned.map((row) => row.org);
      const ids = planned.map((row) => row.id);
      const before = (await client.query(keptBeforeSql(spec), [orgs, ids])).rows;
      const copy = new Map(planned.map((row) => [`${row.org}\u0000${row.id}`, row.summary_is_copy === true]));
      const beforeRows = before.map((row) => ({ ...row, copy: copy.get(`${row.org}\u0000${row.id}`) ?? false }));
      // The selection is restated on the update itself, so a planned row that no
      // longer matches is not touched -- and the count check catches it.
      const updated = (await client.query(updateSql(spec), [...spec.params, orgs, ids, REDACTION_MARKER, ...(spec.column ? [redactedAt] : [])])).rowCount ?? 0;
      if (updated !== planned.length) return await refuseInside('UPDATE_COUNT_MISMATCH', { table, planned: planned.length, updated });
      rowsRedacted[table] = updated;
      const params = [JSON.stringify(beforeRows), REDACTION_MARKER, ...(spec.column ? [redactedAt] : []), ...(spec.summary ? [CASE_SUMMARY_PREFIX] : [])];
      const check = (await client.query(endStateSql(spec), params)).rows[0];
      if (before.length !== planned.length) mismatches.push(`${table}.rows_not_found=${planned.length - before.length}`);
      for (const [name, value] of Object.entries(check)) if (Number(value) !== 0) mismatches.push(`${table}.${name}=${value}`);
    }
    const after = await readCopiesPlan(client);
    for (const table of TABLE_NAMES) {
      if (after.counts[table].to_redact !== 0) mismatches.push(`${table}.left_in_scope=${after.counts[table].to_redact}`);
    }
    if (mismatches.length > 0) return await refuseInside('END_STATE_MISMATCH', { mismatches });

    // One record in each affected organization's own trail: counts and the fingerprint, no ids, no text.
    const byOrganization = new Map();
    for (const table of TABLE_NAMES) {
      for (const row of plan.rows[table]) {
        const entry = byOrganization.get(row.org) ?? Object.fromEntries(TABLE_NAMES.map((name) => [name, 0]));
        entry[table] += 1;
        byOrganization.set(row.org, entry);
      }
    }
    for (const [organizationId, counts] of [...byOrganization].sort(([a], [b]) => byText(a, b))) {
      await client.query(
        `insert into pilot.audit_events (event_type, organization_id, entity_type, entity_id, details)
         values ($1, $2, $3, $2, $4::jsonb)`,
        [AUDIT_EVENT_TYPE, organizationId, AUDIT_ENTITY_TYPE, JSON.stringify({
          plan_fingerprint: plan.fingerprint,
          selection: SELECTION,
          redacted_at: redactedAt,
          rows_redacted: counts,
          ruling: RULING,
        })],
      );
    }

    await client.query('commit');
    open = false;
    log('completed', { mode: 'apply', plan_fingerprint: plan.fingerprint, rows_redacted: rowsRedacted, organizations: byOrganization.size });
    return { status: 'applied', plan_fingerprint: plan.fingerprint, rows_redacted: rowsRedacted, organizations: byOrganization.size, redacted_at: redactedAt };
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

/** Exit status: 0 for a report, an apply, or an apply with nothing to redact; 1 otherwise. */
export function exitCodeFor(result) {
  return ['report', 'applied', 'nothing-to-redact'].includes(result.status) ? 0 : 1;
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
