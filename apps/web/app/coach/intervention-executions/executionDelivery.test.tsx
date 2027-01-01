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
  /** A protocol to start, a start that is saved, and the executions each read gives, the last kept. */
  lists?: object[][];
}
const held: Array<() => void> = [];
const release = () => { for (const go of held.splice(0)) go(); };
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
  const lists = server.lists && [...server.lists];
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
    if (lists && init?.method === 'POST') return answer({ item: run(9) });
    if (lists && url.includes('/intervention-executions')) return answer({ items: lists.length > 1 ? lists.shift()! : lists[0] });
    if (lists && url.includes('/intervention-protocols')) return answer({ items: [{ protocol_id: 'p-1', title: 'Hands home', version: 2, athlete_id: null, status: 'active' }] });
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
  it('a refusal in words is shown as it is, the form kept', async () => {
    const words = 'A session day cannot be after the gym\'s today.';
    const seen = await bothWays({ writes: [{ status: 400, body: { code: 'INTERVENTION_SESSION_DAY_IN_FUTURE', error: words } }] }, async () => { await jabB(); await record(); });
    expect(seen.words).toContain(`P ${words}`);
    expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(1);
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

describe('while a save is on its way', () => {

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

describe("the correction's drill or workout and days", () => {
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

describe('picks, lists and names', () => {
  const HOOK = { drill_id: 'drl-hook-1', lineage_id: 'lin-hook', version: 1, name: 'Hook drill', supersedes_drill_id: null };
  const shut = () => [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21', '2026-12-22'] })];
  const correcting = async () => { await press('Correct record'); await type('correct-reason-e-2', 'wrong one'); };
  const drillListReads = () => asked.filter((one) => one === 'GET /api/pilot/drill-library ').length;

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

  it('an older version is said to carry the current name', async () => {
    await open('old', { runs: [run(3, { status: 'completed', option: { ...JAB_4_B, version: 3, demand_level: 'C' }, option_recorded_on: '2026-12-20' })] });
    expect(document.body.textContent).toContain('Drill: Jab ladder (its current name), version 3, level C');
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

describe('the names, the forms a row offers, and a record no longer listed', () => {
  const text = () => document.body.textContent ?? '';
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

});

describe('list scope, twins and focus', () => {
  const text = () => document.body.textContent ?? '';
  const widened = async (server: Server) => {
    handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
    await open('old', server);
    takeArrivalAthlete(THE_WORK_PAGE);
  };

  it('a narrowing read that failed leaves the list, and the scope later reads keep, as shown', async () => {
    await widened({ runsFrom: { read: 2, rows: 'fails' }, writes: [{ status: 502 }], after: [[run(1), RUNS[1]]] });
    expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
    await jabB(); await press('Today, Dec 31, 2026'); await record();
    expect(asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions')).map((one) => one.includes('athlete_id'))).toEqual([false, true, false]);
    expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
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

describe('work recorded as not delivered', () => {
  const text = () => document.body.textContent ?? '';

  it('work recorded as not delivered, nothing picked: Record asks for the drill or workout only', async () => {
    await open('old', { runs: [run(1, { adherence: 'not_delivered' }), RUNS[1]] });
    await opened(); await record();
    expect(document.getElementById('deliver-e-1-day')).toBeNull();
    expect(text()).toContain('Pick a drill or workout first.');
    expect(patches).toHaveLength(0);
  });
});

describe("the names' Read the list again", () => {
  const text = () => document.body.textContent ?? '';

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

describe('a save not known, a refusal, and Retry (Overwatch 8258238934)', () => {
  const SENT = 'Drill: Jab ladder, version 4, level B; Sessions: Dec 31, 2026 (1)';
  const note = (sent = SENT) => `Not known whether this was saved. You sent: ${sent}. Check what the record holds before you add anything.`;
  const READ_AFTER = 'The list could not be read just after: use Retry to read it again.';
  const CHANGED = { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'This record changed since it was loaded. Reload to see it as it stands now.' } };
  const SAVED = run(1, { option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'], row_version: 'v-1b' });
  const text = () => document.body.textContent ?? '';
  const reads = () => asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions')).length;
  const notes = () => screen.queryAllByText(/^Not known whether this (correction )?was saved\./);
  /** Over the page: before "Start an execution"; with its record: after it. */
  const overPage = (el: HTMLElement) => Boolean(el.compareDocumentPosition(screen.getByRole('heading', { name: 'Start an execution' })) & Node.DOCUMENT_POSITION_FOLLOWING);
  const send = async () => { await jabB(); await press('Today, Dec 31, 2026'); await record(); };
  const formOpen = () => document.getElementById('deliver-e-1-find') !== null || screen.queryByRole('button', { name: /^Record$/ }) !== null;

  it.each([['no answer', 'lost'], ['a 500', { status: 500, body: { error: 'Internal error.' } }], ['a 503', { status: 503 }]] as const)(
    '%s: the form closes, a note with the record says what was sent in fixed words, and the list is read once', async (_what, lost) => {
      const seen = await bothWays({ writes: [lost as Answer] }, send);
      expect(seen.patches).toHaveLength(1);
      expect(formOpen()).toBe(false);
      expect(notes()).toHaveLength(1);
      expect(notes()[0].textContent).toBe(note());
      expect(overPage(notes()[0])).toBe(false);
      expect(notes()[0].closest('[role="alert"]')!.textContent).toContain('Not known');
      expect(notes()[0].closest('[role="alert"]')!.textContent).toContain('Hands home 1 (v2) · Jordan P.');
      expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(2);
      expect(text()).not.toContain('Saved');
      expect(text()).not.toContain('Failed');
    });

  it.each([['holds what was sent', [SAVED, RUNS[1]]], ['holds none of it', RUNS]] as const)(
    'the note is never judged against the record: the same words when the list read after %s', async (_what, rows) => {
      for (const look of ['old', 'new'] as const) {
        await open(look, { writes: ['lost'], after: [rows as object[]] });
        await send();
        expect(notes().map((one) => one.textContent)).toEqual([note()]);
        for (const judged of ['Saved', 'Not saved', 'in the record', 'holds what']) expect(text()).not.toContain(judged);
      }
    });

  it('one note for each such save; "I\'ve checked it" takes away only its own', async () => {
    for (const look of ['old', 'new'] as const) {
      await open(look, { writes: ['lost', 'lost'] });
      await send();
      await opened(); await press('Today, Dec 31, 2026'); await record();
      expect(notes().map((one) => one.textContent)).toEqual([note(), note('Sessions: Dec 31, 2026 (1)')]);
      await press("I've checked it");
      expect(notes().map((one) => one.textContent)).toEqual([note('Sessions: Dec 31, 2026 (1)')]);
      await press("I've checked it");
      expect(notes()).toHaveLength(0);
      expect(patches).toHaveLength(2);
    }
  });

  it('a later save that lands, a refusal that closes the form and one that keeps it open all leave the note', async () => {
    const future = { status: 400, body: { code: 'INTERVENTION_SESSION_DAY_IN_FUTURE', error: 'A session day cannot be after the gym\'s today.' } };
    for (const look of ['old', 'new'] as const) {
      await open(look, { writes: ['lost', { status: 200, body: { item: SAVED } }, CHANGED, future] });
      await send();
      await opened(); await press('Today, Dec 31, 2026'); await record();
      expect(formOpen()).toBe(false);
      expect(notes().map((one) => one.textContent)).toEqual([note()]);
      await opened(); await press('Today, Dec 31, 2026'); await record();
      expect(text()).toContain('Not saved: this record changed after you opened it.');
      expect(notes().map((one) => one.textContent)).toEqual([note()]);
      await opened(); await press('Today, Dec 31, 2026'); await record();
      expect(formOpen()).toBe(true);
      expect(text()).toContain('A session day cannot be after the gym\'s today.');
      expect(notes().map((one) => one.textContent)).toEqual([note()]);
    }
  });

  it('a list read that fails, Retry and Show every athlete leave the note; it stands over the page, naming its record, while that is not listed', async () => {
    for (const look of ['old', 'new'] as const) {
      handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
      await open(look, { writes: ['lost'], after: ['fails', [RUNS[1]], RUNS] });
      takeArrivalAthlete(THE_WORK_PAGE);
      await send();
      expect(text()).toContain(READ_AFTER);
      expect(notes()).toHaveLength(1);
      expect(overPage(notes()[0])).toBe(false);
      await press('Retry');
      expect(text()).not.toContain(READ_AFTER);
      expect(notes()).toHaveLength(1);
      expect(overPage(notes()[0])).toBe(true);
      expect(notes()[0].closest('[role="alert"]')!.textContent).toContain('Hands home 1 (v2) · Jordan P.');
      await press('Show every athlete');
      expect(notes().map((one) => one.textContent)).toEqual([note()]);
      expect(overPage(notes()[0])).toBe(false);
      expect(patches).toHaveLength(1);
    }
  });

  it('"I\'ve checked it" waits while a save is on its way', async () => {
    await open('new', { writes: ['lost', 'held'] });
    await send();
    await opened(); await press('Today, Dec 31, 2026'); await record();
    expect((screen.getByRole('button', { name: "I've checked it" }) as HTMLButtonElement).disabled).toBe(true);
    release(); await settle();
    expect((screen.getByRole('button', { name: "I've checked it" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([
    ['INTERVENTION_RECORD_CHANGED', CHANGED.body.error, 'this record changed after you opened it'],
    ['INTERVENTION_EXECUTION_CLOSED', 'This work is closed. Record its option or session days with a correction.', 'This work is closed. Record its option or session days with a correction'],
    ['INTERVENTION_EXECUTION_OPTION_RECORDED', 'This work is recorded as drill lin-jab version 4 at A. Change it with a correction.', 'This work is recorded as drill lin-jab version 4 at A. Change it with a correction'],
  ])('%s: the form closes, and only this send is spoken of', async (code, error, reason) => {
    const seen = await bothWays({ writes: [{ status: 409, body: { code, error } }] }, send);
    expect(formOpen()).toBe(false);
    const words = `Not saved: ${reason}. You sent: ${SENT}. Check what it holds now before you add anything.`;
    expect(seen.lines).toContain(words);
    expect(seen.lines).toContain('Hands home 1 (v2) · Jordan P.');
    expect(notes()).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).not.toMatch(/again|earlier/i);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(2);
  });

  it('a refusal whose list read fails says so, with Retry; a failed Retry keeps it all, one that reads takes off only that line', async () => {
    const words = `Not saved: this record changed after you opened it. You sent: ${SENT}. Check what it holds now before you add anything.`;
    for (const look of ['old', 'new'] as const) {
      await open(look, { writes: [CHANGED], after: ['fails', 'fails', RUNS] });
      await send();
      expect(screen.getByRole('alert').textContent).toContain(`${words} ${READ_AFTER}`);
      await press('Retry');
      expect(screen.getByRole('alert').textContent).toContain(`${words} ${READ_AFTER}`);
      await press('Retry');
      expect(screen.getByRole('alert').textContent).toContain(words);
      expect(text()).not.toContain(READ_AFTER);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(reads()).toBe(4);
      expect(patches).toHaveLength(1);
    }
  });

  it('Retry after a save that landed is a plain read: nothing is sent, and a note stays', async () => {
    await open('old', { writes: ['lost', { status: 200, body: { item: SAVED } }], after: [RUNS, 'fails', [SAVED, RUNS[1]]] });
    await send();
    await opened(); await press('Today, Dec 31, 2026'); await record();
    expect(text()).toContain('The list could not be refreshed. Use Retry to read it again.');
    await press('Retry');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(notes().map((one) => one.textContent)).toEqual([note()]);
    expect(patches).toHaveLength(2);
  });

  describe('Retry speaks only of the words it was pressed on, while they stand', () => {
    const titles = () => [...document.querySelectorAll('.alert-title')].map((one) => one.textContent);
    const widened = async (look: 'old' | 'new', server: Server) => {
      handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
      await open(look, server);
      takeArrivalAthlete(THE_WORK_PAGE);
    };

    it.each(['old', 'new'] as const)('(%s) its read failing after "Show every athlete" read the list says nothing, never "Saved"', async (look) => {
      for (const write of [CHANGED, 'lost'] as const) {
        await widened(look, { writes: [write], after: ['fails', 'lost', RUNS], holdListAfterWrite: 2 });
        await send();
        await press('Retry');
        await press('Show every athlete');
        release(); await settle();
        expect(titles()).not.toContain('Saved');
        expect(text()).not.toContain('The list could not be refreshed.');
        expect(notes()).toHaveLength(write === 'lost' ? 1 : 0);
      }
    });

    it.each(['old', 'new'] as const)('(%s) its read failing after a later lost save read the list says nothing, never "Saved"', async (look) => {
      await open(look, { writes: ['lost', 'lost'], after: ['fails', 'lost', RUNS], holdListAfterWrite: 2 });
      await send();
      await press('Retry');
      await opened(); await press('Today, Dec 31, 2026'); await record();
      release(); await settle();
      expect(titles()).not.toContain('Saved');
      expect(notes()).toHaveLength(2);
    });

    it.each(['old', 'new'] as const)('(%s) its read answering after a newer one leaves what the newer one said: a refusal, or the list not read', async (look) => {
      await open(look, { writes: ['lost', CHANGED], after: ['fails', RUNS, RUNS], holdListAfterWrite: 2 });
      await send();
      await press('Retry');
      await send();
      release(); await settle();
      expect(text()).toContain('Not saved: this record changed after you opened it.');
      await open(look, { writes: ['lost', 'lost'], after: ['fails', RUNS, 'fails'], holdListAfterWrite: 2 });
      await send();
      await press('Retry');
      await opened(); await press('Today, Dec 31, 2026'); await record();
      release(); await settle();
      expect(text()).toContain(READ_AFTER);
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    });

    it.each(['old', 'new'] as const)('(%s) its own read, answering after other words were said, leaves them', async (look) => {
      await open(look, { writes: ['lost'], after: ['fails', RUNS], holdListAfterWrite: 2 });
      await send();
      await press('Retry');
      await opened(); await record();
      expect(text()).toContain('Pick a drill or workout, or add a day, first.');
      release(); await settle();
      expect(text()).toContain('Pick a drill or workout, or add a day, first.');
      expect(patches).toHaveLength(1);
    });

    describe('a read a newer one has replaced says nothing, not even that it got no answer', () => {
      const releaseOne = async () => { held.shift()!(); await settle(); };

      it.each(['old', 'new'] as const)('(%s) the read after a save, replaced by "Show every athlete" that read the list: never "could not be read just after"', async (look) => {
        for (const write of ['lost', CHANGED] as const) {
          await widened(look, { writes: [write], after: ['lost', RUNS], holdListAfterWrite: 1 });
          await send();
          await press('Show every athlete');
          expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
          release(); await settle();
          expect(text()).not.toContain(READ_AFTER);
          expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
          if (write === 'lost') expect(notes()).toHaveLength(1);
          else expect(text()).toContain(`Not saved: this record changed after you opened it. You sent: ${SENT}.`);
        }
      });

      it.each(['old', 'new'] as const)('(%s) the read after a saved Record, replaced the same way: never "could not be refreshed"', async (look) => {
        await widened(look, { writes: [{ status: 200, body: { item: SAVED } }], after: ['lost', [SAVED, RUNS[1]]], holdListAfterWrite: 1 });
        await send();
        await press('Show every athlete');
        release(); await settle();
        expect(text()).not.toContain('The list could not be refreshed.');
        expect(titles()).not.toContain('Saved');
      });

      it.each(['old', 'new'] as const)('(%s) "Show every athlete", replaced by Retry, gets no answer: nothing is said over the list Retry read, in either order', async (look) => {
        for (const retryFirst of [false, true]) {
          await widened(look, { writes: ['lost'], after: ['fails', 'lost', RUNS], holdListAfterWrite: [2, 3] });
          await send();
          await press('Show every athlete');
          await press('Retry');
          if (retryFirst) { const wider = held.shift()!; await releaseOne(); wider(); await settle(); } else { await releaseOne(); await releaseOne(); }
          expect(screen.queryByRole('button', { name: 'Show every athlete' })).toBeNull();
          expect(text()).not.toContain('Unable to load executions.');
          expect(text()).not.toContain(READ_AFTER);
          expect(notes()).toHaveLength(1);
        }
      });
    });

    it.each(['old', 'new'] as const)('(%s) the list not read, said alone beside a note, does not name the record', async (look) => {
      await open(look, { writes: ['lost'], after: ['fails'] });
      await send();
      const failure = [...document.querySelectorAll('.alert')].find((one) => one.textContent?.includes(READ_AFTER))!;
      expect(failure.textContent).not.toContain('Hands home 1 (v2) · Jordan P.');
      expect(notes()[0].closest('[role="alert"]')!.textContent).toContain('Hands home 1 (v2) · Jordan P.');
    });
  });

  describe('a correction (Overwatch 8258860805)', () => {
    const shut = [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21'] })];
    const CORRECTED = 'the reason "wrong one"; Sessions: Dec 21, 2026; Dec 22, 2026 (2)';
    const lostNote = `Not known whether this correction was saved. You sent: ${CORRECTED}. Check what the record holds before you send it again.`;
    const correct = async () => {
      await press('Correct record'); await type('correct-reason-e-2', 'wrong one');
      await type('correct-e-2-day', '2026-12-22'); await press('Add this day'); await press('Record correction');
    };
    const sent = () => patches.filter((one) => one.action === 'correct');

    it.each([['no answer', 'lost'], ['a 500', { status: 500 }]] as const)('%s: the form stays open with all that was typed, and a note says what was sent', async (_what, lost) => {
      await bothWays({ runs: shut, writes: [lost as Answer] }, correct);
      expect((document.getElementById('correct-reason-e-2') as HTMLInputElement).value).toBe('wrong one');
      expect(screen.getByRole('button', { name: 'Remove Dec 22, 2026' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Record correction' })).toBeTruthy();
      expect(notes().map((one) => one.textContent)).toEqual([lostNote]);
      expect(overPage(notes()[0])).toBe(false);
      expect(notes()[0].closest('[role="alert"]')!.textContent).toContain('Hands home 2 (v2) · Jordan P.');
      expect(reads()).toBe(2);
    });

    it('every day taken out is said as no session days, never as what the record holds', async () => {
      await bothWays({ runs: shut, writes: ['lost'] }, async () => {
        await press('Correct record'); await type('correct-reason-e-2', 'wrong one'); await press('Remove Dec 21, 2026'); await press('Record correction');
      });
      expect(sent()[0].delivered_session_days).toBeNull();
      expect(notes().map((one) => one.textContent)).toEqual(['Not known whether this correction was saved. You sent: the reason "wrong one"; no session days. Check what the record holds before you send it again.']);
    });

    it('when it landed, the read replaces the record: its form goes with its row, and its note stands over the page', async () => {
      for (const look of ['old', 'new'] as const) {
        await open(look, { runs: shut, writes: ['lost'], after: [[run(3, { status: 'completed', delivered_session_days: ['2026-12-21', '2026-12-22'] })]] });
        await correct();
        expect(document.getElementById('correct-reason-e-2')).toBeNull();
        expect(text()).toContain('The record whose form was open is no longer on this list');
        expect(notes().map((one) => one.textContent)).toEqual([lostNote]);
        expect(overPage(notes()[0])).toBe(true);
        expect(notes()[0].closest('[role="alert"]')!.textContent).toContain('Hands home 2 (v2) · Jordan P.');
      }
    });

    it('sent again, it goes on the version the form opened on: refused in the server\'s words with the form kept, or saved; the note stays', async () => {
      const changed = 'This record changed since it was loaded. Reload to see it as it stands now.';
      for (const second of [{ status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: changed } }, { status: 200, body: { item: run(4, { status: 'completed' }) } }]) {
        await open('new', { runs: shut, writes: ['lost', second] });
        await correct();
        await press('Record correction');
        expect(sent()).toHaveLength(2);
        expect(sent()[1]).toEqual(sent()[0]);
        expect(sent()[0].expected_row_version).toBe('v-2');
        expect(notes().map((one) => one.textContent)).toEqual([lostNote]);
        if (second.status === 409) {
          expect(text()).toContain(changed);
          expect((document.getElementById('correct-reason-e-2') as HTMLInputElement).value).toBe('wrong one');
        } else {
          expect(document.getElementById('correct-reason-e-2')).toBeNull();
        }
      }
    });
  });

  it('a form opened before the save landed sends the version it opened on, so a save that lands late refuses it', async () => {
    for (const look of ['old', 'new'] as const) {
      await open(look, { writes: ['lost', CHANGED] });
      await send();
      await send();
      expect(patches.map((one) => one.expected_row_version)).toEqual(['v-1', 'v-1']);
      expect(patches[1]).toEqual(patches[0]);
      expect(text()).toContain('Not saved: this record changed after you opened it.');
      expect(notes().map((one) => one.textContent)).toEqual([note()]);
    }
  });

  it('a form sends on the version it opened on, also when the list is read again while it is open', async () => {
    // Another coach's day landed meanwhile (v-1b); this form, opened on v-1, still sends v-1 and only what it shows.
    const theirs = run(1, { delivered_session_days: ['2026-12-30'], row_version: 'v-1b' });
    for (const look of ['old', 'new'] as const) {
      handOffArrivalAthlete('ath-1', THE_WORK_PAGE);
      await open(look, { runsFrom: { read: 3, rows: [theirs, RUNS[1]] }, writes: [CHANGED] });
      takeArrivalAthlete(THE_WORK_PAGE);
      await opened();
      expect(asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(2);
      expect(text()).not.toContain('Dec 30, 2026');
      await press('Show every athlete');
      expect(text()).toContain('Sessions: Dec 30, 2026 (1)');
      expect(document.getElementById('deliver-e-1-find')).not.toBeNull();
      await press('Today, Dec 31, 2026'); await record();
      expect(patches).toEqual([{ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1', delivered_session_days: ['2026-12-31'] }]);
      expect(text()).toContain('Not saved: this record changed after you opened it.');
    }
  });

  it('a form opened after it landed lists that day, and adds to the record as read', async () => {
    for (const look of ['old', 'new'] as const) {
      await open(look, { writes: ['lost', { status: 200, body: { item: SAVED } }], after: [[SAVED, RUNS[1]]] });
      await send();
      await opened();
      expect(text()).toContain('A recorded day is taken out with Correct record.');
      expect(screen.queryByRole('button', { name: 'Remove Dec 31, 2026' })).toBeNull();
      await press('Today, Dec 31, 2026'); await record();
      expect(patches[1]).toEqual({ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1b', delivered_session_days: ['2026-12-31', '2026-12-31'] });
    }
  });

  describe('the round of Overwatch 8275857099', () => {
    const shut = [run(2, { status: 'completed', option: JAB_4_B, option_recorded_on: '2026-12-20', delivered_session_days: ['2026-12-21'] })];
    const wasScroll = Element.prototype.scrollIntoView;
    let inSight: Array<{ el: Element; how: unknown }> = [];
    beforeEach(() => {
      inSight = [];
      Element.prototype.scrollIntoView = function scrolled(this: Element, how?: unknown) { inSight.push({ el: this, how }); };
    });
    afterEach(() => { Element.prototype.scrollIntoView = wasScroll; });
    const notesInSight = () => inSight.filter((one) => one.el.id.startsWith('not-known-'));

    it.each(['old', 'new'] as const)('(%s) the newest note is brought into sight when it is added; one taken away moves nothing', async (look) => {
      await open(look, { runs: shut, writes: ['lost'] });
      await press('Correct record'); await type('correct-reason-e-2', 'wrong one'); await press('Record correction');
      expect(notesInSight().map((one) => [one.el.textContent, one.how])).toEqual([[expect.stringContaining('Not known whether this correction was saved.'), { block: 'nearest' }]]);
      await press('Record correction');
      expect(notes()).toHaveLength(2);
      expect(notesInSight().map((one) => one.el)).toEqual([notes()[0].closest('[role="alert"]'), notes()[1].closest('[role="alert"]')]);
      await press("I've checked it", 1);
      await press("I've checked it");
      expect(notes()).toHaveLength(0);
      expect(notesInSight()).toHaveLength(2);
    });

    it.each(['old', 'new'] as const)("(%s) a lost Record's note is brought into sight too", async (look) => {
      await open(look, { writes: ['lost'] });
      await send();
      expect(notesInSight().map((one) => one.el)).toEqual([notes()[0].closest('[role="alert"]')]);
    });

    it.each(['old', 'new'] as const)('(%s) nothing can be typed in a correction or a close-out while its save is on its way', async (look) => {
      const fields = (prefix: string) => [...document.querySelectorAll<HTMLElement>(`input[id^="${prefix}"], select[id^="${prefix}"]`)];
      await open(look, { writes: ['held'] });
      await press('Correct record', 1); await type('correct-reason-e-2', 'wrong one');
      expect(fields('correct-').length + fields('close-').length).toBeGreaterThan(8);
      expect([...fields('correct-'), ...fields('close-')].filter((one) => one.matches(':disabled'))).toEqual([]);
      await press('Record correction');
      expect([...fields('correct-'), ...fields('close-')].filter((one) => !one.matches(':disabled'))).toEqual([]);
      release(); await settle();
      await press('Close out');
      expect(fields('close-').filter((one) => one.matches(':disabled'))).toEqual([]);
      await press('Record close-out');
      expect(patches.map((one) => one.action)).toEqual(['correct', 'close']);
      expect(fields('close-').length).toBeGreaterThan(5);
      expect(fields('close-').filter((one) => !one.matches(':disabled'))).toEqual([]);
      release(); await settle();
    });

    it.each(['old', 'new'] as const)('(%s) a record that leaves the list and comes back with its form open: the picker drawn anew holds no pick, and none is sent', async (look) => {
      const started = async () => { await type('exec-athlete', 'ath-1'); await type('exec-protocol', 'p-1'); await press('Start execution'); };
      await open(look, { lists: [RUNS, [RUNS[1]], RUNS] });
      await jabB();
      expect(screen.getByRole('button', { name: 'Pick another' })).toBeTruthy();
      await started();
      expect(text()).toContain('The record whose form was open is no longer on this list');
      await started();
      expect(document.getElementById('deliver-e-1-find')).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'Pick another' })).toBeNull();
      await press('Today, Dec 31, 2026'); await record();
      expect(patches).toEqual([{ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1', delivered_session_days: ['2026-12-31'] }]);
    });
  });
});
