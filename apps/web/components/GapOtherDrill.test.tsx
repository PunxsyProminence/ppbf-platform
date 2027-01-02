/** @jest-environment jsdom */
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Activity } from 'react';

import { ACCEPT_REASONS } from '@/src/server/pilot/improvementReasons';
import { LIMIT_NAMES, WHERE_LIMIT_IS_SET } from '@/src/server/pilot/improvementLimits';

import { GapOptions } from './GapOptions';

jest.mock('@/src/server/pilot/db', () => ({}));

type Row = Record<string, unknown>;
interface Asked { path: string; body: Row; signal: AbortSignal; reply: (status: number, body: unknown) => Promise<void>; lose: () => Promise<void> }
let asked: Asked[];
beforeEach(() => {
  asked = [];
  global.fetch = jest.fn((input: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    asked.push({
      path: String(input).replace(/^.*\/api\/pilot\//, ''), body: init.body ? JSON.parse(String(init.body)) as Row : {}, signal: init.signal!,
      reply: (status, body) => act(async () => { resolve({ ok: status < 400, status, json: async () => body } as Response); }), lose: () => act(async () => { reject(new TypeError('gone')); }),
    });
  })) as unknown as typeof fetch;
});
afterEach(cleanup);

const limits = Object.fromEntries(LIMIT_NAMES.map((name) => [name, { row: 'not_set', value: null, setOn: null, setByRole: null, whereSet: WHERE_LIMIT_IS_SET[name] }]));
const list = (over: Row = {}): Row => ({
  ok: true, listed: true, read_by_account_id: 'acct-1', created: true, draftId: 'draft-1', athleteId: 'ath-1', createdAt: '2026-11-02T17:04:00.000Z', askedOn: '2026-11-02', ordering: 'unordered', athleteIsMinor: false,
  askFor: [], notes: [], harderThan: null, options: [], pastALimit: [], changed: [], gymStopRules: [{ id: 'g', text: 'Stop on any injury.', contactLevels: null }], hold: null, restriction: null, limits, drills: [], ...over,
});
const LIBRARY: Row = {
  drills: [{ drill_id: 'zig-3', name: 'Zig' }, { drill_id: 'able-1', name: 'Able' }, { drill_id: 'old-2', name: 'Old one' }],
  lifecycle: { 'zig-3': { state: 'operational', operational_drill_id: 'g-zig' }, 'able-1': { state: 'operational', operational_drill_id: 'g-able' }, 'old-2': { state: 'newer_version_available', operational_drill_id: 'g-old' } },
};
const GYM: Row = { items: [['g-zig', 'zig-3'], ['g-able', 'able-1'], ['g-old', 'old-1']].map(([drill_id, reference_drill_id]) => ({ drill_id, reference_drill_id, name: 'x', active: true })) };
const detail = (lineage: string, name: string, levels = ['A', 'C']): Row => ({ drill: {
  drill_id: `${lineage}-3`, lineage_id: lineage, version: 3, superseded_at: null, name, contact_level: 'none', requires_coach_authorization: false, stop_rules: [{ condition_text: `Stop rule of ${name}.` }], field_drafts: { scale_levels: { A: false, B: false, C: false } },
  scale_levels: levels.map((scale_level) => ({ scale_level, contact_level: 'none', demand_description: `${name} asks ${scale_level}.`, authoring_state: 'authored' })),
} });
const SAVED = { ok: true, created: true, acceptanceId: 'a', acceptedOn: '2026-11-03' };

const last = () => asked.at(-1)!;
const from = (path: string) => asked.filter((each) => each.path === path).at(-1)!;
const tap = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const OTHER = 'Pick a drill your gym runs that is not on this list';
const choose = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const namesIn = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((each) => each.textContent);
const lines = () => screen.getAllByRole('status').map((each) => each.textContent);
const card = <GapOptions athleteId="ath-1" gapId={null} gapName="Made-up gap" behaviours={[{ behaviour_key: 'bk', label: 'Slips the jab' }]} />;
async function withPicker(over: Row = {}, drawn = card) {
  const page = render(drawn);
  await choose('What to work on: Made-up gap', 'behaviour:bk');
  await tap('Show options: Made-up gap');
  await last().reply(200, list(over));
  asked = [];
  await tap(OTHER);
  return page;
}
async function withDrills(over: Row = {}, drawn = card) {
  const page = await withPicker(over, drawn);
  await from('drill-library').reply(200, LIBRARY);
  await from('drills').reply(200, GYM);
  return page;
}
async function withLevel(over: Row = {}, drawn = card) {
  const page = await withDrills(over, drawn);
  await choose('Drill', 'zig-3');
  await last().reply(200, detail('zig', 'Zig'));
  await choose('Level', 'Harder (C)');
  return page;
}

