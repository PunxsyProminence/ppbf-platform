/**
 * R8 source registration: registers on the platform shelf the 85 sources the
 * Backbone passages cite that the shelf does not hold, one locked transaction
 * under a reviewed plan (lane R8, R8-2; plan docs/current/R8_LICENSED_EXCERPTS_PLAN.md).
 *
 * WHAT IT REGISTERS. R8P table 4 (`REGISTER_LIST_FILE`), refused unless its
 * sha256 starts with `REGISTER_LIST_SHA256_16` (OD-2026-11-29-004: the lane
 * "takes R8P's four CSVs as input"). ACSM 2021 is listed twice (catalog and
 * record key, one DOI) and is registered once (Q-R8PV-1 A). The USA Boxing 2026
 * rule book is the shelf's seed source src_7bf263ff361fe0e5 and is not
 * registered (SEED_EQUIVALENTS; Q-R8-8 A on #2294). Classes as table 4 gives
 * them, with Q-R8P-1 A for an NC licence on an unspecified version
 * (-> licensed_excerpt_only): 27 / 9 / 49, or nothing is read from the database.
 * Type and tier (Q-R8-4 A on #2285): ACSM 2021 clinical_guideline 1; 58 Pa. Code
 * ch. 21 governing_body 1; of the 83 record sources, the two Boxing Canada
 * documents governing_body 3 and the 81 papers peer_reviewed 3, each with
 * metadata.tier_basis "registration default".
 *
 * IDS ARE FIXED: `source_r8_` + sha256("r8-registration:" + key)[:16]. The excerpt
 * converter runs offline and one container serves staging and production, so a
 * source's id must be the same on both; the screen's `source_<uuid>` would not be.
 * Not `src_`: that prefix marks the seed research corpus to
 * pilot-approve-library-baseline.mjs and pilot-check-library-scope.mjs, and the
 * evidence review route accepts `source_` as it does the screen's own sources.
 *
 * WHAT IT WRITES. New sources only, with the screen's columns, review states at
 * their defaults (pending review, as a screen registration) and the screen's
 * SHADOW_LIBRARY_SOURCE_CREATED event. A source whose id is already held with
 * other fields is a CONFLICT and blocks. DOI and PMID are both kept in metadata,
 * so either one finds the paper on the shelf (Codex finding 3 on #2285). A
 * source with no DOI or PMID cannot be checked by code: the plan marks it "no
 * identifier", and a person checks it by title.
 *
 * ALREADY ON THE SHELF (R8-5). Production's shelf held two of these papers under
 * ids the screen minted (register dry run 46726187044). A source whose fixed id
 * is not held, and whose DOI or PMID exactly one shelf source carries -- active,
 * holding the identifier the excerpt files name the paper by
 * (registrationReference) and no other DOI or PMID -- is ON_SHELF: nothing is
 * registered, it does not block, and the plan names the held id. The held
 * source's rights are left as they are unless they are `unknown` and the R8
 * class is higher; then it, and its copies on the platform shelf, take the class
 * through the rights apply's own plan (buildRightsPlan; Q-R8-2 A), with the
 * screen's SHADOW_LIBRARY_SOURCE_RIGHTS_SET event. Any other match (two sources,
 * another DOI or PMID, archived, not by that identifier, or one source that two
 * listed papers both find) is a CONFLICT.
 *
 * WHICH SHELF: as libraryRightsApply.ts, the caller names it and the actor must
 * be the platform owner (resolvePlatformReviewer).
 *
 * NO FREE TEXT IN LOGS. Ids, keys, classes, types, tiers, statuses and counts;
 * titles go to the database, not the log.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import type { PoolClient } from 'pg';

import { readCsv } from './contentImport/csv';
import { withTransaction } from './db';
import { buildRightsPlan, RightsApplyRefusal, resolvePlatformReviewer, withReadOnly, type RightsPlanRow, type RuledClass } from './libraryRightsApply';
import { emitShadowEvent } from './shadowEvents';
import { PUBLICATION_IDENTIFIERS_SQL, publicationIdentifiers } from './shadowPublicationKey';
import { writeShadowTelemetryEvent } from './shadowTelemetry';

export const REGISTER_LIST_FILE = 'docs/research/claude-science/2026-11-29-r8p-rights-list-and-crosswalk-4-sources-to-register.csv';
export const REGISTER_LIST_SHA256_16 = 'db9877b40470a057';
export const REGISTER_CONFIRM_PHRASE = 'REGISTER LIBRARY SOURCES';
export const REGISTER_COUNTS = Object.freeze({ open_licence: 27, licensed_excerpt_only: 9, unknown: 49 });
/**
 * Table 4 keys the shelf already holds as a seed source, by a person's check
 * (Q-R8-8 A on #2294): not registered; the converter writes their passages to
 * the seed id. R8P matched by DOI and PMID only, and these have neither.
 */
