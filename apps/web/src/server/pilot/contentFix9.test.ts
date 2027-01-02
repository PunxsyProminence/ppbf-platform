import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// Lane CONTENT-FIX-9 (Jason, 2027-01-02: "ok lets do it", to "Want me to rewrite the other 120 broken cards next ...?"):
// drill cards a volunteer could not run, rewritten whole. These tests pin which drills carry the lane's mark and the
// rules the rewrite was held to, not the words, so a later coach edit to one card does not fail them.

const DIR = path.resolve(__dirname, '../../../seed-data/drill-library');
const MARK = 'AI draft, lane CONTENT-FIX-9, 2027-01-02';
type Row = Record<string, string>;
type Label = { draft?: string; status?: string; sources?: string[]; basis?: string };
const load = (file: string): Row[] => {
  const table = readCsv(fs.readFileSync(path.join(DIR, file), 'utf8'));
  expect(table.problems).toEqual([]);
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
};
const library = load('seed_drill_library.csv');
const levels = load('seed_drill_scale_levels.csv');
const labelsOf = (row: Row) => (row.field_labels === '' ? {} : JSON.parse(row.field_labels)) as Record<string, Label>;
const lane = library.filter((row) => Object.values(labelsOf(row)).some((label) => label?.draft?.startsWith(MARK)));

const DRILLS = [
  'drl_0011ad94ece33f', 'drl_005bea3042938a', 'drl_0241c0c5b4dcdc', 'drl_0ef91e6a066df9', 'drl_10fa3a5f473079',
  'drl_139d7c29037bf2', 'drl_1508f028c4ce4e', 'drl_179419bceeab59', 'drl_190554e0eba627', 'drl_19a07357174d84',
  'drl_1f5bf3a2ca967b', 'drl_212fcecb3deb20', 'drl_26a97e355c0e0a', 'drl_2a8abfdd27e2d8', 'drl_2b27785918f43a',
  'drl_2b613fdea8df14', 'drl_2bb0239b1feb98', 'drl_2e44ede7bb11f3', 'drl_301d51528b3b95', 'drl_3946fb8c051668',
  'drl_399d6a9854ebc4', 'drl_3a7d3d8b98dcf5', 'drl_3c9cf54f121e59', 'drl_3e6e7bb1bac937', 'drl_408f3d03aa64d9',
  'drl_40c93158cecfe6', 'drl_40e8a97805eaa9', 'drl_41d9f3ac453d89', 'drl_42952c5463c94f', 'drl_46040657d32624',
  'drl_478db0c9f74694', 'drl_4bacc9667a260c', 'drl_4cc1133e4158e8', 'drl_4d2890f04a7e97', 'drl_4f2ac372a75483',
  'drl_5093325d1b6985', 'drl_5146fb0b88c856', 'drl_526c24512787c1', 'drl_558fc9e8f7ddc3', 'drl_583240a1b1c142',
  'drl_5a2cefd0da5f43', 'drl_5a4c1a9ba01995', 'drl_5c41d88c641246', 'drl_5c8883024d9b0f', 'drl_5fa9e2642be19e',
  'drl_631ca619421980', 'drl_666501c9ea3b86', 'drl_683b8d0b43ce8f', 'drl_6a0330c66453e7', 'drl_74a68492b7bf0a',
  'drl_75c3dd626dbaf3', 'drl_7996a83c837710', 'drl_7c236b9eb91129', 'drl_7d186d942e9231', 'drl_83eee740e9f95d',
  'drl_85801e46148875', 'drl_874a49f4131634', 'drl_89f61b02c6f395', 'drl_8a53a7fe52bfd9', 'drl_8ebc7448957cbc',
  'drl_8fd6aaa8793cdc', 'drl_930912572f4f19', 'drl_93986f4b180e8e', 'drl_93b8eac77911a2', 'drl_943bd2ab36b53f',
  'drl_98ae21d0c51ad6', 'drl_99429f59282dc9', 'drl_9eca45caadf421', 'drl_9eef0052f5db82', 'drl_a0a401c1a1f9b0',
  'drl_a33d1cdfc3a115', 'drl_a5db6a80e4690e', 'drl_a5e4111f7751a7', 'drl_a9ff103e1c4043', 'drl_aa76f51cee40bf',
  'drl_aa799e4a9d4124', 'drl_ab12445c3cca05', 'drl_ad53c0356e5e9f', 'drl_b1a9293ee9b68a', 'drl_b1b428df73e6b7',
  'drl_b2fcf989112703', 'drl_b42b093bdaf8e9', 'drl_b468505f0855bc', 'drl_b6676091d3de0b', 'drl_b6903e7c2c7291',
  'drl_b7720d791b970b', 'drl_b9870b306de67f', 'drl_bca185cddd1aab', 'drl_bced4f4097a90f', 'drl_c8914faba75ca8',
  'drl_cc80fdff371d36', 'drl_ccd7e2b04e7743', 'drl_cd32f3dc72a875', 'drl_cdee27c3f1305d', 'drl_d0377842e9acce',
  'drl_d6f7d5926df898', 'drl_d822a0557f8882', 'drl_df4b0dc54e6323', 'drl_e1d122595da5f1', 'drl_e3362ef055ceff',
  'drl_e47db65727d16a', 'drl_e5a0edb1354d0c', 'drl_e7279a0244efa5', 'drl_e8c9827199d786', 'drl_ea45a32f9cc77f',
  'drl_eb2a1577d4f5b0', 'drl_ecdd8127dc1549', 'drl_ed23bc43895ed8', 'drl_ed645f6d93fabc', 'drl_eebe09a3c7aa46',
  'drl_ef2aac952af1af', 'drl_ef916938364d43', 'drl_f10d545bac88fc', 'drl_f10d64eeeef7f9', 'drl_f49dc21b0918ef',
  'drl_f5d10bfec46b61', 'drl_f71c195e47aed4', 'drl_fa246bf3c4e076', 'drl_fd49bfa464b097', 'drl_ff874031bf948d',
];