test('the gym\'s drills by name, a level, and the same form: what is saved is that drill at that level', async () => {
  await withPicker();
  expect([asked.map(({ path }) => path), lines()]).toEqual([['drill-library', 'drills'], ['The list is below.', 'Loading your gym’s drills...']]);
  await from('drill-library').reply(200, LIBRARY);
  await from('drills').reply(200, GYM);
  expect(namesIn('Drill')).toEqual(['Pick one', 'Able', 'Zig']);
  await choose('Drill', 'zig-3');
  expect([last().path, lines()]).toEqual(['drill-library?drill_id=zig-3', expect.arrayContaining(['Loading its levels...'])]);
  await last().reply(200, detail('zig', 'Zig'));
  expect(namesIn('Level')).toEqual(['Pick one', 'Easier (A)', 'Harder (C)']);
  expect(screen.queryByRole('article')).toBeNull();
  await choose('Level', 'Harder (C)');
  const drill = within(screen.getByRole('article'));
  for (const words of ['Zig, Harder (C)', 'At this level: Zig asks C.', 'Stop rule of Zig.', 'Stop on any injury.']) expect(drill.getByText(words)).toBeVisible();
  expect(screen.getByText('It was not checked against this athlete’s limits yet. That is done when you save, and you are asked about any it goes over.')).toBeVisible();
  expect(screen.getByLabelText('What you will work on')).toHaveValue('Work on Slips the jab with Zig, Harder (C).');
  await tap('Save this choice: Zig, Harder (C)');
  expect([last().path, last().body]).toEqual(['shadow/options/accept', expect.objectContaining({ draftId: 'draft-1', option: { kind: 'drill', lineage: 'zig', version: 3, demandLevel: 'C' }, confirmations: [], made_by_account_id: 'acct-1' })]);
  await last().reply(200, SAVED);
  expect([document.activeElement?.textContent, screen.queryByLabelText('Drill')]).toEqual(['Chosen on November 3, 2026: Zig, Harder (C). Nothing has been given out yet.', null]);
});

