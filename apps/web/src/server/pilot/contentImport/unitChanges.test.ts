import { datasetSpec } from './specs';
import { childFile } from './datasets/templateScriptVersions';
import { fieldChanges, rowChanges } from './unitChanges';

// The preview's field-by-field diff (27A-F1). The database suites pin it on real
// plans; these pin the readings that keep it from listing what did not change.
const ITEMS = childFile(datasetSpec('workout-templates'), 'seed_workout_template_items.csv');
const step = (ordinal: string, more: Record<string, string> = {}) => ({ ordinal, block: 'technical', free_text_drill: 'Shadow', ...more });
const byOrdinal = (row: Readonly<Record<string, unknown>>) => `step ${Number(row.ordinal)}`;

test('a blank and its default, and ids, are not changes', () => {
  expect(fieldChanges(ITEMS, step('1'), step('01', { contact_level: 'none', item_id: 'wti_new', template_id: 'wtp_new' }))).toEqual([]);
});

test('rows pair by key, in numeric order; identical rows are left out; a row with no partner is added or removed', () => {
  const before = [step('1'), step('2'), step('10')];
  const after = [step('2', { coach_note: 'Chin down.' }), step('1'), step('3')];
  expect(rowChanges(ITEMS, before, after, byOrdinal).map((row) => [row.row, row.change])).toEqual([
    ['step 2', 'changed'],
    ['step 3', 'added'],
    ['step 10', 'removed'],
  ]);
});

test('two rows under one key: the one that stayed is set aside first, so only the edited one is listed', () => {
  const before = [step('1', { coach_note: 'a' }), step('1', { coach_note: 'b' })];
  const after = [step('1', { coach_note: 'b' }), step('1', { coach_note: 'c' })];
  expect(rowChanges(ITEMS, before, after, byOrdinal)).toEqual([
    { row: 'step 1', change: 'changed', fields: [{ field: 'coach_note', before: 'a', after: 'c' }] },
  ]);
});

test('an added or removed row lists only what it says, never a blank or a default', () => {
  const said = [{ field: 'ordinal', before: '', after: '1' }, { field: 'block', before: '', after: 'technical' }, { field: 'free_text_drill', before: '', after: 'Shadow' }];
  expect(rowChanges(ITEMS, [], [step('1', { contact_level: 'none' })], byOrdinal)[0].fields).toEqual(said);
  expect(rowChanges(ITEMS, [step('1')], [], byOrdinal)[0].fields).toEqual(said.map(({ field, after }) => ({ field, before: after, after: '' })));
});
