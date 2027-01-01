import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';
import {
  getAthleteDrillDetail, getDrillWithDetail, listAthleteCueLibrary, listAthleteDrillLibrary, listCueLibrary, listDrillLibrary,
} from './drillLibraryV3';
import { listConstraintLibrary } from './constraintLibrary';
import { listEasierLinks } from './drillEasierLinks';
import { NOT_PARKED, notParked, PARKED_DRILL_LINEAGES } from './parkedDrills';

const sent: string[] = [];
jest.mock('./db', () => ({
  query: jest.fn(async (sql: string) => { sent.push(sql); return sql.includes('from pilot.drill_library d') ? [{ drill_id: 'x', name: 'X' }] : []; }),
  queryOne: jest.fn(async (sql: string) => { sent.push(sql); return null; }),
}));
beforeEach(() => { sent.length = 0; });

const SEED = path.resolve(__dirname, '../../../seed-data');
const rows = (file: string) => {
  const table = readCsv(fs.readFileSync(path.join(SEED, file), 'utf8'));
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
};
const IDS = Object.keys(PARKED_DRILL_LINEAGES);

test('each parked id is that drill in the library, by name', () => {
  const names = new Map(rows('drill-library/seed_drill_library.csv').map((row) => [row.lineage_id || row.drill_id, row.name]));
  expect(Object.fromEntries(IDS.map((id) => [id, names.get(id)]))).toEqual(PARKED_DRILL_LINEAGES);
});

// The nine, written out: the test above compares the list with the library, so a line deleted from it would pass there.
test('the parked drills are these nine', () => {
  expect(Object.values(PARKED_DRILL_LINEAGES).sort()).toEqual([
    'Base Under Light Push', 'Chaos Recognition', 'Loaded Transfer Hold', 'Off-Balance Recovery', 'Roll Under',
    'Single-Arm Adaptation', 'Slip the Line', 'Touch to Reposition', 'Weight Shift Metronome',
  ]);
});

test('no workout in the package has a step on a parked drill', () => {
  expect(rows('workout-templates/seed_workout_template_items.csv').filter((row) => IDS.includes(row.drill_id))).toEqual([]);
});

test.each([
  ['the coach library', () => listDrillLibrary('org')],
  ['the cue library', () => listCueLibrary('org')],
  ['the athlete library, its cues included', () => listAthleteDrillLibrary('org')],
  ['the home list', () => listAthleteDrillLibrary('org', { homeSafeOnly: true })],
  ['the athlete cue library', () => listAthleteCueLibrary('org')],
  ['the constraint library', () => listConstraintLibrary('org')],
])('%s leaves the parked drills out, in every statement it sends', async (_name, read) => {
  await read();
  expect(sent.length).toBeGreaterThan(0);
  for (const sql of sent) for (const id of IDS) expect(sql).toContain(`'${id}'`);
  for (const sql of sent) expect(sql).toContain(NOT_PARKED);
});

test('a recorded easier-drill link to a parked drill is not offered', async () => {
  await listEasierLinks('org', 'drl_00000000000000');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain(notParked('r'));
});

test('a drill read by id is not filtered, so work already issued on one still opens', async () => {
  await getDrillWithDetail('org', IDS[0]);
  await getAthleteDrillDetail('org', IDS[0]);
  expect(sent.length).toBeGreaterThan(1);
  for (const sql of sent) expect(sql).not.toContain(NOT_PARKED);
});