test('an older version is named, with the way to the Drill Library, and where the rest is given out', async () => {
  await withDrills();
  expect(screen.getByText(/^Your gym runs an older version of these than the library has now, so they cannot be picked here: Old one\./)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open the Drill Library' })).toHaveAttribute('href', '/coach/drills');
  expect(screen.getByText('A drill your gym wrote itself, or one that is hidden in the Drill Library, is not here. Give it out with “Assign drill”, as before.')).toBeVisible();
});

test('a gym that runs none of them: said, and nothing to pick', async () => {
  await withPicker();
  await from('drill-library').reply(200, { drills: [], lifecycle: {} });
  await from('drills').reply(200, { items: [] });
  expect([screen.getByText('There are none.'), screen.queryByLabelText('Drill'), screen.queryByText(/older version/)]).toEqual([expect.anything(), null, null]);
});

test('another drill, or another level: new words, and nothing of the one before', async () => {
  await withLevel();
  await act(async () => { fireEvent.change(screen.getByLabelText('What you will work on'), { target: { value: 'My own words.' } }); });
  await tap(ACCEPT_REASONS.done_it_before);
  await choose('Level', 'Easier (A)');
  expect(screen.getByLabelText('What you will work on')).toHaveValue('Work on Slips the jab with Zig, Easier (A).');
  expect(screen.getByRole('button', { name: ACCEPT_REASONS.done_it_before })).toHaveAttribute('aria-pressed', 'false');
  await choose('Drill', 'able-1');
  expect([screen.queryByRole('article'), screen.queryByLabelText('Level')]).toEqual([null, null]);
  await last().reply(200, detail('able', 'Able', []));
  expect([lines(), screen.queryByLabelText('Level')]).toEqual([expect.arrayContaining(['It has no level, so it cannot be chosen here.']), null]);
});

test('the first drill\'s levels come after another was picked: they are not shown for it', async () => {
  await withDrills();
  await choose('Drill', 'zig-3');
  const first = last();
  await choose('Drill', 'able-1');
  await first.reply(200, detail('zig', 'Zig'));
  expect([first.signal.aborted, screen.queryByLabelText('Level')]).toEqual([true, null]);
  await last().reply(200, detail('able', 'Able', ['B']));
  expect(namesIn('Level')).toEqual(['Pick one', 'Standard (B)']);
});

test('the same, when they come after the second drill\'s: that drill keeps its own levels', async () => {
  await withDrills();
  await choose('Drill', 'zig-3');
  const first = last();
  await choose('Drill', 'able-1');
  await last().reply(200, detail('able', 'Able', ['B']));
  await first.reply(200, detail('zig', 'Zig'));
  expect(namesIn('Level')).toEqual(['Pick one', 'Standard (B)']);
});

test('another drill that has the same level: the level is picked again', async () => {
  await withLevel();
  await choose('Drill', 'able-1');
  await last().reply(200, detail('able', 'Able'));
  expect([(screen.getByLabelText('Level') as HTMLSelectElement).value, screen.queryByRole('article')]).toEqual(['', null]);
});

test('a limit it goes over: nothing was saved, the limit is beside the drill, and the coach has seen it before it goes again', async () => {
  const CAP = 'highest_allowed_stage';
  const set = { ...limits, [CAP]: { ...(limits[CAP] as Row), row: 'cap-1', value: 'none', setOn: '2026-10-30' } };
  await withLevel({ limits: set });
  await tap('Save this choice: Zig, Harder (C)');
  const limitRows = { ...Object.fromEntries(LIMIT_NAMES.map((name) => [name, 'not_set'])), [CAP]: 'cap-1' };
  await last().reply(409, { error: 'x', code: 'IMPROVEMENT_OPTION_TO_CONFIRM', limitRows, changed: [], toAnswer: [], noSevenDayNumber: false, pastLimits: [{ limit: CAP, highestAllowedStage: 'none', optionLevel: 'open_sparring' }] });
  await last().reply(200, list({ limits: set }));
  expect(screen.getByText('The highest stage set is “No contact”. This is “Open sparring”.')).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByLabelText('I have seen this')); });
  await tap('Save this choice: Zig, Harder (C)');
  expect(last().body).toEqual(expect.objectContaining({ limitRows, confirmations: [{ limit: CAP, answer: 'confirmed' }] }));
});

test('one that is on the list is chosen there', async () => {
  const facts = { gym: 'runs_this_version', hidden: false, gymVersion: 3, needsCue: false, requiresCoachAuthorization: false, levelMarks: [] };
  await withLevel({
    options: [{ key: 'k', name: 'Zig', spars: false, identity: { kind: 'drill', lineage: 'zig', version: 3, demandLevel: 'C' }, currentVersion: 3, reasons: [{ via: 'earlier_work' }], earlier: { state: 'not_tried_yet' },
      limits: { contactLevel: 'none', pastLimits: [], notOrdered: [], toConfirm: [] }, workout: null, drill: facts }],
    drills: [{ lineage: 'zig', version: 3, level: 'C', held: { name: 'Zig', contactLevel: 'none', atLevel: { asks: 'x', contactLevel: 'none' }, stopRules: [], gymStopRules: [] } }],
  });
  expect(screen.getByText('This is on the list above. Choose it there.')).toBeVisible();
  expect([screen.queryByLabelText('What you will work on'), screen.queryByText(/not checked against this athlete’s limits yet/)]).toEqual([null, null]);
});

test.each<[string, string]>([['drill-library', 'drills'], ['drills', 'drill-library']])('%s does not answer: said, and opening it again reads it again', async (lost, other) => {
  await withPicker();
  await from(other).reply(200, other === 'drills' ? GYM : LIBRARY);
  await from(lost).lose();
  expect(lines()).toContain('Your gym’s drills could not be loaded. Close this and open it again to try again.');
  asked = [];
  await tap(OTHER);
  await tap(OTHER);
  await from('drill-library').reply(200, LIBRARY);
  await from('drills').reply(200, GYM);
  expect(namesIn('Drill')).toEqual(['Pick one', 'Able', 'Zig']);
});

