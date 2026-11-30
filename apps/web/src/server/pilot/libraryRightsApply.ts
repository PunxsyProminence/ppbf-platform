/**
 * R8 rights apply: applies the R8P rights classes to the platform shelf
 * (`__platform__`), one locked transaction under a reviewed plan.
 *
 * WHAT IT APPLIES. R8P table 1 (`RIGHTS_LIST_FILE`), read from the repository
 * and refused unless its sha256 starts with `RIGHTS_LIST_SHA256_16`
 * (OD-2026-11-29-004: "The R8 build lane takes R8P's four CSVs as input and
 * applies them"), with App Overwatch's three rulings applied here:
 *   Q-R8P-1 A  NC on an unspecified version -> licensed_excerpt_only; CC BY on
 *              an unspecified version stays unknown.
 *   Q-R8P-2 A  src_5c6fe7cddf1e00f7 (CDC 1998 MMWR) -> open_licence.
 *   Q-R8P-3 A  src_7a6aabe26bab77e9 -> licensed_excerpt_only.
 * The ruled list must count RULED_COUNTS (242 / 75 / 663, r8p-verification
 * section 3d) or nothing is read from the database. R8P table 2, the 13
 * federal works checked one at a time (OD-2026-11-29-002 Q3), is pinned too and
 * must agree with table 1 row for row.
 *
 * WHAT IT WRITES. Only `unknown` -> `open_licence` / `licensed_excerpt_only`.
 * A listed source whose value is already something else is a CONFLICT and
 * blocks the apply: a person's earlier call is never overwritten (Q-R8-3 A on
 * PR #2285). A copy on the platform shelf (metadata.copied_from_source_id names
 * a listed id) takes its original's class (OD-2026-11-29-002 Q4; Q-R8-2 A);
 * copies in a gym's organization are counted, never changed. A listed id the
 * shelf does not hold is `missing`, and blocks unless the run allows missing
 * rows (`allowMissing`: staging, which may lack rows production holds).
 *
 * HOW. A dry run prints the plan and its fingerprint. An apply needs the
 * phrase and that fingerprint; in one transaction it locks the sources table
 * against other writers, locks every planned row, re-plans, refuses on any
 * difference before its first write, writes, emits the screen's own
 * SHADOW_LIBRARY_SOURCE_RIGHTS_SET event per change, re-plans again and rolls
 * back unless every row now reads complete.
 *
 * WHICH SHELF. The caller names the organization (the script passes the
 * platform shelf, `__platform__`; scripts sit outside the in-app sweep of
 * platformLibraryWriteScope.convention.test.ts). This module never names it:
 * it requires the actor to be the platform owner, and assertImportActor
 * refuses the platform owner on every gym's shelf, so the platform shelf is the
 * only one a run can reach.
 *
 * NO FREE TEXT IN LOGS. Ids, classes, statuses and counts only.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import type { PoolClient } from 'pg';

import { assertImportActor, type ImportActor } from './contentImport/actor';
import { readCsv } from './contentImport/csv';
import { withPoolClient, withTransaction } from './db';
import { emitShadowEvent } from './shadowEvents';
import { requireEvidenceReviewer } from './shadowLibrary';
import type { PilotRole } from './contracts';

export const RIGHTS_LIST_FILE = 'docs/research/claude-science/2026-11-29-r8p-rights-list-and-crosswalk-1-rights-list.csv';
export const RIGHTS_LIST_SHA256_16 = '6a739108f8ef50f4';
export const FEDERAL_WORKS_FILE = 'docs/research/claude-science/2026-11-29-r8p-rights-list-and-crosswalk-2-federal-works.csv';
export const FEDERAL_WORKS_SHA256_16 = 'fe65f915473050ba';
export const FEDERAL_COUNTS = Object.freeze({ open_licence: 9, unknown: 4 });
export const CONFIRM_PHRASE = 'APPLY LIBRARY RIGHTS';
export const RULED_COUNTS = Object.freeze({ open_licence: 242, licensed_excerpt_only: 75, unknown: 663 });

const RULE_UNSPECIFIED_VERSION = 'not covered: licence on unspecified version (App Overwatch to decide)';
const Q_R8P_2_OPEN = 'src_5c6fe7cddf1e00f7';
const Q_R8P_3_EXCERPT_ONLY = 'src_7a6aabe26bab77e9';
const SEED_ID = /^src_[0-9a-f]{16}$/;

export type RuledClass = keyof typeof RULED_COUNTS;
export type RulingBasis = 'r8p' | 'Q-R8P-1 A' | 'Q-R8P-2 A' | 'Q-R8P-3 A';
export interface RuledRight { sourceId: string; target: RuledClass; basis: RulingBasis }

export class RightsApplyRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'RightsApplyRefusal';
  }
}

const isRuledClass = (value: string): value is RuledClass => Object.hasOwn(RULED_COUNTS, value);

function readPinnedCsv(file: string, expectedSha256_16: string, label: string) {
  const bytes = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  if (hash !== expectedSha256_16) {
    throw new RightsApplyRefusal('RIGHTS_LIST_CHANGED', `the ${label} hashes to ${hash}, not the pinned ${expectedSha256_16}`);
  }
  const table = readCsv(bytes.toString('utf8'));
  if (table.problems.length > 0) throw new RightsApplyRefusal('RIGHTS_LIST_UNREADABLE', `${label}: ${table.problems[0].message}`);
  const col = (name: string) => {
    const index = table.header.indexOf(name);
    if (index < 0) throw new RightsApplyRefusal('RIGHTS_LIST_UNREADABLE', `${label}: no ${name} column`);
    return index;
  };
  return { table, col };
}

export interface RightsInputs { rightsListFile: string; federalWorksFile: string }
export const PINS = Object.freeze({ rightsList: RIGHTS_LIST_SHA256_16, federalWorks: FEDERAL_WORKS_SHA256_16 });

/**
 * Table 1 with the rulings applied, checked against table 2. Refuses a file
 * that is not the pinned one, a federal row that disagrees, or counts that differ.
 */
