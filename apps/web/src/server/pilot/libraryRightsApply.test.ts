// Unit tests for the R8 rights apply (no database): the pinned input, the
// rulings, the fingerprint and the refusals that come before any read.
// The real-database behaviour is libraryRightsApply.pg.test.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CONFIRM_PHRASE,
  FEDERAL_WORKS_FILE,
  FEDERAL_WORKS_SHA256_16,
  RIGHTS_LIST_FILE,
  RIGHTS_LIST_SHA256_16,
  RULED_COUNTS,
  type RightsPlan,
  loadRuledRightsList,
  rightsPlanFingerprint,
  runRightsApply,
} from './libraryRightsApply';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const LIST = path.join(REPO_ROOT, RIGHTS_LIST_FILE);
const FEDERAL = path.join(REPO_ROOT, FEDERAL_WORKS_FILE);
const INPUTS = { rightsListFile: LIST, federalWorksFile: FEDERAL };
const sha16 = (file: string) => jest.requireActual<typeof import('node:crypto')>('node:crypto')
  .createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);

describe('loadRuledRightsList on R8P table 1', () => {
  const rows = loadRuledRightsList(INPUTS);
  const byId = new Map(rows.map((row) => [row.sourceId, row]));

  test('980 seed sources, counted 242 / 75 / 663 after the rulings (r8p-verification 3d)', () => {
    expect(rows).toHaveLength(980);
    expect(new Set(rows.map((row) => row.sourceId)).size).toBe(980);
    for (const target of ['open_licence', 'licensed_excerpt_only', 'unknown'] as const) {
      expect(rows.filter((row) => row.target === target)).toHaveLength(RULED_COUNTS[target]);
    }
    expect(RULED_COUNTS).toEqual({ open_licence: 242, licensed_excerpt_only: 75, unknown: 663 });
  });

  test('Q-R8P-2 A and Q-R8P-3 A, by id', () => {
    expect(byId.get('src_5c6fe7cddf1e00f7')).toEqual({ sourceId: 'src_5c6fe7cddf1e00f7', target: 'open_licence', basis: 'Q-R8P-2 A' });
    expect(byId.get('src_7a6aabe26bab77e9')).toEqual({ sourceId: 'src_7a6aabe26bab77e9', target: 'licensed_excerpt_only', basis: 'Q-R8P-3 A' });
  });

  test('Q-R8P-1 A: NC on an unspecified version is excerpt-only, CC BY on one stays unknown', () => {
    const q1 = rows.filter((row) => row.basis === 'Q-R8P-1 A');
    expect(q1).toHaveLength(12);
    expect(q1.filter((row) => row.target === 'licensed_excerpt_only')).toHaveLength(9);
    // The three CC BY rows R8P names (Q-R8P-1 official form).
    for (const id of ['src_a99df18a8f086694', 'src_5b874db9868eb945', 'src_71efc90a9c8269e4']) {
      expect(byId.get(id)).toMatchObject({ target: 'unknown', basis: 'Q-R8P-1 A' });
    }
    expect(byId.get('src_007baaeadb5ffd1e')).toMatchObject({ target: 'licensed_excerpt_only', basis: 'Q-R8P-1 A' });
  });

  test('no PPBF-owned id is listed (the 21 internal-policy sources stay ppbf_owned)', () => {
    expect(rows.some((row) => row.sourceId === 'src_6563c68e39047128')).toBe(false);
  });
});

