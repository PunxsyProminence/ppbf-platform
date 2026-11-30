import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { readCsv, writeCsv } from '../src/server/pilot/contentImport/csv';

// Lane PL2 (PL2-A; OD-2026-11-29-002 PL2 J1 A, O1 A, O3 A): DOC-154 sheets 3 (5 days out) and 4
// (6 days out) on the committed DOC-154 library track, written by scripts/doc154-weigh-in-sheets-load.mjs.
// Checks the committed rows and the load itself, with no database (yrContentPackage.pg.test.ts loads it):
//   1. every line of sheets 3 and 4 equals its source line, in order (23 and 24), read here from the
//      source-text file by this test's own reading; a changed source file stops the load;
//   2. nothing else moves: taking sheets 3-4 out gives lane YR's row byte for byte, and the load
//      changes that one line of the file and no other;
//   5. privacy: the header blanks stay as printed, and the new rows hold no name, date, weight or contact.
// The load is native ESM and this suite runs under the plain `jest` of `npm test`, so it is
// evaluated in a child node process, as backbone-export-guards.test.ts does.

const WEB = path.resolve(__dirname, '..');
const REPO = path.resolve(WEB, '../..');
const LOAD = path.resolve(__dirname, 'doc154-weigh-in-sheets-load.mjs');
const SOURCE = path.join(REPO, 'docs/research/claude-science/2026-11-30-pl2-doc154-sheets-3-4-source-text.md');
const TRACKS = path.join(WEB, 'seed-data/training-tracks/seed_training_tracks.csv');
const DOC154 = 'trk_98f1b755dce913';
const SECTIONS = ['DOC-154 sheet 3', 'DOC-154 sheet 4'];

type Row = Record<string, string>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const tracksText = fs.readFileSync(TRACKS, 'utf8');
const sourceText = fs.readFileSync(SOURCE, 'utf8');

function rowsOf(text: string): { header: string[]; rows: Row[] } {
  const table = readCsv(text);
  expect(table.problems).toEqual([]);
  return { header: table.header, rows: table.records.map((record) => Object.fromEntries(table.header.map((name, index) => [name, record.cells[index] ?? '']))) };
}
const { header, rows } = rowsOf(tracksText);
const doc154 = rows.find((row) => row.track_id === DOC154) as Row;
const details = JSON.parse(doc154.details) as Json;
const groups = details.groups as Json[];

/** This test's own reading of the source-text file: the lines of the fenced text block under each sheet heading. */
function sourceSheet(heading: string): string[] {
  const after = sourceText.split(`\n${heading}\n`)[1];
  const block = after.split('```text\n')[1].split('\n```')[0];
  return block.split('\n');
}
const SOURCE_SHEETS: Record<string, string[]> = {
  'DOC-154 sheet 3': sourceSheet('## Sheet 3: 5 DAYS OUT FROM WEIGH-IN'),
  'DOC-154 sheet 4': sourceSheet('## Sheet 4: 6 DAYS OUT FROM WEIGH-IN'),
};
const MARK: Record<string, string> = { checkbox: '[ ] ', bullet: '• ', text: '', subheading: '' };

function evaluate<T>(body: string): T {
  const script = `
    import * as m from ${JSON.stringify(pathToFileURL(LOAD).href)};
    const out = await (async () => { ${body} })();
    process.stdout.write(JSON.stringify(out ?? null));
  `;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) as T;
}