test.each<[string, (sent: Asked) => Promise<void>]>([['no answer', (sent) => sent.lose()], ['an answer it cannot read', (sent) => sent.reply(200, { drill: {} })], ['not there any more', (sent) => sent.reply(404, { error: 'DRILL_NOT_FOUND' })]])(
  'a drill\'s levels, %s: said of the drill, and the list stays', async (_name, answer) => {
    await withDrills();
    await choose('Drill', 'zig-3');
    await answer(last());
    expect([lines(), screen.getByLabelText('Drill')]).toEqual([expect.arrayContaining(['This drill could not be loaded. Close this and open it again to try again.']), expect.anything()]);
  });

test('a page hidden while the drills, or a drill\'s levels, are read: they are read when it is shown again', async () => {
  const page = (mode: 'visible' | 'hidden') => <Activity mode={mode}>{card}</Activity>;
  const { rerender } = await withPicker({}, page('visible'));
  const again = async () => {
    asked = [];
    await act(async () => { rerender(page('hidden')); });
    await act(async () => { rerender(page('visible')); });
  };
  await again();
  expect(asked.map(({ path }) => path)).toEqual(['drill-library', 'drills']);
  await from('drill-library').reply(200, LIBRARY);
  await from('drills').reply(200, GYM);
  await choose('Drill', 'zig-3');
  await again();
  expect(asked.map(({ path }) => path)).toEqual(['drill-library?drill_id=zig-3']);
  await last().reply(200, detail('zig', 'Zig'));
  expect(namesIn('Level')).toEqual(['Pick one', 'Easier (A)', 'Harder (C)']);
});

test('the library moved on while this was open: refused, and the drill picked again says what to do', async () => {
  await withLevel();
  await tap('Save this choice: Zig, Harder (C)');
  await last().reply(409, { error: 'This is not the version of the drill that the library has. Nothing was saved. Pick it again.', code: 'IMPROVEMENT_OPTION_NOT_CURRENT' });
  await choose('Drill', '');
  await choose('Drill', 'zig-3');
  await last().reply(200, { drill: { ...(detail('zig', 'Zig').drill as Row), superseded_at: '2026-11-02T10:00:00.000Z' } });
  expect([lines(), screen.queryByLabelText('Level')]).toEqual([expect.arrayContaining(['The library has a newer version of this drill by now. Close this and open it again.']), null]);
});

test.each<[number, string]>([[401, 'Your sign-in has ended. Sign in again, then reload.'], [403, 'This athlete could not be found, or your access to their work has ended. Reload to check.']])(
  '%i at any of the three reads: the whole list goes', async (status, words) => {
    for (const at of ['drill-library', 'drills', 'drill-library?drill_id=zig-3']) {
      await (at.includes('?') ? withDrills() : withPicker());
      if (at.includes('?')) await choose('Drill', 'zig-3');
      for (const each of [...asked].filter(({ path }) => path !== at && !at.includes('?'))) await each.reply(200, each.path === 'drills' ? GYM : LIBRARY);
      await from(at).reply(status, { error: 'x' });
      expect([at, lines(), screen.queryByText(/This list was made/)]).toEqual([at, [words], null]);
      cleanup();
    }
  });

test('while nobody knows if it was saved: the drill cannot be changed, and a page hidden and shown keeps the request: nothing is read again under it', async () => {
  const page = (mode: 'visible' | 'hidden') => <Activity mode={mode}>{card}</Activity>;
  const { rerender } = await withLevel({}, page('visible'));
  await tap('Save this choice: Zig, Harder (C)');
  const sent = last().body;
  await last().lose();
  expect(['Drill', 'Level'].map((label) => screen.getByLabelText(label).matches(':disabled'))).toEqual([true, true]);
  asked = [];
  await act(async () => { rerender(page('hidden')); });
  await act(async () => { rerender(page('visible')); });
  expect(asked).toEqual([]);
  await tap('Send it again');
  expect(last().body).toEqual(sent);
  await last().reply(200, { ...SAVED, created: false });
  expect(screen.getByText('This was saved already. Chosen on November 3, 2026: Zig, Harder (C). Nothing has been given out yet.')).toBeVisible();
});
