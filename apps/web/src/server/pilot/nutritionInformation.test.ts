import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';
import { ANTI_DOPING_KEY, EVIDENCE_KEY, evidenceNoteLines, nutritionReadingsFrom, textLines } from './nutritionInformation';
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

const group = (order: number, section: string, heading: string, blocks: unknown[]) => ({ order, section, heading, source: `${section} (The Long Road)`, blocks });
const track = (...groups: unknown[]) => ({ groups });

describe('nutritionReadingsFrom: the nutrition track\'s own text, group by group', () => {
  it('returns each group\'s heading, source and blocks in the record\'s order, word for word', () => {
    const read = nutritionReadingsFrom([track(
      group(2, 'LR-157', '2.4 Hydration', [{ type: 'bullet', text: 'Monitor urine colour' }]),
      group(1, 'LR-154', '2.1 Energy availability', [{ type: 'text', text: 'Are you eating enough?' }, { type: 'subheading', text: 'A sub' }]),
    )]);
    expect(read).toEqual({
      available: true,
      sections: [
        { heading: '2.1 Energy availability', source: 'LR-154 (The Long Road)', blocks: [{ kind: 'text', text: 'Are you eating enough?' }, { kind: 'subheading', text: 'A sub' }] },
        { heading: '2.4 Hydration', source: 'LR-157 (The Long Road)', blocks: [{ kind: 'bullet', text: 'Monitor urine colour' }] },
      ],
    });
  });

  it('leaves out the group that carries the table (by structure, whatever its label): the table, evidence note and anti-doping text are shown once, from their own places', () => {
    const read = nutritionReadingsFrom([track(
      group(1, 'LR-154', 'Energy', [{ type: 'text', text: 'kept' }]),
      group(3, 'LR-160', '2.7 Supplementation', [{ type: 'text', text: 'intro' }, { type: 'table', rows: [{ Supplement: 'Creatine', Dosing: '3 g' }] }, { type: 'subheading', text: '2.7.1 Contamination' }, { type: 'text', text: 'anti-doping words' }]),
    )]);
    expect(read).toEqual({ available: true, sections: [{ heading: 'Energy', source: 'LR-154 (The Long Road)', blocks: [{ kind: 'text', text: 'kept' }] }] });
    expect(JSON.stringify(read)).not.toMatch(/intro|anti-doping|Contamination/);
  });

  it('a group with some OTHER table keeps its text and only that table block is skipped (only the supplement table marks a group as the left-out one)', () => {
    const read = nutritionReadingsFrom([track(group(1, 'LR-157', 'Hydration', [{ type: 'text', text: 'before' }, { type: 'table', header: ['Food', 'Carbs'], rows: [{ Food: 'Rice', Carbs: '28 g' }] }, { type: 'text', text: 'after' }]))]);
    expect(read).toEqual({ available: true, sections: [{ heading: 'Hydration', source: 'LR-157 (The Long Road)', blocks: [{ kind: 'text', text: 'before' }, { kind: 'text', text: 'after' }] }] });
  });

  it('a group labelled LR-160 that holds no table is NOT hidden (the rule is the table, not the label), and blank blocks are dropped', () => {
    const read = nutritionReadingsFrom([track(group(1, 'LR-160', 'Not the table group', [{ type: 'text', text: '   ' }, { type: 'text', text: 'kept' }]))]);
    expect(read).toMatchObject({ available: true, sections: [{ heading: 'Not the table group', blocks: [{ kind: 'text', text: 'kept' }] }] });
  });

  it('says why there is nothing, and never shows part of a track: none, several, an unknown block type, a group without heading or source, or nothing left', () => {
    expect(nutritionReadingsFrom([])).toEqual({ available: false, reason: 'no_current_track' });
    expect(nutritionReadingsFrom([track(), track()])).toEqual({ available: false, reason: 'ambiguous_track' });
    expect(nutritionReadingsFrom([track(group(1, 'LR-154', 'Energy', [{ type: 'text', text: 'ok' }, { type: 'image', text: 'x' }]))])).toEqual({ available: false, reason: 'unrecognised' });
    expect(nutritionReadingsFrom([track({ order: 1, section: 'LR-154', blocks: [{ type: 'text', text: 'x' }] })])).toEqual({ available: false, reason: 'unrecognised' });
    expect(nutritionReadingsFrom([track(group(1, 'LR-154', 'Energy', [{ type: 'text', text: 3 }]))])).toEqual({ available: false, reason: 'unrecognised' });
    expect(nutritionReadingsFrom([track(group(1, 'LR-160', 'only the table group', [{ type: 'table', rows: [{ Supplement: 'Creatine', Dosing: '3 g' }] }]))])).toEqual({ available: false, reason: 'unrecognised' });
    expect(nutritionReadingsFrom(['not an object'])).toEqual({ available: false, reason: 'unrecognised' });
    expect(nutritionReadingsFrom([track(group(1, 'LR-154', 'Energy', [{ type: 'text', text: 'ok' }]), 'not a group')])).toEqual({ available: false, reason: 'unrecognised' });
    expect(nutritionReadingsFrom([track(group(1, 'LR-154', 'Energy', [{ type: 'text', text: 'ok' }]), null)])).toEqual({ available: false, reason: 'unrecognised' });
  });

  it('the seed track gives its four reading groups verbatim and none of the supplement group\'s text', () => {
    const seed = (...parts: string[]) => path.resolve(__dirname, '../../../seed-data', ...parts);
    const tracks = readCsv(fs.readFileSync(seed('training-tracks', 'seed_training_tracks.csv'), 'utf8'));
    const idAt = tracks.header.indexOf('track_id');
    const detailsAt = tracks.header.indexOf('details');
    const record = tracks.records.find((candidate) => candidate.cells[idAt] === 'trk_2df60b2c5aec82');
    expect(record).toBeDefined();
    const raw = JSON.parse(record!.cells[detailsAt]) as { groups: Array<{ section: string; heading: string; blocks: Array<{ type: string; text?: string }> }> };
    const read = nutritionReadingsFrom([raw]);
    expect(read.available).toBe(true);
    if (!read.available) return;
    const expected = raw.groups.filter((candidate) => !candidate.blocks.some((block) => block.type === 'table'));
    expect(read.sections.map((section) => section.heading)).toEqual(expected.map((candidate) => candidate.heading));
    expect(read.sections).toHaveLength(4);
    for (const [i, section] of read.sections.entries()) {
      expect(section.blocks.map((block) => block.text)).toEqual(expected[i].blocks.filter((block) => block.type !== 'table').map((block) => block.text));
    }
    expect(JSON.stringify(read)).not.toMatch(/Informed Sport|2\.7\.1/);
  });

  it('the group left out is shown once elsewhere: its text blocks equal the evidence note followed by the anti-doping text (drift would silently drop or stale track text)', () => {
    const seed = (...parts: string[]) => path.resolve(__dirname, '../../../seed-data', ...parts);
    const tracks = readCsv(fs.readFileSync(seed('training-tracks', 'seed_training_tracks.csv'), 'utf8'));
    const record = tracks.records.find((candidate) => candidate.cells[tracks.header.indexOf('track_id')] === 'trk_2df60b2c5aec82');
    const raw = JSON.parse(record!.cells[tracks.header.indexOf('details')]) as { groups: Array<{ blocks: Array<{ type: string; text?: string }> }> };
    const carrying = raw.groups.filter((candidate) => candidate.blocks.some((block) => block.type === 'table'));
    expect(carrying).toHaveLength(1);
    const pathway = readCsv(fs.readFileSync(seed('pathway-catalog', 'seed_pathway_stage_defaults.csv'), 'utf8'));
    const textOf = (key: string): string => {
      const found = pathway.records.find((candidate) => candidate.cells[pathway.header.indexOf('default_key')] === key);
      return found?.cells[pathway.header.indexOf('display_text')] ?? '';
    };
    const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
    const shownElsewhere = [...(evidenceNoteLines(textOf(EVIDENCE_KEY)) ?? []), ...textLines(textOf(ANTI_DOPING_KEY))].map(squash);
    const inTheGroup = carrying[0].blocks.filter((block) => block.type === 'text').map((block) => squash(block.text ?? ''));
    // Nothing else is in that group: its blocks are the intro, the table, ONE subheading (2.7.1) and the texts, so an added paragraph of any kind fails here instead of vanishing.
    expect(carrying[0].blocks.filter((block) => block.type !== 'text' && block.type !== 'table').map((block) => block.type)).toEqual(['subheading']);
    expect(shownElsewhere.length).toBeGreaterThan(3);
    expect(inTheGroup).toEqual(shownElsewhere);
  });
});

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