export function loadRuledRightsList(inputs: RightsInputs, pins: { rightsList: string; federalWorks: string } = PINS): RuledRight[] {
  const { table, col } = readPinnedCsv(inputs.rightsListFile, pins.rightsList, 'rights list');
  const [idCol, classCol, ruleCol, licenceCol] = ['seed_source_id', 'proposed_class', 'rule_applied', 'licence_type'].map(col);

  const seen = new Set<string>();
  const rows = table.records.map(({ cells }): RuledRight => {
    const sourceId = cells[idCol];
    if (!SEED_ID.test(sourceId) || seen.has(sourceId)) {
      throw new RightsApplyRefusal('RIGHTS_LIST_UNREADABLE', `bad or repeated seed_source_id ${JSON.stringify(sourceId)}`);
    }
    seen.add(sourceId);
    if (sourceId === Q_R8P_2_OPEN) return { sourceId, target: 'open_licence', basis: 'Q-R8P-2 A' };
    if (sourceId === Q_R8P_3_EXCERPT_ONLY) return { sourceId, target: 'licensed_excerpt_only', basis: 'Q-R8P-3 A' };
    if (cells[ruleCol] === RULE_UNSPECIFIED_VERSION) {
      return { sourceId, target: /\bNC\b/.test(cells[licenceCol]) ? 'licensed_excerpt_only' : 'unknown', basis: 'Q-R8P-1 A' };
    }
    const proposed = cells[classCol];
    if (!isRuledClass(proposed)) throw new RightsApplyRefusal('RIGHTS_LIST_UNREADABLE', `${sourceId} has class ${JSON.stringify(proposed)}`);
    return { sourceId, target: proposed, basis: 'r8p' };
  });

  // Table 2: the 13 federal works, each one table 1 row with the same class,
  // and exactly the table 1 rows whose rule is a federal check.
  const federal = readPinnedCsv(inputs.federalWorksFile, pins.federalWorks, 'federal works list');
  const [fedIdCol, fedResultCol] = ['seed_source_id', 'result'].map(federal.col);
  const proposedById = new Map(table.records.map(({ cells }) => [cells[idCol], cells[classCol]]));
  const federalIds = new Set<string>();
  for (const { cells } of federal.table.records) {
    const [sourceId, result] = [cells[fedIdCol], cells[fedResultCol]];
    if (proposedById.get(sourceId) !== result || federalIds.has(sourceId)) {
      throw new RightsApplyRefusal('FEDERAL_LIST_DISAGREES', `${sourceId}: federal result ${JSON.stringify(result)}, rights list ${JSON.stringify(proposedById.get(sourceId) ?? null)}`);
    }
    federalIds.add(sourceId);
  }
  const federalRuleIds = table.records.filter(({ cells }) => cells[ruleCol].startsWith('US federal')).map(({ cells }) => cells[idCol]);
  if (federalRuleIds.length !== federalIds.size || federalRuleIds.some((id) => !federalIds.has(id))) {
    throw new RightsApplyRefusal('FEDERAL_LIST_DISAGREES', `${federalRuleIds.length} federal rows in the rights list, ${federalIds.size} in the federal works list`);
  }
  for (const [result, expected] of Object.entries(FEDERAL_COUNTS)) {
    const count = federal.table.records.filter(({ cells }) => cells[fedResultCol] === result).length;
    if (count !== expected) throw new RightsApplyRefusal('FEDERAL_LIST_DISAGREES', `${result}: ${count} federal works, expected ${expected}`);
  }

  for (const target of Object.keys(RULED_COUNTS) as RuledClass[]) {
    const count = rows.filter((row) => row.target === target).length;
    if (count !== RULED_COUNTS[target]) {
      throw new RightsApplyRefusal('RULED_COUNTS_MISMATCH', `${target}: ${count}, expected ${RULED_COUNTS[target]}`);
    }
  }
  return rows;
}

