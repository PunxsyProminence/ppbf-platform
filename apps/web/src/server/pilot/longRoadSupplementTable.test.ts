import fs from 'node:fs';
import path from 'node:path';

import { longRoadRulesFrom, supplementCellsIn } from './longRoadSupplementTable';

// The pure half of the Long Road table reader (NUTRI-2 N2-7 part c1). The database read is in longRoadSupplementTable.pg.test.ts.
const table = (rows: unknown[]) => ({ groups: [{ blocks: [{ type: 'text', text: 'x' }, { type: 'table', rows }] }] });
const GOOD = [
  { Supplement: 'Creatine monohydrate', Dosing: '3–5 g/day continuously; optional 20 g/day loading × 5–7 days' },
  { Supplement: 'Caffeine', Dosing: '3–6 mg/kg, 45–60 min pre-competition' },
  { Supplement: 'Vitamin D', Dosing: 'Per blood results' },
];

describe('longRoadRulesFrom fails closed', () => {
  it('reads a good table into the numeric rows only', () => {
    const read = longRoadRulesFrom([table(GOOD)]);
    expect(read.available).toBe(true);
    if (read.available) expect(read.rules.map((rule) => rule.supplement)).toEqual(['Creatine monohydrate', 'Caffeine']);
  });

  it('gives no rules, and says why, for every way the table can be wrong', () => {
    const reason = (detailsList: unknown[]) => {
      const read = longRoadRulesFrom(detailsList);
      return read.available ? 'AVAILABLE' : read.reason;
    };
    expect(reason([])).toBe('no_current_track');
    expect(reason([{}])).toBe('no_supplement_table');
    expect(reason([null, 'x', 4, [], { groups: 'no' }, { groups: [null, { blocks: 'no' }, { blocks: [null, { type: 'table' }] }] }])).toBe('no_supplement_table');
    // A table without BOTH columns is not the supplement table.
    expect(reason([table([{ Supplement: 'Creatine', Notes: 'x' }])])).toBe('no_supplement_table');
    // Two tables, in one row or across rows, are ambiguous: never pick one.
    expect(reason([table(GOOD), table(GOOD)])).toBe('ambiguous_table');
    expect(reason([{ groups: [{ blocks: [{ type: 'table', rows: GOOD }, { type: 'table', rows: GOOD }] }] }])).toBe('ambiguous_table');
    // A row whose cells are not text, or whose supplement is blank.
    expect(reason([table([...GOOD, { Supplement: 'X', Dosing: 12 }])])).toBe('malformed_table');
    expect(reason([table([...GOOD, { Supplement: 7, Dosing: '3–5 g/day' }])])).toBe('malformed_table');
    expect(reason([table([...GOOD, { Supplement: '  ', Dosing: '3–5 g/day' }])])).toBe('malformed_table');
    expect(reason([table([...GOOD, 'not a row'])])).toBe('malformed_table');
    // A Dosing cell with a number the parser cannot read poisons the whole table, not just its row (the parser throws).
    expect(reason([table([...GOOD, { Supplement: 'New thing', Dosing: 'Take 12 or so' }])])).toBe('malformed_table');
    expect(reason([table([...GOOD, { Supplement: 'Odd', Dosing: '6–3 g/day' }])])).toBe('malformed_table');
    // The same supplement twice (any spelling that matches as a pick) with different numbers: the first would win silently, so none is used.
    expect(reason([table([...GOOD, { Supplement: 'caffeine ', Dosing: '1–2 mg/kg, 45–60 min pre-competition' }])])).toBe('ambiguous_table');
    expect(reason([table([...GOOD, { Supplement: 'CAFFEINE', Dosing: '3–6 mg/kg, 45–60 min pre-competition' }])])).toBe('ambiguous_table');
    // A table that parses to no numeric row gives nothing to check against.
    expect(reason([table([{ Supplement: 'Vitamin D', Dosing: 'Per blood results' }])])).toBe('no_numeric_rows');
    expect(reason([table([])])).toBe('no_supplement_table');
  });

  it('never returns a rule for an unavailable table (no partial answer)', () => {
    const read = longRoadRulesFrom([table([...GOOD, { Supplement: 'Bad', Dosing: 'Take 12 or so' }])]);
    expect(read).toEqual({ available: false, reason: 'malformed_table' });
    expect('rules' in read).toBe(false);
  });
});

describe('supplementCellsIn', () => {
  it('returns the cells exactly as written, in order', () => {
    expect(supplementCellsIn([table(GOOD)])).toEqual({ cells: GOOD.map((row) => ({ supplement: row.Supplement, dosing: row.Dosing })) });
  });
});

describe('the seed text itself reads', () => {
  it('the seed tracks file gives exactly the five numeric rows the plan lists', () => {
    const seed = path.resolve(__dirname, '../../../seed-data/training-tracks/seed_training_tracks.csv');
    const text = fs.readFileSync(seed, 'utf8');
    // Find the details JSON that holds the supplement table without a CSV parser: it is the one JSON object that has both header cells.
    const start = text.indexOf('"{""chapter_heading"":""2. Nutrition, Body Composition and Supplementation""');
    expect(start).toBeGreaterThan(0);
    let end = start + 1;
    for (; end < text.length; end += 1) {
      if (text[end] === '"' && text[end + 1] !== '"' && text[end - 1] !== '"') break;
      if (text[end] === '"' && text[end + 1] === '"') end += 1;
    }
    const details = JSON.parse(text.slice(start + 1, end).replace(/""/g, '"'));
    const read = longRoadRulesFrom([details]);
    expect(read.available).toBe(true);
    if (read.available) {
      expect(read.rules.map((rule) => rule.supplement)).toEqual(['Creatine monohydrate', 'Caffeine', 'Sodium bicarbonate', 'β-alanine', 'Dietary nitrate (beetroot)']);
    }
  });
});