export const SEED_EQUIVALENTS = Object.freeze<Record<string, string>>({ 'EXT-USAB-RB2026': 'src_7bf263ff361fe0e5' });
export const TIER_BASIS_DEFAULT = 'registration default';

const RULE_UNSPECIFIED_VERSION = 'not covered: licence on unspecified version (App Overwatch to decide)';
const ACSM_KEY = 'EXT-ACSM-2021';
const ACSM_RECORD_KEY = 'doi:10.1249/jsr.0000000000000831';
/** Q-R8-4 A: the three catalog sources by their key. */
const CATALOG = Object.freeze<Record<string, { sourceType: string; authorityTier: number }>>({
  [ACSM_KEY]: { sourceType: 'clinical_guideline', authorityTier: 1 },
  'EXT-PA-58-21': { sourceType: 'governing_body', authorityTier: 1 },
});
const BOXING_CANADA = Object.freeze(['sid:BC-CI-2018', 'sid:BC-IB-2024']);

type RegisterClass = keyof typeof REGISTER_COUNTS;
export interface Registration {
  sourceKey: string;
  sourceId: string;
  title: string;
  sourceType: string;
  authorityTier: number;
  url: string | null;
  rightsStatus: RegisterClass;
  basis: 'r8p' | 'Q-R8P-1 A';
  metadata: Record<string, string>;
}

export function registrationSourceId(sourceKey: string): string {
  return `source_r8_${crypto.createHash('sha256').update(`r8-registration:${sourceKey}`, 'utf8').digest('hex').slice(0, 16)}`;
}

const isClass = (value: string): value is RegisterClass => Object.hasOwn(REGISTER_COUNTS, value);
const refuse = (message: string) => new RightsApplyRefusal('REGISTER_LIST_UNREADABLE', message);

