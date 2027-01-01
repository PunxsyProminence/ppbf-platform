/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { Activity, useState } from 'react';
import SessionScriptLiveDelivery, { RUN_NOT_LIVE } from './SessionScriptLiveDelivery';
import SaveQueueNotice, { FAILED_WORDS, UNKNOWN_WORDS } from './SaveQueueNotice';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { LOOK_KEY } from '@/components/look/looks';
import { formatCalendarDay } from '@/lib/calendarDay';
import { RESEND_MS, resetSaveQueueForTests } from '@/src/lib/saveQueue';
import type { LiveSessionScriptRun } from '@/src/server/pilot/sessionScriptRuns';

// THE LIVE CONSOLE'S "DRILL AND DAY" (slice 10, GO 8281109116, 8281217451; Overwatch 8283854445): the real console, in both
// looks, with every read and save answered here.

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

type Answer = Response | Promise<Response>;
const json = (body: unknown, status = 200) => {
  const response = { ok: status < 400, status, json: async () => body, clone: () => response };
  return response as unknown as Response;
};

const CLASS_DAY = '2026-08-14';
const THIS_CLASS = `This class, ${formatCalendarDay(CLASS_DAY)}`;
function liveRun(overrides: Partial<LiveSessionScriptRun> = {}): LiveSessionScriptRun {
  return {
    organization_id: 'org-1', run_id: 'ssrun_1', script_id: 'scr-friday', script_version: 3, activity_id: null,
    delivered_by_account_id: 'acct_coach_1', delivered_on: CLASS_DAY, athletes_present: null, blocks_completed: null,
    reset_protocol_used: false, deviation_note: '', what_worked: '', what_did_not: '', created_at: '2026-08-14T22:00:00.000Z',
    run_state: 'in_progress', started_at: '2026-08-14T22:00:00.000Z', ended_at: null, current_block_id: 'blk-2', paused_at: null,
    paused_seconds: 0, show_on_wall: false, class_id: null, elapsed_seconds: 125, is_paused: false, ...overrides,
  };
}
// Every line written, so the console reads no drill of its own for a block's empty lines.
const step = (id: string, order: number, label: string, drill: string | null, level: 'A' | 'B' | 'C' | null) => ({
  block_id: id, block_order: order, start_offset_min: (order - 1) * 10, end_offset_min: order * 10, block_label: label,
  what_to_say: 'Say it.', what_to_explain: 'Explain it.', what_to_watch: 'Watch it.', what_to_fix: 'Fix it.', block_kind: 'drill_round',
  drill_id: drill, scale_level: level, contact_level: 'none', minutes_set: true,
});
// blk-2 is the current step. A hidden drill (#3144's "Roll Under" lineage) is on the plan at blk-4.
const PLAN = [
  step('blk-1', 1, 'Jab work', 'drl-jab-3', 'B'),
  step('blk-2', 2, 'Slips', 'drl-slip-2', null),
  step('blk-3', 3, 'Jab again', 'drl-jab-3', 'B'),
  step('blk-4', 4, 'Under the line', 'drl-roll-1', 'A'),
  step('blk-5', 5, 'Cool down', null, null),
  step('blk-6', 6, 'Jab at C', 'drl-jab-3', 'C'),
];
const plan = (blocks: unknown[] = PLAN) => json({ script: {
  script_id: 'scr-friday', name: 'Friday sparring', version: 3, discipline: 'boxing', theme: '', reset_protocol: '', coach_priorities: '', blocks, renderings: [],
} });
const drillRow = (id: string, lineage: string, version: number, name: string, levels: string[]) => ({
  drill: { drill_id: id, lineage_id: lineage, version, name, scale_levels: levels.map((scale_level) => ({ scale_level, is_starting_point: scale_level === 'A' })) },
});
const DRILLS: Record<string, unknown> = {
  'drl-jab-3': drillRow('drl-jab-3', 'lin-jab', 3, 'Jab ladder', ['A', 'B']),
  'drl-slip-2': drillRow('drl-slip-2', 'lin-slip', 2, 'Slip line', ['A', 'C']),
  'drl-roll-1': drillRow('drl-roll-1', 'drl_2268ec918e08c5', 1, 'Roll Under', ['A']),
};
const RECORD = {
  execution_id: 'exec-1', lineage_id: 'exec-1', session_run_id: 'ssrun_1', protocol_id: 'proto-1', athlete_id: 'ath-1', athlete_name: 'Jordan P.',
  protocol_title: 'Round-3 endurance block', created_at: '2026-08-14T22:10:00.000Z', version: 1, status: 'in_progress', adherence: null,
  row_version: '77', option: null, delivered_session_days: null,
};
const CLOSED = { ...RECORD, execution_id: 'exec-2', lineage_id: 'exec-2', athlete_id: 'ath-2', athlete_name: 'Sam Q.', protocol_title: 'Hands home', status: 'completed', row_version: '78' };
const JAB_B = { kind: 'drill', lineage_id: 'lin-jab', version: 3, demand_level: 'B' };
const SENT_JAB_B = `Drill: Jab ladder, version 3, level B; Sessions: ${formatCalendarDay(CLASS_DAY)} (1)`;

