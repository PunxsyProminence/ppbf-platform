/**
 * @jest-environment jsdom
 */

// WHICH DRILL OR WORKOUT, AND ON WHICH DAYS, on The Work (slice 10, GO 8248499934), through the page itself and in
// both looks: what is sent, what is never sent, and what the coach is told for each answer.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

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

type Answer = { status: number; body?: object } | 'lost';
interface Server {
  runs?: object[];
  /** The list once a write has been sent: one entry per read after it, the last kept; 'fails' for a read that fails. */
  after?: Array<object[] | 'fails'>;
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
  templates?: object[];
  /** The drill list every read after the first gives, and whether the second is held until `release()`. */
  drillsLater?: object[];
  holdSecondList?: boolean;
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
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (init?.method === 'PATCH') {
      patches.push(JSON.parse(String(init.body)));
      const next = writes.length > 1 ? writes.shift()! : writes[0];
      return next === 'lost' ? Promise.reject(new TypeError('Failed to fetch')) : answer(next.body ?? {}, next.status);
    }
    if (url.includes('/intervention-executions')) {
      const rows = patches.length > 0 && after.length > 0 ? (after.length > 1 ? after.shift()! : after[0]) : server.runs ?? RUNS;
      return rows === 'fails' ? answer({}, 500) : answer({ items: rows });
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
      if (listReads === 2 && server.holdSecondList) return new Promise((resolve) => { held.push(() => resolve(answer({ drills: server.drillsLater ?? DRILLS }))); });
      if (listReads > 1 && server.drillsLater) return answer({ drills: server.drillsLater });
      return server.drills === 'fails' ? answer({}, 500) : server.drills === 'answered without its list' ? answer({ items: [] }) : answer({ drills: server.drills ?? DRILLS });
    }
    if (url.endsWith('/workout-templates')) return answer({ templates: server.templates ?? TEMPLATES });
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
async function bothWays(server: Server, then: () => Promise<void>, aboutInNew: boolean | string = false) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    seen.push(told(box));
  }
  if (aboutInNew) {
    const about = aboutInNew === true ? ABOUT : aboutInNew;
    expect(seen[1].lines.filter((line) => line === about)).toHaveLength(1);
    seen[1] = { ...seen[1], words: seen[1].words.filter((word) => word !== `P ${about}`), lines: seen[1].lines.filter((line) => line !== about) };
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
      expect(seen.words).toContain('P Finish the pick first: tap the level the drill was done at.');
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
  it('refused as changed: read again, the picks kept, and Record sends on the record as read now', async () => {
    const moved = run(1, { row_version: 'v-1b', delivered_session_days: ['2026-12-30'] });
    const seen = await bothWays({ writes: [{ status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }, { status: 200, body: { item: moved } }], after: [[moved]] }, async () => {
      await jabB();
      await record();
    });
    expect(seen.words).toContain('P Not saved: this record changed after you opened it. It is read again above: check it, then press Record again.');
    expect(seen.lines).toContain('No drill or workout recorded · Sessions: Dec 30, 2026 (1)');
    await record();
    expect(patches[1]).toEqual({ action: 'record_delivery', execution_id: 'e-1', athlete_id: 'ath-1', expected_row_version: 'v-1b', option: JAB_4_B });
  });

  it("another coach's option recorded in between is named, and changed only through Correct record", async () => {
    const theirs = run(1, { row_version: 'v-1b', option: { kind: 'workout', lineage_id: 'lin-pads', version: 2, demand_level: null }, option_recorded_on: '2026-12-31' });
    const words = 'This work is recorded as workout lin-pads version 2. Change it with a correction.';
    const seen = await bothWays({ writes: [{ status: 409, body: { code: 'INTERVENTION_EXECUTION_OPTION_RECORDED', error: words } }], after: [[theirs]] }, async () => { await jabB(); await record(); });
    expect(seen.words).toContain(`P ${words}`);
    expect(seen.lines).toContain('Workout: Pads finisher, version 2. Recorded Dec 31, 2026 · No sessions recorded');
  });

  it.each([
    ['no answer', 'lost'],
    ['a 500', { status: 500, body: { error: 'Not saved.' } }],
    ['a 503', { status: 503 }],
  ] as const)('%s is "not known": read again, and the record is called theirs only when it holds what was sent', async (_what, lost) => {
    const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });
    const landed = await bothWays({ writes: [lost as Answer], after: [[theirs]] }, async () => { await jabB(); await press('Today, Dec 31, 2026'); await record(); }, true);
    expect(landed.words).toContain('P The record now holds what you sent.');
    expect(landed.words).not.toContain('P Failed');

    const other = run(1, { row_version: 'v-1b', option: { ...JAB_4_B, demand_level: 'A' }, option_recorded_on: '2026-12-31' });
    const notTheirs = await bothWays({ writes: [lost as Answer], after: [[other]] }, async () => { await jabB(); await press('Today, Dec 31, 2026'); await record(); });
    expect(notTheirs.words).toContain('P Not known');
    expect(notTheirs.words).toContain('P Not known whether this was saved. The record is read again above: check its drill or workout and days before you press Record again.');
    // The coach's pick stays theirs, beside the record as read.
    expect(notTheirs.offers).toContain('BUTTON||Level B (its starting level)|button||true||false');
    expect(notTheirs.offers).toContain('BUTTON||Remove|button||||false');
    expect(notTheirs.lines).toContain('Drill: Jab ladder, version 4, level A. Recorded Dec 31, 2026 · No sessions recorded');
  });

  it('"not known" and no list either: says so, with Retry, never "not saved"', async () => {
    const seen = await bothWays({ writes: [{ status: 502 }], after: ['fails'] }, async () => { await jabB(); await record(); });
    expect(seen.words).toContain('P Not known whether this was saved, and the record could not be read again. Use Retry, then check its drill or workout and days.');
    expect(seen.offers.some((one) => one.startsWith('BUTTON||Retry'))).toBe(true);
  });

  it('a refusal in words is shown as it is, the form kept', async () => {
    const words = 'A session day cannot be after the gym\'s today.';
    const seen = await bothWays({ writes: [{ status: 400, body: { code: 'INTERVENTION_SESSION_DAY_IN_FUTURE', error: words } }] }, async () => { await jabB(); await record(); });
    expect(seen.words).toContain(`P ${words}`);
    expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(1);
  });

  it('work closed or corrected in between: the form closes and says where to go', async () => {
    const closed = await bothWays({ writes: [{ status: 409, body: { code: 'INTERVENTION_EXECUTION_CLOSED', error: 'closed' } }], after: [[run(1, { status: 'completed' })]] }, async () => { await jabB(); await record(); }, true);
    expect(closed.words).toContain('P This work is closed now: change its drill or workout and days with Correct record.');
    const corrected = await bothWays({ writes: [{ status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }], after: [[run(5)]] }, async () => { await jabB(); await record(); }, true);
    expect(corrected.words).toContain('P This record was corrected since you opened it: use its new version below.');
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

describe('after "not known", a later read never moves the form onto a save that may be its own', () => {
  const theirs = run(1, { row_version: 'v-1b', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31'] });

  it('Retry judges the record as the first read would: it holds what was sent, so the form closes and nothing is sent again', async () => {
    const seen = await bothWays({ writes: [{ status: 502 }], after: ['fails', [theirs]] }, async () => {
      await jabB(); await press('Today, Dec 31, 2026'); await record();
      expect(document.body.textContent).toContain('Not known whether this was saved, and the record could not be read again.');
      await press('Retry');
    }, true);
    expect(seen.words).toContain('P The record now holds what you sent.');
    expect(seen.patches).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Record$/ })).toBeNull();
  });

  it('a Retry whose read fails again stays "not known"', async () => {
    const seen = await bothWays({ writes: [{ status: 502 }], after: ['fails'] }, async () => { await jabB(); await record(); await press('Retry'); });
    expect(seen.words).toContain('P Not known');
    expect(seen.words).toContain('P Not known whether this was saved, and the record could not be read again. Use Retry, then check its drill or workout and days.');
    expect(seen.words).not.toContain('P Saved');
  });

  it('Record again goes on the version the form opened on, so a save that did land is refused, not doubled; after that refusal it moves on', async () => {
    const more = run(1, { row_version: 'v-1c', option: JAB_4_B, option_recorded_on: '2026-12-31', delivered_session_days: ['2026-12-31', '2026-12-31'] });
    const writes: Answer[] = ['lost', { status: 409, body: { code: 'INTERVENTION_RECORD_CHANGED', error: 'changed' } }, { status: 200, body: { item: more } }];
    const another = run(1, { ...theirs, row_version: 'v-1b', delivered_session_days: ['2026-12-30', '2026-12-31'] });
    await bothWays({ writes, after: [[another]] }, async () => {
      await jabB(); await press('Today, Dec 31, 2026'); await record();
      expect(document.body.textContent).toContain('Not known whether this was saved. The record is read again above');
      // The form still adds to what it opened on.
      expect(screen.queryByText('Dec 30, 2026')).toBeNull();
      await record();
    });
    expect(patches.map((one) => one.expected_row_version)).toEqual(['v-1', 'v-1']);
    expect(patches[1].delivered_session_days).toEqual(['2026-12-31']);
    expect(document.body.textContent).toContain('Not saved: this record changed after you opened it.');
    expect(screen.getByText('Dec 30, 2026')).toBeTruthy();
    await record();
    expect(patches[2]).toMatchObject({ expected_row_version: 'v-1b', delivered_session_days: ['2026-12-30', '2026-12-31', '2026-12-31'] });
  });

  it.each([
    ['closed', run(1, { status: 'completed' }), 'Not known whether this was saved: the work is closed now. Check it below, and change its drill or workout and days with Correct record.'],
    ['corrected', run(5), 'Not known whether this was saved: the record was corrected since you opened it. Check its new version below.'],
  ])('not known, and the work %s in between: says "not known", and what was sent', async (_what, now, words) => {
    const seen = await bothWays({ writes: ['lost'], after: [[now]] }, async () => { await jabB(); await press('Today, Dec 31, 2026'); await record(); }, true);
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
    ['a drill with no level tapped', async () => { await type('correct-e-2-find', 'slip'); await press('Slip line (drill)'); }, 'Finish the pick first: tap the level the drill was done at.'],
    ['nothing picked', async () => {}, 'Pick a drill or workout, or press Keep as recorded.'],
  ])('Pick another, then %s: nothing is sent, and the recorded one is not kept silently', async (_what, then, words) => {
    const seen = await bothWays({ runs: shut() }, async () => { await correcting(); await press('Pick another'); await then(); await press('Record correction'); });
    expect(seen.patches).toEqual([]);
    expect(seen.words).toContain(`P ${words}`);
    expect(screen.getByRole('group', { name: 'Drill or workout' })).toBeTruthy();
  });

  it.each([['no answer', 'lost'], ['a 500', { status: 500 }]] as const)('%s is "not known": read again, the form kept', async (_what, lost) => {
    const seen = await bothWays({ runs: shut(), writes: [lost as Answer], after: [shut()] }, async () => { await correcting(); await press(/^Remove /); await press('Record correction'); });
    expect(seen.words).toContain('P Not known whether this correction was saved. The record is read again above: check it before you press Record correction again.');
    expect(seen.words).not.toContain('P Failed');
    expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-executions'))).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Record correction' })).toBeTruthy();
  });

  it('"not known" and no read, then Retry finds it replaced: the form closes and says so', async () => {
    const seen = await bothWays({ runs: shut(), writes: [{ status: 503 }], after: ['fails', [run(7)]] }, async () => {
      await correcting(); await press('Record correction');
      expect(document.body.textContent).toContain('Not known whether this correction was saved, and the record could not be read again. Use Retry, then check the record.');
      await press('Retry');
    }, 'Hands home 2 (v2) · Jordan P.');
    expect(seen.words).toContain('P Not known whether this correction was saved: the record has a new version now, below. Check it, and correct it again if it is not right.');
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