/** Table 4, ACSM once, with Q-R8P-1 A and Q-R8-4 A applied. Refuses a changed file or other counts. */
export function loadRegistrations(file: string, expectedSha256_16 = REGISTER_LIST_SHA256_16): Registration[] {
  const bytes = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  if (hash !== expectedSha256_16) {
    throw new RightsApplyRefusal('RIGHTS_LIST_CHANGED', `the registration list hashes to ${hash}, not the pinned ${expectedSha256_16}`);
  }
  const table = readCsv(bytes.toString('utf8'));
  if (table.problems.length > 0) throw refuse(table.problems[0].message);
  const col = (name: string) => {
    const index = table.header.indexOf(name);
    if (index < 0) throw refuse(`no ${name} column`);
    return index;
  };
  const [keyCol, kindCol, doiCol, pmidCol, titleCol, classCol, ruleCol, licenceCol] =
    ['source_key', 'kind', 'doi', 'pmid', 'title', 'proposed_class', 'rule_applied', 'licence_type'].map(col);
  const rows = table.records.map(({ cells }) => cells);

  // Q-R8PV-1 A: the ACSM record row is the catalog source, by the same DOI and PMID.
  const acsm = rows.find((cells) => cells[keyCol] === ACSM_KEY);
  const acsmRecord = rows.find((cells) => cells[keyCol] === ACSM_RECORD_KEY);
  if (!acsm || !acsmRecord || acsm[doiCol] !== acsmRecord[doiCol] || acsm[pmidCol] !== acsmRecord[pmidCol]) {
    throw refuse('the two ACSM 2021 rows are not one work by DOI and PMID');
  }

  const seen = new Set<string>();
  for (const key of Object.keys(SEED_EQUIVALENTS)) {
    if (!rows.some((cells) => cells[keyCol] === key)) throw refuse(`${key} (a seed equivalent) is not in the list`);
  }
  const registrations = rows.filter((cells) => cells !== acsmRecord && !Object.hasOwn(SEED_EQUIVALENTS, cells[keyCol])).map((cells): Registration => {
    const sourceKey = cells[keyCol];
    const doi = cells[doiCol].trim().toLowerCase();
    const pmid = cells[pmidCol].trim();
    const title = cells[titleCol].trim();
    if (!sourceKey || seen.has(sourceKey) || !title) throw refuse(`bad or repeated source_key ${JSON.stringify(sourceKey)}`);
    seen.add(sourceKey);
    if (pmid && !/^\d+$/.test(pmid)) throw refuse(`${sourceKey}: pmid is not digits`);

    const catalog = CATALOG[sourceKey];
    const boxingCanada = BOXING_CANADA.includes(sourceKey);
    if ((cells[kindCol] === 'catalog') !== Boolean(catalog)) throw refuse(`${sourceKey}: kind ${cells[kindCol]} does not match the catalog list`);
    if (!catalog && !boxingCanada && !doi && !pmid) throw refuse(`${sourceKey}: a paper with no DOI or PMID`);

    let rightsStatus: RegisterClass;
    let basis: Registration['basis'] = 'r8p';
    if (cells[ruleCol] === RULE_UNSPECIFIED_VERSION) {
      rightsStatus = /\bNC\b/.test(cells[licenceCol]) ? 'licensed_excerpt_only' : 'unknown';
      basis = 'Q-R8P-1 A';
    } else if (isClass(cells[classCol])) {
      rightsStatus = cells[classCol] as RegisterClass;
    } else {
      throw refuse(`${sourceKey} has class ${JSON.stringify(cells[classCol])}`);
    }

    const metadata: Record<string, string> = { registered_by: 'r8_registration', backbone_source_key: sourceKey };
    if (doi) Object.assign(metadata, { doi });
    if (pmid) Object.assign(metadata, { pmid });
    if (doi || pmid) Object.assign(metadata, { identifier_kind: doi ? 'doi' : 'pmid', identifier: doi || pmid });
    if (!catalog) metadata.tier_basis = TIER_BASIS_DEFAULT;
    return {
      sourceKey,
      sourceId: registrationSourceId(sourceKey),
      title,
      sourceType: catalog?.sourceType ?? (boxingCanada ? 'governing_body' : 'peer_reviewed'),
      authorityTier: catalog?.authorityTier ?? 3,
      url: doi ? `https://doi.org/${doi}` : pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : null,
      rightsStatus,
      basis,
      metadata,
    };
  });

  if (BOXING_CANADA.some((key) => !seen.has(key)) || Object.keys(CATALOG).some((key) => !seen.has(key))) {
    throw refuse('a catalog or Boxing Canada source named by Q-R8-4 A is not in the list');
  }
  // No two registrations may name the same publication or URL.
  const identifiers = registrations.flatMap((entry) => [...identifiersOf(entry), ...(entry.url ? [`url:${entry.url}`] : [])]);
  if (new Set(identifiers).size !== identifiers.length) throw refuse('two registrations share a DOI, PMID or URL');
  for (const target of Object.keys(REGISTER_COUNTS) as RegisterClass[]) {
    const count = registrations.filter((entry) => entry.rightsStatus === target).length;
    if (count !== REGISTER_COUNTS[target]) throw new RightsApplyRefusal('RULED_COUNTS_MISMATCH', `${target}: ${count}, expected ${REGISTER_COUNTS[target]}`);
  }
  return registrations;
}