export type RightsRowStatus = 'set' | 'complete' | 'stays-unknown' | 'conflict' | 'missing';

export interface RightsPlanRow {
  sourceId: string;
  /** The listed id this row is a platform-shelf copy of, or null for a listed row. */
  copyOf: string | null;
  target: RuledClass;
  basis: RulingBasis;
  current: string | null;
  sourceStatus: string | null;
  status: RightsRowStatus;
}

export interface RightsPlan {
  target: string;
  organizationId: string;
  actorAccountId: string;
  inputSha256_16: string;
  /** Whether `missing` rows are allowed (staging); otherwise they block. */
  allowMissing: boolean;
  rows: RightsPlanRow[];
  copiesElsewhere: number;
  blocked: boolean;
  fingerprint: string;
}

function rowStatus(current: string | null, target: RuledClass): RightsRowStatus {
  if (current === null) return 'missing';
  if (current === target) return target === 'unknown' ? 'stays-unknown' : 'complete';
  return current === 'unknown' ? 'set' : 'conflict';
}

export function rightsPlanFingerprint(plan: Omit<RightsPlan, 'fingerprint'>): string {
  const rows = plan.rows.map((row) => [row.sourceId, row.copyOf, row.current, row.target, row.basis, row.sourceStatus, row.status]);
  const fields = [plan.target, plan.organizationId, plan.actorAccountId, 'rights', plan.inputSha256_16, plan.allowMissing, rows, plan.copiesElsewhere];
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify(fields), 'utf8').digest('hex')}`;
}

interface ShelfRow { source_id: string; rights_status: string; status: string; copied_from: string | null }

export async function buildRightsPlan(client: PoolClient, input: {
  target: string;
  organizationId: string;
  actorAccountId: string;
  list: RuledRight[];
  allowMissing: boolean;
  inputSha256_16?: string;
  lock?: boolean;
}): Promise<RightsPlan> {
  const { organizationId } = input;
  const ids = input.list.map((row) => row.sourceId);
  const shelf = await client.query<ShelfRow>(
    `select source_id, rights_status, status, metadata->>'copied_from_source_id' as copied_from
       from pilot.shadow_library_sources
      where organization_id = $1
        and (source_id = any($2::text[]) or metadata->>'copied_from_source_id' = any($2::text[]))
      order by source_id
      ${input.lock ? 'for update' : ''}`,
    [organizationId, ids],
  );
  const byId = new Map(shelf.rows.map((row) => [row.source_id, row]));
  const listed = new Set(ids);

  const planRow = (entry: RuledRight, found: ShelfRow | undefined, copyOf: string | null): RightsPlanRow => ({
    sourceId: found?.source_id ?? entry.sourceId,
    copyOf,
    target: entry.target,
    basis: entry.basis,
    current: found?.rights_status ?? null,
    sourceStatus: found?.status ?? null,
    status: rowStatus(found?.rights_status ?? null, entry.target),
  });
  const rows = input.list.map((entry) => planRow(entry, byId.get(entry.sourceId), null));
  const byListed = new Map(input.list.map((entry) => [entry.sourceId, entry]));
  for (const copy of shelf.rows.filter((row) => !listed.has(row.source_id) && row.copied_from !== null)) {
    rows.push(planRow(byListed.get(copy.copied_from as string) as RuledRight, copy, copy.copied_from));
  }

  const elsewhere = await client.query<{ n: string }>(
    `select count(*)::text as n from pilot.shadow_library_sources
      where organization_id <> $1 and metadata->>'copied_from_source_id' = any($2::text[])`,
    [organizationId, ids],
  );
  const withoutFingerprint = {
    target: input.target,
    organizationId,
    actorAccountId: input.actorAccountId,
    inputSha256_16: input.inputSha256_16 ?? `${RIGHTS_LIST_SHA256_16}+${FEDERAL_WORKS_SHA256_16}`,
    allowMissing: input.allowMissing,
    rows,
    copiesElsewhere: Number(elsewhere.rows[0].n),
    blocked: rows.some((row) => row.status === 'conflict' || (row.status === 'missing' && !input.allowMissing)),
  };
  return { ...withoutFingerprint, fingerprint: rightsPlanFingerprint(withoutFingerprint) };
}

export function countRightsPlan(plan: RightsPlan): Record<string, number> {
  const count = (test: (row: RightsPlanRow) => boolean) => plan.rows.filter(test).length;
  return {
    listed: count((row) => row.copyOf === null),
    set_open_licence: count((row) => row.status === 'set' && row.target === 'open_licence'),
    set_licensed_excerpt_only: count((row) => row.status === 'set' && row.target === 'licensed_excerpt_only'),
    complete: count((row) => row.status === 'complete'),
    stays_unknown: count((row) => row.status === 'stays-unknown'),
    conflict: count((row) => row.status === 'conflict'),
    missing: count((row) => row.status === 'missing'),
    found_archived: count((row) => row.sourceStatus !== null && row.sourceStatus !== 'active'),
    copies_on_platform: count((row) => row.copyOf !== null),
    copies_elsewhere_counted_only: plan.copiesElsewhere,
  };
}

/** The plan as log lines: ids, classes, statuses and counts. stays-unknown rows are counted, not listed. */
export function describeRightsPlan(plan: RightsPlan): string[] {
  const lines = [
    `target: ${plan.target}`,
    `organization_id: ${plan.organizationId}`,
    `actor_account_id: ${plan.actorAccountId}`,
    `inputs_sha256_16: ${plan.inputSha256_16}`,
    `allow_missing: ${plan.allowMissing}`,
    `ruled: open_licence ${RULED_COUNTS.open_licence}, licensed_excerpt_only ${RULED_COUNTS.licensed_excerpt_only}, unknown ${RULED_COUNTS.unknown}`,
  ];
  for (const [key, value] of Object.entries(countRightsPlan(plan))) lines.push(`${key}: ${value}`);
  for (const row of plan.rows) {
    if (row.status === 'stays-unknown') continue;
    const copy = row.copyOf ? ` (copy of ${row.copyOf})` : '';
    const archived = row.sourceStatus && row.sourceStatus !== 'active' ? ` [${row.sourceStatus}]` : '';
    lines.push(`- ${row.sourceId}${copy}: ${row.status} ${row.current ?? 'not on shelf'} -> ${row.target} (${row.basis})${archived}`);
  }
  lines.push(`blocked: ${plan.blocked}`);
  lines.push(`plan_fingerprint: ${plan.fingerprint}`);
  return lines;
}

export interface RightsApplyOptions {
  /** hostname/database of the declared write target; part of the fingerprint. */
  target: string;
  /** The platform shelf (__platform__); any other organization is refused. */
  organizationId: string;
  actorAccountId: string;
  inputs: RightsInputs;
  /** Allow listed ids the shelf does not hold (staging). Off, a missing row blocks. */
  allowMissing: boolean;
  apply: boolean;
  confirm?: string;
  expectedFingerprint?: string;
  log: (line: string) => void;
}

export interface RightsApplyResult { plan: RightsPlan; written: number }

/**
 * A dry run's reads, in one READ ONLY transaction that is always rolled back,
 * so Postgres itself refuses any write a dry run could attempt. Also used by
 * libraryR8Registration.ts.
 */
export async function withReadOnly<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withPoolClient(async (client) => {
    await client.query('begin read only');
    let result: T;
    try {
      result = await fn(client);
    } catch (error) {
      // Keep the reason the read failed, not a failed rollback's.
      await client.query('rollback').catch(() => undefined);
      throw error;
    }
    await client.query('rollback');
    return result;
  });
}

/** The platform owner, holding a reviewer role, on the shelf named; anything else refuses. Also used by libraryR8Registration.ts. */
export async function resolvePlatformReviewer(client: PoolClient, organizationId: string, accountId: string): Promise<ImportActor> {
  const actor = await assertImportActor(client, organizationId, accountId);
  if (!actor.isPlatformOwner) {
    throw new RightsApplyRefusal('NOT_PLATFORM_SHELF', `the rights apply runs on the platform shelf only, by the platform owner; '${organizationId}' is a gym's shelf`);
  }
  try {
    requireEvidenceReviewer(actor.role as PilotRole);
  } catch {
    throw new RightsApplyRefusal('ACTOR_NOT_REVIEWER', `'${accountId}' has role ${actor.role}; setting rights is the reviewer tier's call`);
  }
  return actor;
}