/** Cards run once in a session (a talk, a log, a briefing, a check): "8 of 10 attempts" means nothing there. */
const ONCE_A_SESSION = [
  'drl_005bea3042938a', 'drl_0ef91e6a066df9', 'drl_1f5bf3a2ca967b', 'drl_26a97e355c0e0a', 'drl_3946fb8c051668',
  'drl_478db0c9f74694', 'drl_4cc1133e4158e8', 'drl_5093325d1b6985', 'drl_5a4c1a9ba01995', 'drl_7996a83c837710',
  'drl_83eee740e9f95d', 'drl_874a49f4131634', 'drl_8ebc7448957cbc', 'drl_8fd6aaa8793cdc', 'drl_930912572f4f19',
  'drl_a5db6a80e4690e', 'drl_b6676091d3de0b', 'drl_b6903e7c2c7291', 'drl_b7720d791b970b', 'drl_df4b0dc54e6323',
  'drl_e7279a0244efa5', 'drl_ecdd8127dc1549', 'drl_f10d64eeeef7f9',
];

const CONTACT = ['none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'];

describe('lane CONTENT-FIX-9 drill cards', () => {
  it('marks exactly its drills', () => {
    expect(lane.map((row) => row.drill_id).sort()).toEqual(DRILLS);
  });

  it('fills every box a coach reads, in numbered steps, with one correction for each mistake', () => {
    for (const row of lane) {
      const id = row.drill_id;
      for (const field of ['purpose', 'standard_setup', 'execution', 'what_good_looks_like', 'what_bad_looks_like', 'corrections', 'exit_condition', 'correction_path']) {
        expect({ id, field, blank: row[field].trim() === '' }).toEqual({ id, field, blank: false });
      }
      const steps = row.execution.split('\n\n');
      expect({ id, numbered: steps.every((step, i) => step.startsWith(`${i + 1}. `)) }).toEqual({ id, numbered: true });
      expect({ id, steps: steps.length >= 2 && steps.length <= 5 }).toEqual({ id, steps: true });
      const lines = (text: string) => text.split('\n').filter((line) => line.trim() !== '').length;
      expect({ id, fixes: lines(row.corrections) }).toEqual({ id, fixes: lines(row.what_bad_looks_like) });
    }
  });

  it('gives three levels that differ, each a full instruction', () => {
    for (const row of lane) {
      const own = levels.filter((level) => level.drill_id === row.drill_id).sort((a, b) => a.scale_level.localeCompare(b.scale_level));
      expect({ id: row.drill_id, levels: own.map((level) => level.scale_level).join('') }).toEqual({ id: row.drill_id, levels: 'ABC' });
      expect(new Set(own.map((level) => level.demand_description)).size).toBe(3);
      for (const level of own) {
        expect({ id: row.drill_id, level: level.scale_level, short: level.demand_description.split(/\s+/).length < 8 }).toEqual({ id: row.drill_id, level: level.scale_level, short: false });
        // An easier level may have less contact than the drill (Open Sparring's level A is light technical); none may have more.
        expect({ id: row.drill_id, level: level.scale_level, more: CONTACT.indexOf(level.contact_level) > CONTACT.indexOf(row.contact_level) }).toEqual({ id: row.drill_id, level: level.scale_level, more: false });
      }
    }
  });

  it('labels what it wrote as an AI draft with no coach review, and never as approved', () => {
    for (const row of lane) {
      for (const [field, label] of Object.entries(labelsOf(row))) {
        if (!label?.draft?.startsWith(MARK)) continue;
        expect({ id: row.drill_id, field, status: label.status }).toEqual({ id: row.drill_id, field, status: 'INFERRED' });
        expect(label.draft).toContain('no coach review yet');
        expect((label.sources ?? []).length).toBeGreaterThan(0);
        for (const source of label.sources ?? []) expect({ id: row.drill_id, field, source, approval: /^Jason \d{4}-\d{2}-\d{2}/.test(source) }).toEqual({ id: row.drill_id, field, source, approval: false });
      }
    }
  });

  it('asks for no count out of ten on a card that runs once a session', () => {
    for (const id of ONCE_A_SESSION) {
      const row = lane.find((drill) => drill.drill_id === id);
      expect({ id, found: row !== undefined }).toEqual({ id, found: true });
      expect({ id, count: /\b\d+ of 10\b/.test(row?.exit_condition ?? '') }).toEqual({ id, count: false });
    }
  });
});