function identifiersOf(entry: Registration): string[] {
  return publicationIdentifiers({ source_id: entry.sourceId, url: entry.url, metadata: entry.metadata });
}

/**
 * The publication the excerpt files name this source by (R8-5): its DOI, else its
 * PMID, as publicationIdentifiers writes it; null for a source with neither, which
 * the files name by its fixed id. The loader resolves it on each target.
 */
export function registrationReference(entry: Registration): string | null {
  const identifiers = identifiersOf(entry);
  return identifiers.find((id) => id.startsWith('doi:')) ?? identifiers.find((id) => id.startsWith('pmid:')) ?? null;
}

export type RegistrationStatus = 'new' | 'complete' | 'on_shelf' | 'conflict';
export interface RegistrationPlanRow {
  sourceKey: string;
  sourceId: string;
  rightsStatus: string;
  sourceType: string;
  authorityTier: number;
  status: RegistrationStatus;
  /** The held source this one collides with, or why it conflicts. */
  conflict: string | null;
  /** No DOI or PMID: the duplicate check cannot run, so a person checks it by title. */
  noIdentifier: boolean;
  /** on_shelf: the source the shelf already holds this publication as, and its rights now. */
  heldAs: { sourceId: string; rights: string } | null;
}
export interface RegistrationPlan {
  target: string;
  organizationId: string;
  actorAccountId: string;
  rows: RegistrationPlanRow[];
  /** The R8 class onto on-shelf sources that are `unknown` (or already hold it), with their platform copies. */
  shelfRights: RightsPlanRow[];
  copiesElsewhere: number;
  blocked: boolean;
  fingerprint: string;
}