interface Handlers {
  plan?: () => Answer;
  drill?: (id: string) => Answer;
  runLogs?: () => Answer;
  patch?: (body: Record<string, unknown>) => Answer;
  library?: (url: string) => Answer;
  session?: () => Answer;
  logPost?: () => Answer;
  /** The live run's read, as a return to the page asks it. */
  runs?: () => Answer;
  /** A run action this console sends (pause, a move). */
  runPatch?: () => Answer;
}
function mockFetch(handlers: Handlers) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) return handlers.session ? handlers.session() : json({ authenticated: true, account_id: 'acct-a' });
    if (url.includes('/api/pilot/coach/intervention-executions?session_run_id=')) return handlers.runLogs ? handlers.runLogs() : json({ items: [RECORD, CLOSED] });
    if (url.includes('/api/pilot/coach/intervention-executions')) {
      if (init?.method === 'PATCH') return handlers.patch ? handlers.patch(JSON.parse(String(init.body))) : json({ item: RECORD, unchanged: false });
      if (init?.method === 'POST') return handlers.logPost ? handlers.logPost() : json({ item: { execution_id: 'exec-9', created_at: '2026-08-14T22:20:00.000Z' } });
      return json({ items: [] });
    }
    if (url.includes('/api/pilot/drill-library?drill_id=')) {
      const id = decodeURIComponent(url.split('drill_id=')[1]);
      if (handlers.drill) return handlers.drill(id);
      return DRILLS[id] ? json(DRILLS[id]) : json({ error: 'DRILL_NOT_FOUND' }, 404);
    }
    if (url.includes('/api/pilot/drill-library') || url.includes('/api/pilot/workout-templates')) {
      return handlers.library ? handlers.library(url) : json({ drills: [], templates: [] });
    }
    if (url.includes('/api/pilot/athletes/list')) return json({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] });
    if (url.includes('/api/pilot/coach/intervention-protocols')) {
      return json({ items: [{ protocol_id: 'proto-1', title: 'Round-3 endurance block', version: 1, athlete_id: null, status: 'active' }] });
    }
    if (url.includes('/api/pilot/shadow/decisions')) return json({ ok: true, decisions: [] });
    if (url.includes('/api/pilot/profile/roster') || url.includes('/api/pilot/coach/readiness-board')) return json({ items: [] });
    if (url.endsWith('/timer')) return json({ timer: null });
    if (url.endsWith('/athletes')) return json({ present: [], gym: [] });
    if (url.includes('/api/pilot/gym-tvs')) return json({ tvs: [] });
    if (url.includes('/api/pilot/session-scripts/runs/')) return handlers.runPatch ? handlers.runPatch() : json({ run: liveRun() });
    if (url.endsWith('/api/pilot/session-scripts/runs') && (init?.method ?? 'GET') === 'GET') return handlers.runs ? handlers.runs() : json({ run: liveRun() });
    if (url.includes('script_id=')) return handlers.plan ? handlers.plan() : plan();
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}
const flush = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
async function tap(name: string | RegExp, inside?: HTMLElement) {
  await act(async () => {
    fireEvent.click((inside ? within(inside) : screen).getByRole('button', { name }));
    await jest.advanceTimersByTimeAsync(0);
  });
}
const itemOf = (athlete: string) => screen.getByText(athlete, { selector: 'span.t-data' }).closest('li') as HTMLElement;
const patches = (fetchMock: jest.Mock) => fetchMock.mock.calls
  .filter((call) => String(call[0]).endsWith('/api/pilot/coach/intervention-executions') && (call[1] as RequestInit | undefined)?.method === 'PATCH')
  .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
const runLogReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter((call) => String(call[0]).includes('?session_run_id=')).length;
const drillReads = (fetchMock: jest.Mock) => fetchMock.mock.calls
  .map((call) => String(call[0])).filter((url) => url.includes('drill_id=')).map((url) => decodeURIComponent(url.split('drill_id=')[1]));

async function openForm(handlers: Handlers = {}, run = liveRun(), onRunGone = jest.fn()) {
  const fetchMock = mockFetch(handlers);
  await act(async () => {
    render(<SessionScriptLiveDelivery initialRun={run} onSettled={jest.fn()} onRunGone={onRunGone} />);
    await jest.advanceTimersByTimeAsync(0);
  });
  await tap('Log an intervention...');
  await tap('Drill and day', itemOf('Jordan P.'));
  return fetchMock;
}

// The class page as it treats the console (app/coach/class/page.tsx): a settle or a run gone takes it away; the list stays.
function Page() {
  const [on, setOn] = useState(true);
  return (
    <>
      {on && <SessionScriptLiveDelivery initialRun={liveRun()} onSettled={() => setOn(false)} onRunGone={() => setOn(false)} />}
      <SaveQueueNotice />
    </>
  );
}
// The page as RoleSessionGate draws it: hidden by an Activity, which keeps state, at a session-change notice (8288889977).
function GatedPage() {
  const [hidden, setHidden] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setHidden((now) => !now)}>Hide or show the page</button>
      <Activity mode={hidden ? 'hidden' : 'visible'}><Page /></Activity>
    </>
  );
}
const hideOrShow = () => tap('Hide or show the page');
async function openOnPage(handlers: Handlers) {
  mockFetch(handlers);
  await act(async () => {
    render(<Page />);
    await jest.advanceTimersByTimeAsync(0);
  });
  await tap('Log an intervention...');
  await tap('Drill and day', itemOf('Jordan P.'));
}
const NOTE = /Not known whether this was saved/;
const JAB_ONLY = 'Drill: Jab ladder, version 3, level B';
const console_ = () => screen.queryByRole('region', { name: 'Live session delivery' }) ?? screen.queryByText('Log an intervention...');
async function endHere() {
  fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
  expect(screen.getByRole('button', { name: 'Record as completed' })).toBeEnabled();
  await tap('Record as completed');
  await flush();
}
// A second piece of work in progress, for another athlete.
const RIA = { ...RECORD, execution_id: 'exec-3', lineage_id: 'exec-3', athlete_id: 'ath-3', athlete_name: 'Ria T.', row_version: '79' };
const ENDED = () => json({ run: { ...liveRun(), run_state: 'completed', ended_at: '2026-08-14T23:00:00.000Z' } });

