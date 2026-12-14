import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runApply, runPrepare, runValidate } from './contentImport/cli';
import { notUtf8Message, readUtf8 } from './contentImport/encoding';

jest.mock('./contentImport/plan', () => ({
  ...jest.requireActual('./contentImport/plan'),
  planImport: jest.fn(),
}));
jest.mock('./contentImport/apply', () => ({
  ...jest.requireActual('./contentImport/apply'),
  applyImport: jest.fn(),
}));

// 34A-F1 and 34A-F2: the check the page and the command line share, and the command line's words.

const REAL_SEED_DATA = path.resolve(__dirname, '../../../seed-data');

// "Jab" in Windows-1252 smart quotes: 0x93 and 0x94 are not valid UTF-8.
const CP1252 = Buffer.concat([Buffer.from('id,name\n'), Buffer.from([0x93]), Buffer.from('Jab'), Buffer.from([0x94]), Buffer.from('\n')]);

describe('readUtf8', () => {
  it('accepts accents, dashes and curly quotes, with or without a byte order mark', () => {
    const text = 'id,name\n1,Café – “Jab”\n';
    expect(readUtf8(Buffer.from(text))).toEqual({ text, badLines: [] });
    expect(readUtf8(Buffer.from(`﻿${text}`)).badLines).toEqual([]);
  });

  it('names the lines whose bytes are not UTF-8', () => {
    expect(readUtf8(CP1252).badLines).toEqual([2]);
  });

  it('names a line that already holds the replacement character', () => {
    expect(readUtf8(Buffer.from('a\nb � c\nd\n�\n')).badLines).toEqual([2, 4]);
  });

  it('says which lines, and to save as "CSV UTF-8"', () => {
    const message = notUtf8Message('seed_drill_library.csv', [2, 5]);
    expect(message).toContain('seed_drill_library.csv');
    expect(message).toContain('lines 2, 5');
    expect(message).toContain('"CSV UTF-8"');
    expect(message).toContain('Nothing was checked or written');
  });

  it('caps the list of lines', () => {
    expect(notUtf8Message('f.csv', Array.from({ length: 14 }, (_, i) => i + 1))).toContain('and 4 more');
  });
});

describe('command line refuses a file that is not UTF-8', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-encoding-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each([
    ['validate', (lines: string[]) => runValidate({ packageDir: dir, seedDataDir: REAL_SEED_DATA }, { log: (l) => lines.push(l) })],
    ['prepare', (lines: string[]) => runPrepare({ packageDir: dir, seedDataDir: REAL_SEED_DATA, write: false }, { log: (l) => lines.push(l) })],
  ])('%s: refuses before anything is checked or written', (_name, run) => {
    fs.writeFileSync(path.join(dir, 'seed_drill_library.csv'), CP1252);
    const lines: string[] = [];

    expect(run(lines)).toBe(1);

    const refused = lines.find((line) => line.startsWith('RESULT: REFUSED'));
    expect(refused).toContain('seed_drill_library.csv');
    expect(refused).toContain('line 2');
    expect(refused).toContain('"CSV UTF-8"');
    expect(lines.some((line) => line.startsWith('RESULT: PASS') || line.startsWith('BLOCKING'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'seed_drill_library.csv')).equals(CP1252)).toBe(true);
  });
});

describe('runApply says what held items did (34A-F2)', () => {
  const { planImport } = jest.requireMock('./contentImport/plan') as { planImport: jest.Mock };
  const { applyImport } = jest.requireMock('./contentImport/apply') as { applyImport: jest.Mock };
  let seed: string;
  const client = { query: jest.fn(async () => ({ rows: [] })) };

  beforeEach(() => {
    seed = fs.mkdtempSync(path.join(os.tmpdir(), 'content-held-'));
    fs.mkdirSync(path.join(seed, 'drill-library'), { recursive: true });
    fs.writeFileSync(path.join(seed, 'drill-library', 'seed_drill_library.csv'), 'id,name\n');
    planImport.mockReset();
    applyImport.mockReset();
  });
  afterEach(() => fs.rmSync(seed, { recursive: true, force: true }));

  async function run(units: { outcome: string }[]): Promise<string[]> {
    const plan = { organizationId: 'o', actor: { accountId: 'a', role: 'organization_admin' }, datasets: [], counts: {}, units, blocking: [], warnings: [], changes: 0, planHash: 'h' };
    planImport.mockResolvedValue(plan);
    applyImport.mockResolvedValue({ plan, written: {}, importId: null, auditId: null, audit: null });
    const lines: string[] = [];
    await runApply({ client: client as never, organizationId: 'o', actorAccountId: 'a', seedDataDir: seed, datasets: ['drill-library'] as never, dryRun: false }, { log: (l) => lines.push(l) });
    return lines;
  }

  it('gives the held count when items were held back', async () => {
    const line = (await run([{ outcome: 'held' }, { outcome: 'held' }, { outcome: 'unchanged' }])).find((l) => l.startsWith('RESULT: NOTHING TO APPLY'));
    expect(line).toContain('2 items are held');
    expect(line).not.toBe('RESULT: NOTHING TO APPLY -- every item is unchanged or absent; nothing was written.');
  });

  it('keeps the old sentence when nothing was held', async () => {
    const line = (await run([{ outcome: 'unchanged' }])).find((l) => l.startsWith('RESULT: NOTHING TO APPLY'));
    expect(line).toBe('RESULT: NOTHING TO APPLY -- every item is unchanged or absent; nothing was written.');
  });
});
