import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// Lane CONTENT-FIX-1 (Jason, 2026-12-27: "your job is to fix the content"): 31 existing drills get a purpose, a real
// setup and three plain levels in place of stock text. This pins which drills changed and that the stock text stays out.
// It checks form only. No test here says the coaching is right: a coach has not reviewed these drafts.

const DIR = path.resolve(__dirname, '../../../seed-data/drill-library');
type Row = Record<string, string>;
function load(file: string): Row[] {
  const table = readCsv(fs.readFileSync(path.join(DIR, file), 'utf8'));
  expect(table.problems).toEqual([]);
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
}

const MARK = 'AI draft, lane CONTENT-FIX-1, 2026-12-27';
const DRILLS = [
  'drl_0eaa11e875ffef',
  'drl_111f0a8ae15fc3',
  'drl_1315b52f037c2a',
  'drl_160ff16df2a668',
  'drl_25e4934a3ab2ab',
  'drl_2d85a3b7a132a7',
  'drl_31f81811de1b2f',
  'drl_325b6ba2613eb0',
  'drl_367b662564784e',
  'drl_3c2aad1eb8baa9',
  'drl_40acc6820f5df6',
  'drl_786d761c9321c0',
  'drl_7b05e2c6d49010',
  'drl_7e09f9990ea721',
  'drl_81b9474a9fc367',
  'drl_8549299fc8d8c7',
  'drl_87d9424cc9f2a3',
  'drl_93b8eac77911a2',
  'drl_9de5719225a39c',
  'drl_a8fcfc8f0a4c63',
  'drl_acf2fe66e284ff',
  'drl_b101573cb451e4',
  'drl_d0af795c388a24',
  'drl_d54f831b93ec55',
  'drl_dbb0347500e7eb',
  'drl_e1f757f0c3e703',
  'drl_e3362ef055ceff',
  'drl_e7587c167c1ebd',
  'drl_edb69a2d822df7',
  'drl_f472a511f53d54',
  'drl_f54d4fe102fb09',
];
const STOCK = [
  'standard system level, the intended real demand',
  'Is the athlete repeating the target behaviour without the coach adding words',
  'Can the athlete still respond to one cue.',
  'Does the harder version still display the same lesson',
];
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

const library = load('seed_drill_library.csv');
const levels = load('seed_drill_scale_levels.csv');
const cues = load('seed_drill_cues.csv');

describe('lane CONTENT-FIX-1 drill cards', () => {
  it('marks exactly its 31 drills', () => {
    expect(library.filter((row) => row.field_labels.includes(MARK)).map((row) => row.drill_id).sort()).toEqual(DRILLS);
  });

  it.each(DRILLS)('%s has a real setup, its own purpose, a cue and three short levels with no stock text', (id) => {
    const drill = library.find((row) => row.drill_id === id) as Row;
    const own = levels.filter((row) => row.drill_id === id);
    expect(words(drill.standard_setup)).toBeGreaterThan(5);
    expect(drill.purpose).not.toBe(drill.target_behavior);
    expect(cues.some((row) => row.drill_id === id && row.cue_text.trim() !== '')).toBe(true);
    expect(own.map((row) => row.scale_level).sort()).toEqual(['A', 'B', 'C']);
    for (const level of own) {
      const text = `${level.demand_description} ${level.coach_watch_point}`;
      for (const stock of STOCK) expect(text).not.toContain(stock);
      expect(words(level.demand_description)).toBeLessThanOrEqual(50);
      expect(level.coach_watch_point.trim()).not.toBe('');
      // Honest state: rewritten by AI, not yet reviewed by a coach.
      expect(level.authoring_state).toBe('scaffold_needs_coach_review');
    }
  });

  it('briefs the incoming partner in Open Sparring and keeps partner force out of the neck hold', () => {
    const harder = (id: string) => levels.find((row) => row.drill_id === id && row.scale_level === 'C')?.demand_description ?? '';
    expect(harder('drl_93b8eac77911a2')).toContain('already briefed on intensity and the stop call');
    expect(harder('drl_93b8eac77911a2')).not.toContain('uninformed');
    expect(harder('drl_b101573cb451e4')).toContain('No partner force.');
  });
});