describe.each(['new', 'old'] as const)('the live console in the %s look: Drill and day', (look) => {
  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem(LOOK_KEY, look);
    createPersistentRoleSession('coach');
    resetSaveQueueForTests();
  });
  afterEach(() => {
    cleanup();
    act(() => { resetSaveQueueForTests(); });
    jest.useRealTimers();
  });

  it('is under work in progress only: not closed work, and not a log this tablet made that the list has not returned', async () => {
    mockFetch({});
    await act(async () => {
      render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />);
      await jest.advanceTimersByTimeAsync(0);
    });
    await tap('Log an intervention...');
    // The two looks are two screens: the new one lays the log panel on the floor's sheet.
    expect(itemOf('Jordan P.').closest('.mat-paper') !== null).toBe(look === 'new');
    expect(within(itemOf('Jordan P.')).getByRole('button', { name: 'Drill and day' })).toBeInTheDocument();
    expect(within(itemOf('Sam Q.')).queryByRole('button', { name: 'Drill and day' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
    await flush();
    const items = screen.getAllByText('Round-3 endurance block', { selector: 'span' }).map((span) => span.closest('li') as HTMLElement);
    expect(items).toHaveLength(2);
    expect(items.filter((item) => within(item).queryByRole('button', { name: 'Drill and day' }))).toHaveLength(1);
  });

  it("the closed line of finished work shows only what it shows today; the record's facts only inside an opened form (8284766810)", async () => {
    const line = (title: string, athlete: string) => '<span class="badge badge--cleared"><i aria-hidden="true">✓</i>logged</span>'
      + `<span class="t-body text-[color:var(--bone-200)]">${title}</span><span class="t-data">${athlete}</span>`;
    const other = (n: number, athlete: string) => ({ execution_id: `exec-${n}`, lineage_id: `exec-${n}`, athlete_id: `ath-${n}`, athlete_name: athlete });
    mockFetch({ runLogs: () => json({ items: [
      // Work in progress with its drill recorded, and with this class recorded.
      { ...RECORD, option: JAB_B },
      { ...RECORD, ...other(3, 'Ria T.'), delivered_session_days: [CLASS_DAY] },
      // Finished work with nothing recorded (only its status keeps the button off), and with both recorded.
      CLOSED,
      { ...CLOSED, ...other(4, 'Lee M.'), option: JAB_B, delivered_session_days: [CLASS_DAY] },
    ] }) });
    await act(async () => {
      render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />);
      await jest.advanceTimersByTimeAsync(0);
    });
    await tap('Log an intervention...');
    await flush();
    // Each line of finished work exactly as the log panel draws it without this console part.
    expect(itemOf('Sam Q.').innerHTML).toBe(line('Hands home', 'Sam Q.'));
    expect(itemOf('Lee M.').innerHTML).toBe(line('Hands home', 'Lee M.'));
    // Work in progress adds one button to its line, and nothing said until it is tapped.
    for (const athlete of ['Jordan P.', 'Ria T.']) {
      expect(Array.from(itemOf(athlete).children).map((child) => child.textContent)).toEqual(['✓logged', 'Round-3 endurance block', athlete, 'Drill and day']);
    }
    expect(screen.queryByText(/is recorded\./)).toBeNull();
    await tap('Drill and day', itemOf('Jordan P.'));
    await flush();
    expect(within(itemOf('Jordan P.')).getByText('A drill or workout is recorded. Change it with Correct record on The Work.')).toBeInTheDocument();
    await tap('Cancel');
    await tap('Drill and day', itemOf('Ria T.'));
    await flush();
    expect(within(itemOf('Ria T.')).getByText('This class is recorded.')).toBeInTheDocument();
    await tap('Cancel');
    expect(screen.queryByText(/is recorded\./)).toBeNull();
  });

  it('a log made on this tablet gets "Drill and day" as soon as the list has it, with no return to the page (8285764570, 1)', async () => {
    let logged = false;
    mockFetch({
      logPost: () => { logged = true; return json({ item: { execution_id: 'exec-9', created_at: '2026-08-14T22:20:00.000Z' } }); },
      runLogs: () => json({ items: logged ? [{ ...RECORD, execution_id: 'exec-9', lineage_id: 'exec-9', row_version: '12' }, RECORD, CLOSED] : [RECORD, CLOSED] }),
    });
    await act(async () => {
      render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />);
      await jest.advanceTimersByTimeAsync(0);
    });
    await tap('Log an intervention...');
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText('Protocol'), { target: { value: 'proto-1' } });
    await tap('Log intervention');
    await flush();
    const items = screen.getAllByText('Round-3 endurance block', { selector: 'span' }).map((span) => span.closest('li') as HTMLElement);
    expect(items).toHaveLength(2);
    expect(items.filter((item) => within(item).queryByRole('button', { name: 'Drill and day' }))).toHaveLength(2);
  });

  it('a session with no script says nothing about a plan: only another drill or workout, and this class (8285764570, 2)', async () => {
    const fetchMock = await openForm({}, liveRun({ script_id: null, current_block_id: null }));
    expect(screen.queryByText(/tonight's plan/i)).toBeNull();
    expect(screen.getByRole('button', { name: THIS_CLASS })).toBeInTheDocument();
    await tap('Another drill or workout');
    await flush();
    expect(screen.queryByRole('button', { name: "Back to tonight's plan" })).toBeNull();
    expect(drillReads(fetchMock)).toEqual([]);
  });

  it.each([
    ['a note not yet checked, and no session live now', 'note', null],
    ['a note not yet checked, and another session live now', 'note', 'ssrun_2'],
    ['a save on its way, and no session live now', 'pending', null],
  ] as const)('%s: the session ended on another device, and a return keeps the console, as typed words do (8285764570, 3)', async (_label, held, otherRun) => {
    let ended = false;
    let release: (answer: Response) => void = () => {};
    const onRunGone = jest.fn();
    await openForm({
      patch: () => (held === 'note' ? Promise.reject(new TypeError('Failed to fetch')) : new Promise<Response>((resolve) => { release = resolve; })),
      runs: () => json({ run: !ended ? liveRun() : otherRun ? liveRun({ run_id: otherRun }) : null }),
    }, liveRun(), onRunGone);
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    if (held === 'note') expect(screen.getByText(/Not known whether this was saved/)).toBeInTheDocument();
    ended = true;
    await act(async () => {
      jest.setSystemTime(Date.now() + 5_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(onRunGone).not.toHaveBeenCalled();
    expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE);
    if (held === 'pending') {
      await act(async () => {
        release(json({ item: { ...RECORD, row_version: '80', option: JAB_B }, unchanged: false }) as Response);
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(within(itemOf('Jordan P.')).getByRole('status')).toHaveTextContent('Recorded.');
    } else {
      expect(screen.getByText(/Not known whether this was saved/)).toBeInTheDocument();
    }
  });

  it('a note not yet checked keeps the console when a tap here finds the session ended elsewhere (8285764570, 3)', async () => {
    let ended = false;
    const onRunGone = jest.fn();
    await openForm({
      patch: () => Promise.reject(new TypeError('Failed to fetch')),
      runs: () => json({ run: ended ? null : liveRun() }),
      runPatch: () => json({ error: 'SESSION_RUN_NOT_LIVE' }, 409),
    }, liveRun(), onRunGone);
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    ended = true;
    await tap('Pause session');
    await flush();
    expect(onRunGone).not.toHaveBeenCalled();
    // Only typed words open the End session form to be copied.
    expect(screen.queryByLabelText('What worked')).toBeNull();
    expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE);
    expect(screen.getByText(/Not known whether this was saved/)).toBeInTheDocument();
  });

  it('ending the class here with a note up: the note moves to the page\'s list with its own "I\'ve checked it", no athlete named (8287661779, 1)', async () => {
    await openOnPage({ patch: () => Promise.reject(new TypeError('Failed to fetch')), runPatch: ENDED });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    await endHere();
    expect(console_()).toBeNull();
    const list = screen.getByRole('alert');
    expect(list).toHaveTextContent(UNKNOWN_WORDS);
    expect(list).toHaveTextContent(`Drill and day: Round-3 endurance block: Not known whether this was saved. You sent: ${JAB_ONLY}. Check what the record holds before you add anything.`);
    expect(screen.queryByText(/Jordan P\./)).toBeNull();
    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull();
    fireEvent.click(within(list).getByRole('button', { name: "I've checked it" }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch')), UNKNOWN_WORDS, `Drill and day: Round-3 endurance block: Not known whether this was saved. You sent: ${JAB_ONLY}. Check what the record holds before you add anything.`],
    ['a refusal that closes the form', () => json({ error: 'This record changed.', code: 'INTERVENTION_RECORD_CHANGED' }, 409), FAILED_WORDS, `Drill and day: Round-3 endurance block: Not saved: this record changed after you opened it. You sent: ${JAB_ONLY}. Check what it holds now before you add anything.`],
    ['a clean save', () => json({ item: { ...RECORD, row_version: '80', option: JAB_B }, unchanged: false }), null, null],
  ] as const)('ending the class here with a save on its way: %s that lands after the console has gone is listed, or says nothing (8287661779, 1)', async (_label, answer, heading, line) => {
    let release: () => void = () => {};
    await openOnPage({ patch: () => new Promise<Response>((resolve, reject) => { release = () => { void Promise.resolve(answer()).then(resolve, reject); }; }), runPatch: ENDED });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await endHere();
    expect(console_()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { release(); await jest.advanceTimersByTimeAsync(0); });
    if (heading === null) {
      expect(screen.queryByRole('alert')).toBeNull();
    } else {
      expect(screen.getByRole('alert')).toHaveTextContent(heading);
      expect(screen.getByRole('alert')).toHaveTextContent(line);
      expect(screen.queryByText(/Jordan P\./)).toBeNull();
    }
  });

  it('ended elsewhere, the note sits outside the guard and "I\'ve checked it" works; closed, the screen moves it to the list once (8287661779, 2; 8287751562, 3)', async () => {
    let ended = false;
    await openOnPage({
      patch: () => Promise.reject(new TypeError('Failed to fetch')), runs: () => json({ run: ended ? null : liveRun() }), runLogs: () => json({ items: [RECORD, RIA, CLOSED] }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await tap('Drill and day', itemOf('Ria T.'));
    await tap('This class, ' + formatCalendarDay(CLASS_DAY));
    await tap('Record');
    expect(screen.getAllByText(NOTE)).toHaveLength(2);
    ended = true;
    await act(async () => {
      jest.setSystemTime(Date.now() + 5_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
    });
    const away = screen.getByTestId('run-not-live-here');
    expect(away).toHaveTextContent(RUN_NOT_LIVE);
    // Each note once, and only there: not under its work, nor on the list.
    expect(screen.getAllByText(NOTE)).toHaveLength(2);
    expect(within(away).getAllByText(NOTE)).toHaveLength(2);
    fireEvent.click(within(away).getAllByRole('button', { name: "I've checked it" })[0]);
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    await tap('Close this screen');
    await flush();
    expect(console_()).toBeNull();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(within(screen.getByRole('alert')).getAllByRole('button', { name: "I've checked it" })).toHaveLength(1);
  });

  it.each(['here', 'elsewhere'] as const)('the log panel closed with "Done logging" first, the class ends %s: the note is still said, and can be checked (8287889757)', async (where) => {
    let ended = false;
    await openOnPage({ patch: () => Promise.reject(new TypeError('Failed to fetch')), runPatch: ENDED, runs: () => json({ run: ended ? null : liveRun() }) });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await tap('Done logging');
    expect(screen.queryByText(NOTE)).toBeNull();
    if (where === 'here') {
      await endHere();
      expect(console_()).toBeNull();
    } else {
      ended = true;
      await act(async () => {
        jest.setSystemTime(Date.now() + 5_000);
        document.dispatchEvent(new Event('visibilitychange'));
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE);
    }
    const shown = where === 'here' ? screen.getByRole('alert') : screen.getByTestId('run-not-live-here');
    expect(within(shown).getByText(NOTE)).toBeInTheDocument();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    fireEvent.click(within(shown).getByRole('button', { name: "I've checked it" }));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('a note over the list (its work no longer listed) shows once, under "Close this screen", when the run ends elsewhere', async () => {
    let ended = false;
    let reads = 0;
    await openOnPage({
      patch: () => Promise.reject(new TypeError('Failed to fetch')), runs: () => json({ run: ended ? null : liveRun() }),
      runLogs: () => json({ items: ++reads > 1 ? [CLOSED] : [RECORD, CLOSED] }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await flush();
    expect(screen.queryByText('Jordan P.', { selector: 'span.t-data' })).toBeNull();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    ended = true;
    await act(async () => {
      jest.setSystemTime(Date.now() + 5_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(within(screen.getByTestId('run-not-live-here')).getByText(NOTE)).toBeInTheDocument();
  });

  it.each([
    ['a refusal', () => json({ error: 'This record changed.', code: 'INTERVENTION_RECORD_CHANGED' }, 409), FAILED_WORDS, /this record changed after you opened it/],
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch')), UNKNOWN_WORDS, NOTE],
    ['a refusal that keeps the form open', () => json({ error: 'That drill cannot be recorded here.', code: 'INTERVENTION_EXECUTION_OPTION_INVALID' }, 422), FAILED_WORDS, /That drill cannot be recorded here\./],
  ] as const)('%s that lands with the log panel closed, the class still running, is on the page\'s list once, and not again on opening the panel or ending the class (8288131910)', async (_label, answer, heading, words) => {
    let release: () => void = () => {};
    await openOnPage({ patch: () => new Promise<Response>((resolve, reject) => { release = () => { void Promise.resolve(answer()).then(resolve, reject); }; }), runPatch: ENDED });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await tap('Done logging');
    await act(async () => { release(); await jest.advanceTimersByTimeAsync(0); });
    expect(console_()).not.toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(heading);
    expect(within(screen.getByRole('alert')).getByText(words)).toBeInTheDocument();
    expect(screen.getAllByText(words)).toHaveLength(1);
    await tap('Log an intervention...');
    await flush();
    expect(screen.getAllByText(words)).toHaveLength(1);
    await endHere();
    expect(console_()).toBeNull();
    expect(screen.getAllByText(words)).toHaveLength(1);
  });

  it('a refusal that lands while the finish is being sent is on the list once, before and after the console goes (8288131910)', async () => {
    let release: () => void = () => {};
    let finish: () => void = () => {};
    await openOnPage({
      patch: () => new Promise<Response>((resolve) => { release = () => resolve(json({ error: 'This record changed.', code: 'INTERVENTION_RECORD_CHANGED' }, 409) as Response); }),
      runPatch: () => new Promise<Response>((resolve) => { finish = () => resolve(ENDED() as Response); }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await act(async () => { release(); await jest.advanceTimersByTimeAsync(0); });
    const refused = /this record changed after you opened it/;
    expect(console_()).not.toBeNull();
    expect(within(screen.getByRole('alert')).getByText(refused)).toBeInTheDocument();
    expect(screen.getAllByText(refused)).toHaveLength(1);
    await act(async () => { finish(); await jest.advanceTimersByTimeAsync(0); });
    await flush();
    expect(console_()).toBeNull();
    expect(screen.getAllByText(refused)).toHaveLength(1);
  });

  it('no answer that lands after the finish has, before the console is taken away, is on the list once (review of 147e22d8)', async () => {
    let release: () => void = () => {};
    let finish: () => void = () => {};
    await openOnPage({
      patch: () => new Promise<Response>((_resolve, reject) => { release = () => reject(new TypeError('Failed to fetch')); }),
      runPatch: () => new Promise<Response>((resolve) => { finish = () => resolve(ENDED() as Response); }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    fireEvent.click(screen.getByRole('button', { name: 'End session...' }));
    await tap('Record as completed');
    await act(async () => { finish(); await jest.advanceTimersByTimeAsync(0); release(); await jest.advanceTimersByTimeAsync(0); });
    await flush();
    expect(console_()).toBeNull();
    expect(within(screen.getByRole('alert')).getByText(NOTE)).toBeInTheDocument();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
  });

  it('no answer, then a read finding the class ended, before the note is drawn: the console stays, with the note once (review of 147e22d8)', async () => {
    let release: () => void = () => {};
    let gone: () => void = () => {};
    let ended = false;
    await openOnPage({
      patch: () => new Promise<Response>((_resolve, reject) => { release = () => reject(new TypeError('Failed to fetch')); }),
      runs: () => (ended ? new Promise<Response>((resolve) => { gone = () => resolve(json({ run: null }) as Response); }) : json({ run: liveRun() })),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    ended = true;
    await act(async () => {
      jest.setSystemTime(Date.now() + 5_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
    });
    await act(async () => { release(); await jest.advanceTimersByTimeAsync(0); gone(); await jest.advanceTimersByTimeAsync(0); });
    await flush();
    expect(console_()).not.toBeNull();
    expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE);
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
  });

  it('the page hidden by the gate and shown again, same account: the note is on the page once, and ending adds nothing (8288889977)', async () => {
    mockFetch({ patch: () => Promise.reject(new TypeError('Failed to fetch')) });
    await act(async () => {
      render(<GatedPage />);
      await jest.advanceTimersByTimeAsync(0);
    });
    await tap('Log an intervention...');
    await tap('Drill and day', itemOf('Jordan P.'));
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    await hideOrShow();
    await hideOrShow();
    await flush();
    expect(console_()).not.toBeNull();
    expect(within(screen.getByRole('alert')).getByText(NOTE)).toBeInTheDocument();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    await endHere();
    expect(console_()).toBeNull();
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
  });

  it('a refusal that lands after the class ended elsewhere, the panel closed, is on the list, and stays once when the screen is closed (Codex 5118272924)', async () => {
    let ended = false;
    let release: () => void = () => {};
    await openOnPage({
      patch: () => new Promise<Response>((resolve) => { release = () => resolve(json({ error: 'This record changed.', code: 'INTERVENTION_RECORD_CHANGED' }, 409) as Response); }),
      runs: () => json({ run: ended ? null : liveRun() }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await tap('Done logging');
    ended = true;
    await act(async () => {
      jest.setSystemTime(Date.now() + 5_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('run-not-live-here')).toHaveTextContent(RUN_NOT_LIVE);
    await act(async () => { release(); await jest.advanceTimersByTimeAsync(0); });
    const refused = /this record changed after you opened it/;
    expect(within(screen.getByRole('alert')).getByText(refused)).toBeInTheDocument();
    expect(screen.getAllByText(refused)).toHaveLength(1);
    await tap('Close this screen');
    await flush();
    expect(console_()).toBeNull();
    expect(screen.getAllByText(refused)).toHaveLength(1);
  });

  it('another person signs in: the list empties of these, and a save that lands after adds nothing (8287661779, 3)', async () => {
    let account = 'acct-a';
    let fail: () => void = () => {};
    let calls = 0;
    await openOnPage({
      patch: () => (++calls === 1 ? Promise.reject(new TypeError('Failed to fetch')) : new Promise<Response>((_, reject) => { fail = () => reject(new TypeError('Failed to fetch')); })),
      runPatch: ENDED, runLogs: () => json({ items: [RECORD, RIA, CLOSED] }),
      session: () => json({ authenticated: true, account_id: account }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await tap('Drill and day', itemOf('Ria T.'));
    await tap('This class, ' + formatCalendarDay(CLASS_DAY));
    await tap('Record');
    await endHere();
    expect(screen.getByRole('alert')).toHaveTextContent(NOTE);
    account = 'acct-b';
    await act(async () => {
      clearRoleSession();
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    await flush(RESEND_MS);
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { fail(); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('while a save is on its way the form is locked, and no other form can open; the day is the class\'s own, not the UTC start\'s', async () => {
    let release: (answer: Response) => void = () => {};
    const other = { ...RECORD, execution_id: 'exec-3', lineage_id: 'exec-3', athlete_id: 'ath-3', athlete_name: 'Ria T.' };
    // The class began on the evening of its day, after midnight in UTC.
    const fetchMock = await openForm({
      patch: () => new Promise<Response>((resolve) => { release = resolve; }),
      runLogs: () => json({ items: [RECORD, other, CLOSED] }),
    }, liveRun({ started_at: '2026-08-15T01:30:00.000Z' }));
    await tap('Jab ladder, version 3, level B');
    await tap(THIS_CLASS);
    await tap('Record');
    expect(patches(fetchMock)[0]).toEqual(expect.objectContaining({ delivered_session_days: [CLASS_DAY] }));
    const form = within(itemOf('Jordan P.'));
    for (const name of ['Recording…', 'Cancel', 'Jab ladder, version 3, level B', THIS_CLASS, 'Another drill or workout']) {
      expect(form.getByRole('button', { name })).toBeDisabled();
    }
    expect(within(itemOf('Ria T.')).getByRole('button', { name: 'Drill and day' })).toBeDisabled();
    await act(async () => {
      release(json({ item: { ...RECORD, row_version: '80', option: JAB_B, delivered_session_days: [CLASS_DAY] }, unchanged: false }) as Response);
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(within(itemOf('Ria T.')).getByRole('button', { name: 'Drill and day' })).toBeEnabled();
  });

  it("offers tonight's plan in its own order, the current step first, and sends only what is tapped: four taps", async () => {
    const fetchMock = await openForm();
    const offered = within(screen.getByRole('group', { name: "In tonight's plan" })).getAllByRole('button').map((button) => button.textContent);
    // Slips is the current step and names no level: each of its drill's levels. Jab again repeats Jab work. Jab at C names a
    // level the drill lacks: each of its levels, B already offered.
    expect(offered).toEqual([
      'Slip line, version 2, level A', 'Slip line, version 2, level C', 'Jab ladder, version 3, level B', 'Roll Under, version 1, level A', 'Jab ladder, version 3, level A',
    ]);
    expect(screen.getByRole('button', { name: THIS_CLASS })).toHaveAttribute('aria-pressed', 'false');
    await tap('Record');
    expect(screen.getByText('Pick a drill or workout, or add a day, first.')).toBeInTheDocument();
    expect(patches(fetchMock)).toEqual([]);
    await tap('Jab ladder, version 3, level B');
    await tap(THIS_CLASS);
    // The athlete is named where Record is tapped, as the log panel names them, and nothing more.
    expect(within(itemOf('Jordan P.')).getByRole('button', { name: 'Record' })).toBeInTheDocument();
    const reads = runLogReads(fetchMock);
    await tap('Record');
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    expect(runLogReads(fetchMock)).toBe(reads + 1);
    expect(patches(fetchMock)).toEqual([{
      action: 'record_delivery', execution_id: 'exec-1', athlete_id: 'ath-1', expected_row_version: '77', option: JAB_B, delivered_session_days: [CLASS_DAY],
    }]);
    expect(within(itemOf('Jordan P.')).getByRole('status')).toHaveTextContent('Recorded.');
  });

  it("offers a drill hidden since #3144 because tonight's plan names it, and reads by id no drill the plan does not name", async () => {
    const fetchMock = await openForm({
      library: (url) => json(url.includes('workout-templates') ? { templates: [] }
        : { drills: [{ drill_id: 'drl-jab-3', lineage_id: 'lin-jab', version: 3, name: 'Jab ladder' }] }),
    });
    // The library's list leaves it out, as the server's list does since #3144.
    await tap('Another drill or workout');
    await flush();
    fireEvent.change(screen.getByLabelText('Find a drill or workout (part of its name)'), { target: { value: 'Roll' } });
    expect(screen.getByText('No current drill or workout of this gym has that in its name.')).toBeInTheDocument();
    await tap("Back to tonight's plan");
    await tap('Roll Under, version 1, level A');
    await tap('Record');
    expect(patches(fetchMock)[0].option).toEqual({ kind: 'drill', lineage_id: 'drl_2268ec918e08c5', version: 1, demand_level: 'A' });
    expect(new Set(drillReads(fetchMock))).toEqual(new Set(['drl-jab-3', 'drl-slip-2', 'drl-roll-1']));
    expect(drillReads(fetchMock)).toHaveLength(3);
  });

  it('names a drill in what it says it sent as its button named it, discipline and all, when two on the plan share a name', async () => {
    await openForm({
      patch: () => { throw new TypeError('Failed to fetch'); },
      drill: (id) => json(id === 'drl-slip-2'
        ? { drill: { ...drillRow(id, 'lin-jab-mt', 2, 'Jab ladder', ['A']).drill, discipline: 'muay_thai' } }
        : id === 'drl-jab-3' ? { drill: { ...drillRow(id, 'lin-jab', 3, 'Jab ladder', ['A', 'B']).drill, discipline: 'boxing' } } : DRILLS[id]),
    });
    await tap('Jab ladder (boxing), version 3, level B');
    await tap('Record');
    expect(screen.getByText(/Not known whether this was saved/)).toHaveTextContent('You sent: Drill: Jab ladder (boxing), version 3, level B.');
  });

  it('after a save, offers from the record as saved until the list reads past it, even when that read fails', async () => {
    let failing = false;
    const fetchMock = await openForm({
      patch: () => { failing = true; return json({ item: { ...RECORD, row_version: '80', option: JAB_B, delivered_session_days: [CLASS_DAY] }, unchanged: false }); },
      runLogs: () => (failing ? json({ error: 'Server error.' }, 500) : json({ items: [RECORD] })),
    });
    await tap('Jab ladder, version 3, level B');
    await tap(THIS_CLASS);
    await tap('Record');
    expect(patches(fetchMock)).toHaveLength(1);
    // Both are recorded now: nothing is left to add here, whatever the list last read.
    expect(within(itemOf('Jordan P.')).queryByRole('button', { name: 'Drill and day' })).toBeNull();
    expect(within(itemOf('Jordan P.')).getByRole('status')).toHaveTextContent('Recorded.');
  });

  it('two saves in a row, the list unread since: offers from the last save, and the second is sent on the first one\'s version', async () => {
    let failing = false;
    let saves = 0;
    const fetchMock = await openForm({
      patch: () => {
        failing = true;
        saves += 1;
        return json({ item: saves === 1 ? { ...RECORD, row_version: '80', option: JAB_B } : { ...RECORD, row_version: '81', option: JAB_B, delivered_session_days: [CLASS_DAY] }, unchanged: false });
      },
      runLogs: () => (failing ? json({ error: 'Server error.' }, 500) : json({ items: [RECORD] })),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await tap('Drill and day', itemOf('Jordan P.'));
    await flush();
    expect(screen.getByText('A drill or workout is recorded. Change it with Correct record on The Work.')).toBeInTheDocument();
    await tap(THIS_CLASS);
    await tap('Record');
    expect(patches(fetchMock).map((body) => body.expected_row_version)).toEqual(['77', '80']);
    // Both are recorded: nothing is left to add, though the list last read the record before either save.
    expect(within(itemOf('Jordan P.')).queryByRole('button', { name: 'Drill and day' })).toBeNull();
  });

  it("names an older version of a drill by its own name when tonight's plan also names a newer one", async () => {
    await openForm({
      patch: () => { throw new TypeError('Failed to fetch'); },
      // Read after the newer version of its lineage.
      drill: (id) => json(id === 'drl-roll-1' ? drillRow(id, 'lin-jab', 2, 'Old jab ladder', ['A']) : DRILLS[id]),
    });
    await tap('Old jab ladder, version 2, level A');
    await tap('Record');
    expect(screen.getByText(/Not known whether this was saved/)).toHaveTextContent('You sent: Drill: Old jab ladder, version 2, level A.');
  });

  it("offers nothing the server's own check refuses: a blank lineage is not offered, and that is said", async () => {
    const fetchMock = await openForm({ drill: (id) => json(id === 'drl-slip-2' ? drillRow(id, '  ', 2, 'Slip line', ['A', 'C']) : DRILLS[id]) });
    expect(screen.queryByRole('button', { name: /Slip line/ })).toBeNull();
    expect(screen.getByText("A drill in tonight's plan cannot be recorded from here.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Jab ladder, version 3, level B' })).toBeInTheDocument();
    expect(patches(fetchMock)).toEqual([]);
  });

  it('once the list reads past the version the form opened on, the list is what it offers from again', async () => {
    let after = false;
    await openForm({
      patch: () => { after = true; return json({ item: { ...RECORD, row_version: '80', option: JAB_B }, unchanged: false }); },
      // Another tablet added this class just after: the list's read is newer than the save's answer.
      runLogs: () => json({ items: [after ? { ...RECORD, row_version: '81', option: JAB_B, delivered_session_days: [CLASS_DAY] } : RECORD] }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await flush();
    expect(within(itemOf('Jordan P.')).queryByRole('button', { name: 'Drill and day' })).toBeNull();
  });

  it("tonight's plan not read: it says so, offers nothing from it, and the library is still there", async () => {
    const fetchMock = await openForm({ plan: () => json({ error: 'Server error.' }, 500) });
    expect(screen.getByText("Tonight's plan is not read.")).toBeInTheDocument();
    expect(screen.queryByText("Tonight's plan names no drill.")).toBeNull();
    expect(screen.queryByRole('group', { name: "In tonight's plan" })).toBeNull();
    expect(screen.getByRole('button', { name: 'Another drill or workout' })).toBeInTheDocument();
    expect(drillReads(fetchMock)).toEqual([]);
  });

  it('says a drill it could not read, and reads it again when asked', async () => {
    let fail = true;
    await openForm({ drill: (id) => (id === 'drl-jab-3' && fail ? json({}, 500) : json(DRILLS[id])) });
    expect(screen.getByText("A drill in tonight's plan could not be read, or has no levels in the library.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Jab ladder/ })).toBeNull();
    fail = false;
    await tap('Read it again');
    await flush();
    expect(screen.getByRole('button', { name: 'Jab ladder, version 3, level B' })).toBeInTheDocument();
    expect(screen.queryByText("A drill in tonight's plan could not be read, or has no levels in the library.")).toBeNull();
  });

  it("picks from the gym's library with The Work's picker when the plan does not have it", async () => {
    const fetchMock = await openForm({
      library: (url) => json(url.includes('workout-templates')
        ? { templates: [{ template_id: 'tpl-9', lineage_id: 'lin-circuit', version: 5, name: 'Bag circuit' }] } : { drills: [] }),
    });
    await tap('Another drill or workout');
    await flush();
    fireEvent.change(screen.getByLabelText('Find a drill or workout (part of its name)'), { target: { value: 'circuit' } });
    await tap('Bag circuit (workout)');
    await tap('Record');
    expect(patches(fetchMock)).toEqual([expect.objectContaining({ option: { kind: 'workout', lineage_id: 'lin-circuit', version: 5 } })]);
    expect(patches(fetchMock)[0]).not.toHaveProperty('delivered_session_days');
  });

  it('with a drill or workout recorded, offers only this class, and says where the drill is changed', async () => {
    const fetchMock = await openForm({ runLogs: () => json({ items: [{ ...RECORD, option: JAB_B, delivered_session_days: ['2026-08-10'] }] }) });
    expect(screen.getByText('A drill or workout is recorded. Change it with Correct record on The Work.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: "In tonight's plan" })).toBeNull();
    await tap('Record');
    expect(screen.getByText('Add a day first.')).toBeInTheDocument();
    await tap(THIS_CLASS);
    await tap('Record');
    expect(patches(fetchMock)).toEqual([expect.objectContaining({ delivered_session_days: ['2026-08-10', CLASS_DAY] })]);
    expect(patches(fetchMock)[0]).not.toHaveProperty('option');
  });

  it('this class already recorded, or work not delivered: no day to add; both recorded: no button at all', async () => {
    await openForm({ runLogs: () => json({ items: [{ ...RECORD, delivered_session_days: [CLASS_DAY] }, { ...CLOSED, status: 'in_progress', adherence: 'not_delivered' }] }) });
    expect(screen.getByText('This class is recorded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: THIS_CLASS })).toBeNull();
    await tap('Drill and day', itemOf('Sam Q.'));
    expect(within(itemOf('Sam Q.')).queryByRole('button', { name: THIS_CLASS })).toBeNull();
    expect(within(itemOf('Sam Q.')).queryByText('This class is recorded.')).toBeNull();
    await tap('Record');
    expect(screen.getByText('Pick a drill or workout first.')).toBeInTheDocument();
    cleanup();
    mockFetch({ runLogs: () => json({ items: [{ ...RECORD, option: JAB_B, delivered_session_days: [CLASS_DAY] }] }) });
    await act(async () => {
      render(<SessionScriptLiveDelivery initialRun={liveRun()} onSettled={jest.fn()} onRunGone={jest.fn()} />);
      await jest.advanceTimersByTimeAsync(0);
    });
    await tap('Log an intervention...');
    expect(within(itemOf('Jordan P.')).queryByRole('button', { name: 'Drill and day' })).toBeNull();
  });

  it.each([
    ['no answer', () => { throw new TypeError('Failed to fetch'); }],
    ['a 5xx', () => json({ error: 'Server error.' }, 503)],
  ])('%s: the form closes, a fixed note stands with the work until it is checked, and the list is read once', async (_, answer) => {
    const fetchMock = await openForm({ patch: answer });
    await tap('Record');
    expect(screen.getByText('Pick a drill or workout, or add a day, first.')).toBeInTheDocument();
    await tap('Jab ladder, version 3, level B');
    await tap(THIS_CLASS);
    const reads = runLogReads(fetchMock);
    await tap('Record');
    // Only the note: what was said before this send is not about its answer.
    const note = within(itemOf('Jordan P.')).getByRole('alert');
    expect(note).toHaveTextContent('Round-3 endurance block · Jordan P.');
    expect(note).toHaveTextContent(`Not known whether this was saved. You sent: ${SENT_JAB_B}. Check what the record holds before you add anything.`);
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    expect(runLogReads(fetchMock)).toBe(reads + 1);
    await tap("I've checked it");
    expect(within(itemOf('Jordan P.')).queryByRole('alert')).toBeNull();
  });

  it.each([
    ['INTERVENTION_RECORD_CHANGED', 'This record changed.', 'this record changed after you opened it'],
    ['INTERVENTION_EXECUTION_CLOSED', 'This work is closed. Record its option or session days with a correction.', 'This work is closed. Record its option or session days with a correction'],
    ['INTERVENTION_EXECUTION_OPTION_RECORDED', 'This work is recorded as Slip line. Change it with a correction.', 'This work is recorded as Slip line. Change it with a correction'],
  ])('a 409 %s closes the form with its words, and the list is read once', async (code, error, refusal) => {
    const fetchMock = await openForm({ patch: () => json({ error, code }, 409) });
    await tap('Jab ladder, version 3, level B');
    await tap(THIS_CLASS);
    const reads = runLogReads(fetchMock);
    await tap('Record');
    expect(within(itemOf('Jordan P.')).getByRole('alert')).toHaveTextContent(`Not saved: ${refusal}. You sent: ${SENT_JAB_B}. Check what it holds now before you add anything.`);
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    expect(runLogReads(fetchMock)).toBe(reads + 1);
  });

  it("a closing refusal for work the list no longer holds (corrected on The Work since) is said over the list, with whose it was", async () => {
    let listed = true;
    await openForm({
      patch: () => { listed = false; return json({ error: 'This record changed.', code: 'INTERVENTION_RECORD_CHANGED' }, 409); },
      runLogs: () => json({ items: listed ? [RECORD, CLOSED] : [{ ...RECORD, execution_id: 'exec-1b' }, CLOSED] }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await flush();
    const words = screen.getByText(/^Round-3 endurance block · Jordan P\.: Not saved: this record changed after you opened it\./);
    expect(words).toHaveTextContent('You sent: Drill: Jab ladder, version 3, level B. Check what it holds now before you add anything.');
    expect(words.compareDocumentPosition(itemOf('Sam Q.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('any other refusal stays in the open form with its words; two quick taps send once', async () => {
    let answer: (response: Response) => void = () => {};
    const fetchMock = await openForm({ patch: () => new Promise<Response>((resolve) => { answer = resolve; }) });
    await tap('Jab ladder, version 3, level B');
    await act(async () => {
      const record = screen.getByRole('button', { name: 'Record' });
      fireEvent.click(record);
      fireEvent.click(record);
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(patches(fetchMock)).toHaveLength(1);
    await act(async () => {
      answer(json({ error: "That option is not in this gym's library.", code: 'INTERVENTION_OPTION_NOT_IN_LIBRARY' }, 400));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(within(itemOf('Jordan P.')).getByRole('alert')).toHaveTextContent("That option is not in this gym's library.");
    expect(screen.getByRole('button', { name: 'Record' })).toBeEnabled();
  });

  it('sends the record as the form opened on it, whatever a later read of the list says', async () => {
    let version = '77';
    const fetchMock = await openForm({ runLogs: () => json({ items: [{ ...RECORD, row_version: version }] }) });
    version = '91';
    const reads = runLogReads(fetchMock);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(RESEND_MS);
      window.dispatchEvent(new Event('focus'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(runLogReads(fetchMock)).toBeGreaterThan(reads);
    await tap(THIS_CLASS);
    await tap('Record');
    expect(patches(fetchMock)[0].expected_row_version).toBe('77');
  });

  it('a note whose work the list no longer holds stands over the list', async () => {
    let listed = true;
    await openForm({ patch: () => { listed = false; throw new TypeError('Failed to fetch'); }, runLogs: () => json({ items: listed ? [RECORD, CLOSED] : [CLOSED] }) });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    await flush();
    expect(screen.queryByText('Jordan P.', { selector: 'span.t-data' })).toBeNull();
    const note = screen.getByText(/Not known whether this was saved/).closest('[role="alert"]') as HTMLElement;
    expect(note).toHaveTextContent('Round-3 endurance block · Jordan P.');
    expect(note.compareDocumentPosition(itemOf('Sam Q.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('an answer that comes after another person signed in is not shown to them', async () => {
    let account = 'acct-a';
    let fail: () => void = () => {};
    await openForm({
      patch: () => new Promise<Response>((_, reject) => { fail = () => reject(new TypeError('Failed to fetch')); }),
      session: () => json({ authenticated: true, account_id: account }),
    });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    account = 'acct-b';
    await act(async () => {
      clearRoleSession();
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    await flush(RESEND_MS);
    await act(async () => { fail(); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.queryByText(/Not known whether this was saved/)).toBeNull();
  });

  it('a drill read answered after another person signed in is not kept: it is read again as them', async () => {
    let account = 'acct-a';
    const held: Array<() => void> = [];
    const fetchMock = await openForm({
      drill: (id) => new Promise<Response>((resolve) => { held.push(() => resolve(json(DRILLS[id]))); }),
      session: () => json({ authenticated: true, account_id: account }),
    });
    account = 'acct-b';
    await act(async () => {
      clearRoleSession();
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    await flush(RESEND_MS);
    await act(async () => { held.splice(0).forEach((answer) => answer()); await jest.advanceTimersByTimeAsync(0); });
    const before = drillReads(fetchMock).length;
    await tap('Drill and day', itemOf('Jordan P.'));
    expect(drillReads(fetchMock)).toHaveLength(before + 3);
  });

  it('another person signed in: no note, form or pick of the last one is left on the shared tablet', async () => {
    let account = 'acct-a';
    await openForm({ patch: () => { throw new TypeError('Failed to fetch'); }, session: () => json({ authenticated: true, account_id: account }) });
    await tap('Jab ladder, version 3, level B');
    await tap('Record');
    expect(screen.getByText(/Not known whether this was saved/)).toBeInTheDocument();
    account = 'acct-b';
    await act(async () => {
      clearRoleSession();
      createPersistentRoleSession('coach');
      await jest.advanceTimersByTimeAsync(0);
    });
    await flush(RESEND_MS);
    expect(screen.queryByText(/Not known whether this was saved/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    await tap('Drill and day', itemOf('Jordan P.'));
    await flush();
    expect(screen.getByRole('button', { name: 'Jab ladder, version 3, level B' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryAllByRole('button', { pressed: true })).toEqual([]);
  });
});
