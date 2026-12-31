/**
 * @jest-environment jsdom
 */

// WHICH DRILL OR WORKOUT, AND ON WHICH DAYS, on The Work (slice 10, GO 8248499934), through the page itself and in
// both looks: what is sent, what is never sent, and what the coach is told for each answer.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { THE_WORK_PAGE } from '@/components/athleteRecordPages';
import { OptionPicker, type LibraryItem } from '@/components/ExecutionDelivery';
import { handOffArrivalAthlete, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { LOOK_KEY } from '@/components/look/looks';

import InterventionExecutionsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
const mockWho = { role: 'coach' };
jest.mock('@/components/roleSession', () => ({ getRoleSessionSnapshot: () => mockWho, subscribeRoleSession: () => () => {} }));
jest.mock('next/navigation', () => ({ usePathname: () => '/coach/intervention-executions' }));

const JAB_4_B = { kind: 'drill', lineage_id: 'lin-jab', version: 4, demand_level: 'B' };
const run = (n: number, more: object = {}) => ({
  execution_id: `e-${n}`, lineage_id: `line-${n}`, version: 1, athlete_id: 'ath-1', athlete_name: 'Jordan P.', protocol_id: 'p-1', protocol_version: 2,
  protocol_title: `Hands home ${n}`, status: 'in_progress', session_run_id: null, planned_exposure: {}, planned_task_context: '', actual_exposure: {},
  trained_context: 'unknown', adherence: 'unknown', deviations: '', stop_change_reason: '', notes: '', correction_reason: '',
  created_at: '2026-12-20T16:00:00.000Z', row_version: `v-${n}`, actual_start: '2026-12-20T16:00:00.000Z', option: null, option_recorded_on: null,
  delivered_session_days: null, ...more,
});
const RUNS = [run(1), run(2, { status: 'completed', adherence: 'delivered_as_planned', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-22', '2026-12-21'] })];
const DRILLS = [
  { drill_id: 'drl-jab-4', lineage_id: 'lin-jab', version: 4, name: 'Jab ladder', supersedes_drill_id: 'drl-jab-3' },
  { drill_id: 'drl-slip-1', lineage_id: 'lin-slip', version: 1, name: 'Slip line', supersedes_drill_id: null },
];
const TEMPLATES = [{ template_id: 'wtp-pads-2', lineage_id: 'lin-pads', version: 2, name: 'Pads finisher', supersedes_template_id: 'wtp-pads-1' }];
const LEVELS: Record<string, string[]> = { 'drl-jab-4': ['A', 'B'], 'drl-jab-3': ['A', 'B', 'C'], 'drl-slip-1': ['A'], 'drl-jab-2': ['A'], 'drl-cross-1': ['A'], 'drl-hook-1': ['A'] };
const OLDER: Record<string, object> = {
  'drl-jab-3': { drill_id: 'drl-jab-3', lineage_id: 'lin-jab', version: 3, name: 'Jab ladder', supersedes_drill_id: null },
  'wtp-pads-1': { template_id: 'wtp-pads-1', lineage_id: 'lin-pads', version: 1, name: 'Pads finisher', supersedes_template_id: null },
};

type Answer = { status: number; body?: object } | 'lost' | 'held';
interface Server {
  runs?: object[];
  /** The list once a write has been sent: one entry per read after it, the last kept; 'fails' for a read that fails. */
  after?: Array<object[] | 'fails' | 'lost'>;
  /** 'answered without its list': a 200 that holds no drill list. */
  drills?: object[] | 'fails' | 'answered without its list';
  /** Reads of these drills' levels fail, once each; or answer with no levels at all, once each. */
  levelsFailOnce?: readonly string[];
  levelsMissingOnce?: readonly string[];
  olderFails?: boolean;
  /** Detail reads of these drills are held until `release()`. */
  held?: readonly string[];
  writes?: Answer[];
  /** More versions the detail reads know, and the workout list, for this test only. */
  older?: Record<string, object>;
  templates?: object[] | 'fails';
  /** The executions every read from the nth on gives, with no write needed. */
  runsFrom?: { read: number; rows: object[] | 'fails' };
  /** The drill list every read after the first gives, and whether the second is held until `release()`. */
  drillsLater?: object[];
  holdSecondList?: boolean;
  /** Hold the first drill list read, and the nth read of the executions after the first write, until `release()`. */
  holdFirstList?: boolean;
  holdListAfterWrite?: number | readonly number[];
}
const held: Array<() => void> = [];
const release = () => { for (const go of held.splice(0)) go(); };
const releaseFirst = () => held.shift()?.();
let asked: string[] = [];
let patches: Array<Record<string, unknown>> = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server = {}) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  patches = [];
  const after = [...(server.after ?? [])];
  const failing = new Set(server.levelsFailOnce ?? []);
  const missing = new Set(server.levelsMissingOnce ?? []);
  let olderFails = server.olderFails ?? false;
  const writes = [...(server.writes ?? [{ status: 200, body: { item: run(1) } }])];
  const older: Record<string, object> = { ...OLDER, ...(server.older ?? {}) };
  let listReads = 0;
  let readsAfter = 0;
  let executionReads = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (init?.method === 'PATCH') {
      patches.push(JSON.parse(String(init.body)));
      const next = writes.length > 1 ? writes.shift()! : writes[0];
      if (next === 'held') return new Promise((resolve) => { held.push(() => resolve(answer({ item: run(1) }))); });
      return next === 'lost' ? Promise.reject(new TypeError('Failed to fetch')) : answer(next.body ?? {}, next.status);
    }
    if (url.includes('/intervention-executions')) {
      executionReads += 1;
      const later = server.runsFrom && executionReads >= server.runsFrom.read ? server.runsFrom.rows : undefined;
      const rows = patches.length > 0 && after.length > 0 ? (after.length > 1 ? after.shift()! : after[0]) : later ?? server.runs ?? RUNS;
      const reply = () => (rows === 'fails' ? answer({}, 500) : rows === 'lost' ? Promise.reject(new TypeError('Failed to fetch')) : answer({ items: rows }));
      if (patches.length > 0 && [server.holdListAfterWrite].flat().includes(++readsAfter)) return new Promise((resolve) => { held.push(() => resolve(reply())); });
      return reply();
    }
    const drillId = /drill-library\?drill_id=([^&]+)/.exec(url)?.[1];
    if (drillId) {
      if (server.held?.includes(drillId)) {
        server = { ...server, held: server.held.filter((one) => one !== drillId) };
        return new Promise((resolve) => { held.push(() => resolve(fetch(input as string))); });
      }
      if (older[drillId] && olderFails) { olderFails = false; return answer({}, 500); }
      if (failing.delete(drillId)) return answer({}, 503);
      const row = older[drillId] ?? DRILLS.find((one) => one.drill_id === drillId);
      if (missing.delete(drillId)) return answer({ drill: row! });
      return answer({ drill: { ...row, scale_levels: LEVELS[drillId].map((scale_level) => ({ scale_level, is_starting_point: scale_level === 'B' })) } });
    }
    const templateId = /workout-templates\?template_id=([^&]+)/.exec(url)?.[1];
    if (templateId) return answer({ template: older[templateId] });
    if (url.endsWith('/drill-library')) {
      listReads += 1;
      if (listReads === 1 && server.holdFirstList) return new Promise((resolve) => { held.push(() => resolve(answer({ drills: server.drills ?? DRILLS }))); });
      if (listReads === 2 && server.holdSecondList) return new Promise((resolve) => { held.push(() => resolve(answer({ drills: server.drillsLater ?? DRILLS }))); });
      if (listReads > 1 && server.drillsLater) return answer({ drills: server.drillsLater });
      return server.drills === 'fails' ? answer({}, 500) : server.drills === 'answered without its list' ? answer({ items: [] }) : answer({ drills: server.drills ?? DRILLS });
    }
    if (url.endsWith('/workout-templates')) return server.templates === 'fails' ? answer({}, 500) : answer({ templates: server.templates ?? TEMPLATES });
    if (url.includes('/athletes/list')) return answer({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] });
    return answer({ items: [] });
  }) as unknown as typeof fetch;
  const { container } = render(<InterventionExecutionsPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = async (id: string, value: string) => { fireEvent.change(document.getElementById(id)!, { target: { value } }); await settle(); };
const opened = () => press('Drill or workout and days');
const jabB = async () => { await opened(); await type('deliver-e-1-find', 'jab'); await press('Jab ladder (drill)'); await press('Level B (its starting level)'); };
const record = () => press(/^Record$/);
const said = () => [...document.querySelectorAll('.alert, [role="status"]')].map((one) => one.textContent);

/** Every word, control and request, so the two looks can be held to the same. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('button, input, select')].map((one) => [one.tagName, one.id, one.textContent, one.getAttribute('type'),
    one.getAttribute('max'), one.getAttribute('aria-pressed'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled].join('|'));
  const lines = [...box.querySelectorAll('p')].map((one) => one.textContent ?? '');
  return { words: words.sort(), lines: lines.sort(), offers: offers.sort(), asked: [...asked], patches: [...patches] };
}
/** The new look also says whose record a notice is about when it is said over the page (the old look never does). */
const ABOUT = 'Hands home 1 (v2) · Jordan P.';
/** A read-again's words over the page name their record in both looks (`inBoth`). */
async function bothWays(server: Server, then: () => Promise<void>, aboutInNew: boolean | string = false, inBoth = false) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    seen.push(told(box));
  }
  if (aboutInNew) {
    const about = aboutInNew === true ? ABOUT : aboutInNew;
    for (const at of inBoth ? [0, 1] : [1]) {
      expect(seen[at].lines.filter((line) => line === about)).toHaveLength(1);
      seen[at] = { ...seen[at], words: seen[at].words.filter((word) => word !== `P ${about}`), lines: seen[at].lines.filter((line) => line !== about) };
    }
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeAll(() => jest.useFakeTimers({ now: new Date('2026-12-31T17:00:00Z'), doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'nextTick', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'performance', 'hrtime'] }));
afterAll(() => jest.useRealTimers());
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('what each row says, as the server holds it', () => {
  it('names the drill, its version and level, the day it was recorded, and each session day in order', async () => {
    const seen = await bothWays({}, async () => {});
    expect(seen.lines).toContain('No drill or workout recorded · No sessions recorded');
    expect(seen.lines).toContain('Drill: Jab ladder, version 4, level B. Recorded Dec 20, 2026 · Sessions: Dec 21, 2026; Dec 22, 2026 (2)');
    // Only work in progress gets the new button; closed work is changed through Correct record.
    expect(screen.getAllByRole('button', { name: 'Drill or workout and days' })).toHaveLength(1);
    expect(seen.asked.filter((one) => /drill-library|workout-templates/.test(one))).toHaveLength(2);
  });

  it('says when the names could not be read, rather than naming nothing', async () => {
    await open('new', { drills: 'fails' });
    expect(document.body.textContent).toContain('Drill: (its name could not be read), version 4, level B');
  });
});

