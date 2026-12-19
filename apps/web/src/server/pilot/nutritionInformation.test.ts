import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';
import { ANTI_DOPING_KEY, EVIDENCE_KEY, evidenceNoteLines, textLines } from './nutritionInformation';
import { LONG_ROAD_TABLE_COLUMNS, longRoadTableFrom, supplementRowsIn } from './longRoadSupplementTable';

// The pure parts of the nutrition information read (NUTRI-1 PR 9 route, lane S1) and the AGREEMENT of the two seed copies of the Long Road table. The database and route are
// nutritionInformationRoute.pg.test.ts.
const COLUMNS = [...LONG_ROAD_TABLE_COLUMNS];
const row = (cells: string[]) => Object.fromEntries(COLUMNS.map((column, i) => [column, cells[i]]));
const GOOD = [
  row(['Creatine monohydrate', 'Strong', 'High', '3–5 g/day continuously; optional 20 g/day loading × 5–7 days', 'notes']),
  row(['Caffeine', 'Strong', 'High', '3–6 mg/kg, 45–60 min pre-competition', 'notes']),
  row(['Vitamin D', 'Strong if deficient', 'Correct deficiency', 'Per blood results', 'notes']),
];
const table = (rows: unknown[]) => ({ groups: [{ blocks: [{ type: 'table', rows }] }] });

describe('textLines and evidenceNoteLines', () => {
  it('split on " / " or a newline, trimmed, dropping blanks', () => {
    expect(textLines('one / two\nthree /  / four ')).toEqual(['one', 'two', 'three', 'four']);
    expect(textLines('')).toEqual([]);
  });

  it('the evidence note is the lines BEFORE the pipe table, never the table', () => {
    expect(evidenceNoteLines('First para. / Second para. / | Supplement | Evidence | / | Creatine | Strong |')).toEqual(['First para.', 'Second para.']);
    expect(evidenceNoteLines('A / | supplement | Evidence | x')).toEqual(['A']);
  });

  it('an unrecognised shape is null, never the whole text: no table marker, or nothing before it', () => {
    expect(evidenceNoteLines('A paragraph and no table')).toBeNull();
    expect(evidenceNoteLines('| Supplement | Evidence | / | Creatine | Strong |')).toBeNull();
    expect(evidenceNoteLines('')).toBeNull();
  });
});

describe('longRoadTableFrom', () => {
  it('gives all five columns for every row, in order, when the dose check could read the table', () => {
    const read = longRoadTableFrom([table(GOOD)]);
    expect(read).toEqual({
      available: true,
      columns: COLUMNS,
      rows: [
        { supplement: 'Creatine monohydrate', evidence: 'Strong', boxing_relevance: 'High', dosing: '3–5 g/day continuously; optional 20 g/day loading × 5–7 days', practical_notes: 'notes' },
        { supplement: 'Caffeine', evidence: 'Strong', boxing_relevance: 'High', dosing: '3–6 mg/kg, 45–60 min pre-competition', practical_notes: 'notes' },
        { supplement: 'Vitamin D', evidence: 'Strong if deficient', boxing_relevance: 'Correct deficiency', dosing: 'Per blood results', practical_notes: 'notes' },
      ],
    });
  });

  it('is available exactly when the dose check\'s own reading is: the same reason, and no rows, otherwise', () => {
    const reason = (detailsList: unknown[]) => {
      const read = longRoadTableFrom(detailsList);
      return read.available ? 'AVAILABLE' : read.reason;
    };
    expect(reason([])).toBe('no_current_track');
    expect(reason([{}])).toBe('no_supplement_table');
    expect(reason([table(GOOD), table(GOOD)])).toBe('ambiguous_table');
    expect(reason([table([...GOOD, row(['Odd', 'x', 'x', 'Take 12 or so', 'x'])])])).toBe('malformed_table'); // an unreadable dosing poisons the table
    expect(reason([table([row(['Vitamin D', 'x', 'x', 'Per blood results', 'x'])])])).toBe('no_numeric_rows');
    expect(reason([table([...GOOD, row(['caffeine ', 'x', 'x', '1–2 mg/kg, pre', 'x'])])])).toBe('ambiguous_table'); // the same supplement twice
  });

  it('a row that is missing one of the five columns, or has a non-text cell, makes the whole table malformed (a partial table is never shown)', () => {
    const missing = { Supplement: 'Nitrate', Evidence: 'Strong', 'Boxing relevance': 'High', Dosing: '6–8 mmol, 2–3 h pre-event' };
    expect(longRoadTableFrom([table([...GOOD, missing])])).toEqual({ available: false, reason: 'malformed_table' });
    expect(longRoadTableFrom([table([...GOOD, { ...GOOD[0], Evidence: 5, Supplement: 'Other' }])])).toEqual({ available: false, reason: 'malformed_table' });
    const read = longRoadTableFrom([table([...GOOD, missing])]);
    expect('rows' in read).toBe(false);
  });
});