export async function runRightsApply(options: RightsApplyOptions): Promise<RightsApplyResult> {
  const actorAccountId = options.actorAccountId.trim();
  const organizationId = options.organizationId.trim();
  if (!organizationId) throw new RightsApplyRefusal('MISSING_ORGANIZATION_ID', 'organization_id is required');
  if (!actorAccountId) throw new RightsApplyRefusal('MISSING_ACTOR_ACCOUNT_ID', 'actor account_id is required');
  if (options.apply) {
    if (options.confirm !== CONFIRM_PHRASE) {
      throw new RightsApplyRefusal('CONFIRM_PHRASE_MISMATCH', `apply needs the confirm phrase ${CONFIRM_PHRASE} exactly`);
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(options.expectedFingerprint ?? '')) {
      throw new RightsApplyRefusal('MISSING_EXPECTED_FINGERPRINT', 'apply needs the plan_fingerprint printed by the dry run you reviewed');
    }
  }
  const list = loadRuledRightsList(options.inputs);
  const { allowMissing } = options;

  if (!options.apply) {
    const plan = await withReadOnly(async (client) => {
      const actor = await resolvePlatformReviewer(client, organizationId, actorAccountId);
      options.log(`actor_role: ${actor.role}`);
      return buildRightsPlan(client, { target: options.target, organizationId, actorAccountId, list, allowMissing });
    });
    for (const line of describeRightsPlan(plan)) options.log(line);
    options.log('mode: dry-run (nothing written)');
    options.log(JSON.stringify({ event: 'library_rights.dry-run', plan_fingerprint: plan.fingerprint, blocked: plan.blocked, counts: countRightsPlan(plan) }));
    return { plan, written: 0 };
  }

  const outcome = await withTransaction(async (client) => {
    await client.query(`set local lock_timeout = '10s'`);
    // No other transaction writes a Library source until this one commits
    // (Codex P2 on #2287). Row locks cannot stop a platform copy appearing, or a
    // row's copied_from_source_id changing, after the final check's snapshot,
    // and the copy writers (import-shadow-research.mjs,
    // pilot-rescope-library-baseline.mjs) take no lock on the original. SHARE ROW
    // EXCLUSIVE lets reads through and makes every insert, update and delete
    // wait: a copy either committed before this lock (and is in the plan) or is
    // written after this commit. One that copies its original's class (the
    // rescope) then reads the class written here; any other shows in the next
    // dry run. A writer already holding a source row lock that then writes can
    // deadlock with this; Postgres aborts one side, and nothing here is half
    // written. Held for the apply's seconds only; lock_timeout bounds the wait.
    await client.query('lock table pilot.shadow_library_sources in share row exclusive mode');
    const actor = await resolvePlatformReviewer(client, organizationId, actorAccountId);
    const plan = await buildRightsPlan(client, { target: options.target, organizationId, actorAccountId, list, allowMissing, lock: true });
    options.log(`actor_role: ${actor.role}`);
    for (const line of describeRightsPlan(plan)) options.log(line);
    if (plan.blocked) throw new RightsApplyRefusal('PLAN_BLOCKED', 'the plan has conflicts or missing sources; resolve them and dry-run again');
    if (plan.fingerprint !== options.expectedFingerprint) {
      throw new RightsApplyRefusal('PLAN_FINGERPRINT_MISMATCH', `this run's plan is ${plan.fingerprint}, not the reviewed ${options.expectedFingerprint}; dry-run again and review`);
    }
    let written = 0;
    for (const row of plan.rows.filter((candidate) => candidate.status === 'set')) {
      const updated = await client.query(
        `update pilot.shadow_library_sources set rights_status = $3, updated_at = now()
          where organization_id = $1 and source_id = $2 and rights_status = 'unknown'
          returning source_id`,
        [plan.organizationId, row.sourceId, row.target],
      );
      if (updated.rowCount !== 1) throw new RightsApplyRefusal('WRITE_MISSED', `${row.sourceId} was not unknown at write time`);
      await emitShadowEvent({
        organizationId: plan.organizationId,
        eventName: 'SHADOW_LIBRARY_SOURCE_RIGHTS_SET',
        entityType: 'shadow_library_source',
        entityId: row.sourceId,
        actorAccountId: actor.accountId,
        actorRole: actor.role,
        payload: { rights_status_before: 'unknown', rights_status: row.target, via: 'library_rights_apply', basis: row.basis },
      }, client);
      written += 1;
    }
    const after = await buildRightsPlan(client, { target: options.target, organizationId, actorAccountId, list, allowMissing });
    const open = after.rows.filter((row) => row.status === 'set' || row.status === 'conflict');
    if (open.length > 0) throw new RightsApplyRefusal('POSTCONDITION_FAILED', `${open.length} row(s) did not read complete after the writes`);
    return { plan, written };
  });
  options.log(`applied: ${outcome.written} source(s) set; every listed source found now reads its class`);
  options.log(JSON.stringify({ event: 'library_rights.applied', plan_fingerprint: outcome.plan.fingerprint, written: outcome.written, counts: countRightsPlan(outcome.plan) }));
  return { plan: outcome.plan, written: outcome.written };
}
