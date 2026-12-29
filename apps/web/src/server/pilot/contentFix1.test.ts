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
const MARK_2 = 'AI draft, lane CONTENT-FIX-2, 2026-12-28';
const DRILLS_2 = [
  'drl_006134ad264754',
  'drl_087353a71f3b4e',
  'drl_0af42a73a6878f',
  'drl_129b59c4f4dd76',
  'drl_1d6e36f12d7c87',
  'drl_2713ad55cfcbf0',
  'drl_39ed71de8c14cd',
  'drl_3e2e2cb0a54792',
  'drl_4347e2c1a20806',
  'drl_43da0d1ce221fe',
  'drl_45d9662ee44c36',
  'drl_5c075cf813c4d8',
  'drl_61b0f5ffcdff04',
  'drl_681a54fa579bb1',
  'drl_81c1dc6ae59852',
  'drl_9994cbb4a19315',
  'drl_b2fcf989112703',
  'drl_b67ee94d958d32',
  'drl_badeec66ed769d',
  'drl_c256be2f4f5fab',
  'drl_c339eeabf109d4',
  'drl_c8fa1590a8649a',
  'drl_cb54d49d71c270',
  'drl_d305c9e9ba7ddd',
  'drl_d79b33ee316e09',
  'drl_da603edd55075d',
  'drl_e0428b3066b8c2',
  'drl_e87143cad096a4',
  'drl_ec1217050c15b0',
  'drl_f84ea554b6aae6',
];
const MARK_3 = 'AI draft, lane CONTENT-FIX-3, 2026-12-28';
const DRILLS_3 = [
  'drl_0ffe13585e6bdc',
  'drl_1f5bf3a2ca967b',
  'drl_225e5d543beb1f',
  'drl_22a255209c1c9b',
  'drl_3a682d5a98e954',
  'drl_403a46cda65935',
  'drl_472ef7f81f3356',
  'drl_47e30881c7b416',
  'drl_480bb9dea67e50',
  'drl_61ef34ab64a92c',
  'drl_87f94622479ae5',
  'drl_9e0e66daf70fed',
  'drl_b37c52526817b7',
  'drl_b755caac79e37e',
  'drl_c11293701ebdec',
  'drl_c16cda24f9fce2',
  'drl_c30d15370004ba',
  'drl_cae76c934d4067',
  'drl_d418eb017730d7',
  'drl_e9d88bb256a70c',
  'drl_ed59c17ae9a3b1',
  'drl_ee5abe0d5aa056',
  'drl_f0b1aab1457617',
  'drl_f9e5a58017fd10',
  'drl_ff1c5f67a3635b',
];
const MARK_4 = 'AI draft, lane CONTENT-FIX-4, 2026-12-28';
const DRILLS_4 = [
  'drl_01fa10cd503857',
  'drl_06673587c434a7',
  'drl_08c95a746f83e9',
  'drl_146f4afdc88839',
  'drl_15847de4920418',
  'drl_1ad44e91b32842',
  'drl_2d0193a7c52e58',
  'drl_3554c55ab8b584',
  'drl_3c9cf54f121e59',
  'drl_3df01682e604dd',
  'drl_4700995bab7b07',
  'drl_484dc64b436811',
  'drl_5c3353db6cc6ab',
  'drl_70d70c8e6af657',
  'drl_7908566cc70d14',
  'drl_7af719b3b85e94',
  'drl_8590c60fd782a8',
  'drl_8c5a8a78b41320',
  'drl_9b6c91030876ae',
  'drl_a1b0aa882e6719',
  'drl_af8541eacc70e5',
  'drl_b761c27849920e',
  'drl_dbde0fe502575d',
  'drl_f44b6b2f12ba97',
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

  it('marks exactly the drills of batches 2, 3 and 4', () => {
    expect(library.filter((row) => row.field_labels.includes(MARK_2)).map((row) => row.drill_id).sort()).toEqual(DRILLS_2);
    expect(library.filter((row) => row.field_labels.includes(MARK_3)).map((row) => row.drill_id).sort()).toEqual(DRILLS_3);
    expect(library.filter((row) => row.field_labels.includes(MARK_4)).map((row) => row.drill_id).sort()).toEqual(DRILLS_4);
  });

  it.each([...DRILLS, ...DRILLS_2, ...DRILLS_3, ...DRILLS_4])('%s has a real setup, its own purpose, a cue and three short levels with no stock text', (id) => {
    const drill = library.find((row) => row.drill_id === id) as Row;
    const own = levels.filter((row) => row.drill_id === id);
    expect(words(drill.standard_setup)).toBeGreaterThan(5);
    expect(drill.purpose).not.toBe(drill.target_behavior);
    // A coach writes the cues for the Sensory-Adapted Cue Drill (pinned in drillCuesFive.test.ts).
    if (id !== 'drl_06673587c434a7') {
      expect(cues.some((row) => row.drill_id === id && row.cue_text.trim() !== '')).toBe(true);
    }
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

  // After the independent review of 2026-12-29: "If it breaks", "Move on when" and the gear line agree with the rewritten card.
  it('keeps the follow-up fixes to single drills', () => {
    const drill = (id: string) => library.find((row) => row.drill_id === id) as Row;
    const level = (id: string, scale: string) => levels.find((row) => row.drill_id === id && row.scale_level === scale)?.demand_description ?? '';
    expect(drill('drl_81b9474a9fc367').corrections).toContain('Drop the intensity a notch the moment gasping appears rather than letting them grind through it.');
    expect(drill('drl_f54d4fe102fb09').execution).toContain('Face the other way and repeat.');
    expect(level('drl_f472a511f53d54', 'B')).toContain('More band tension than level A');
    expect(level('drl_087353a71f3b4e', 'A')).toContain('a quarter turn to the side');
    expect(level('drl_e0428b3066b8c2', 'B')).toContain('the partner switches stance');
    expect(drill('drl_0ffe13585e6bdc').exit_condition).toContain('against an opposite stance');
    for (const id of ['drl_d418eb017730d7', 'drl_47e30881c7b416']) {
      expect(drill(id).exit_condition).toContain('in the same round as last time or later');
      expect(drill(id).exit_condition).not.toContain('8 of 10');
    }
    for (const row of library) {
      if (/\b(in|and) gloves\b/.test(row.standard_setup) && row.field_labels.includes('lane CONTENT-FIX')) {
        expect({ id: row.drill_id, gear: row.equipment_needed }).not.toEqual({ id: row.drill_id, gear: 'none' });
      }
    }
  });
});