describe('the pin', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-rights-list-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('the committed file still hashes to the pin', () => {
    expect(sha16(LIST)).toBe(RIGHTS_LIST_SHA256_16);
    expect(sha16(FEDERAL)).toBe(FEDERAL_WORKS_SHA256_16);
  });

  test('a one-byte change is refused before anything is parsed', () => {
    const bytes = fs.readFileSync(LIST);
    const changed = Buffer.from(bytes);
    // Flip a class letter deep in the file: still valid CSV, different content.
    const at = changed.indexOf(Buffer.from('open_licence'), 2000);
    changed[at] = 'O'.charCodeAt(0);
    const file = path.join(tmp, 'changed.csv');
    fs.writeFileSync(file, changed);
    expect(() => loadRuledRightsList({ ...INPUTS, rightsListFile: file })).toThrow(/^RIGHTS_LIST_CHANGED/);
    expect(() => loadRuledRightsList({ ...INPUTS, federalWorksFile: file })).toThrow(/^RIGHTS_LIST_CHANGED/);
  });

  test('a federal works row that disagrees with the rights list is refused (table 2 cross-check)', () => {
    const text = fs.readFileSync(FEDERAL, 'utf8');
    // The FTC rule (row 2) reads unknown in both; claim open_licence in table 2 only.
    const lines = text.split('\n');
    const at = lines.findIndex((line) => line.startsWith('src_5c72453649903e30,'));
    lines[at] = lines[at].replace(/,unknown,OBSERVED$/, ',open_licence,OBSERVED');
    expect(lines[at]).toMatch(/,open_licence,OBSERVED$/);
    const file = path.join(tmp, 'federal.csv');
    fs.writeFileSync(file, lines.join('\n'));
    expect(() => loadRuledRightsList({ ...INPUTS, federalWorksFile: file }, { rightsList: RIGHTS_LIST_SHA256_16, federalWorks: sha16(file) }))
      .toThrow(/^FEDERAL_LIST_DISAGREES: src_5c72453649903e30/);
    // A federal row dropped from table 2 is refused too.
    const dropped = path.join(tmp, 'federal-short.csv');
    fs.writeFileSync(dropped, lines.filter((_, index) => index !== at).join('\n'));
    expect(() => loadRuledRightsList({ ...INPUTS, federalWorksFile: dropped }, { rightsList: RIGHTS_LIST_SHA256_16, federalWorks: sha16(dropped) }))
      .toThrow(/^FEDERAL_LIST_DISAGREES/);
  });

  test('counts are checked even when the pin is matched (a pinned file with other counts is refused)', () => {
    const bytes = fs.readFileSync(LIST, 'utf8');
    const header = bytes.split('\n')[0];
    const oneRow = bytes.split('\n').slice(0, 2).join('\n');
    const file = path.join(tmp, 'short.csv');
    fs.writeFileSync(file, `${oneRow}\n`);
    expect(header).toContain('seed_source_id');
    // Table 2's federal rows are not in a one-row table 1, so pass a table 2 of
    // its header only; the count check is what refuses.
    const federalHeader = path.join(tmp, 'federal-header.csv');
    fs.writeFileSync(federalHeader, `${fs.readFileSync(FEDERAL, 'utf8').split('\n')[0]}\n`);
    expect(() => loadRuledRightsList({ rightsListFile: file, federalWorksFile: federalHeader }, { rightsList: sha16(file), federalWorks: sha16(federalHeader) }))
      .toThrow(/^FEDERAL_LIST_DISAGREES|^RULED_COUNTS_MISMATCH/);
  });
});

describe('rightsPlanFingerprint', () => {
  const base: Omit<RightsPlan, 'fingerprint'> = {
    target: 'host/db',
    organizationId: '__platform__',
    actorAccountId: 'acct-owner',
    inputSha256_16: RIGHTS_LIST_SHA256_16,
    allowMissing: true,
    rows: [
      { sourceId: 'src_aaaaaaaaaaaaaaaa', copyOf: null, target: 'open_licence', basis: 'r8p', current: 'unknown', sourceStatus: 'active', status: 'set' },
      { sourceId: 'src_bbbbbbbbbbbbbbbb', copyOf: null, target: 'unknown', basis: 'r8p', current: null, sourceStatus: null, status: 'missing' },
    ],
    copiesElsewhere: 0,
    blocked: false,
  };

  test('is stable and changes with every field that decides a write', () => {
    const fingerprint = rightsPlanFingerprint(base);
    expect(fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(rightsPlanFingerprint({ ...base })).toBe(fingerprint);
    const variants: Array<Omit<RightsPlan, 'fingerprint'>> = [
      { ...base, target: 'other/db' },
      { ...base, actorAccountId: 'acct-other' },
      { ...base, inputSha256_16: '0000000000000000' },
      { ...base, copiesElsewhere: 1 },
      { ...base, allowMissing: false },
      { ...base, rows: [{ ...base.rows[0], target: 'licensed_excerpt_only' }, base.rows[1]] },
      { ...base, rows: [{ ...base.rows[0], current: 'open_licence', status: 'complete' }, base.rows[1]] },
      { ...base, rows: [base.rows[0], { ...base.rows[1], copyOf: 'src_aaaaaaaaaaaaaaaa' }] },
      { ...base, rows: [base.rows[0]] },
    ];
    for (const variant of variants) expect(rightsPlanFingerprint(variant)).not.toBe(fingerprint);
  });
});

describe('runRightsApply refusals before any database read', () => {
  const options = { target: 'host/db', inputs: INPUTS, allowMissing: false, log: () => undefined };

  test('no actor', async () => {
    await expect(runRightsApply({ ...options, actorAccountId: '  ', apply: false })).rejects.toThrow(/^MISSING_ACTOR_ACCOUNT_ID/);
  });

  test('apply without the exact phrase', async () => {
    await expect(runRightsApply({
      ...options, actorAccountId: 'acct', apply: true, confirm: CONFIRM_PHRASE.toLowerCase(), expectedFingerprint: `sha256:${'0'.repeat(64)}`,
    })).rejects.toThrow(/^CONFIRM_PHRASE_MISMATCH/);
  });

  test('apply without a well-formed fingerprint', async () => {
    await expect(runRightsApply({
      ...options, actorAccountId: 'acct', apply: true, confirm: CONFIRM_PHRASE, expectedFingerprint: 'sha256:abc',
    })).rejects.toThrow(/^MISSING_EXPECTED_FINGERPRINT/);
  });

  test('a changed rights list, before the database', async () => {
    await expect(runRightsApply({ ...options, inputs: { ...INPUTS, rightsListFile: __filename }, actorAccountId: 'acct', apply: false }))
      .rejects.toThrow(/^RIGHTS_LIST_CHANGED/);
  });
});