export function registrationPlanFingerprint(plan: Omit<RegistrationPlan, 'fingerprint'>): string {
  const rows = plan.rows.map((row) => [row.sourceKey, row.sourceId, row.rightsStatus, row.sourceType, row.authorityTier, row.status, row.conflict,
    row.noIdentifier, row.heldAs?.sourceId ?? null, row.heldAs?.rights ?? null]);
  const shelfRights = plan.shelfRights.map((row) => [row.sourceId, row.copyOf, row.current, row.target, row.basis, row.sourceStatus, row.status]);
  const fields = [plan.target, plan.organizationId, plan.actorAccountId, 'register', REGISTER_LIST_SHA256_16, rows, shelfRights, plan.copiesElsewhere];
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify(fields), 'utf8').digest('hex')}`;
}

interface HeldRow {
  source_id: string;
  organization_id: string;
  title: string;
  source_type: string;
  authority_tier: number;
  url: string | null;
  rights_status: string;
  status: string;
  metadata: Record<string, unknown> | null;
}

/**
 * The metadata keys this operation writes (loadRegistrations; a unit test holds
 * the two together). Review-state fields are a person's and are never compared.
 */
export const REGISTRATION_METADATA_KEYS = ['registered_by', 'backbone_source_key', 'doi', 'pmid', 'identifier_kind', 'identifier', 'tier_basis'] as const;

/**
 * The registration-owned fields on which a held row differs from its entry, by
 * name only. Archived, or an identifier changed or removed, is a difference
 * (Codex P2 on #2294): an archived source is not served, and a missing PMID
 * defeats the duplicate check.
 */
function heldDifferences(existing: HeldRow, entry: Registration, organizationId: string): string[] {
  const fields: Array<[string, boolean]> = [
    ['organization_id', existing.organization_id === organizationId],
    ['title', existing.title === entry.title],
    ['source_type', existing.source_type === entry.sourceType],
    ['authority_tier', Number(existing.authority_tier) === entry.authorityTier],
    ['url', existing.url === entry.url],
    ['rights_status', existing.rights_status === entry.rightsStatus],
    ['status', existing.status === 'active'],
    ...REGISTRATION_METADATA_KEYS.map((key): [string, boolean] => [`metadata.${key}`, (existing.metadata?.[key] ?? null) === (entry.metadata[key] ?? null)]),
  ];
  return fields.filter(([, same]) => !same).map(([name]) => name);
}

interface HeldMatch { source_id: string; rights_status: string; status: string; identifiers: string[] }

/** Why the shelf sources carrying this publication are not it on the shelf, or null when they are (R8-5). Ids and field names only. */
function shelfMismatch(identifiers: string[], reference: string, held: HeldMatch[]): string | null {
  const as = `the shelf holds this publication as ${held.map((row) => row.source_id).join(' and ')}`;
  if (held.length > 1) return as;
  const kindOf = (identifier: string) => identifier.slice(0, identifier.indexOf(':'));
  const [match] = held;
  if (!match.identifiers.includes(reference)) return `${as}, but not by its ${kindOf(reference).toUpperCase()}`;
  const other = match.identifiers.find((id) => !identifiers.includes(id) && identifiers.some((own) => kindOf(own) === kindOf(id)));
  if (other) return `${as}, with another ${kindOf(other).toUpperCase()}`;
  if (match.status !== 'active') return `${as}, which is ${match.status}`;
  return null;
}

export async function buildRegistrationPlan(client: PoolClient, input: {
  target: string;
  organizationId: string;
  actorAccountId: string;
  registrations: Registration[];
  lock?: boolean;
}): Promise<RegistrationPlan> {
  const { organizationId } = input;
  const held = await client.query<HeldRow>(
    `select source_id, organization_id, title, source_type, authority_tier, url, rights_status, status, metadata
       from pilot.shadow_library_sources
      where source_id = any($1::text[])
      order by source_id
      ${input.lock ? 'for update' : ''}`,
    [input.registrations.map((entry) => entry.sourceId)],
  );
  const byId = new Map(held.rows.map((row) => [row.source_id, row]));

  const rows: RegistrationPlanRow[] = [];
  for (const entry of input.registrations) {
    const identifiers = identifiersOf(entry);
    const base = {
      sourceKey: entry.sourceKey, sourceId: entry.sourceId, rightsStatus: entry.rightsStatus,
      sourceType: entry.sourceType, authorityTier: entry.authorityTier, noIdentifier: identifiers.length === 0, heldAs: null,
    };
    const existing = byId.get(entry.sourceId);
    if (existing) {
      const differing = heldDifferences(existing, entry, organizationId);
      rows.push({ ...base, status: differing.length === 0 ? 'complete' : 'conflict', conflict: differing.length === 0 ? null : `this id is held with other ${differing.join(', ')}` });
      continue;
    }
    // Every URL here is a doi.org or PubMed URL of the source's own identifier,
    // so the identifier check covers it; the (organization_id, url) key backs it.
    // Every source carrying it, as the screen's duplicate check reads identifiers.
    const held = identifiers.length === 0 ? [] : (await client.query<HeldMatch>(
      `select s.source_id, s.rights_status, s.status, ${PUBLICATION_IDENTIFIERS_SQL('s')} as identifiers
         from pilot.shadow_library_sources s
        where s.organization_id = $1 and ${PUBLICATION_IDENTIFIERS_SQL('s')} && $2::text[]
        order by s.source_id
        ${input.lock ? 'for update' : ''}`,
      [organizationId, identifiers],
    )).rows;
    const mismatch = held.length === 0 ? null : shelfMismatch(identifiers, registrationReference(entry) as string, held);
    if (held.length === 0) rows.push({ ...base, status: 'new', conflict: null });
    else if (mismatch) rows.push({ ...base, status: 'conflict', conflict: mismatch });
    else rows.push({ ...base, status: 'on_shelf', conflict: null, heldAs: { sourceId: held[0].source_id, rights: held[0].rights_status } });
  }
  // A DOI-only and a PMID-only paper can both find one source carrying both
  // identifiers: it is not either paper alone, so neither is on the shelf.
  const byHeld = new Map<string, RegistrationPlanRow[]>();
  for (const row of rows) if (row.heldAs) byHeld.set(row.heldAs.sourceId, [...(byHeld.get(row.heldAs.sourceId) ?? []), row]);
  for (const [heldId, sharing] of byHeld) {
    if (sharing.length < 2) continue;
    for (const row of sharing) {
      const others = sharing.filter((other) => other !== row).map((other) => other.sourceKey).join(', ');
      Object.assign(row, { status: 'conflict', conflict: `the shelf holds this publication as ${heldId}, which also carries ${others}`, heldAs: null });
    }
  }
  // R8-5: an on-shelf source takes its R8 class only from `unknown` (or already
  // holds it, so a rerun reads complete); any other value is a person's call and is kept.
  const basisOf = new Map(input.registrations.map((entry) => [entry.sourceKey, entry.basis]));
  const raise = rows
    .filter((row) => row.heldAs && row.rightsStatus !== 'unknown' && (row.heldAs.rights === 'unknown' || row.heldAs.rights === row.rightsStatus))
    .map((row) => ({ sourceId: row.heldAs!.sourceId, target: row.rightsStatus as RuledClass, basis: basisOf.get(row.sourceKey)! }));
  const rights = raise.length === 0 ? null : await buildRightsPlan(client, {
    target: input.target, organizationId, actorAccountId: input.actorAccountId, list: raise, allowMissing: false,
    inputSha256_16: REGISTER_LIST_SHA256_16, lock: input.lock,
  });
  const withoutFingerprint = {
    target: input.target,
    organizationId,
    actorAccountId: input.actorAccountId,
    rows,
    shelfRights: rights?.rows ?? [],
    copiesElsewhere: rights?.copiesElsewhere ?? 0,
    blocked: rows.some((row) => row.status === 'conflict') || Boolean(rights?.blocked),
  };
  return { ...withoutFingerprint, fingerprint: registrationPlanFingerprint(withoutFingerprint) };
}

export function countRegistrationPlan(plan: RegistrationPlan): Record<string, number> {
  const count = (test: (row: RegistrationPlanRow) => boolean) => plan.rows.filter(test).length;
  return {
    listed: plan.rows.length,
    new_open_licence: count((row) => row.status === 'new' && row.rightsStatus === 'open_licence'),
    new_licensed_excerpt_only: count((row) => row.status === 'new' && row.rightsStatus === 'licensed_excerpt_only'),
    new_unknown: count((row) => row.status === 'new' && row.rightsStatus === 'unknown'),
    complete: count((row) => row.status === 'complete'),
    on_the_shelf: count((row) => row.status === 'on_shelf'),
    shelf_rights_set: plan.shelfRights.filter((row) => row.status === 'set').length,
    conflict: count((row) => row.status === 'conflict') + plan.shelfRights.filter((row) => row.status === 'conflict').length,
    no_identifier_checked_by_a_person: count((row) => row.noIdentifier),
    copies_elsewhere_counted_only: plan.copiesElsewhere,
  };
}

export function describeRegistrationPlan(plan: RegistrationPlan): string[] {
  const lines = [
    `target: ${plan.target}`,
    `organization_id: ${plan.organizationId}`,
    `actor_account_id: ${plan.actorAccountId}`,
    `register_list_sha256_16: ${REGISTER_LIST_SHA256_16}`,
    `ruled: open_licence ${REGISTER_COUNTS.open_licence}, licensed_excerpt_only ${REGISTER_COUNTS.licensed_excerpt_only}, unknown ${REGISTER_COUNTS.unknown}`,
  ];
  for (const [key, value] of Object.entries(countRegistrationPlan(plan))) lines.push(`${key}: ${value}`);
  for (const row of plan.rows) {
    if (row.heldAs) {
      const set = plan.shelfRights.some((right) => right.copyOf === null && right.sourceId === row.heldAs!.sourceId && right.status === 'set');
      const note = set ? ': set by this run' : row.heldAs.rights !== row.rightsStatus ? ': kept' : '';
      lines.push(`- ${row.sourceId} ${JSON.stringify(row.sourceKey)}: on the shelf as ${row.heldAs.sourceId} (nothing registered; rights ${row.heldAs.rights}, R8 class ${row.rightsStatus}${note})`);
      continue;
    }
    const why = row.conflict ? ` (${row.conflict})` : row.noIdentifier ? ' (no identifier: checked by a person)' : '';
    lines.push(`- ${row.sourceId} ${JSON.stringify(row.sourceKey)}: ${row.status} ${row.sourceType} tier ${row.authorityTier} ${row.rightsStatus}${why}`);
  }
  for (const right of plan.shelfRights) {
    const copy = right.copyOf ? ` (copy of ${right.copyOf})` : '';
    lines.push(`- rights ${right.sourceId}${copy}: ${right.status} ${right.current ?? 'not on shelf'} -> ${right.target} (${right.basis})`);
  }
  lines.push(`blocked: ${plan.blocked}`);
  lines.push(`plan_fingerprint: ${plan.fingerprint}`);
  return lines;
}

export interface RegistrationOptions {
  target: string;
  organizationId: string;
  actorAccountId: string;
  registerListFile: string;
  apply: boolean;
  confirm?: string;
  expectedFingerprint?: string;
  log: (line: string) => void;
}

export async function runRegistration(options: RegistrationOptions): Promise<{ plan: RegistrationPlan; written: number; rightsSet: number }> {
  const actorAccountId = options.actorAccountId.trim();
  const organizationId = options.organizationId.trim();
  if (!organizationId) throw new RightsApplyRefusal('MISSING_ORGANIZATION_ID', 'organization_id is required');
  if (!actorAccountId) throw new RightsApplyRefusal('MISSING_ACTOR_ACCOUNT_ID', 'actor account_id is required');
  if (options.apply) {
    if (options.confirm !== REGISTER_CONFIRM_PHRASE) {
      throw new RightsApplyRefusal('CONFIRM_PHRASE_MISMATCH', `apply needs the confirm phrase ${REGISTER_CONFIRM_PHRASE} exactly`);
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(options.expectedFingerprint ?? '')) {
      throw new RightsApplyRefusal('MISSING_EXPECTED_FINGERPRINT', 'apply needs the plan_fingerprint printed by the dry run you reviewed');
    }
  }
  const registrations = loadRegistrations(options.registerListFile);
  const planInput = { target: options.target, organizationId, actorAccountId, registrations };

  if (!options.apply) {
    const plan = await withReadOnly(async (client) => {
      const actor = await resolvePlatformReviewer(client, organizationId, actorAccountId);
      options.log(`actor_role: ${actor.role}`);
      return buildRegistrationPlan(client, planInput);
    });
    for (const line of describeRegistrationPlan(plan)) options.log(line);
    options.log('mode: dry-run (nothing written)');
    options.log(JSON.stringify({ event: 'library_register.dry-run', plan_fingerprint: plan.fingerprint, blocked: plan.blocked, counts: countRegistrationPlan(plan) }));
    return { plan, written: 0, rightsSet: 0 };
  }

  const outcome = await withTransaction(async (client) => {
    await client.query(`set local lock_timeout = '10s'`);
    const actor = await resolvePlatformReviewer(client, organizationId, actorAccountId);
    // The screen's per-publication locks, in sorted order, so a curator's
    // registration of the same paper waits for this one, or this for it.
    const keys = [...new Set(registrations.flatMap((entry) => identifiersOf(entry)))].sort();
    for (const identifier of keys) {
      await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`shadow_library_publication:${organizationId}:${identifier}`]);
    }
    // Then the rights apply's table lock (R8-5; Codex P2 on #2287): this run may
    // set an on-shelf source's rights, and a platform copy written after the
    // plan would miss them. Taken after the publication locks, so it is never
    // held while waiting for a screen registration that needs it to insert.
    await client.query('lock table pilot.shadow_library_sources in share row exclusive mode');
    const plan = await buildRegistrationPlan(client, { ...planInput, lock: true });
    options.log(`actor_role: ${actor.role}`);
    for (const line of describeRegistrationPlan(plan)) options.log(line);
    if (plan.blocked) throw new RightsApplyRefusal('PLAN_BLOCKED', 'the plan has conflicts; resolve them and dry-run again');
    if (plan.fingerprint !== options.expectedFingerprint) {
      throw new RightsApplyRefusal('PLAN_FINGERPRINT_MISMATCH', `this run's plan is ${plan.fingerprint}, not the reviewed ${options.expectedFingerprint}; dry-run again and review`);
    }
    const byKey = new Map(registrations.map((entry) => [entry.sourceKey, entry]));
    let written = 0;
    for (const row of plan.rows.filter((candidate) => candidate.status === 'new')) {
      const entry = byKey.get(row.sourceKey) as Registration;
      await client.query(
        `insert into pilot.shadow_library_sources
          (source_id, organization_id, title, publisher, source_type, authority_tier, url, publication_date, status, metadata, created_by_account_id, created_by_role, rights_status)
         values ($1, $2, $3, null, $4, $5, $6, null, 'active', $7::jsonb, $8, $9, $10)`,
        [entry.sourceId, organizationId, entry.title, entry.sourceType, entry.authorityTier, entry.url,
          JSON.stringify(entry.metadata), actor.accountId, actor.role, entry.rightsStatus],
      );
      await emitShadowEvent({
        organizationId,
        eventName: 'SHADOW_LIBRARY_SOURCE_CREATED',
        entityType: 'shadow_library_source',
        entityId: entry.sourceId,
        actorAccountId: actor.accountId,
        actorRole: actor.role,
        payload: {
          source_type: entry.sourceType, authority_tier: entry.authorityTier, status: 'active', rights_status: entry.rightsStatus,
          title: entry.title, via: 'library_r8_registration', basis: entry.basis,
        },
      }, client);
      await writeShadowTelemetryEvent({
        organizationId,
        metricName: 'shadow.library.source.create',
        actorAccountId: actor.accountId,
        actorRole: actor.role,
        dimensions: { source_type: entry.sourceType, authority_tier: entry.authorityTier, status: 'active' },
      }, client);
      written += 1;
    }
    // R8-5: an on-shelf source (and its platform copies) from `unknown` to its R8 class, as the rights apply writes it.
    let rightsSet = 0;
    for (const right of plan.shelfRights.filter((row) => row.status === 'set')) {
      const updated = await client.query(
        `update pilot.shadow_library_sources set rights_status = $3, updated_at = now()
          where organization_id = $1 and source_id = $2 and rights_status = 'unknown'
          returning source_id`,
        [organizationId, right.sourceId, right.target],
      );
      if (updated.rowCount !== 1) throw new RightsApplyRefusal('WRITE_MISSED', `${right.sourceId} was not unknown at write time`);
      await emitShadowEvent({
        organizationId,
        eventName: 'SHADOW_LIBRARY_SOURCE_RIGHTS_SET',
        entityType: 'shadow_library_source',
        entityId: right.sourceId,
        actorAccountId: actor.accountId,
        actorRole: actor.role,
        payload: { rights_status_before: 'unknown', rights_status: right.target, via: 'library_r8_registration', basis: right.basis },
      }, client);
      rightsSet += 1;
    }
    const after = await buildRegistrationPlan(client, planInput);
    const open = [...after.rows.filter((row) => row.status === 'new' || row.status === 'conflict'),
      ...after.shelfRights.filter((row) => row.status === 'set' || row.status === 'conflict')];
    if (open.length > 0) throw new RightsApplyRefusal('POSTCONDITION_FAILED', `${open.length} row(s) did not read complete or on the shelf after the writes`);
    return { plan, written, rightsSet };
  });
  options.log(`applied: ${outcome.written} source(s) registered, ${outcome.rightsSet} on-shelf rights set; every listed source now reads complete or on the shelf`);
  options.log(JSON.stringify({ event: 'library_register.applied', plan_fingerprint: outcome.plan.fingerprint, written: outcome.written, rights_set: outcome.rightsSet, counts: countRegistrationPlan(outcome.plan) }));
  return outcome;
}
