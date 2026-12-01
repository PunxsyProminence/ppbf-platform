// Unit tests for the R8 source registration (no database): the pinned table 4,
// ACSM once, the classes, the types and tiers, the fixed ids, and both
// identifiers kept. The real-database behaviour is libraryR8Registration.pg.test.ts.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { publicationReference } from './licensedExcerptLoader';
import { publicationIdentifiers } from './shadowPublicationKey';
import {
  REGISTER_CONFIRM_PHRASE,
  REGISTRATION_METADATA_KEYS,
  REGISTER_COUNTS,
  REGISTER_LIST_FILE,
  REGISTER_LIST_SHA256_16,
  SEED_EQUIVALENTS,
  TIER_BASIS_DEFAULT,
  loadRegistrations,
  registrationPlanFingerprint,
  registrationReference,
  registrationSourceId,
  runRegistration,
  type RegistrationStatus,
} from './libraryR8Registration';
import type { RightsPlanRow } from './libraryRightsApply';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const LIST = path.join(REPO_ROOT, REGISTER_LIST_FILE);
const sha16 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);

describe('loadRegistrations on R8P table 4', () => {
  const rows = loadRegistrations(LIST);
  const byKey = new Map(rows.map((row) => [row.sourceKey, row]));

  test('85 sources: ACSM 2021 once, the rule book left as its seed source, counted 27 / 9 / 49 (Q-R8PV-1 A, Q-R8-8 A)', () => {
    expect(sha16(LIST)).toBe(REGISTER_LIST_SHA256_16);
    expect(rows).toHaveLength(85);
    expect(byKey.has('EXT-USAB-RB2026')).toBe(false);
    expect(SEED_EQUIVALENTS).toEqual({ 'EXT-USAB-RB2026': 'src_7bf263ff361fe0e5' });
    expect(byKey.has('EXT-ACSM-2021')).toBe(true);
    expect(byKey.has('doi:10.1249/jsr.0000000000000831')).toBe(false);
    for (const target of ['open_licence', 'licensed_excerpt_only', 'unknown'] as const) {
      expect(rows.filter((row) => row.rightsStatus === target)).toHaveLength(REGISTER_COUNTS[target]);
    }
    expect(REGISTER_COUNTS).toEqual({ open_licence: 27, licensed_excerpt_only: 9, unknown: 49 });
  });

  test('Q-R8P-1 A: the NC licence on an unspecified version is excerpt-only', () => {
    expect(byKey.get('doi:10.1080/02640414.2020.1794763')).toMatchObject({ rightsStatus: 'licensed_excerpt_only', basis: 'Q-R8P-1 A' });
  });

  test('Q-R8-4 A: types and tiers; the papers and Boxing Canada documents say their tier is the registration default', () => {
    expect(byKey.get('EXT-ACSM-2021')).toMatchObject({ sourceType: 'clinical_guideline', authorityTier: 1 });
    expect(byKey.get('EXT-PA-58-21')).toMatchObject({ sourceType: 'governing_body', authorityTier: 1, url: null });
    for (const key of ['EXT-ACSM-2021', 'EXT-PA-58-21']) expect(byKey.get(key)!.metadata.tier_basis).toBeUndefined();
    for (const key of ['sid:BC-IB-2024', 'sid:BC-CI-2018']) {
      expect(byKey.get(key)).toMatchObject({ sourceType: 'governing_body', authorityTier: 3, url: null });
      expect(byKey.get(key)!.metadata.tier_basis).toBe(TIER_BASIS_DEFAULT);
    }
    const papers = rows.filter((row) => !row.sourceKey.startsWith('EXT-') && !row.sourceKey.startsWith('sid:'));
    expect(papers).toHaveLength(81);
    for (const paper of papers) {
      expect(paper).toMatchObject({ sourceType: 'peer_reviewed', authorityTier: 3 });
      expect(paper.metadata.tier_basis).toBe(TIER_BASIS_DEFAULT);
    }
  });

  test('ids are fixed and distinct, and never a seed id', () => {
    expect(registrationSourceId('EXT-ACSM-2021')).toMatch(/^source_r8_[0-9a-f]{16}$/);
    // Not the seed corpus's prefix, which pilot-approve-library-baseline.mjs and pilot-check-library-scope.mjs read.
    expect(registrationSourceId('EXT-ACSM-2021').startsWith('src_')).toBe(false);
    expect(registrationSourceId('EXT-ACSM-2021')).toBe(registrationSourceId('EXT-ACSM-2021'));
    expect(new Set(rows.map((row) => row.sourceId)).size).toBe(85);
    for (const row of rows) expect(row.sourceId).toBe(registrationSourceId(row.sourceKey));
  });

  test('the metadata keys the plan compares are exactly the keys the registrations write (Codex P2 on #2294)', () => {
    const written = new Set(rows.flatMap((row) => Object.keys(row.metadata)));
    expect([...written].sort()).toEqual([...REGISTRATION_METADATA_KEYS].sort());
  });

  test('both DOI and PMID are kept, so either one finds a duplicate (Codex finding 3 on #2285)', () => {
    const both = rows.filter((row) => row.metadata.doi && row.metadata.pmid);
    expect(both.length).toBeGreaterThan(70);
    for (const row of both) {
      const ids = publicationIdentifiers({ source_id: row.sourceId, url: row.url, metadata: row.metadata });
      expect(ids).toEqual(expect.arrayContaining([`doi:${row.metadata.doi}`, `pmid:${row.metadata.pmid}`]));
    }
    // A PMID-only paper keys by PubMed.
    expect(byKey.get('pmid:24570606')).toMatchObject({ url: 'https://pubmed.ncbi.nlm.nih.gov/24570606/' });
    // No reserved provenance key is written (the curator routes refuse them).
    for (const row of rows) expect(Object.keys(row.metadata).some((key) => key.startsWith('copied_') || key === 'subject_purged_at')).toBe(false);
  });
});