describe('recording it on work in progress', () => {
  it('the usual case: find, the drill, its level, today, Record; the row then shows what the server stored', async () => {
    const stored = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    const seen = await bothWays({ writes: [{ status: 200, body: { item: stored } }], after: [[stored, RUNS[1]]] }, async () => {
      await jabB();
      await press('Today, Dec 31, 2026');
      await record();
    });
    expect(seen.patches).toEqual([{
      action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1',
      option: JAB_4_B, delivered_session_days: ['2026-12-31'],
    }]);
    expect(seen.lines).toContain('Drill: Jab ladder, version 4, level B. Recorded Dec 31, 2026 · Sessions: Dec 31, 2026 (1)');
    expect(screen.queryByRole('button', { name: /^Record$/ })).toBeNull();
  });

  it('the option alone, a workout with no level, no day', async () => {
    const seen = await bothWays({}, async () => { await opened(); await type('deliver-e-1-find', 'pads'); await press('Pads finisher (workout)'); await record(); });
    expect(seen.patches).toEqual([{ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1', option: { kind: 'workout', lineage_id: 'lin-pads', version: 2 } }]);
  });

  it.each([['its levels shown', {}], ['its levels not read', { levelsFailOnce: ['drl-jab-4'] }]] as const)(
    'the starting level is a suggestion only: a drill with no level tapped (%s) is not dropped from a send with a day', async (_what, server) => {
      const seen = await bothWays(server, async () => {
        await opened(); await type('deliver-e-1-find', 'jab'); await press('Jab ladder (drill)'); await press('Today, Dec 31, 2026'); await record();
      });
      expect(seen.patches).toEqual([]);
      expect(seen.words).toContain('P Finish the pick first (a drill needs the level it was done at), or press Pick another.');
      if (!('levelsFailOnce' in server)) {
        expect(seen.offers.filter((one) => one.startsWith('BUTTON||Level'))).toEqual(['BUTTON||Level A|button||false||false', 'BUTTON||Level B (its starting level)|button||false||false']);
      }
    });

  it('nothing picked and no day: nothing is sent', async () => {
    const seen = await bothWays({}, async () => { await opened(); await record(); });
    expect(seen.patches).toEqual([]);
    expect(seen.words).toContain('P Pick a drill or workout, or add a day, first.');
  });

  it('a day before the start and an earlier day are sent; the day field stops at today', async () => {
    const seen = await bothWays({}, async () => {
      await jabB();
      expect(document.getElementById('deliver-e-1-day')?.getAttribute('max')).toBe('2026-12-31');
      await type('deliver-e-1-day', '2027-01-02');
      expect((screen.getByRole('button', { name: 'Add this day' }) as HTMLButtonElement).disabled).toBe(true);
      await type('deliver-e-1-day', '2026-12-01');
      await press('Add this day');
      expect(document.activeElement?.id).toBe('deliver-e-1-day');
      await record();
    });
    expect(seen.patches[0]).toMatchObject({ delivered_session_days: ['2026-12-01'] });
  });

  it('a day added by mistake is taken out before sending; a stored day cannot be taken out here', async () => {
    const days = { option: JAB_4_B, delivered_session_days: ['2026-12-29'] };
    const seen = await bothWays({ runs: [run(1, days)] }, async () => {
      await opened();
      expect(screen.getByText('Change the drill or workout with Correct record.')).toBeTruthy();
      expect(screen.getByText('A recorded day is taken out with Correct record.')).toBeTruthy();
      expect(screen.queryByLabelText('Find a drill or workout (part of its name)')).toBeNull();
      await press('Today, Dec 31, 2026');
      await press('Today, Dec 31, 2026');
      expect(screen.getAllByRole('button', { name: 'Remove Dec 31, 2026' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: /Remove/ })).toHaveLength(2);
      await press('Remove Dec 31, 2026');
      expect(document.activeElement?.tagName).toBe('FIELDSET');
      await record();
    });
    expect(seen.patches).toEqual([{ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1', delivered_session_days: ['2026-12-29', '2026-12-31'] }]);
  });

  it('work recorded as not delivered offers no days', async () => {
    await open('new', { runs: [run(1, { adherence: 'not_delivered' })] });
    await opened();
    expect(screen.queryByText('Session days')).toBeNull();
    expect(screen.getByLabelText('Find a drill or workout (part of its name)')).toBeTruthy();
  });

  it('two taps in one moment send once; the same again is "Nothing new to save"', async () => {
    const seen = await bothWays({ writes: [{ status: 200, body: { item: run(1), unchanged: true } }] }, async () => {
      await jabB();
      const button = screen.getByRole('button', { name: /^Record$/ });
      act(() => { button.click(); button.click(); });
      await settle();
    });
    expect(seen.patches).toHaveLength(1);
    expect(seen.words).toContain('P Nothing new to save: the record already holds this.');
  });
});

describe('the list, the levels and older versions', () => {
  it('shows a dozen matches and says how many more match; no match is said as none in this gym', async () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ drill_id: `drl-${i}`, lineage_id: `lin-${i}`, version: 1, name: `Jab ${String(i).padStart(2, '0')}`, supersedes_drill_id: null }));
    const seen = await bothWays({ drills: many }, async () => { await opened(); await type('deliver-e-1-find', 'jab'); });
    expect(seen.offers.filter((one) => one.includes('(drill)'))).toHaveLength(12);
    expect(seen.lines).toContain('3 more match: type more of the name.');
    await type('deliver-e-1-find', 'zz');
    expect(screen.getByText('No current drill or workout of this gym has that in its name.')).toBeTruthy();
  });

  it.each(['fails', 'answered without its list'] as const)('a list that %s says it could not be read and offers to read it again, never an empty list', async (drills) => {
    const seen = await bothWays({ drills }, opened);
    expect(seen.words).toContain('P The list of drills and workouts could not be read.');
    expect(screen.queryByLabelText('Find a drill or workout (part of its name)')).toBeNull();
    await press('Read the list again');
    // Read for the rows' names, again as the form opened, and again on the press.
    expect(seen.asked.filter((one) => one === 'GET /api/pilot/drill-library ')).toHaveLength(2);
    expect(asked.filter((one) => one === 'GET /api/pilot/drill-library ')).toHaveLength(3);
  });

  it.each([['a failed read', { levelsFailOnce: ['drl-jab-4'] }], ['an answer without them', { levelsMissingOnce: ['drl-jab-4'] }]] as const)(
    'levels not read (%s) say so, are never offered as none, and are read again on Try again', async (_what, server) => {
      const seen = await bothWays(server, async () => { await opened(); await type('deliver-e-1-find', 'jab'); await press('Jab ladder (drill)'); });
      expect(seen.words).toContain("P This drill's levels could not be read.");
      expect(seen.offers.filter((one) => one.includes('Level'))).toEqual([]);
      expect(seen.lines.some((line) => line.includes('no levels'))).toBe(false);
      await press('Read its levels again');
      expect(screen.getByRole('button', { name: 'Level A' })).toBeTruthy();
    });

  it('"Done on an older version?" reads the lineage back and sends the version and level picked', async () => {
    const seen = await bothWays({}, async () => {
      await opened();
      await type('deliver-e-1-find', 'jab');
      await press('Jab ladder (drill)');
      await press('Done on an older version?');
      await type('deliver-e-1-version', 'drl-jab-3');
      await press('Level C');
      await record();
    });
    expect(seen.patches[0]).toMatchObject({ option: { kind: 'drill', lineage_id: 'lin-jab', version: 3, demand_level: 'C' } });
    expect(seen.asked.some((one) => one.startsWith('GET /api/pilot/drill-library?drill_id=drl-jab-3'))).toBe(true);
  });

  it('a workout done on an older version; older versions that could not be read say so', async () => {
    const seen = await bothWays({}, async () => {
      await opened();
      await type('deliver-e-1-find', 'pads');
      await press('Pads finisher (workout)');
      await press('Done on an older version?');
      await type('deliver-e-1-version', 'wtp-pads-1');
      await record();
    });
    expect(seen.patches[0]).toMatchObject({ option: { kind: 'workout', lineage_id: 'lin-pads', version: 1 } });
    await open('new', { olderFails: true });
    await opened();
    await type('deliver-e-1-find', 'jab');
    await press('Jab ladder (drill)');
    await press('Done on an older version?');
    expect(said()).toContain('Its older versions could not be read.Read its older versions again');
  });
});

it('a late answer for a drill no longer picked gives the picked one neither its levels nor its versions', async () => {
  for (const late of ['drl-jab-4', 'drl-jab-3']) {
    await open('new', { held: [late] });
    await opened();
    await type('deliver-e-1-find', 'jab');
    await press('Jab ladder (drill)');
    if (late === 'drl-jab-3') await press('Done on an older version?');
    await press('Pick another');
    await type('deliver-e-1-find', 'slip');
    await press('Slip line (drill)');
    release();
    await settle();
    expect(screen.getAllByRole('button', { name: /^Level/ }).map((one) => one.textContent)).toEqual(['Level A']);
    expect(screen.queryByLabelText('Version it was done on')).toBeNull();
  }
});

describe('each answer', () => {
  it('refused as changed: read again, the picks kept, and the form stays on its version; opened again, it adds to the record as read', async () => {
    const moved = run(1, { row_version: 'v-1b', delivered_session_days: ['2026-12-30'] });
    const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
    const seen = await bothWays({ writes: [changed, changed, { status: 200, body: { item: moved } }], after: [[moved]] }, async () => {
      await jabB();
      await record();
    });
    expect(seen.words).toContain('P Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
    expect(seen.lines).toContain('No drill or workout recorded · Sessions: Dec 30, 2026 (1)');
    expect(seen.offers).toContain('BUTTON||Level B (its starting level)|button||true||false');
    await record();
    expect(patches[1]).toMatchObject({ expected_row_version: 'v-1' });
    await press('Cancel');
    await jabB();
    await record();
    expect(patches[2]).toEqual({ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1b', option: JAB_4_B });
  });

  it("another coach's option recorded in between is named, and changed only through Correct record", async () => {
    const theirs = run(1, { row_version: 'v-1b', option: { kind: 'workout', lineage_id: 'lin-pads', version: 2, demand_level: null }, option_recorded_on: '2026-12-31' });
    const words = 'This work is recorded as workout lin-pads version 2. Change it with a correction.';
    const seen = await bothWays({ writes: [{ status: 409, body: { code: 'INTERVENTION_EXECUTION_OPTION_RECORDED', error: words } }], after: [[theirs]] }, async () => { await jabB(); await record(); });
    expect(seen.words).toContain(`P ${words} It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.`);
    expect(seen.lines).toContain('Workout: Pads finisher, version 2. Recorded Dec 31, 2026 · No sessions recorded');
  });

  it.each([
    ['no answer', 'lost'],
    ['a 500', { status: 500, body: { error: 'Not saved.' } }],
    ['a 503', { status: 503 }],
  ] as const)('%s is "not known": read again, and the record is called theirs only when it holds what was sent', async (_what, lost) => {
    const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    const landed = await bothWays({ writes: [lost as Answer], after: [[theirs]] }, async () => { await jabB(); await press('Today, Dec 31, 2026'); await record(); }, true, true);
    expect(landed.words).toContain('P The record now holds what you sent.');
    expect(landed.words).not.toContain('P Failed');

    const other = run(1, { row_version: 'v-1b', option: { ...JAB_4_B, demand_level: 'A' }, option_recorded_on: '2026-12-31' });
    const notTheirs = await bothWays({ writes: [lost as Answer], after: [[other]] }, async () => { await jabB(); await press('Today, Dec 31, 2026'); await record(); });
    expect(notTheirs.words).toContain('P Not known');
    // Read at another version: Record would only be refused, so it is not offered.
    expect(notTheirs.words).toContain('P Not known whether this was saved, and the record has changed since. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
    // The coach's pick stays theirs, beside the record as read.
    expect(notTheirs.offers).toContain('BUTTON||Level B (its starting level)|button||true||false');
    expect(notTheirs.offers).toContain('BUTTON||Remove|button||||false');
    expect(notTheirs.lines).toContain('Drill: Jab ladder, version 4, level A. Recorded Dec 31, 2026 · No sessions recorded');
  });

  it('"not known" and no list either: says so, with Retry, never "not saved"', async () => {
    const seen = await bothWays({ writes: [{ status: 502 }], after: ['fails'] }, async () => { await jabB(); await record(); });
    expect(seen.words).toContain('P Not known whether this was saved: the record could not be read just after. Use Retry, then check its drill or workout and days.');
    expect(seen.offers.some((one) => one.startsWith('BUTTON||Retry'))).toBe(true);
  });

  it('a refusal in words is shown as it is, the form kept', async () => {
    const words = 'A session day cannot be after the gym\'s today.';
    const seen = await bothWays({ writes: [{ status: 400, body: { code: 'INTERVENTION_SESSION_DAY_IN_FUTURE', error: words } }] }, async () => { await jabB(); await record(); });
    expect(seen.words).toContain(`P ${words}`);
    expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(1);
  });

  it('work closed or corrected in between: the form closes and says where to go', async () => {
    const closed = await bothWays({ writes: [{ status: 409, body: { code: 'INTERVENTION_EXECUTION_CLOSED', error: 'closed' } }], after: [[run(1, { status: 'completed' })]] }, async () => { await jabB(); await record(); }, true, true);
    expect(closed.words).toContain('P Not saved: the work is closed now. Check it below, and change its drill or workout and days with Correct record. What you sent: Drill: Jab ladder, version 4, level B.');
    const corrected = await bothWays({ writes: [{ status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }], after: [[run(5)]] }, async () => { await jabB(); await record(); }, true, true);
    expect(corrected.words).toContain('P Not saved: the record was corrected since you opened it. Check its new version below. What you sent: Drill: Jab ladder, version 4, level B.');
  });
});

describe('Correct record carries the drill or workout and the days', () => {
  const shut = (more: object = {}) => [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'], ...more })];
  const correcting = async () => { await press('Correct record'); await type('correct-reason-e-2', 'wrong one'); };
  const correction = () => patches.find((one) => one.action === 'correct')!;

  it('left as recorded, neither is sent, so both carry over', async () => {
    await bothWays({ runs: shut(), writes: [{ status: 200, body: { item: shut()[0] } }] }, async () => { await correcting(); await press('Record correction'); });
    expect(correction()).not.toHaveProperty('option');
    expect(correction()).not.toHaveProperty('delivered_session_days');
  });

  it('another option, picked from the same list, older versions too', async () => {
    await bothWays({ runs: shut() }, async () => {
      await correcting();
      await press('Pick another');
      await type('correct-e-2-find', 'jab');
      await press('Jab ladder (drill)');
      await press('Done on an older version?');
      await type('correct-e-2-version', 'drl-jab-3');
      await press('Level A');
      await press('Record correction');
    });
    expect(correction()).toMatchObject({ option: { kind: 'drill', lineage_id: 'lin-jab', version: 3, demand_level: 'A' } });
    expect(correction()).not.toHaveProperty('delivered_session_days');
  });

  it('"No drill or workout" sends null; a removed day sends the new list; every day removed sends null', async () => {
    await bothWays({ runs: shut() }, async () => { await correcting(); await press('No drill or workout'); await press('Remove Dec 21, 2026'); await press('Record correction'); });
    expect(correction()).toMatchObject({ option: null, delivered_session_days: ['2026-12-22'] });
    await open('new', { runs: shut() });
    await correcting();
    await press(/^Remove /);
    await press(/^Remove /);
    await press('Record correction');
    expect(correction()).toMatchObject({ delivered_session_days: null });
    expect(correction()).not.toHaveProperty('option');
  });

  it('"Keep as recorded" takes a half-made pick back', async () => {
    await open('new', { runs: shut() });
    await correcting();
    await press('Pick another');
    await type('correct-e-2-find', 'pads');
    await press('Pads finisher (workout)');
    await press('Keep as recorded');
    await press('Record correction');
    expect(correction()).not.toHaveProperty('option');
  });
});

describe('after "not known", the form stays on the version it opened on, so a save that landed is refused, never doubled', () => {
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });

  it('Retry judges the record as the first read would: it holds what was sent, so the form closes and nothing is sent again', async () => {
    const seen = await bothWays({ writes: [{ status: 502 }], after: ['fails', [theirs]] }, async () => {
      await jabB(); await press('Today, Dec 31, 2026'); await record();
      expect(document.body.textContent).toContain('Not known whether this was saved: the record could not be read just after.');
      await press('Retry');
    }, true, true);
    expect(seen.words).toContain('P The record now holds what you sent.');
    expect(seen.patches).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Record$/ })).toBeNull();
  });

  it('a Retry whose read fails again stays "not known"', async () => {
    const seen = await bothWays({ writes: [{ status: 502 }], after: ['fails'] }, async () => { await jabB(); await record(); await press('Retry'); });
    expect(seen.words).toContain('P Not known');
    expect(seen.words).toContain('P Not known whether this was saved: the record could not be read just after. Use Retry, then check its drill or workout and days.');
    expect(seen.words).not.toContain('P Saved');
  });

  it('a resend goes on the version the form opened on; while the earlier save is not known the form stays there, and starting again adds to the record as it is', async () => {
    const another = run(1, { ...theirs, row_version: 'v-1b', delivered_session_days: ['2026-12-30', '2026-12-31'] });
    const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
    await bothWays({ writes: ['lost', changed, changed, { status: 200, body: { item: another } }], after: [[another]] }, async () => {
      await jabB(); await press('Today, Dec 31, 2026'); await record();
      expect(document.body.textContent).toContain('Not known whether this was saved, and the record has changed since. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
      expect(screen.queryByText('Dec 30, 2026')).toBeNull();
      await record();
    });
    expect(patches.map((one) => [one.expected_row_version, one.delivered_session_days])).toEqual([['v-1', ['2026-12-31']], ['v-1', ['2026-12-31']]]);
    expect(document.body.textContent).toContain('Not known whether your earlier save was saved, and the record has changed since, so this was not saved. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
    await record();
    expect(patches[2].expected_row_version).toBe('v-1');
    // Starting again: the form adds to the record as it is now, and nothing the coach did not add again.
    await press('Cancel');
    await opened();
    await press('Today, Dec 31, 2026');
    await record();
    expect(patches[3]).toEqual({ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1b', delivered_session_days: ['2026-12-30', '2026-12-31', '2026-12-31'] });
  });

  it('the refusal its own landed save causes: said as in, and nothing is doubled; opened again, the form adds the rest', async () => {
    const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
    const both = run(1, { ...theirs, row_version: 'v-1c', delivered_session_days: ['2026-12-31', '2026-12-30'] });
    const seen = await bothWays({ writes: [{ status: 502 }, changed, changed, { status: 200, body: { item: both } }], after: ['fails', [theirs]] }, async () => {
      await jabB(); await press('Today, Dec 31, 2026'); await record();
      expect(document.body.textContent).toContain('Not known whether this was saved: the record could not be read just after.');
      await type('deliver-e-1-day', '2026-12-30');
      await press('Add this day');
      await record();
      expect(document.body.textContent).toContain('Your earlier save is in the record; this one was not saved. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
      await record();
    });
    expect(seen.patches.map((one) => [one.expected_row_version, one.delivered_session_days])).toEqual([
      ['v-1', ['2026-12-31']], ['v-1', ['2026-12-31', '2026-12-30']], ['v-1', ['2026-12-31', '2026-12-30']]]);
    await press('Cancel');
    await opened();
    await type('deliver-e-1-day', '2026-12-30');
    await press('Add this day');
    await record();
    expect(patches[3]).toEqual({ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1b', delivered_session_days: ['2026-12-31', '2026-12-30'] });
  });

  it('a definite refusal is never taken as the save itself: a second session on a day another coach just recorded is kept', async () => {
    const recorded = run(1, { option: JAB_4_B, option_recorded_on: '2026-12-20' });
    const morning = run(1, { ...recorded, row_version: 'v-1b', delivered_session_days: ['2026-12-31'] });
    const seen = await bothWays({ runs: [recorded], writes: [{ status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }, { status: 200, body: { item: morning } }], after: [[morning]] }, async () => {
      await opened(); await press('Today, Dec 31, 2026'); await record();
    });
    expect(seen.words).not.toContain('P The record now holds what you sent.');
    expect(seen.words).toContain('P Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
    await press('Cancel');
    await opened(); await press('Today, Dec 31, 2026'); await record();
    expect(patches[1]).toEqual({ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1b', delivered_session_days: ['2026-12-31', '2026-12-31'] });
  });

  it("Retry is busy while it reads, and moves only its own record's form: another athlete's form keeps its own record", async () => {
    const sam = run(3, { athlete_id: 'ath-3', athlete_name: 'Sam K.' });
    const moved = run(1, { row_version: 'v-1b', delivered_session_days: ['2026-12-30'] });
    const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
    await open('new', { runs: [run(1), sam], writes: [changed, { status: 200, body: { item: sam } }], after: ['fails', [moved, sam]], holdListAfterWrite: 2 });
    await jabB();
    await record();
    expect(document.body.textContent).toContain('This was not saved: the record changed, and the screen could not refresh.');
    await press('Retry');
    expect(screen.getAllByRole('button', { name: 'Drill or workout and days' }).every((one) => (one as HTMLButtonElement).disabled)).toBe(true);
    release();
    await settle();
    await press('Cancel');
    await press('Drill or workout and days', 1);
    await type('deliver-e-3-find', 'pads');
    await press('Pads finisher (workout)');
    await record();
    expect(patches[1]).toMatchObject({ execution_id: 'e-3', athlete_id: 'ath-3', expected_row_version: 'v-3' });
  });

  it("Retry after the coach moved to another athlete's form leaves that form on its own record", async () => {
    const sam = run(3, { athlete_id: 'ath-3', athlete_name: 'Sam K.' });
    const moved = run(1, { row_version: 'v-1b', delivered_session_days: ['2026-12-30'] });
    await open('new', { runs: [run(1), sam], writes: [{ status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }, { status: 200, body: { item: sam } }], after: ['fails', [moved, sam]] });
    await jabB();
    await record();
    await press('Cancel');
    await press('Drill or workout and days', 1);
    await press('Retry');
    // Said over the page, and Sam's form keeps Sam's record: not Jordan's day, read just now.
    const said = [...document.querySelectorAll('.alert')].find((one) => one.textContent?.includes('Not saved: this record changed after you opened it.'));
    expect(said).toBeTruthy();
    expect(said!.closest('li')).toBeNull();
    expect(document.getElementById('deliver-e-3-find')!.closest('li')!.textContent).not.toContain('Dec 30, 2026');
    await type('deliver-e-3-find', 'pads');
    await press('Pads finisher (workout)');
    await record();
    expect(patches[1]).toMatchObject({ execution_id: 'e-3', athlete_id: 'ath-3', expected_row_version: 'v-3' });
  });

  it('work found not delivered after a refusal: opened again, the form offers no days', async () => {
    const nowNot = run(1, { row_version: 'v-1b', adherence: 'not_delivered' });
    await open('new', { writes: [{ status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }], after: [[nowNot]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Cancel');
    await opened();
    expect(screen.queryByRole('button', { name: 'Today, Dec 31, 2026' })).toBeNull();
    expect(screen.queryByText('Session days')).toBeNull();
  });

  it('nothing in the form can be changed while its save is on its way', async () => {
    await open('old', { writes: ['held'] });
    await jabB();
    await press('Today, Dec 31, 2026');
    await record();
    for (const name of ['Level A', 'Pick another', 'Today, Dec 31, 2026', 'Remove Dec 31, 2026', 'Done on an older version?']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    release();
    await settle();
  });

  it.each([
    ['closed', run(1, { status: 'completed' }), 'Not known whether this was saved: the work is closed now. Check it below, and change its drill or workout and days with Correct record.'],
    ['corrected', run(5), 'Not known whether this was saved: the record was corrected since you opened it. Check its new version below.'],
  ])('not known, and the work %s in between: says "not known", and what was sent', async (_what, now, words) => {
    const seen = await bothWays({ writes: ['lost'], after: [[now]] }, async () => { await jabB(); await press('Today, Dec 31, 2026'); await record(); }, true, true);
    expect(seen.words).toContain(`P ${words} What you sent: Drill: Jab ladder, version 4, level B; Sessions: Dec 31, 2026 (1).`);
  });
});

describe('the list as each form opens, and the versions it offers', () => {
  it('is read again when a form opens, so a drill added since is found; the picker waits for that read', async () => {
    const added = [...DRILLS, { drill_id: 'drl-hook-1', lineage_id: 'lin-hook', version: 1, name: 'Hook drill', supersedes_drill_id: null }];
    await open('new', { drillsLater: added, holdSecondList: true });
    await opened();
    expect(screen.queryByLabelText('Find a drill or workout (part of its name)')).toBeNull();
    expect(screen.getByText('Reading the gym\'s drills and workouts…')).toBeTruthy();
    release();
    await settle();
    await type('deliver-e-1-find', 'hook');
    expect(screen.getByRole('button', { name: 'Hook drill (drill)' })).toBeTruthy();
    expect(asked.filter((one) => one === 'GET /api/pilot/drill-library ')).toHaveLength(2);
  });

  it('a lineage listed at two versions is offered at its newest', async () => {
    const both = [{ ...OLDER['wtp-pads-1'] }, ...TEMPLATES];
    const seen = await bothWays({ templates: both }, async () => { await opened(); await type('deliver-e-1-find', 'pads'); });
    expect(seen.offers.filter((one) => one.includes('(workout)'))).toHaveLength(1);
    await press('Pads finisher (workout)');
    await record();
    expect(patches[0]).toMatchObject({ option: { kind: 'workout', lineage_id: 'lin-pads', version: 2 } });
  });

  it.each([
    ['another lineage', { 'drl-jab-3': { ...OLDER['drl-jab-3'], supersedes_drill_id: 'drl-cross-1' }, 'drl-cross-1': { drill_id: 'drl-cross-1', lineage_id: 'lin-cross', version: 1, name: 'Cross', supersedes_drill_id: null } }],
    ['a loop back to the newest', { 'drl-jab-3': { ...OLDER['drl-jab-3'], supersedes_drill_id: 'drl-jab-4' } }],
    ['a loop among older ones', { 'drl-jab-3': { ...OLDER['drl-jab-3'], supersedes_drill_id: 'drl-jab-2' }, 'drl-jab-2': { drill_id: 'drl-jab-2', lineage_id: 'lin-jab', version: 2, name: 'Jab ladder', supersedes_drill_id: 'drl-jab-3' } }],
  ])('the walk back stops at %s', async (what, older) => {
    await open('new', { older });
    await opened();
    await type('deliver-e-1-find', 'jab');
    await press('Jab ladder (drill)');
    await press('Done on an older version?');
    const offered = [...(document.getElementById('deliver-e-1-version') as HTMLSelectElement).options].map((one) => one.textContent);
    expect(offered).toEqual(what === 'a loop among older ones' ? ['Version 4 (newest)', 'Version 3', 'Version 2'] : ['Version 4 (newest)', 'Version 3']);
    expect(document.activeElement?.id).toBe('deliver-e-1-version');
  });

  it("a version picked while the newest's levels are still on their way keeps its own levels", async () => {
    await open('new', { held: ['drl-jab-4'] });
    await opened();
    await type('deliver-e-1-find', 'jab');
    await press('Jab ladder (drill)');
    await press('Done on an older version?');
    await type('deliver-e-1-version', 'drl-jab-3');
    release();
    await settle();
    expect(screen.getAllByRole('button', { name: /^Level/ }).map((one) => one.textContent)).toEqual(['Level A', 'Level B (its starting level)', 'Level C']);
  });

  it('focus moves to what a tap drew: the pick, then the find box on Pick another', async () => {
    await open('old');
    await opened();
    await type('deliver-e-1-find', 'jab');
    await press('Jab ladder (drill)');
    expect(document.activeElement?.textContent).toBe('Drill: Jab ladder, version 4');
    await press('Pick another');
    expect(document.activeElement?.id).toBe('deliver-e-1-find');
  });
});

describe('the correction, after the two reviews', () => {
  const shut = (more: object = {}) => [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'], ...more })];
  const correcting = async () => { await press('Correct record'); await type('correct-reason-e-2', 'wrong one'); };

  it.each([
    ['a drill with no level tapped', async () => { await type('correct-e-2-find', 'slip'); await press('Slip line (drill)'); }, 'Finish the pick first (a drill needs the level it was done at), or press Pick another.'],
    ['nothing picked', async () => {}, 'Pick a drill or workout, or press Keep as recorded.'],
  ])('Pick another, then %s: nothing is sent, and the recorded one is not kept silently', async (_what, then, words) => {
    const seen = await bothWays({ runs: shut() }, async () => { await correcting(); await press('Pick another'); await then(); await press('Record correction'); });
    expect(seen.patches).toEqual([]);
    expect(seen.words).toContain(`P ${words}`);
    expect(screen.getByRole('group', { name: 'Drill or workout' })).toBeTruthy();
  });

  it.each([['no answer', 'lost'], ['a 500', { status: 500 }]] as const)('%s is "not known": read again, the form kept', async (_what, lost) => {
    const seen = await bothWays({ runs: shut(), writes: [lost as Answer], after: [shut()] }, async () => { await correcting(); await press(/^Remove /); await press('Record correction'); });
    expect(seen.words).toContain('P Not known whether this correction was saved. It is read again: check it, then press Record correction again.');
    expect(seen.words).not.toContain('P Failed');
    expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Record correction' })).toBeTruthy();
  });

  it('"not known" and no read, then Retry finds it replaced: the form closes and says so', async () => {
    const seen = await bothWays({ runs: shut(), writes: [{ status: 503 }], after: ['fails', [run(7)]] }, async () => {
      await correcting(); await press('Record correction');
      expect(document.body.textContent).toContain('Not known whether this correction was saved: the record could not be read just after. Use Retry, then check the record.');
      await press('Retry');
    }, 'Hands home 2 (v2) · Jordan P.', true);
    expect(seen.words).toContain('P Not known whether this correction was saved: the record has a new version now, below. Check it, and correct it again if it is not right. What you sent: the reason "wrong one".');
    expect(screen.queryByRole('button', { name: 'Record correction' })).toBeNull();
  });

  it('work recorded as not delivered takes no new day; a recorded one can still be taken out', async () => {
    const none = await bothWays({ runs: shut({ adherence: 'not_delivered', delivered_session_days: null }) }, correcting);
    expect(none.words).not.toContain('LEGEND Session days');
    const some = await bothWays({ runs: shut({ adherence: 'not_delivered' }) }, correcting);
    expect(some.words).toContain('LEGEND Session days');
    expect(some.offers.some((one) => one.includes('Today,'))).toBe(false);
    await press('Remove Dec 22, 2026');
    await press('Record correction');
    expect(patches[0]).toMatchObject({ delivered_session_days: ['2026-12-21'] });
  });
});

it("Retry settling a save after the coach moved to another form leaves that form open, and says it over the page", async () => {
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
  await open('new', { writes: [{ status: 502 }], after: ['fails', [theirs, RUNS[1]]] });
  await jabB();
  await press('Today, Dec 31, 2026');
  await record();
  await press('Cancel');
  await press('Correct record', 1);
  await press('Retry');
  expect(document.body.textContent).toContain('The record now holds what you sent.');
  expect(screen.getByRole('button', { name: 'Record correction' })).toBeTruthy();
});

describe('after the second two reviews', () => {
  const HOOK = { drill_id: 'drl-hook-1', lineage_id: 'lin-hook', version: 1, name: 'Hook drill', supersedes_drill_id: null };
  const shut = () => [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'] })];
  const correcting = async () => { await press('Correct record'); await type('correct-reason-e-2', 'wrong one'); };
  const drillListReads = () => asked.filter((one) => one === 'GET /api/pilot/drill-library ').length;

  it('a list read that overtakes the settle keeps "not known" until Retry settles it', async () => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    await open('old', { writes: ['lost'], after: ['fails', [theirs, RUNS[1]]] });
    takeArrivalAthlete(THE_WORK_PAGE);
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(document.body.textContent).toContain('Not known whether this was saved: the record could not be read just after.');
    await press('Show every athlete');
    expect(document.body.textContent).toContain('Not known whether this was saved: the record could not be read just after.');
    await press('Retry');
    expect(document.body.textContent).toContain('The record now holds what you sent.');
  });

  it('the form opened again before the record could be read sends on the version it shows, so a save that landed is refused, not doubled', async () => {
    const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    await open('old', { writes: ['lost', { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(document.body.textContent).toContain('Not known whether this was saved: the record could not be read just after.');
    await press('Cancel');
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(patches.map((one) => one.expected_row_version)).toEqual(['v-1', 'v-1']);
    // Refused as changed, and judged against the save whose read failed: it is the same, and it is in.
    expect(document.body.textContent).toContain('The record now holds what you sent.');
    expect(screen.queryByRole('button', { name: /^Record$/ })).toBeNull();
    // Opened again on the record as read now, it shows the day that landed.
    await opened();
    expect(document.body.textContent).toContain('A recorded day is taken out with Correct record');
    expect(document.getElementById('deliver-e-1-find')).toBeNull();
  });

  it('a level tapped, then another version chosen: the pick is unfinished again, and nothing is sent', async () => {
    await open('old');
    await jabB();
    await press('Done on an older version?');
    await type('deliver-e-1-version', 'drl-jab-3');
    await press('Today, Dec 31, 2026');
    await record();
    expect(patches).toHaveLength(0);
    expect(document.body.textContent).toContain('Finish the pick first (a drill needs the level it was done at), or press Pick another.');
  });

  it('an older list read answering late does not replace the newer one', async () => {
    await open('old', { holdFirstList: true, drillsLater: [...DRILLS, HOOK] });
    await opened();
    release();
    await settle();
    await type('deliver-e-1-find', 'hook');
    expect(screen.getByRole('button', { name: 'Hook drill (drill)' })).toBeTruthy();
  });

  it('the correction reads the list again too, so a drill added since is found', async () => {
    await open('old', { drillsLater: [...DRILLS, HOOK] });
    await press('Correct record', 1);
    await press('Pick another');
    expect(document.activeElement?.id).toBe('correct-e-2-find');
    await type('correct-e-2-find', 'hook');
    expect(screen.getByRole('button', { name: 'Hook drill (drill)' })).toBeTruthy();
  });

  it('row names that could not be read can be read again', async () => {
    await open('old', { drills: 'fails', drillsLater: DRILLS });
    expect(screen.getByText('The names of the drills and workouts could not be read.')).toBeTruthy();
    expect(document.body.textContent).toContain('Drill: (its name could not be read), version 4');
    await press('Read the list again');
    expect(document.body.textContent).toContain('Drill: Jab ladder, version 4, level B');
    expect(screen.queryByText('The names of the drills and workouts could not be read.')).toBeNull();
  });

  it('a row whose drill the list lacks reads the list once more, and only once', async () => {
    const hookRow = run(3, { status: 'completed', option: { kind: 'drill', lineage_id: 'lin-hook', version: 1, demand_level: 'A' }, option_recorded_on: '2026-12-20' });
    await open('old', { runs: [...RUNS, hookRow], drillsLater: [...DRILLS, HOOK] });
    expect(document.body.textContent).toContain('Drill: Hook drill, version 1, level A');
    expect(drillListReads()).toBe(2);
    const ghost = run(3, { status: 'completed', option: { kind: 'drill', lineage_id: 'lin-ghost', version: 1, demand_level: 'A' }, option_recorded_on: '2026-12-20' });
    await open('old', { runs: [run(1), ghost], writes: [{ status: 200, body: { item: run(1, { option: JAB_4_B }) } }], after: [[run(1, { option: JAB_4_B }), ghost]] });
    expect(document.body.textContent).toContain('Drill: (not in the current library), version 1');
    expect(drillListReads()).toBe(2);
    // The form's own read, and no more when a save changes the rows but not what is missing.
    await jabB(); await record();
    expect(drillListReads()).toBe(3);
  });

  it('a save not known that the record holds, on work closed since: said as held, and the form closes', async () => {
    const closed = run(1, { status: 'completed', row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    await open('old', { writes: ['lost'], after: [[closed, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(document.body.textContent).toContain('The record now holds what you sent.');
    expect(document.body.textContent).not.toContain('Not known');
    expect(screen.queryByRole('button', { name: /^Record$/ })).toBeNull();
  });

  it('an older version is said to carry the current name', async () => {
    await open('old', { runs: [run(3, { status: 'completed', option: { ...JAB_4_B, version: 3, demand_level: 'C' }, option_recorded_on: '2026-12-20' })] });
    expect(document.body.textContent).toContain('Drill: Jab ladder (its current name), version 3, level C');
  });

  it('a correction refused after one not known is read again: the first had replaced the record', async () => {
    const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
    await open('old', { runs: shut(), writes: ['lost', changed], after: [shut(), [run(5)]] });
    await correcting();
    await press('Record correction');
    expect(document.body.textContent).toContain('Not known whether this correction was saved. It is read again: check it, then press Record correction again.');
    await press('Record correction');
    expect(document.body.textContent).toContain('Not known whether your earlier correction was saved, and this one was not: the record has a new version now, below.');
    expect(document.body.textContent).toContain('What you sent before: the reason "wrong one".');
    expect(patches).toHaveLength(2);
  });

  it('a correction refused for certain after one not known says it was not saved, and to open it again', async () => {
    const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
    await open('old', { runs: shut(), writes: ['lost', changed], after: [shut()] });
    await correcting();
    await press('Record correction');
    await press('Record correction');
    expect(document.body.textContent).toContain('Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Correct record again.');
    await press('Cancel');
    expect(document.body.textContent).toContain('Not saved: this record changed after you opened it. Check it below, then open its Correct record again.');
  });

  it('two taps on Record correction send one correction', async () => {
    await open('old', { runs: shut(), writes: ['held'] });
    await correcting();
    const button = screen.getByRole('button', { name: 'Record correction' });
    await act(async () => { button.click(); button.click(); });
    expect(patches).toHaveLength(1);
    release();
    await settle();
  });

  it('focus after a read that failed and is asked again, and after No drill or workout', async () => {
    await open('old', { levelsFailOnce: ['drl-jab-4'], olderFails: true });
    await opened();
    await type('deliver-e-1-find', 'jab');
    await press('Jab ladder (drill)');
    screen.getByRole('button', { name: 'Read its levels again' }).focus();
    await press('Read its levels again');
    expect(document.activeElement?.textContent).toBe('Drill: Jab ladder, version 4');
    await press('Done on an older version?');
    expect(document.activeElement?.textContent).toBe('Read its older versions again');
    await press('Read its older versions again');
    expect(document.activeElement?.id).toBe('deliver-e-1-version');

    await open('old', { runs: [run(1)], drills: 'fails', drillsLater: DRILLS });
    await opened();
    screen.getByRole('button', { name: 'Read the list again' }).focus();
    await press('Read the list again');
    expect(document.activeElement?.id).toBe('deliver-e-1-find');

    await open('old', { runs: shut() });
    await correcting();
    await press('No drill or workout');
    expect(document.activeElement?.textContent).toBe('Keep as recorded');
  });
});

describe('after the third two reviews: a form sends on the version it opened on, and is told only what is known', () => {
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
  const sam = run(3, { athlete_id: 'ath-3', athlete_name: 'Sam K.' });
  const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
  const text = () => document.body.textContent ?? '';
  const widened = async (server: Server) => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', server);
    takeArrivalAthlete(THE_WORK_PAGE);
  };

  it('a form opened again on a record read since is judged on its own: a second session lost on its way stays "not known"', async () => {
    await widened({ writes: ['lost', 'lost'], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Show every athlete'); await press('Cancel'); await opened();
    expect(text()).toContain('A recorded day is taken out with Correct record.');
    await press('Today, Dec 31, 2026'); await record();
    expect(patches[1]).toMatchObject({ expected_row_version: 'v-1b', delivered_session_days: ['2026-12-31', '2026-12-31'] });
    expect(text()).not.toContain('The record now holds what you sent.');
    expect(text()).toContain('Not known whether this was saved. It is read again');
    expect(screen.getByRole('button', { name: /^Record$/ })).toBeTruthy();
  });

  it('Retry settling a save of an earlier opening says what became of it and leaves the form open now alone', async () => {
    await widened({ writes: ['lost'], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Show every athlete'); await press('Cancel'); await opened();
    await press('Today, Dec 31, 2026');
    await press('Retry');
    expect(patches).toHaveLength(1);
    expect(text()).toContain('The record now holds what you sent.');
    expect(screen.getByRole('button', { name: /^Record$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Dec 31, 2026' })).toBeTruthy();
  });

  it("another athlete's save in between does not make the reopened form send the day twice: the same send, refused, is the one that landed", async () => {
    await open('old', { runs: [run(1), sam], writes: ['lost', { status: 400, body: { error: 'Refused in words.' } }, changed], after: ['fails', [theirs, sam]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Cancel'); await press('Drill or workout and days', 1);
    await type('deliver-e-3-find', 'pads'); await press('Pads finisher (workout)'); await record();
    await press('Cancel'); await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(patches.filter((one) => one.execution_id === 'e-1').map((one) => one.expected_row_version)).toEqual(['v-1', 'v-1']);
    expect(text()).toContain('The record now holds what you sent.');
  });

  it("another record's save keeps a \"not known\" about this one, and Retry still settles it", async () => {
    await open('old', { runs: [run(1), sam], writes: ['lost', { status: 200, body: { item: sam } }], after: ['fails', [theirs, sam]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Cancel'); await press('Drill or workout and days', 1);
    await type('deliver-e-3-find', 'pads'); await press('Pads finisher (workout)'); await record();
    expect(text()).toContain('Not known whether this was saved: the record could not be read just after.');
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent.');
  });

  it('a list read that overtakes the settle read is waited for, in its own scope, not called a failure', async () => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('new', { writes: [{ status: 502 }], after: [[theirs, RUNS[1]]], holdListAfterWrite: 1 });
    takeArrivalAthlete(THE_WORK_PAGE);
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Show every athlete');
    release();
    await settle();
    expect(text()).toContain('The record now holds what you sent.');
    expect(text()).not.toContain('could not be read just after');
    expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
  });

  it('names that could not be read get "Read the list again" while a form with no picker is open (ruling 6)', async () => {
    await open('old', { runs: [run(1, { option: JAB_4_B, option_recorded_on: '2026-12-20' }), RUNS[1]], drills: 'fails' });
    await opened();
    expect(text()).toContain('(its name could not be read)');
    expect(screen.getByText('The names of the drills and workouts could not be read.')).toBeTruthy();
    await press('Cancel');
    await press('Correct record', 1);
    expect(screen.getByText('The names of the drills and workouts could not be read.')).toBeTruthy();
    await press('Pick another');
    expect(screen.getAllByRole('button', { name: 'Read the list again' })).toHaveLength(1);
  });

  it('a pick made stays in sight when a list read after it fails: it is what Record sends', async () => {
    await open('old');
    cleanup();
    const jab: LibraryItem = { kind: 'drill', id: 'drl-jab-4', lineage_id: 'lin-jab', version: 4, name: 'Jab ladder', supersedes: 'drl-jab-3' };
    const library = (items: LibraryItem[] | 'failed') => ({ items, current: true, refresh: jest.fn() });
    const { rerender } = render(<OptionPicker idPrefix="p" library={library([jab])} onPick={jest.fn()} busy={false} />);
    await type('p-find', 'jab');
    await press('Jab ladder (drill)');
    await press('Level B (its starting level)');
    rerender(<OptionPicker idPrefix="p" library={library('failed')} onPick={jest.fn()} busy={false} />);
    await settle();
    expect(text()).toContain('Drill: Jab ladder, version 4');
    expect(screen.getByRole('button', { name: 'Read the list again' })).toBeTruthy();
  });

  it('a recorded drill on work recorded as not delivered offers no form that could do nothing', async () => {
    await open('old', { runs: [run(1, { option: JAB_4_B, option_recorded_on: '2026-12-20', adherence: 'not_delivered' })] });
    expect(screen.queryByRole('button', { name: 'Drill or workout and days' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close out' })).toBeTruthy();
  });

  it('a recorded drill and nothing added: the form asks for a day, not a pick it cannot make', async () => {
    await open('old', { runs: [run(1, { option: JAB_4_B, option_recorded_on: '2026-12-20' })] });
    await opened(); await record();
    expect(text()).toContain('Add a day first.');
    expect(patches).toHaveLength(0);
  });

  it('two drills of one name in two disciplines say which is which', async () => {
    const twins = [{ ...DRILLS[0], discipline: 'boxing' }, { drill_id: 'drl-jab-c', lineage_id: 'lin-jab-c', version: 1, name: 'Jab ladder', supersedes_drill_id: null, discipline: 'conditioning' }, { ...DRILLS[1], discipline: 'boxing' }];
    await open('old', { drills: twins });
    expect(text()).toContain('Drill: Jab ladder (boxing), version 4, level B');
    await opened(); await type('deliver-e-1-find', 'jab');
    expect(screen.getByRole('button', { name: 'Jab ladder (boxing) (drill)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Jab ladder (conditioning) (drill)' })).toBeTruthy();
    await type('deliver-e-1-find', 'slip');
    expect(screen.getByRole('button', { name: 'Slip line (drill)' })).toBeTruthy();
  });

  it('a form whose record is no longer listed says so', async () => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', { runsFrom: { read: 3, rows: [run(5), RUNS[1]] } });
    takeArrivalAthlete(THE_WORK_PAGE);
    await opened();
    expect(text()).not.toContain('The record whose form was open is no longer on this list');
    await press('Show every athlete');
    expect(text()).toContain('The record whose form was open is no longer on this list');

    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', { runsFrom: { read: 3, rows: [run(5), RUNS[1]] } });
    takeArrivalAthlete(THE_WORK_PAGE);
    await press('Close out');
    await press('Show every athlete');
    expect(text()).toContain('The record whose form was open is no longer on this list');
  });

  it('a workout list that could not be read is a list that could not be read, not an empty one', async () => {
    await open('old', { runs: [run(1)], templates: 'fails' });
    await opened();
    expect(text()).toContain('The list of drills and workouts could not be read.');
  });

  it('the list retry that fails again keeps focus on it', async () => {
    await open('old', { runs: [run(1)], drills: 'fails' });
    await opened();
    screen.getByRole('button', { name: 'Read the list again' }).focus();
    await press('Read the list again');
    expect(document.activeElement?.textContent).toBe('Read the list again');
  });

  it('Pick another takes the pick back, and Add this day empties its box', async () => {
    await open('old');
    await jabB();
    await press('Pick another');
    await type('deliver-e-1-day', '2026-12-30');
    await press('Add this day');
    expect((document.getElementById('deliver-e-1-day') as HTMLInputElement).value).toBe('');
    expect((screen.getByRole('button', { name: 'Add this day' }) as HTMLButtonElement).disabled).toBe(true);
    await record();
    expect(patches[0]).toEqual({ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1', delivered_session_days: ['2026-12-30'] });
  });

  it('the find box, the day box, the version list and Retry wait while a save or a Retry read is on its way', async () => {
    await open('old', { writes: ['held'] });
    await opened();
    await press('Today, Dec 31, 2026');
    await type('deliver-e-1-day', '2026-12-30');
    await record();
    for (const id of ['deliver-e-1-find', 'deliver-e-1-day']) expect((document.getElementById(id) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Add this day' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await settle();

    await open('old', { writes: ['held'] });
    await jabB();
    await press('Done on an older version?');
    await record();
    expect((document.getElementById('deliver-e-1-version') as HTMLSelectElement).disabled).toBe(true);
    release();
    await settle();

    await open('old', { writes: [{ status: 502 }], after: ['fails', [theirs, RUNS[1]]], holdListAfterWrite: 2 });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Retry');
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await settle();
  });
});

describe('after the third mutation proof: each opening, record and message is its own', () => {
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
  const sam = run(3, { athlete_id: 'ath-3', athlete_name: 'Sam K.' });
  const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
  const text = () => document.body.textContent ?? '';
  const UNREAD = 'Not known whether this was saved: the record could not be read just after. Use Retry, then check its drill or workout and days.';
  const LOOK_BELOW = 'Not known whether this was saved. Check it below, then open its Drill or workout and days again to add to it as it is now.';
  const pads = async () => { await press('Drill or workout and days', 1); await type('deliver-e-3-find', 'pads'); await press('Pads finisher (workout)'); };
  const widened = async (server: Server) => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', server);
    takeArrivalAthlete(THE_WORK_PAGE);
  };

  it("another record's settle keeps this record's unread save, and Retry then says what became of it", async () => {
    const padsHeld = run(3, { ...sam, row_version: 'v-3b', option: { kind: 'workout', lineage_id: 'lin-pads', version: 2, demand_level: null }, option_recorded_on: '2026-12-31' });
    await open('old', { runs: [run(1), sam], writes: ['lost', 'lost'], after: ['fails', [run(1), padsHeld]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Cancel'); await pads(); await record();
    expect(text()).toContain('The record now holds what you sent.');
    expect(text()).toContain(UNREAD);
    await press('Retry');
    expect(text()).toContain(LOOK_BELOW);
    expect(patches).toHaveLength(2);
  });

  it('Retry after its form was shut says it over the page, for a form no longer open', async () => {
    const seen = await bothWays({ writes: ['lost'], after: ['fails', [run(1), RUNS[1]]] }, async () => {
      await jabB(); await press('Today, Dec 31, 2026'); await record();
      await press('Cancel');
      await press('Retry');
    }, true, true);
    expect(seen.words).toContain(`P ${LOOK_BELOW}`);
  });

  it('Retry for a form left open on one record does not shut the form since opened on another', async () => {
    await open('old', { runs: [run(1), sam], writes: ['lost'], after: ['fails', [theirs, sam]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Drill or workout and days');
    expect(document.getElementById('deliver-e-3-find')).not.toBeNull();
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent.');
    expect(document.getElementById('deliver-e-3-find')).not.toBeNull();
  });

  it('a save that landed before a refusal on work closed since: said as in, and what was sent is quoted', async () => {
    const closedWithIt = run(1, { ...theirs, row_version: 'v-1c', status: 'completed' });
    await open('old', { writes: ['lost', changed], after: ['fails', [closedWithIt, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await type('deliver-e-1-day', '2026-12-30'); await press('Add this day'); await record();
    expect(text()).toContain('Your earlier save is in the record, but this was not saved: the work is closed now.');
    expect(text()).toContain('What you sent: Drill: Jab ladder, version 4, level B; Sessions: Dec 30, 2026; Dec 31, 2026 (2).');
    expect(screen.queryByRole('button', { name: /^Record$/ })).toBeNull();
  });

  it('a save of an earlier opening, settled by Retry, is not judged for the form open now', async () => {
    await open('old', { writes: ['lost', changed], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Cancel');
    await jabB(); await press('Today, Dec 31, 2026');
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent.');
    await record();
    expect(patches.map((one) => one.expected_row_version)).toEqual(['v-1', 'v-1']);
    expect(text()).toContain('Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
    expect(screen.getByRole('button', { name: /^Record$/ })).toBeTruthy();
  });

  it('a refused send is never kept as the save that may have landed', async () => {
    const other = run(1, { row_version: 'v-1b', delivered_session_days: ['2026-12-29'] });
    const both = run(1, { row_version: 'v-1c', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31', '2026-12-30'] });
    await open('old', { writes: ['lost', changed, changed], after: [[run(1), RUNS[1]], [other, RUNS[1]], [both, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await type('deliver-e-1-day', '2026-12-30'); await press('Add this day'); await record();
    expect(text()).toContain('Not known whether your earlier save was saved, and the record has changed since, so this was not saved.');
    await record();
    expect(patches).toHaveLength(3);
    expect(text()).not.toContain('The record now holds what you sent.');
    expect(text()).toContain('Not known whether your earlier save was saved, and the record has changed since, so this was not saved.');
  });

  it("a list read that overtakes the settle read, and is itself still on its way, is waited for in its own scope", async () => {
    await widened({ writes: [{ status: 502 }], after: [[theirs, RUNS[1]]], holdListAfterWrite: [1, 2] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Show every athlete');
    await act(async () => { releaseFirst(); });
    await settle();
    expect(text()).toContain('The record now holds what you sent.');
    release();
    await settle();
    expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
  });

  it('a narrowing read that failed leaves the list, and the scope later reads keep, as shown', async () => {
    await widened({ runsFrom: { read: 2, rows: 'fails' }, writes: [{ status: 502 }], after: [[run(1), RUNS[1]]] });
    expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions')).map((one) => one.includes('athlete_id'))).toEqual([false, true, false]);
    expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
  });

  it('a read that fails after a newer one was asked does not take back the newer scope', async () => {
    await widened({ writes: [{ status: 502 }], after: ['lost', [theirs, RUNS[1]]], holdListAfterWrite: [1, 2] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Show every athlete');
    await act(async () => { releaseFirst(); });
    await settle();
    // Failed, but overtaken: asked again, in the newer read's scope, and not called "could not be read".
    expect(asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions')).map((one) => one.includes('athlete_id'))).toEqual([false, true, true, false, false]);
    expect(text()).toContain('The record now holds what you sent.');
    expect(text()).not.toContain(UNREAD);
    release();
    await settle();
    expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
  });

  it("a settle's own read keeps the athlete the list shows", async () => {
    await widened({ writes: [{ status: 502 }], after: [[run(1), RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(text()).toContain('Not known whether this was saved. It is read again');
    expect(screen.getByRole('button', { name: 'Show every athlete' })).toBeTruthy();
  });

  it("another record's unread save is never judged as this record's", async () => {
    const samWithJab = run(3, { ...sam, row_version: 'v-3b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    await open('old', { runs: [run(1), sam], writes: ['lost', changed], after: ['fails', [run(1), samWithJab]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Cancel'); await pads(); await record();
    expect(text()).toContain('Not saved: this record changed after you opened it.');
    expect(text()).not.toContain('Your earlier save is in the record');
  });

  it('a save in after one not known ends that one: a later refusal does not bring it back', async () => {
    const theirsPlus = run(1, { ...theirs, row_version: 'v-1c', delivered_session_days: ['2026-12-31', '2026-12-29'] });
    await open('old', { writes: ['lost', { status: 200, body: { item: theirs } }, changed], after: ['fails', [theirs, RUNS[1]], [theirsPlus, RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await record();
    await opened(); await type('deliver-e-1-day', '2026-12-30'); await press('Add this day'); await record();
    expect(patches).toHaveLength(3);
    expect(text()).toContain('Not saved: this record changed after you opened it.');
    expect(text()).not.toContain('earlier save');
  });

  it('a correction whose read failed is judged again when the form, opened again, is refused', async () => {
    const shut = [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'] })];
    await open('old', { runs: shut, writes: [{ status: 503 }, changed], after: ['fails', [run(7)]] });
    await press('Correct record'); await type('correct-reason-e-2', 'wrong one'); await press('Record correction');
    expect(text()).toContain('Not known whether this correction was saved: the record could not be read just after.');
    await press('Cancel');
    await press('Correct record'); await type('correct-reason-e-2', 'second reason'); await press('Record correction');
    expect(text()).toContain('Not known whether your earlier correction was saved, and this one was not: the record has a new version now, below.');
    expect(text()).toContain('What you sent before: the reason "wrong one". What you sent now, not saved: the reason "second reason".');
    expect(text()).not.toContain('The record whose form was open is no longer on this list');
  });

  it("a correction on another record keeps this record's unread save for Retry", async () => {
    await open('old', { runs: [run(1), sam], writes: ['lost', { status: 200, body: { item: run(8, { athlete_id: 'ath-3' }) } }], after: ['fails', [run(1), run(8, { athlete_id: 'ath-3' })]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Cancel');
    await press('Correct record', 1); await type('correct-reason-e-3', 'wrong one'); await press('Record correction');
    expect(text()).toContain(UNREAD);
    await press('Retry');
    expect(text()).toContain(LOOK_BELOW);
  });

  it('"not known" said in the form, and "not saved" with no read, both stay through Show every athlete', async () => {
    await widened({ writes: ['lost'], after: [[run(1), RUNS[1]]] });
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    await press('Show every athlete');
    expect(text()).toContain('Not known whether this was saved. It is read again');

    await widened({ writes: [changed], after: ['fails', [run(1), RUNS[1]]] });
    await jabB(); await record();
    expect(text()).toContain('This was not saved: the record changed, and the screen could not refresh.');
    await press('Show every athlete');
    expect(text()).toContain('This was not saved: the record changed, and the screen could not refresh.');
  });

  it('a drill and a workout of one name are told apart by kind alone, and a chosen twin says its discipline', async () => {
    const twins = [{ ...DRILLS[0], discipline: 'boxing' }, { drill_id: 'drl-jab-c', lineage_id: 'lin-jab-c', version: 1, name: 'Jab ladder', supersedes_drill_id: null, discipline: 'conditioning' }, { ...DRILLS[1], discipline: 'boxing' }];
    await open('old', { drills: twins, templates: [...TEMPLATES, { template_id: 'wtp-slip-1', lineage_id: 'lin-wslip', version: 1, name: 'Slip line', supersedes_template_id: null }] });
    await opened(); await type('deliver-e-1-find', 'slip');
    expect(screen.getByRole('button', { name: 'Slip line (drill)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Slip line (workout)' })).toBeTruthy();
    await type('deliver-e-1-find', 'jab'); await press('Jab ladder (conditioning) (drill)');
    expect(text()).toContain('Drill: Jab ladder (conditioning), version 1');
  });

  it('beside a pick, focus stays on "Read the list again" while the list is not read, and goes to the pick once it is', async () => {
    await open('old');
    cleanup();
    const jab: LibraryItem = { kind: 'drill', id: 'drl-jab-4', lineage_id: 'lin-jab', version: 4, name: 'Jab ladder', supersedes: 'drl-jab-3' };
    const refresh = jest.fn();
    const draw = (items: LibraryItem[] | 'failed', current = true) => <OptionPicker idPrefix="p" library={{ items, current, refresh }} onPick={jest.fn()} busy={false} />;
    const { rerender } = render(draw([jab]));
    await type('p-find', 'jab'); await press('Jab ladder (drill)'); await press('Level B (its starting level)');
    rerender(draw('failed')); await settle();
    screen.getByRole('button', { name: 'Read the list again' }).focus();
    await press('Read the list again');
    rerender(draw('failed', false)); await settle();
    rerender(draw('failed')); await settle();
    expect(document.activeElement?.textContent).toBe('Read the list again');
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(draw([jab])); await settle();
    expect(document.activeElement?.tagName).toBe('P');
    expect(document.activeElement?.textContent).toBe('Drill: Jab ladder, version 4');
  });

  it('a failure said after a notice still hides it: the newer one is shown', async () => {
    await widened({ writes: [{ status: 200, body: { item: run(1), unchanged: true } }], after: ['fails'] });
    await jabB(); await record();
    expect(text()).toContain('Nothing new to save: the record already holds this.');
    await press('Show every athlete');
    expect(text()).toContain('Unable to load executions.');
    expect(text()).not.toContain('Nothing new to save');
  });

  it('"Read the list again" for the row names waits while a save is on its way', async () => {
    await open('old', { runs: [run(1, { option: JAB_4_B, option_recorded_on: '2026-12-20' })], drills: 'fails', writes: ['held'] });
    await opened(); await press('Today, Dec 31, 2026'); await record();
    expect((screen.getByRole('button', { name: 'Read the list again' }) as HTMLButtonElement).disabled).toBe(true);
    release();
    await settle();
  });
});

describe('after the fourth two reviews: a refused send is never one that may have landed', () => {
  const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
  const text = () => document.body.textContent ?? '';
  const today = () => press('Today, Dec 31, 2026');
  const another = async (day: string) => { await type('deliver-e-1-day', day); await press('Add this day'); };
  // Another coach recorded the morning session on Dec 31 (v-1b); this coach, on a form opened on v-1, adds the afternoon one.
  const morning = run(1, { row_version: 'v-1b', delivered_session_days: ['2026-12-31'] });
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
  const sam = run(3, { athlete_id: 'ath-3', athlete_name: 'Sam K.' });
  const pads = async () => { await press('Drill or workout and days', 1); await type('deliver-e-3-find', 'pads'); await press('Pads finisher (workout)'); };
  const NOT_SAVED = 'This was not saved: the record changed, and the screen could not refresh. Use Retry, then check the record.';
  const REFUSED = 'Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.';
  const shut = [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'] })];

  it('refused, its read failed, Record again refused: not saved, the form stays, in both looks', async () => {
    const seen = await bothWays({ writes: [changed, changed], after: ['fails', [morning, RUNS[1]]] }, async () => {
      await opened(); await today(); await record();
      expect(text()).toContain(NOT_SAVED);
      await record();
    });
    expect(seen.patches.map((one) => [one.expected_row_version, one.delivered_session_days])).toEqual([['v-1', ['2026-12-31']], ['v-1', ['2026-12-31']]]);
    expect(text()).toContain(REFUSED);
    expect(text()).not.toContain('The record now holds what you sent.');
    expect(screen.getByRole('button', { name: /^Record$/ })).toBeTruthy();
  });

  it('refused, its read failed, opened again and refused again: not saved', async () => {
    await open('old', { writes: [changed, changed], after: ['fails', [morning, RUNS[1]]] });
    await opened(); await today(); await record();
    await press('Cancel'); await opened(); await today(); await record();
    expect(text()).toContain(REFUSED);
    expect(text()).not.toContain('The record now holds what you sent.');
  });

  it('two refusals whose reads both fail are not saved, and Retry says not saved', async () => {
    await open('old', { writes: [changed, changed], after: ['fails', 'fails', [morning, RUNS[1]]] });
    await opened(); await today(); await record(); await record();
    expect(text()).toContain(NOT_SAVED);
    expect(text()).not.toContain('Not known');
    await press('Retry');
    expect(text()).toContain(REFUSED);
    expect(screen.getByRole('button', { name: /^Record$/ })).toBeTruthy();
  });

  it('refused with a day added since is not "your earlier save is in the record"', async () => {
    const recorded = run(1, { option: JAB_4_B, option_recorded_on: '2026-12-20' });
    await open('old', { runs: [recorded], writes: [changed, changed], after: ['fails', [run(1, { ...recorded, row_version: 'v-1b', delivered_session_days: ['2026-12-31'] })]] });
    await opened(); await today(); await record();
    await another('2026-12-30'); await record();
    expect(text()).toContain(REFUSED);
    expect(text()).not.toContain('Your earlier save is in the record');
  });

  it('a lost save, then a refusal whose read failed: the lost one is not known, and Retry finds it in', async () => {
    const EARLIER = 'Not known whether your earlier save was saved, and this one was not: the record changed, and could not be read just after. Use Retry, then check the record.';
    await open('old', { writes: ['lost', changed], after: [[RUNS[0], RUNS[1]], 'fails', [theirs, RUNS[1]]] });
    await jabB(); await today(); await record();
    await record();
    expect(text()).toContain(EARLIER);
    expect(screen.getByRole('alert').textContent).toContain('Not known');
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent.');
    expect(screen.queryByRole('button', { name: /^Record$/ })).toBeNull();
    expect(patches).toHaveLength(2);
  });

  it('Retry finds the save in but the coach added a day since: the form stays with it, in both looks', async () => {
    const seen = await bothWays({ writes: [{ status: 502 }], after: ['fails', [theirs, RUNS[1]]] }, async () => {
      await jabB(); await today(); await record();
      await another('2026-12-30');
      await press('Retry');
    });
    expect(seen.patches).toHaveLength(1);
    expect(text()).toContain('The record now holds what you sent, but not what you changed on this form since. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
    expect(screen.getByRole('button', { name: /^Record$/ })).toBeTruthy();
    expect(screen.getByText('Dec 30, 2026')).toBeTruthy();
  });

  it('Retry finds the save in, with another pick begun since: the form stays', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Pick another'); await type('deliver-e-1-find', 'slip'); await press('Slip line (drill)');
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent, but not what you changed on this form since.');
    expect(screen.getByRole('button', { name: /^Record$/ })).toBeTruthy();
  });

  it('Retry finds the save in and the work closed, with a day added since: says the day was not sent', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [{ ...theirs, status: 'completed' }, RUNS[1]]] });
    await jabB(); await today(); await record();
    await another('2026-12-30');
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent, but not what you changed on this form since: the work is closed now. Check it below, and change its drill or workout and days with Correct record.');
    expect(text()).not.toContain('this was not saved');
  });

  it("another record's lost save does not take this record's: opened again, the same save is found in", async () => {
    await open('old', { runs: [run(1), sam], writes: ['lost', 'lost', changed], after: ['fails', 'fails', [theirs, sam]] });
    await jabB(); await today(); await record();
    await press('Cancel'); await pads(); await record();
    await press('Cancel'); await jabB(); await today(); await record();
    expect(text()).toContain('The record now holds what you sent.');
    expect(patches).toHaveLength(3);
  });

  it('a refusal in words between keeps the lost save: opened again, the same save is found in', async () => {
    const words: Answer = { status: 400, body: { code: 'INTERVENTION_OPTION_NOT_IN_LIBRARY', error: "That option is not in this gym's library." } };
    await open('old', { writes: ['lost', words, changed], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Cancel'); await jabB(); await another('2026-12-30'); await record();
    expect(text()).toContain("That option is not in this gym's library.");
    await press('Cancel'); await jabB(); await today(); await record();
    expect(text()).toContain('The record now holds what you sent.');
  });

  it('"Record sends this again" is no longer said once that form is shut, or another opens', async () => {
    const ONCE = 'Record sends this again on the version this form opened on';
    const LATER = 'Not known whether this was saved. Check it below, then open its Drill or workout and days again to add to it as it is now.';
    await open('old', { writes: ['lost'], after: [[RUNS[0], RUNS[1]]] });
    await jabB(); await today(); await record();
    expect(text()).toContain(ONCE);
    await press('Cancel');
    expect(text()).not.toContain(ONCE);
    expect(text()).toContain(LATER);
    await open('new', { writes: ['lost'], after: [[RUNS[0], RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Correct record', screen.getAllByRole('button', { name: 'Correct record' }).length - 1);
    expect(screen.getByRole('button', { name: 'Record correction' })).toBeTruthy();
    expect(text()).not.toContain(ONCE);
    expect(text()).toContain(LATER);
  });

  it('"press Record correction again" is no longer said once that form is shut', async () => {
    await open('old', { runs: shut, writes: [{ status: 500 }], after: [shut] });
    await press('Correct record'); await type('correct-reason-e-2', 'r'); await press('Record correction');
    expect(text()).toContain('press Record correction again');
    await press('Cancel');
    expect(text()).not.toContain('press Record correction again');
    expect(text()).toContain('Not known whether this correction was saved. Check it below, then open its Correct record again if it is not right.');
  });

  it("a form's own check goes when the form shuts, and does not bring back the words it replaced", async () => {
    await open('old', { writes: ['lost'], after: [[RUNS[0], RUNS[1]]] });
    await jabB(); await today(); await record();
    expect(text()).toContain('Record sends this again');
    await press('Pick another'); await type('deliver-e-1-find', 'slip'); await press('Slip line (drill)'); await record();
    expect(text()).toContain('Finish the pick first');
    expect(patches).toHaveLength(1);
    await press('Cancel');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('words said since that are not the form\'s own stay as they were when the form shuts', async () => {
    const words: Answer = { status: 400, body: { code: 'INTERVENTION_DELIVERED_DAY_IN_FUTURE', error: 'A session day cannot be after today.' } };
    await open('old', { writes: ['lost', words], after: [[RUNS[0], RUNS[1]]] });
    await jabB(); await today(); await record();
    expect(text()).toContain('Record sends this again');
    await another('2026-12-30'); await record();
    expect(text()).toContain('A session day cannot be after today.');
    await press('Cancel');
    expect(text()).toContain('A session day cannot be after today.');
    expect(text()).not.toContain('Not known');
  });

  it('a correction that is saved ends the lost one before it: a later refusal is not called the earlier one', async () => {
    await open('old', { runs: shut, writes: ['lost', { status: 200, body: {} }, changed], after: ['fails', 'fails', [run(5)]] });
    await press('Correct record'); await type('correct-reason-e-2', 'first reason'); await press('Record correction');
    await press('Cancel'); await press('Correct record'); await type('correct-reason-e-2', 'second reason'); await press('Record correction');
    expect(text()).toContain('The list could not be refreshed.');
    await press('Correct record'); await type('correct-reason-e-2', 'third reason'); await press('Record correction');
    expect(patches).toHaveLength(3);
    expect(text()).not.toContain('Not known whether your earlier correction was saved');
    expect(text()).toContain('changed');
  });

  it('a later save of the record that lands ends the lost one: Retry after it only reads the list again', async () => {
    const saved = run(1, { row_version: 'v-1c', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31', '2026-12-30'] });
    await open('old', { writes: ['lost', { status: 200, body: { item: saved } }], after: ['fails', 'fails', [saved, RUNS[1]]] });
    await jabB(); await today(); await record();
    await another('2026-12-30'); await record();
    expect(text()).toContain('The list could not be refreshed. Use Retry to read it again.');
    await press('Retry');
    expect(patches).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(text()).not.toContain('Not known');
    expect(text()).not.toContain('The record now holds');
  });

  it('a later correction of the record that lands ends the lost one: Retry after it only reads the list again', async () => {
    await open('old', { runs: shut, writes: ['lost', { status: 200, body: { item: run(5) } }], after: ['fails', 'fails', [run(5)]] });
    await press('Correct record'); await type('correct-reason-e-2', 'first reason'); await press('Record correction');
    await press('Record correction');
    expect(text()).toContain('The list could not be refreshed. Use Retry to read it again.');
    await press('Retry');
    expect(patches).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(text()).not.toContain('Not known');
  });

  it('work recorded as not delivered, nothing picked: Record asks for the drill or workout only', async () => {
    await open('old', { runs: [run(1, { adherence: 'not_delivered' }), RUNS[1]] });
    await opened(); await record();
    expect(document.getElementById('deliver-e-1-day')).toBeNull();
    expect(text()).toContain('Pick a drill or workout first.');
    expect(patches).toHaveLength(0);
  });
});

describe('after the fifth two reviews: every Retry is busy, and the words fit the record they are about', () => {
  const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
  const text = () => document.body.textContent ?? '';
  const today = () => press('Today, Dec 31, 2026');
  const another = async (day: string) => { await type('deliver-e-1-day', day); await press('Add this day'); };
  const title = () => screen.getByRole('alert').querySelector('.alert-title')?.textContent;
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
  const sam = run(3, { athlete_id: 'ath-3', athlete_name: 'Sam K.' });
  const pads = async () => { await press('Drill or workout and days', 1); await type('deliver-e-3-find', 'pads'); await press('Pads finisher (workout)'); };
  const shut = [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'] })];
  const listReads = () => asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions')).length;

  it('the plain Retry is busy while it reads, then clears what it was pressed for', async () => {
    const saved = run(1, { row_version: 'v-1c', delivered_session_days: ['2026-12-31'] });
    await open('old', { writes: [{ status: 200, body: { item: saved } }], after: ['fails', [saved, RUNS[1]]], holdListAfterWrite: 2 });
    await opened(); await today(); await record();
    expect(text()).toContain('The list could not be refreshed. Use Retry to read it again.');
    await press('Retry');
    for (const name of ['Retry', 'Drill or workout and days', 'Correct record']) {
      expect((screen.getAllByRole('button', { name })[0] as HTMLButtonElement).disabled).toBe(true);
    }
    release(); await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getAllByRole('button', { name: 'Drill or workout and days' })[0] as HTMLButtonElement).disabled).toBe(false);
  });

  describe('the plain Retry beside a read of every athlete', () => {
    const saved = run(1, { row_version: 'v-1c', delivered_session_days: ['2026-12-31'] });
    const savedOnce = async (server: Partial<Server>) => {
      handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
      await open('old', { writes: [{ status: 200, body: { item: saved } }], ...server });
      takeArrivalAthlete(THE_WORK_PAGE);
      await opened(); await today(); await record();
      expect(text()).toContain('The list could not be refreshed. Use Retry to read it again.');
    };

    it('its read, the one shown, clears what an older failed read said', async () => {
      await savedOnce({ after: ['fails', 'lost', [saved, RUNS[1]]], holdListAfterWrite: [2, 3] });
      await press('Show every athlete'); await press('Retry');
      releaseFirst(); await settle();
      expect(text()).toContain('Unable to load executions.');
      release(); await settle();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('its read, overtaken by a newer one that failed, leaves that one\'s words', async () => {
      await savedOnce({ after: ['fails', [saved, RUNS[1]], 'fails'], holdListAfterWrite: 2 });
      await press('Retry'); await press('Show every athlete');
      expect(text()).toContain('Unable to load executions.');
      release(); await settle();
      expect(text()).toContain('Unable to load executions.');
    });

    it('its read failing, after a newer one read the list, says nothing', async () => {
      await savedOnce({ after: ['fails', 'lost', [saved, RUNS[1]]], holdListAfterWrite: 2 });
      await press('Retry'); await press('Show every athlete');
      expect(screen.queryByRole('alert')).toBeNull();
      release(); await settle();
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('two taps on Retry in one moment read once', async () => {
    await open('old', { writes: ['lost'], after: ['fails', [RUNS[0], RUNS[1]]] });
    await jabB(); await today(); await record();
    const before = listReads();
    const retry = screen.getByRole('button', { name: 'Retry' });
    act(() => { fireEvent.click(retry); fireEvent.click(retry); });
    await settle();
    expect(listReads() - before).toBe(1);
  });

  it('"Saved" is the title over words that say the record holds the save', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await today(); await record();
    await another('2026-12-30'); await press('Retry');
    expect(text()).toContain('The record now holds what you sent, but not what you changed on this form since.');
    expect(title()).toBe('Saved');
    await open('old', { writes: ['lost', changed], after: [[RUNS[0], RUNS[1]], [theirs, RUNS[1]]] });
    await jabB(); await today(); await record();
    await another('2026-12-30'); await record();
    expect(text()).toContain('Your earlier save is in the record; this one was not saved.');
    expect(title()).toBe('Saved');
  });

  it('work recorded as not delivered, its drill now in: the words point to Correct record, not a form the row no longer offers', async () => {
    const recorded = run(1, { adherence: 'not_delivered', row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31' });
    await open('old', { runs: [run(1, { adherence: 'not_delivered' }), RUNS[1]], writes: [{ status: 502 }], after: ['fails', [recorded, RUNS[1]]] });
    await jabB(); await record();
    await press('Pick another'); await type('deliver-e-1-find', 'slip'); await press('Slip line (drill)');
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent, but not what you changed on this form since. It is read again: check it, then Cancel, and use Correct record if it is not right.');
    await press('Cancel');
    expect(screen.queryAllByRole('button', { name: 'Drill or workout and days' })).toHaveLength(0);
    expect(text()).toContain('Check it below, and use Correct record if it is not right.');
    expect(text()).not.toContain('open its Drill or workout and days');
  });

  it('work recorded as not delivered, with nothing recorded yet, is still pointed back to its own form', async () => {
    const moved = run(1, { adherence: 'not_delivered', row_version: 'v-1b' });
    await open('old', { runs: [run(1, { adherence: 'not_delivered' }), RUNS[1]], writes: [changed], after: [[moved, RUNS[1]]] });
    await jabB(); await record();
    expect(text()).toContain('Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
  });

  it("the old look names the record when a Retry pressed for another's words answers about it", async () => {
    const samSaved = run(3, { athlete_id: 'ath-3', athlete_name: 'Sam K.', row_version: 'v-3b', option: { kind: 'workout', lineage_id: 'lin-pads', version: 2 }, option_recorded_on: '2026-12-31' });
    await open('old', { runs: [run(1), sam], writes: ['lost', { status: 200, body: { item: samSaved } }], after: ['fails', 'fails', [run(1), samSaved]] });
    await jabB(); await today(); await record();
    await press('Cancel'); await pads(); await record();
    expect(text()).toContain('The list could not be refreshed.');
    await press('Retry');
    expect(screen.getByRole('alert').textContent).toContain('Hands home 1 (v2) · Jordan P.');
    expect(screen.getByRole('alert').textContent).toContain('Not known whether this was saved. Check it below');
  });

  it('a form closed by Retry on work corrected since quotes what it held, unsent', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [run(5), RUNS[1]]] });
    await jabB(); await today(); await record();
    await another('2026-12-30'); await press('Retry');
    expect(text()).toContain('What you sent: Drill: Jab ladder, version 4, level B; Sessions: Dec 31, 2026 (1). Not sent, what you changed on the form since: added Dec 30, 2026.');
  });

  it('a form closed by Retry with a pick begun since says so', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [run(5), RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Pick another'); await type('deliver-e-1-find', 'slip'); await press('Slip line (drill)'); await press('Retry');
    expect(text()).toContain('Not sent, what you changed on the form since: a drill with no level yet.');
  });

  it('a correction whose read shows its record at another version is not saved, and not offered again', async () => {
    await open('old', { runs: shut, writes: [{ status: 500 }], after: [[{ ...shut[0], row_version: 'v-2b' }]] });
    await press('Correct record'); await type('correct-reason-e-2', 'r'); await press('Record correction');
    expect(text()).toContain('Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Correct record again.');
    expect(text()).not.toContain('press Record correction again');
  });

  it('a correction refused after a lost save of the drill or days is read again', async () => {
    await open('old', { writes: ['lost', changed], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Cancel'); await press('Correct record'); await type('correct-reason-e-1', 'r'); await press('Record correction');
    expect(text()).toContain('Not saved: this record changed after you opened it. It is read again: check it, then Cancel and open Correct record again.');
    expect(text()).toContain('Sessions: Dec 31, 2026 (1)');
  });

  it('a correction refused, after a lost save of the drill or days, on a record corrected since: not saved', async () => {
    await open('old', { writes: ['lost', changed], after: ['fails', [run(5), RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Cancel'); await press('Correct record'); await type('correct-reason-e-1', 'r'); await press('Record correction');
    expect(text()).toContain('Not saved: the record was corrected since you opened it. Check its new version below, and correct it again if it is not right. What you sent: the reason "r".');
  });

  it("a form whose record left the list is no longer told what its Record will do", async () => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', { writes: ['lost'], after: [[RUNS[0], RUNS[1]], [run(5), RUNS[1]]] });
    takeArrivalAthlete(THE_WORK_PAGE);
    await jabB(); await today(); await record();
    expect(text()).toContain('Record sends this again');
    await press('Show every athlete');
    expect(text()).not.toContain('Record sends this again');
    expect(text()).toContain('Not known whether this was saved. Check it below');
  });

  it('"Show every athlete" keeps the words about the form still open', async () => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', { writes: [changed], after: [[theirs, RUNS[1]]] });
    takeArrivalAthlete(THE_WORK_PAGE);
    await opened(); await today(); await record();
    expect(text()).toContain('Not saved: this record changed after you opened it.');
    await press('Show every athlete');
    expect(text()).toContain('Not saved: this record changed after you opened it. It is read again');
  });
});

describe('after the sixth two reviews: a save remembered is judged, and Retry says only what changed', () => {
  const changed: Answer = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } };
  const text = () => document.body.textContent ?? '';
  const today = () => press('Today, Dec 31, 2026');
  const another = async (day: string) => { await type('deliver-e-1-day', day); await press('Add this day'); };
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
  const shut = [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'] })];
  const correcting = async (reason: string) => { await press('Correct record'); await type('correct-reason-e-2', reason); };

  it('a refused send after a lost one, settled by Retry once the form is shut, is judged with the lost one', async () => {
    const seen = await bothWays({ writes: ['lost', changed], after: [[RUNS[0], RUNS[1]], 'fails', [theirs, RUNS[1]]] }, async () => {
      await jabB(); await today(); await record();
      expect(text()).toContain('Record sends this again');
      await record();
      expect(text()).toContain('Not known whether your earlier save was saved, and this one was not');
      await press('Cancel');
      await press('Retry');
    }, true, true);
    expect(seen.words).toContain('P The record now holds what you sent.');
    expect(seen.words.join(' ')).not.toContain('Not saved');
    expect(patches).toHaveLength(2);
  });

  it('a correction refused after a lost one, settled by Retry once the form is shut, is judged with the lost one', async () => {
    await open('old', { runs: shut, writes: ['lost', changed], after: [shut, 'fails', [run(7)]] });
    await correcting('wrong one'); await press('Record correction');
    expect(text()).toContain('press Record correction again');
    await press('Record correction');
    await press('Cancel');
    await press('Retry');
    expect(text()).toContain('Not known whether your earlier correction was saved, and this one was not: the record has a new version now, below.');
    expect(text()).not.toContain('Not saved: the record was corrected since you opened it');
  });

  it('a correction already said as not saved is never later called an earlier one not known', async () => {
    const moved = [{ ...shut[0], row_version: 'v-2b' }];
    await open('old', { runs: shut, writes: [{ status: 500 }, changed], after: [moved, 'fails'] });
    await correcting('r'); await press('Record correction');
    expect(text()).toContain('Not saved: this record changed after you opened it.');
    await press('Record correction');
    expect(text()).not.toContain('Not known whether your earlier');
    expect(text()).toContain('changed');
  });

  it('Retry closing a correction form quotes the correction as the form held it, unsent', async () => {
    const seen = await bothWays({ runs: shut, writes: [{ status: 503 }], after: ['fails', [run(7)]] }, async () => {
      await correcting('wrong one'); await press('Record correction');
      await press('Pick another'); await type('correct-e-2-find', 'pads'); await press('Pads finisher (workout)');
      await press('Remove Dec 21, 2026');
      await press('Retry');
    }, 'Hands home 2 (v2) · Jordan P.', true);
    expect(seen.words).toContain('P Not known whether this correction was saved: the record has a new version now, below. Check it, and correct it again if it is not right. What you sent: the reason "wrong one". Not sent, the correction as the form held it since: the reason "wrong one"; Workout: Pads finisher, version 2; Sessions: Dec 22, 2026 (1).');
  });

  it('a correction form Retry closes unchanged quotes nothing unsent', async () => {
    await open('old', { runs: shut, writes: [{ status: 503 }], after: ['fails', [run(7)]] });
    await correcting('wrong one'); await press('Record correction');
    await press('Retry');
    expect(text()).toContain('What you sent: the reason "wrong one".');
    expect(text()).not.toContain('Not sent');
  });

  it('a lost save read at another version is not offered Record, which could only be refused', async () => {
    const moved = run(1, { row_version: 'v-1x', delivered_session_days: ['2026-12-30'] });
    const seen = await bothWays({ writes: ['lost'], after: [[moved, RUNS[1]]] }, async () => { await jabB(); await today(); await record(); });
    expect(seen.words).toContain('P Not known whether this was saved, and the record has changed since. It is read again: check it, then Cancel and open Drill or workout and days again to add to it as it is now.');
    expect(seen.words.join(' ')).not.toContain('Record sends this again');
  });

  it('Retry on closed work names only what changed since: a day sent and held is never offered again', async () => {
    const closed = run(1, { status: 'completed', row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    await open('old', { writes: [{ status: 502 }], after: ['fails', [closed, RUNS[1]]] });
    await jabB(); await today(); await record();
    await another('2026-12-30'); await press('Retry');
    expect(text()).toContain('the work is closed now. Check it below, and change its drill or workout and days with Correct record. Not sent, what you changed on the form since: added Dec 30, 2026.');
  });

  it('Retry names a day taken off since, and a drill or workout picked since', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [run(5), RUNS[1]]] });
    await jabB(); await today(); await another('2026-12-30'); await record();
    await press('Remove Dec 30, 2026');
    await press('Pick another'); await type('deliver-e-1-find', 'pads'); await press('Pads finisher (workout)');
    await press('Retry');
    expect(text()).toContain('Not sent, what you changed on the form since: Workout: Pads finisher, version 2; took off Dec 30, 2026.');
  });

  it('a day taken off and added back is no change', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [theirs, RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Remove Dec 31, 2026'); await today();
    await press('Retry');
    expect(text()).toContain('The record now holds what you sent.');
    expect(text()).not.toContain('Not sent');
    expect(screen.queryAllByRole('button', { name: /^Record$/ })).toHaveLength(0);
  });

  it('Retry on a record that had days already names only the days added since the send', async () => {
    await open('old', { runs: [run(1, { delivered_session_days: ['2026-12-29'] }), RUNS[1]], writes: [{ status: 502 }], after: ['fails', [run(5), RUNS[1]]] });
    await jabB(); await today(); await record();
    await another('2026-12-30'); await press('Retry');
    expect(text()).toContain('Not sent, what you changed on the form since: added Dec 30, 2026.');
    expect(text()).not.toContain('took off');
  });

  it('a pick taken away since is said as none picked', async () => {
    await open('old', { writes: [{ status: 502 }], after: ['fails', [run(5), RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Pick another'); await press('Retry');
    expect(text()).toContain('Not sent, what you changed on the form since: no drill or workout picked.');
  });

  it('a correction form Retry closes with a drill begun since says so', async () => {
    await open('old', { runs: shut, writes: [{ status: 503 }], after: ['fails', [run(7)]] });
    await correcting('wrong one'); await press('Record correction');
    await press('Pick another'); await type('correct-e-2-find', 'slip'); await press('Slip line (drill)');
    await press('Retry');
    expect(text()).toContain('Not sent, the correction as the form held it since: the reason "wrong one"; a drill with no level yet.');
  });

  it('a correction refused after a lost drill-and-days save, then changed, quotes the change when Retry finds the record replaced', async () => {
    await open('old', { writes: ['lost', changed], after: ['fails', 'fails', [run(5), RUNS[1]]] });
    await jabB(); await today(); await record();
    await press('Cancel');
    await press('Correct record'); await type('correct-reason-e-1', 'r'); await press('Record correction');
    expect(text()).toContain('This was not saved: the record changed, and the screen could not refresh.');
    await today(); await press('Retry');
    expect(text()).toContain('Not saved: the record was corrected since you opened it. Check its new version below, and correct it again if it is not right. What you sent: the reason "r". Not sent, the correction as the form held it since: the reason "r"; Sessions: Dec 31, 2026 (1).');
  });

  it("the names' Read the list again is offered once the form whose picker offered it has left the list", async () => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', { drills: 'fails', runsFrom: { read: 3, rows: [run(5), RUNS[1]] } });
    takeArrivalAthlete(THE_WORK_PAGE);
    await opened();
    expect(text()).toContain('The list of drills and workouts could not be read.');
    await press('Show every athlete');
    expect(text()).toContain('The record whose form was open is no longer on this list');
    expect(text()).toContain('The names of the drills and workouts could not be read.');
    expect(screen.getAllByRole('button', { name: 'Read the list again' }).length).toBeGreaterThan(0);
  });
});