describe('DOC-154 sheets 3 and 4 on the committed DOC-154 track', () => {
  it('are groups 3 and 4, after sheets 1 and 2, each with its source file and location, under the same owner label and stages', () => {
    expect(groups.map((group) => [group.order, group.section])).toEqual([
      [1, 'DOC-154 sheet 1'], [2, 'DOC-154 sheet 2'], [3, 'DOC-154 sheet 3'], [4, 'DOC-154 sheet 4'],
    ]);
    expect(groups[2].source).toBe('DOC-154 (5_Days_Out_Weigh_In_Checklist.pdf, SharePoint PPBFOperationsHub/Shared Documents/COACH__Standards)');
    expect(groups[3].source).toBe('DOC-154 (6_Days_Out_Weigh_In_Checklist_USA_Boxing.pdf, Library Intake/R01 - Boxing and Athlete Development)');
    for (const group of groups.slice(2)) {
      expect(Object.keys(group).sort()).toEqual(['blocks', 'drill_refs', 'heading', 'order', 'section', 'source', 'source_read', 'source_text', 'storage']);
      expect(group.drill_refs).toEqual([]);
      expect(group.source_text).toBe(`docs/research/claude-science/2026-11-30-pl2-doc154-sheets-3-4-source-text.md (sha256[:16] ${sha256(sourceText).slice(0, 16)})`);
    }
    expect(details.field_provenance).toBe('PPBF owner-authored');
    expect([doc154.stage_keys, doc154.version, doc154.lineage_id, doc154.name]).toEqual(['Y2|Y3|Y4|Y5', '1', DOC154, 'FIGHT WEEK CHECKLIST – FIRST COMPETITION (USA BOXING)']);
    const labels = JSON.parse(doc154.field_labels) as Json;
    expect(labels.groups.status).toBe('OBSERVED');
    expect(labels.groups.sources).toEqual(expect.arrayContaining([groups[2].source, groups[3].source, 'Jason 2026-11-16 (OD-2026-11-16-002)']));
  });

  it('test 1: every line equals its source line, in order: 23 on sheet 3, 24 on sheet 4, the title as the heading', () => {
    for (const section of SECTIONS) {
      const group = groups.find((candidate) => candidate.section === section) as Json;
      const [title, ...lines] = SOURCE_SHEETS[section];
      expect(group.heading).toBe(title);
      expect((group.blocks as Json[]).map((block) => `${MARK[block.type] ?? '?'}${block.text}`)).toEqual(lines);
      expect(group.blocks.every((block: Json) => Object.keys(block).sort().join() === 'text,type')).toBe(true);
    }
    expect(groups[2].blocks).toHaveLength(23);
    expect(groups[3].blocks).toHaveLength(24);
    // The marks as the source writes them: the checkbox glyph as "[ ] " and the reminder dots as "• ".
    expect(groups[2].blocks.filter((block: Json) => block.type === 'checkbox')).toHaveLength(14);
    expect(groups[3].blocks.filter((block: Json) => block.type === 'checkbox')).toHaveLength(15);
    for (const group of groups.slice(2)) {
      expect(group.blocks.filter((block: Json) => block.type === 'subheading').map((block: Json) => block.text)).toEqual([
        'DAILY TRAINING & RECOVERY CHECKLIST', 'NUTRITION & HYDRATION CHECKLIST (YOUTH SAFE)', 'MENTAL CHECKLIST', 'REMINDERS',
      ]);
      expect(group.blocks.filter((block: Json) => block.type === 'bullet').map((block: Json) => block.text)).toEqual([
        'No new techniques', 'No extreme weight cutting', 'Sleep matters more than extra training',
      ]);
    }
  });

  it('test 1: a changed source file, or a line the load does not know, stops it and nothing is returned', () => {
    const result = evaluate<{ changed: string; unknown: string }>(`
      const fs = await import('node:fs');
      const tracks = fs.readFileSync(${JSON.stringify(TRACKS)}, 'utf8');
      const source = fs.readFileSync(${JSON.stringify(SOURCE)}, 'utf8');
      const stop = (fn) => { try { fn(); return 'no stop'; } catch (error) { return error.message; } };
      return {
        changed: stop(() => m.loadSheets(tracks, source.replace('Begin slightly lower carbs.', 'Begin lower carbs.'))),
        unknown: stop(() => m.blockOf('Stay calm', 'sheet 3 line 9')),
      };
    `);
    expect(result.changed).toContain('2026-11-30-pl2-doc154-sheets-3-4-source-text.md has changed');
    expect(result.unknown).toContain('a line this load does not know how to keep');
  });

  it('test 1 and 2: a sheet line missing from the source, or a lane YR row that moved, stops the load', () => {
    const result = evaluate<{ missing: string; moved: string; flag: string }>(`
      const fs = await import('node:fs');
      const { createHash } = await import('node:crypto');
      const tracks = fs.readFileSync(${JSON.stringify(TRACKS)}, 'utf8');
      const source = fs.readFileSync(${JSON.stringify(SOURCE)}, 'utf8');
      const stop = (fn) => { try { fn(); return 'no stop'; } catch (error) { return error.message; } };
      // One checklist line taken out of sheet 3, re-pinned so only the count can stop it.
      const short = source.replace('[ ] No energy drinks\\n', '');
      const shortSha = createHash('sha256').update(short).digest('hex');
      return {
        missing: short === source ? 'not mutated' : stop(() => m.loadSheets(tracks, short, shortSha)),
        // A sheet 1 line edited: the row without sheets 3-4 is no longer lane YR's.
        moved: stop(() => m.loadSheets(tracks.replace('Breathe every exchange', 'Breathe each exchange'), source)),
        flag: stop(() => m.main(['--seed'])),
      };
    `);
    expect(result.missing).toContain('DOC-154 sheet 3: block counts');
    expect(result.moved).toContain('is not lane YR\'s row');
    expect(result.flag).toBe('--seed needs a seed-data folder');
  });

  it('test 2: without sheets 3-4 the row is lane YR\'s byte for byte, so sheets 1-2 and the two USA Boxing lines are unchanged', () => {
    const result = evaluate<{ v1: string; pinned: string; groups: number; beside: [number, string][] }>(`
      const fs = await import('node:fs');
      const csv = await import(${JSON.stringify(pathToFileURL(path.join(__dirname, 'backbone-export-ft1-track.mjs')).href)});
      const table = csv.readCsv(fs.readFileSync(${JSON.stringify(TRACKS)}, 'utf8'));
      const cells = table.rows.find((row) => row[table.header.indexOf('track_id')] === m.DOC154_TRACK_ID);
      const row = Object.fromEntries(table.header.map((name, index) => [name, cells[index]]));
      const v1 = m.withoutSheets(row);
      const line = csv.writeCsv(table.header, [table.header.map((name) => v1[name])]).split('\\n')[1] + '\\n';
      const { createHash } = await import('node:crypto');
      const details = JSON.parse(v1.details);
      return {
        v1: createHash('sha256').update(line).digest('hex'),
        pinned: m.V1_ROW_SHA256,
        groups: details.groups.length,
        beside: details.beside_lines.map((entry) => [entry.block_index, entry.group_section]),
      };
    `);
    // V1_ROW_SHA256 is the sha256 of line 31 of seed_training_tracks.csv on main 9a16d32, lane YR's row
    // (checked against main when this lane was built; the PR records the check).
    expect(result.v1).toBe(result.pinned);
    expect(result.groups).toBe(2);
    expect(result.beside).toEqual([[5, 'DOC-154 sheet 1'], [10, 'DOC-154 sheet 2']]);
    // Lane YR's two beside lines come first, unchanged; ruling 2's ten follow (test 3).
    expect((details.beside_lines as Json[]).slice(0, 2).map((entry) => entry.group_section)).toEqual(['DOC-154 sheet 1', 'DOC-154 sheet 2']);
  });

  it('test 3: ruling 2\'s ten notes, five per sheet, each at its sheet line as the ruling text pairs them', () => {
    const notes = (details.beside_lines as Json[]).slice(2);
    expect(notes).toHaveLength(10);
    const SODIUM = 'hydration_monitoring_and_replacement';
    const MINORS = 'youth_weight_making_information';
    const USAB = 'USAB-R11';
    const expected: Record<string, [string, string][]> = {
      'DOC-154 sheet 3': [
        ['DAY -4 Speed & movement focus. Cut junk food, soda, excess salt.', SODIUM],
        ['DAY -4 Speed & movement focus. Cut junk food, soda, excess salt.', MINORS],
        ['DAY -3 Light technical work. Begin slightly lower carbs.', MINORS],
        ['DAY -1 REST / WEIGH-IN. Stay calm. Small sips after weigh-in.', USAB],
        ['No extreme weight cutting', MINORS],
      ],
      'DOC-154 sheet 4': [
        ['DAY -4 Speed & movement focus. Remove junk food and excess salt.', SODIUM],
        ['DAY -4 Speed & movement focus. Remove junk food and excess salt.', MINORS],
        ['DAY -3 Light technical work. Slightly reduce carbs.', MINORS],
        ['DAY -1 REST / WEIGH-IN. Stay calm. Small sips after weigh-in.', USAB],
        ['No extreme weight cutting', MINORS],
      ],
    };
    for (const section of SECTIONS) {
      const group = groups.find((candidate) => candidate.section === section) as Json;
      const own = notes.filter((note) => note.group_section === section);
      expect(own.map((note) => [note.sheet_text, note.line_key])).toEqual(expected[section]);
      // Placement: each note's sheet line is the block at its place, word for word.
      for (const note of own) expect(group.blocks[note.block_index].text).toBe(note.sheet_text);
    }
    for (const note of notes) {
      expect(note.ruling).toBe('OD-2026-11-16-004');
      expect(note.line_text).toBeTruthy();
      expect(note.sources.length).toBeGreaterThan(0);
    }
    // The USA Boxing line is lane YR's own, word for word; the Sodium line the Y2 hydration default's.
    const yrLine = (details.beside_lines as Json[])[0];
    for (const note of notes.filter((candidate) => candidate.line_key === USAB)) {
      expect([note.line_text, note.caveat, note.sources, note.status]).toEqual([yrLine.line_text, yrLine.caveat, yrLine.sources, undefined]);
    }
    const defaults = fs.readFileSync(path.join(WEB, 'seed-data/pathway-catalog/seed_pathway_stage_defaults.csv'), 'utf8');
    for (const note of notes.filter((candidate) => candidate.line_key === SODIUM)) {
      expect(note.line_text.startsWith('Sodium matters.')).toBe(true);
      expect(defaults.includes(note.line_text)).toBe(true);
      expect(note.status).toBe('REPORTED');
    }
    // The minors line is the one AI-drafted text: labelled on the record and on screen (its caveat), INFERRED.
    const minors = notes.filter((candidate) => candidate.line_key === MINORS);
    expect(minors).toHaveLength(6);
    for (const note of minors) {
      expect(note.status).toBe('INFERRED');
      expect(note.draft).toBe('AI draft (PL2 finding 2026-11-28, J3 A example; adopted by lane PL2, 2026-11-30; OD-2026-11-29-002 PL2 J3 A)');
      expect(note.caveat.startsWith(note.draft)).toBe(true);
      expect(note.line_text).toContain('(all weight-category sports, partly boxing)');
    }
    expect(new Set(minors.map((note) => note.line_text)).size).toBe(1);
    const labels = JSON.parse(doc154.field_labels) as Json;
    expect(labels.beside_lines.sources).toEqual(expect.arrayContaining(['Jason 2026-11-16 (OD-2026-11-16-004 ruling 2)', 'OD-2026-11-29-002 (PL2 O2 A, J3 A)']));
    // The field's own label says it is in part an AI draft, not only the notes.
    expect(labels.beside_lines.draft).toContain('AI draft, status INFERRED (OD-2026-11-29-002 PL2 J3 A)');
  });

  it('test 3: a paired line found twice, or a Sodium line no longer word for word in the Y2 default, stops the load', () => {
    const result = evaluate<{ twice: string; sodium: string }>(`
      const fs = await import('node:fs');
      const source = fs.readFileSync(${JSON.stringify(SOURCE)}, 'utf8');
      const defaults = fs.readFileSync(${JSON.stringify(path.join(WEB, 'seed-data/pathway-catalog/seed_pathway_stage_defaults.csv'))}, 'utf8');
      const stop = (fn) => { try { fn(); return 'no stop'; } catch (error) { return error.message; } };
      const groups = m.buildGroups(source);
      groups[0].blocks.push({ text: 'No extreme weight cutting', type: 'bullet' });
      return {
        twice: stop(() => m.buildNotes(groups, defaults)),
        sodium: stop(() => m.buildNotes(m.buildGroups(source), defaults.split('Sodium matters. Boxers train hot').join('Sodium counts. Boxers train hot'))),
      };
    `);
    expect(result.twice).toBe('DOC-154 sheet 3: "No extreme weight cutting" is found 2 times, not once');
    expect(result.sodium).toContain('the "Sodium matters" line is not word for word in the Y2 hydration_monitoring_and_replacement default');
  });

  it('test 2: the load changes the DOC-154 line and no other, and the committed file is what it writes (--check)', () => {
    const v1Text = evaluate<string>(`
      const fs = await import('node:fs');
      const csv = await import(${JSON.stringify(pathToFileURL(path.join(__dirname, 'backbone-export-ft1-track.mjs')).href)});
      const text = fs.readFileSync(${JSON.stringify(TRACKS)}, 'utf8');
      const table = csv.readCsv(text);
      const at = table.rows.findIndex((row) => row[table.header.indexOf('track_id')] === m.DOC154_TRACK_ID);
      const row = Object.fromEntries(table.header.map((name, index) => [name, table.rows[at][index]]));
      const v1 = m.withoutSheets(row);
      return csv.writeCsv(table.header, table.rows.map((cells, index) => (index === at ? table.header.map((name) => v1[name]) : cells)));
    `);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-pl2-load-test-'));
    const v1Path = path.join(dir, 'tracks-v1.csv');
    fs.writeFileSync(v1Path, v1Text);
    let loaded: string;
    try {
      loaded = evaluate<string>(`
        const fs = await import('node:fs');
        return m.loadSheets(fs.readFileSync(${JSON.stringify(v1Path)}, 'utf8'), fs.readFileSync(${JSON.stringify(SOURCE)}, 'utf8'));
      `);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(loaded).toBe(tracksText);
    const before = v1Text.split('\n');
    const after = loaded.split('\n');
    expect(after).toHaveLength(before.length);
    const changed = after.map((line, index) => (line === before[index] ? null : index)).filter((index) => index !== null);
    expect(changed).toEqual([rows.indexOf(doc154) + 1]);
    expect(writeCsv(header, rows.map((row) => header.map((name) => row[name])))).toBe(tracksText);

    const check = spawnSync(process.execPath, [LOAD, '--check'], { encoding: 'utf8' });
    expect([check.status, check.stdout.trim()]).toEqual([0, 'training-tracks/seed_training_tracks.csv: DOC-154 sheets 3 and 4 as loaded; nothing written']);
  });

  it('test 5: the header blanks stay as printed, and the new rows hold no address, link, phone number, weight or filled-in date', () => {
    // A name or other added word in a line is caught by test 1, which matches every line to its source.
    for (const group of groups.slice(2)) {
      expect(group.blocks.slice(0, 2)).toEqual([
        { type: 'text', text: 'Athlete: ____________ Weight Class: ______ Target Weight: ______' },
        { type: 'text', text: 'Weigh-In Date: ____________ Bout Date: ____________' },
      ]);
      const text = JSON.stringify(group);
      expect(text).not.toMatch(/@|https?:|\d{3}[-. ]\d{4}/); // no address, link or phone number
      expect(text).not.toMatch(/\d\s*(lb|lbs|kg|pounds?|kilos?)\b/i); // no weight
      // In the blocks, digits only in the day rows.
      const blockDigits = (group.blocks as Json[]).flatMap((block) => String(block.text).match(/\d+/g) ?? []);
      expect(blockDigits).toEqual(group.order === 3 ? ['5', '4', '3', '2', '1'] : ['6', '5', '4', '3', '2', '1']);
      // Every blank is still a run of underscores: nothing filled in.
      expect((group.blocks as Json[]).slice(0, 2).map((block) => String(block.text).replace(/_+/g, '_'))).toEqual([
        'Athlete: _ Weight Class: _ Target Weight: _',
        'Weigh-In Date: _ Bout Date: _',
      ]);
    }
  });
});