describe('the publication an excerpt file names a registered source by (R8-5)', () => {
  const rows = loadRegistrations(LIST);
  const byKey = new Map(rows.map((row) => [row.sourceKey, row]));

  test('its DOI, else its PMID; the three with neither go by their fixed id; the loader reads each as a publication', () => {
    expect(rows.filter((row) => registrationReference(row) === null).map((row) => row.sourceKey).sort())
      .toEqual(['EXT-PA-58-21', 'sid:BC-CI-2018', 'sid:BC-IB-2024']);
    // The two production already held under the screen's ids (register dry run 46726187044).
    expect(registrationReference(byKey.get('doi:10.1519/jsc.0000000000001075')!)).toBe('doi:10.1519/jsc.0000000000001075');
    expect(registrationReference(byKey.get('doi:10.1007/s40279-021-01587-7')!)).toBe('doi:10.1007/s40279-021-01587-7');
    expect(registrationReference(byKey.get('EXT-ACSM-2021')!)).toBe('doi:10.1249/jsr.0000000000000831');
    expect(registrationReference(byKey.get('pmid:24570606')!)).toBe('pmid:24570606');
    const named = rows.map(registrationReference).filter((reference): reference is string => reference !== null);
    expect(named).toHaveLength(82);
    expect(new Set(named).size).toBe(82);
    for (const reference of named) expect(publicationReference(reference)).toBe(reference);
  });
});