describe('the two seed copies of the Long Road table agree (drift fails the build)', () => {
  const seed = (...parts: string[]) => path.resolve(__dirname, '../../../seed-data', ...parts);

  /** The pipe table inside the pathway default's display text: one array of cells per row, header first. */
  function pipeTable(displayText: string): string[][] {
    return displayText
      .split(/\s\/\s|\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('|'))
      .map((line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()));
  }

  it('the stage-defaults text and the training-track table hold the same supplements, columns and doses, row for row', () => {
    const pathway = readCsv(fs.readFileSync(seed('pathway-catalog', 'seed_pathway_stage_defaults.csv'), 'utf8'));
    const keyAt = pathway.header.indexOf('default_key');
    const textAt = pathway.header.indexOf('display_text');
    const evidence = pathway.records.filter((record) => record.cells[keyAt] === EVIDENCE_KEY);
    expect(evidence.length).toBeGreaterThan(0);
    // The same text at every stage: one copy.
    expect(new Set(evidence.map((record) => record.cells[textAt])).size).toBe(1);
    const fromText = pipeTable(evidence[0].cells[textAt]);

    const tracks = readCsv(fs.readFileSync(seed('training-tracks', 'seed_training_tracks.csv'), 'utf8'));
    const detailsAt = tracks.header.indexOf('details');
    const found = tracks.records
      .map((record) => record.cells[detailsAt] ?? '')
      .filter((raw) => raw.startsWith('{'))
      .map((raw) => JSON.parse(raw) as unknown)
      .flatMap((details) => {
        const rows = supplementRowsIn([details]);
        return 'rows' in rows ? [rows.rows] : [];
      });
    expect(found).toHaveLength(1);
    const fromTrack = found[0];

    expect(fromText[0]).toEqual(COLUMNS); // the header row
    const textRows = fromText.slice(1);
    expect(textRows).toHaveLength(fromTrack.length);
    fromTrack.forEach((trackRow, index) => {
      expect({ index, cells: COLUMNS.map((column) => trackRow[column]) }).toEqual({ index, cells: textRows[index] });
    });
  });

  it('the anti-doping text is stored once per stage with identical text, and the table reads whole from the seed track', () => {
    const pathway = readCsv(fs.readFileSync(seed('pathway-catalog', 'seed_pathway_stage_defaults.csv'), 'utf8'));
    const keyAt = pathway.header.indexOf('default_key');
    const textAt = pathway.header.indexOf('display_text');
    const anti = pathway.records.filter((record) => record.cells[keyAt] === ANTI_DOPING_KEY);
    expect(anti.length).toBeGreaterThan(0);
    expect(new Set(anti.map((record) => record.cells[textAt])).size).toBe(1);
    expect(textLines(anti[0].cells[textAt]).length).toBeGreaterThan(3);
    const tracks = readCsv(fs.readFileSync(seed('training-tracks', 'seed_training_tracks.csv'), 'utf8'));
    const detailsAt = tracks.header.indexOf('details');
    const details = tracks.records.map((record) => record.cells[detailsAt] ?? '').filter((raw) => raw.startsWith('{')).map((raw) => JSON.parse(raw) as unknown);
    const read = longRoadTableFrom(details.filter((candidate) => 'rows' in supplementRowsIn([candidate])));
    expect(read.available).toBe(true);
    if (read.available) expect(read.rows).toHaveLength(9);
  });
});