describe('the pin and the refusals', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-r8-register-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('a changed list is refused; a pinned list with other counts is refused', () => {
    const lines = fs.readFileSync(LIST, 'utf8').split('\n');
    const at = lines.findIndex((line) => line.includes(',open_licence,CC BY on version of record,'));
    lines[at] = lines[at].replace(',open_licence,CC BY on version of record,', ',unknown,CC BY on version of record,');
    const file = path.join(tmp, 'flipped.csv');
    fs.writeFileSync(file, lines.join('\n'));
    expect(() => loadRegistrations(file)).toThrow(/^RIGHTS_LIST_CHANGED/);
    expect(() => loadRegistrations(file, sha16(file))).toThrow(/^RULED_COUNTS_MISMATCH: open_licence: 26, expected 27$/);
  });

  test('Q-R8P-1 A\'s other half: CC BY on an unspecified version stays unknown', () => {
    // No table 4 row reaches this branch, so one CC BY version-of-record row is re-ruled as
    // "unspecified": it must land in unknown (open 26, unknown 51), which the count check then names.
    const lines = fs.readFileSync(LIST, 'utf8').split('\n');
    const at = lines.findIndex((line) => line.includes(',open_licence,CC BY on version of record,CC BY,'));
    expect(at).toBeGreaterThan(0);
    lines[at] = lines[at].replace(',open_licence,CC BY on version of record,CC BY,', ',open_licence,not covered: licence on unspecified version (App Overwatch to decide),CC BY,');
    const file = path.join(tmp, 'unspecified.csv');
    fs.writeFileSync(file, lines.join('\n'));
    expect(() => loadRegistrations(file, sha16(file))).toThrow(/^RULED_COUNTS_MISMATCH: open_licence: 26, expected 27$/);
  });

  test('an ACSM record row that is not the same work is refused', () => {
    const text = fs.readFileSync(LIST, 'utf8').replace('doi:10.1249/jsr.0000000000000831,record,T6-S07,10.1249/jsr.0000000000000831,33790193',
      'doi:10.1249/jsr.0000000000000831,record,T6-S07,10.1249/jsr.0000000000000831,33790194');
    const file = path.join(tmp, 'acsm.csv');
    fs.writeFileSync(file, text);
    expect(text).toContain('33790194');
    expect(() => loadRegistrations(file, sha16(file))).toThrow(/two ACSM 2021 rows are not one work/);
  });

  test('the fingerprint changes with each field that decides a write', () => {
    const base = {
      target: 'host/db', organizationId: '__platform__', actorAccountId: 'acct', blocked: false,
      rows: [{ sourceKey: 'k', sourceId: 'source_r8_0000000000000000', rightsStatus: 'unknown', sourceType: 'peer_reviewed', authorityTier: 3,
        status: 'new' as RegistrationStatus, conflict: null as string | null, noIdentifier: false, heldAs: null as { sourceId: string; rights: string } | null }],
      shelfRights: [] as RightsPlanRow[],
      copiesElsewhere: 0,
    };
    const raise: RightsPlanRow = { sourceId: 'source_held', copyOf: null, target: 'open_licence', basis: 'r8p', current: 'unknown', sourceStatus: 'active', status: 'set' };
    const fingerprint = registrationPlanFingerprint(base);
    for (const variant of [
      { ...base, target: 'x' }, { ...base, actorAccountId: 'y' },
      { ...base, rows: [{ ...base.rows[0], status: 'complete' as const }] },
      { ...base, rows: [{ ...base.rows[0], authorityTier: 1 }] },
      { ...base, rows: [{ ...base.rows[0], rightsStatus: 'open_licence' }] },
      { ...base, rows: [{ ...base.rows[0], sourceType: 'governing_body' }] },
      { ...base, rows: [{ ...base.rows[0], sourceKey: 'other' }] },
      { ...base, rows: [{ ...base.rows[0], sourceId: 'source_r8_1111111111111111' }] },
      { ...base, rows: [{ ...base.rows[0], status: 'conflict' as const, conflict: 'held' }] },
      { ...base, rows: [{ ...base.rows[0], noIdentifier: true }] },
      { ...base, rows: [{ ...base.rows[0], status: 'on_shelf' as const, heldAs: { sourceId: 'source_held', rights: 'unknown' } }] },
      { ...base, rows: [{ ...base.rows[0], status: 'on_shelf' as const, heldAs: { sourceId: 'source_held', rights: 'open_licence' } }] },
      { ...base, shelfRights: [raise] },
      { ...base, shelfRights: [{ ...raise, copyOf: 'source_original' }] },
      { ...base, copiesElsewhere: 1 },
      { ...base, organizationId: 'other' },
      { ...base, rows: [] },
    ]) expect(registrationPlanFingerprint(variant)).not.toBe(fingerprint);
  });

  test('apply needs the exact phrase and a fingerprint, before any database read', async () => {
    const options = { target: 'h/d', organizationId: '__platform__', actorAccountId: 'acct', registerListFile: LIST, log: () => undefined };
    await expect(runRegistration({ ...options, apply: true, confirm: 'APPLY LIBRARY RIGHTS', expectedFingerprint: `sha256:${'0'.repeat(64)}` }))
      .rejects.toThrow(/^CONFIRM_PHRASE_MISMATCH/);
    await expect(runRegistration({ ...options, apply: true, confirm: REGISTER_CONFIRM_PHRASE, expectedFingerprint: 'x' }))
      .rejects.toThrow(/^MISSING_EXPECTED_FINGERPRINT/);
  });
});
