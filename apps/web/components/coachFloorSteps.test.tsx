/**
 * @jest-environment jsdom
 */

/**
 * BOARDCLASS-1 PR b: the workout's steps on the coach board. The words and choices
 * (src/lib/coachBoardSteps.ts) on their own, then the board as the coach workspace draws it.
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { STEP_WORDS, buildStepsBoard, type BoardPlan, type BoardPlanBlock } from '@/src/lib/coachBoardSteps';
import { NO_SET_TIME, YOU_SET_THE_TIME } from '@/src/lib/sessionScriptWords';
import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn, wearTheOldLook } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

const block = (id: string, extra: Partial<BoardPlanBlock> = {}): BoardPlanBlock => ({
  block_id: id,
  block_label: `Step ${id}`,
  start_offset_min: 0,
  end_offset_min: 5,
  contact_level: 'none',
  minutes_set: true,
  ...extra,
});
const plan = (blocks: BoardPlanBlock[], extra: Partial<BoardPlan> = {}): BoardPlan => ({
  script_id: 'S1',
  name: 'Friday sparring',
  authoring_state: 'in_use',
  blocks,
  ...extra,
});
const loaded = (p: BoardPlan, mayBeOld = false) => ({ state: 'loaded' as const, plan: p, mayBeOld });
const classTarget = { kind: 'class' as const, scriptId: 'S1', classTitle: 'Evening class' };

describe('what the board says about the steps', () => {
  it('lists the steps in the order given, with minutes and contact', () => {
    const view = buildStepsBoard(classTarget, loaded(plan([
      block('a', { start_offset_min: 0, end_offset_min: 10 }),
      block('b', { start_offset_min: 10, end_offset_min: 22, contact_level: 'light_technical' }),
    ])));
    expect(view?.heading).toBe('Workout: Friday sparring for Evening class');
    expect(view?.steps.map((step) => [step.name, step.minutes, step.contact])).toEqual([
      ['Step a', '0-10 min', 'No contact'],
      ['Step b', '10-22 min', 'Light technical contact'],
    ]);
  });

  it('says a step with no set time in LIVEMIN-1\'s words, never as 5 minutes, and gives own lengths', () => {
    const view = buildStepsBoard(classTarget, loaded(plan([
      block('a', { start_offset_min: 0, end_offset_min: 10 }),
      block('spar', { start_offset_min: 10, end_offset_min: 15, minutes_set: false, contact_level: 'controlled_sparring' }),
      block('cool', { start_offset_min: 15, end_offset_min: 27, minutes_set: false, contact_level: 'none' }),
      block('d', { start_offset_min: 27, end_offset_min: 39 }),
    ])));
    expect(view?.steps.map((step) => step.minutes)).toEqual(['10 min', YOU_SET_THE_TIME, NO_SET_TIME, '12 min']);
    expect(JSON.stringify(view)).not.toContain('5 min');
  });

  it('gives only the note the plan wrote, and says so when there is none', () => {
    const view = buildStepsBoard(classTarget, loaded(plan([
      block('a', { what_to_say: 'Eyes up.', what_to_fix: '  ' }),
      block('b', { drill_id: 'drl-1' }),
    ])));
    expect(view?.steps[0].note).toEqual([{ label: 'Say', value: 'Eyes up.' }]);
    expect(view?.steps[1].note).toEqual([]);
    expect(view?.steps[1].noNote).toBe(STEP_WORDS.noNoteDrill);
  });

  it('says each state plainly', () => {
    expect(buildStepsBoard({ kind: 'none' }, null)).toBeNull();
    expect(buildStepsBoard({ kind: 'class', scriptId: null, classTitle: 'X' }, null)).toMatchObject({
      message: STEP_WORDS.noWorkoutClass,
      link: { href: '/coach/session-scripts', label: 'Start it with one on Session Plans' },
    });
    expect(buildStepsBoard({ kind: 'live', scriptId: null, classTitle: null }, null)).toMatchObject({
      message: STEP_WORDS.noWorkoutSession,
      link: null,
    });
    expect(buildStepsBoard(classTarget, loaded(plan([block('a')], { authoring_state: 'retired' })))).toMatchObject({
      message: STEP_WORDS.retiredClass,
      steps: [],
    });
    expect(buildStepsBoard(classTarget, loaded(plan([])))?.message).toBe(STEP_WORDS.noSteps);
    expect(buildStepsBoard(classTarget, { state: 'failed' })).toMatchObject({ message: STEP_WORDS.failed, canRetry: true });
    expect(buildStepsBoard(classTarget, { state: 'notfound' })?.message).toBe(STEP_WORDS.notFound);
    expect(buildStepsBoard(classTarget, null)?.message).toBe(STEP_WORDS.loading);
    expect(buildStepsBoard({ kind: 'unknown' }, null)).toMatchObject({ message: STEP_WORDS.sessionUnknown, canRetry: true, retrySession: true });
  });

  it('keeps a running session\'s steps when its workout was taken out of use, with one line above them', () => {
    const view = buildStepsBoard({ kind: 'live', scriptId: 'S1', classTitle: null }, loaded(plan([block('a')], { authoring_state: 'retired' })));
    expect(view?.steps).toHaveLength(1);
    expect(view?.notice).toBe(STEP_WORDS.retiredStillRuns);
    expect(view?.message).toBe('');
  });

  it('says the session read may be old, and that Try again reads the session', () => {
    const view = buildStepsBoard({ kind: 'live', scriptId: 'S1', classTitle: null }, loaded(plan([block('a')])), { sessionMayBeOld: true });
    expect(view).toMatchObject({ oldNote: STEP_WORDS.sessionMayBeOld, retrySession: true, retrySteps: false, canRetry: true });
  });

  it('keeps old steps with the may-be-old line and a way to try again', () => {
    const view = buildStepsBoard(classTarget, loaded(plan([block('a')]), true));
    expect(view?.steps).toHaveLength(1);
    expect(view).toMatchObject({ oldNote: STEP_WORDS.mayBeOld, canRetry: true });
  });
});

// 2026-12-14 10:00 at the gym (EST).
const NOW = Date.parse('2026-12-14T15:00:00Z');
const ME = 'acct_me';
const cls = (id: string, startUtc: string, endUtc: string, extra: Record<string, unknown> = {}) => ({
  class_id: id,
  title: `Class ${id}`,
  start_at: `2026-12-14T${startUtc}:00Z`,
  end_at: `2026-12-14T${endUtc}:00Z`,
  location: 'Main',
  status: 'open',
  plan_name: `Plan ${id}`,
  plan_script_id: `S-${id}`,
  coach_account_id: ME,
  ...extra,
});
function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 500): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

describe('the steps on the board in the coach workspace', () => {
  let classes: unknown[];
  let liveRun: unknown;
  let liveRunFails: boolean;
  let liveReads: Array<() => Promise<Response>>;
  let accountKnown: boolean;
  let scriptReads: Record<string, Array<() => Promise<Response>>>;
  let scriptCalls: string[];
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    classes = [];
    liveRun = null;
    liveRunFails = false;
    liveReads = [];
    accountKnown = true;
    scriptReads = {};
    scriptCalls = [];
    global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH' && url.includes('/api/pilot/session-scripts/runs/')) {
        return jsonResponse({ run: { show_on_wall: true } });
      }
      if (url.includes('/api/pilot/session-scripts?script_id=')) {
        const id = decodeURIComponent(url.split('script_id=')[1]);
        const list = scriptReads[id] ?? [async () => jsonResponse({}, false, 404)];
        const n = scriptCalls.filter((call) => call === id).length;
        scriptCalls.push(id);
        return list[Math.min(n, list.length - 1)]();
      }
      if (url.includes('/api/pilot/session-scripts/runs')) {
        const queued = liveReads.shift();
        if (queued) return queued();
        return liveRunFails ? jsonResponse({}, false) : jsonResponse({ run: liveRun });
      }
      if (url.includes('/api/pilot/scheduler')) return jsonResponse({ classes });
      if (url.includes('/api/pilot/auth/session')) return jsonResponse(accountKnown ? { authenticated: true, account_id: ME } : { authenticated: false });
      if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [] });
      if (url.includes('/coach/attendance-today')) return jsonResponse({ ok: true, day: '2026-12-14', covered: [], marks: [] });
      if (url.includes('/coach/pain-reports')) return jsonResponse({ ok: true, painReports: [], windowDays: 14, truncated: false });
      if (url.includes('/coach/shared-session-notes')) return jsonResponse({ ok: true, sharedNotes: [], truncated: false });
      if (url.includes('/coach/barrier-reports')) return jsonResponse({ ok: true, barrierReports: [], truncated: false });
      if (url.includes('/coach/cards')) return jsonResponse({ items: [], workouts: [] });
      if (url.includes('/api/pilot/escalations')) return jsonResponse({ ok: true, escalations: [] });
      if (url.includes('/coach/credentials')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/coach/development')) return jsonResponse({ ok: true, goals: [], activities: [] });
      if (url.includes('/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
      if (url.includes('/readiness-board')) return jsonResponse({ items: [] });
      // Who is on the floor (CHALKBOARD-1 PR b3): a healthy read with nobody counted.
      if (url.includes('/api/pilot/on-the-floor/classes')) return jsonResponse({ ok: true, read_at: '2026-12-14T15:00:00.000Z', classes: [], rounds: [] });
      if (url.endsWith('/api/pilot/on-the-floor')) return jsonResponse({ ok: true, day: '2026-12-14', athletes: [] });
      return jsonResponse({ items: [], queue: [] });
    }) as unknown as typeof fetch;
  });
  afterEach(() => jest.useRealTimers());

  const mount = async () => {
    await act(async () => { render(<CoachWorkspace />); });
    await act(async () => {});
  };
  const steps = () => screen.getByLabelText("The workout's steps");
  /* CHALKBOARD-1 PR b: whether a session runs is said once, by the board's strip, with its one Try
     again (Overwatch on #2765, point 4); the steps keep their own sentence and button for their read. */
  const strip = () => document.querySelector('.cb-strip') as HTMLElement;
  const planFor = (id: string, blocks: BoardPlanBlock[], extra: Partial<BoardPlan> = {}) => async () =>
    jsonResponse({ script: plan(blocks, { script_id: id, name: `Plan ${id}`, ...extra }) });

  it('reads the next class\'s plan only, draws its steps, and a press opens the coach\'s note', async () => {
    classes = [cls('a', '15:00', '16:00'), cls('b', '17:00', '18:00')];
    scriptReads['S-a'] = [planFor('S-a', [block('1', { what_to_say: 'Stay long.' }), block('2')])];
    await mount();
    expect(scriptCalls).toEqual(['S-a']);
    expect(steps()).toHaveTextContent('Workout: Plan S-a for Class a');
    // CHALKBOARD-1 PR b: the step's line on the slate, its minutes and its contact under its name.
    expect(steps()).toHaveTextContent('Step 1');
    expect(steps()).toHaveTextContent('0-5 min, No contact');
    expect(steps()).not.toHaveTextContent('Stay long.');
    fireEvent.click(screen.getByRole('button', { name: /Step 1/ }));
    expect(steps()).toHaveTextContent('Stay long.');
  });

  it('reads no plan for a class while whose it is cannot be told (account id unknown)', async () => {
    accountKnown = false;
    classes = [cls('x', '15:00', '16:00', { coach_account_id: 'acct_other', scheduled_by_account_id: 'acct_other' })];
    scriptReads['S-x'] = [planFor('S-x', [block('1')])];
    await mount();
    expect(scriptCalls).toEqual([]);
    expect(screen.queryByLabelText("The workout's steps")).toBeNull();
  });

  it('says no workout picked, with the link, and reads nothing', async () => {
    classes = [cls('a', '15:00', '16:00', { plan_name: null, plan_script_id: null })];
    await mount();
    expect(steps()).toHaveTextContent(STEP_WORDS.noWorkoutClass);
    expect(screen.getByRole('link', { name: STEP_WORDS.startOne })).toHaveAttribute('href', '/coach/session-scripts');
    expect(scriptCalls).toEqual([]);
  });

  it('shows no steps area when there is no class to show steps for', async () => {
    classes = [cls('x', '15:00', '16:00', { coach_account_id: 'acct_other', scheduled_by_account_id: 'acct_other' })];
    await mount();
    expect(screen.queryByLabelText("The workout's steps")).toBeNull();
    expect(scriptCalls).toEqual([]);
  });

  it('while a session runs the steps are that session\'s, never the next class\'s', async () => {
    classes = [cls('a', '15:00', '16:00'), cls('b', '17:00', '18:00')];
    liveRun = { run_id: 'r1', script_id: 'S-live', script_version: 1, started_at: '2026-12-14T14:50:00Z', elapsed_seconds: 600, is_paused: false, athletes_present: null, delivered_on: '2026-12-14', show_on_wall: false, class_id: 'b' };
    scriptReads['S-live'] = [planFor('S-live', [block('1')])];
    await mount();
    expect(scriptCalls).toEqual(['S-live']);
    expect(steps()).toHaveTextContent('Workout: Plan S-live for Class b');
  });

  it('a live session with no workout says so and reads no plan', async () => {
    classes = [cls('a', '15:00', '16:00')];
    liveRun = { run_id: 'r1', script_id: null, script_version: null, started_at: '2026-12-14T14:50:00Z', elapsed_seconds: 600, is_paused: false, athletes_present: null, delivered_on: '2026-12-14', show_on_wall: false, class_id: null };
    await mount();
    expect(steps()).toHaveTextContent(STEP_WORDS.noWorkoutSession);
    expect(scriptCalls).toEqual([]);
  });

  it('does not guess when the live-run read failed', async () => {
    wearTheOldLook();
    classes = [cls('a', '15:00', '16:00')];
    liveRunFails = true;
    await mount();
    expect(strip()).toHaveTextContent('Whether a session is running could not be read.');
    expect(steps()).not.toHaveTextContent(STEP_WORDS.sessionUnknown);
    expect(scriptCalls).toEqual([]);
  });

  it('a first failed read says so and offers Try again, never "no steps"; Try again reads again', async () => {
    classes = [cls('a', '15:00', '20:00')];
    scriptReads['S-a'] = [async () => jsonResponse({}, false, 500), planFor('S-a', [block('1')])];
    await mount();
    expect(steps()).toHaveTextContent(STEP_WORDS.failed);
    expect(steps()).not.toHaveTextContent(STEP_WORDS.noSteps);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again', hidden: false })); });
    await act(async () => {});
    expect(steps()).toHaveTextContent('Step 1');
    expect(scriptCalls).toEqual(['S-a', 'S-a']);
  });

  it('reads again every ten minutes; a failed re-read keeps the steps and says they may be old', async () => {
    classes = [cls('a', '15:00', '20:00')];
    scriptReads['S-a'] = [planFor('S-a', [block('1')]), async () => jsonResponse({}, false, 500)];
    await mount();
    await act(async () => { await jest.advanceTimersByTimeAsync(10 * 60_000 + 100); });
    expect(scriptCalls).toEqual(['S-a', 'S-a']);
    expect(steps()).toHaveTextContent('Step 1');
    expect(steps()).toHaveTextContent(STEP_WORDS.mayBeOld);
  });

  it('an answer for the class before never shows under the class after', async () => {
    classes = [cls('a', '15:00', '16:00'), cls('b', '17:00', '18:00')];
    let releaseA: (response: Response) => void = () => {};
    scriptReads['S-a'] = [() => new Promise<Response>((resolve) => { releaseA = resolve; })];
    scriptReads['S-b'] = [planFor('S-b', [block('b1')])];
    await mount();
    expect(steps()).toHaveTextContent(STEP_WORDS.loading);
    // Class a ends; class b is next and its steps are read.
    await act(async () => { await jest.advanceTimersByTimeAsync(61 * 60 * 1000); });
    await act(async () => {});
    expect(steps()).toHaveTextContent('Workout: Plan S-b for Class b');
    await act(async () => { releaseA(jsonResponse({ script: plan([block('a-late')], { script_id: 'S-a', name: 'Plan S-a' }) })); });
    expect(steps()).toHaveTextContent('Plan S-b');
    expect(steps()).not.toHaveTextContent('a-late');
  });

  const running = (scriptId: string | null, extra: Record<string, unknown> = {}) => ({
    run_id: 'r1', script_id: scriptId, script_version: 1, started_at: '2026-12-14T14:50:00Z', elapsed_seconds: 600,
    is_paused: false, athletes_present: null, delivered_on: '2026-12-14', show_on_wall: false, class_id: null, ...extra,
  });
  const comeBack = async () => {
    await act(async () => { await jest.advanceTimersByTimeAsync(1500); });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => {});
  };

  it('a session ended on another device: back on the page, the next class\'s steps come', async () => {
    classes = [cls('a', '15:00', '20:00')];
    liveRun = running('S-live');
    scriptReads['S-live'] = [planFor('S-live', [block('l1')])];
    scriptReads['S-a'] = [planFor('S-a', [block('a1')])];
    await mount();
    expect(steps()).toHaveTextContent('Plan S-live');
    liveRun = null;
    await comeBack();
    expect(steps()).toHaveTextContent('Workout: Plan S-a for Class a');
    expect(steps()).not.toHaveTextContent('Plan S-live');
  });

  it('a session started on another device: back on the page, its steps show instead of the class\'s', async () => {
    classes = [cls('a', '15:00', '20:00')];
    scriptReads['S-live'] = [planFor('S-live', [block('l1')])];
    scriptReads['S-a'] = [planFor('S-a', [block('a1')])];
    await mount();
    expect(steps()).toHaveTextContent('Plan S-a');
    liveRun = running('S-live', { class_id: 'a' });
    await comeBack();
    expect(steps()).toHaveTextContent('Workout: Plan S-live for Class a');
  });

  it('a first failed session read says so, shows no steps, and Try again reads the session', async () => {
    wearTheOldLook();
    classes = [cls('a', '15:00', '20:00')];
    liveRunFails = true;
    scriptReads['S-a'] = [planFor('S-a', [block('a1')])];
    await mount();
    expect(strip()).toHaveTextContent('Whether a session is running could not be read.');
    expect(within(steps()).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(scriptCalls).toEqual([]);
    liveRunFails = false;
    await act(async () => { fireEvent.click(within(strip()).getByRole('button', { name: 'Try again' })); });
    await act(async () => {});
    expect(steps()).toHaveTextContent('Workout: Plan S-a for Class a');
  });

  it('a later failed session read with a session known keeps it, its button and its steps, marked possibly old', async () => {
    wearTheOldLook();
    classes = [cls('a', '15:00', '20:00')];
    liveRun = running('S-live');
    scriptReads['S-live'] = [planFor('S-live', [block('l1')])];
    await mount();
    expect(screen.getByRole('link', { name: 'Return to live delivery' })).toBeInTheDocument();
    liveReads = [async () => jsonResponse({}, false)];
    await comeBack();
    expect(screen.getByRole('link', { name: 'Return to live delivery' })).toBeInTheDocument();
    expect(steps()).toHaveTextContent('Plan S-live');
    // The run's here marks were not read again with it, so the strip names them too.
    expect(strip()).toHaveTextContent(/^Whether a session is running/);
    expect(within(strip()).getByRole('button', { name: 'Try again' })).toBeEnabled();
    // Said once: not again in the steps, and no second button there.
    expect(steps()).not.toHaveTextContent(STEP_WORDS.sessionMayBeOld);
    expect(within(steps()).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('a later failed session read with none known shows a failed read today, and keeps the next class\'s steps, marked possibly old', async () => {
    wearTheOldLook();
    classes = [cls('a', '15:00', '20:00')];
    scriptReads['S-a'] = [planFor('S-a', [block('a1')])];
    await mount();
    expect(screen.getByRole('button', { name: 'Start or pick a session' })).toBeInTheDocument();
    liveReads = [async () => jsonResponse({}, false)];
    await comeBack();
    expect(screen.queryByRole('button', { name: 'Start or pick a session' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Session Plans' })).toBeInTheDocument();
    expect(steps()).toHaveTextContent('Plan S-a');
    expect(strip()).toHaveTextContent('Whether a session is running could not be read.');
  });

  it('a session read begun before the TV switch answered does not put the old switch back', async () => {
    classes = [cls('a', '15:00', '20:00')];
    liveRun = running('S-live');
    scriptReads['S-live'] = [planFor('S-live', [block('l1')])];
    await mount();
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).toHaveAttribute('aria-checked', 'false');
    let releaseSlow: (response: Response) => void = () => {};
    liveReads = [() => new Promise<Response>((resolve) => { releaseSlow = resolve; })];
    await comeBack();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' })); });
    await act(async () => {});
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).toHaveAttribute('aria-checked', 'true');
    await act(async () => { releaseSlow(jsonResponse({ run: running('S-live', { show_on_wall: false }) })); });
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).toHaveAttribute('aria-checked', 'true');
  });

  it('a session read overtaken by the TV switch answer does not leave Try again stuck', async () => {
    wearTheOldLook();
    classes = [cls('a', '15:00', '20:00')];
    liveRun = running('S-live');
    scriptReads['S-live'] = [planFor('S-live', [block('l1')])];
    await mount();
    let releaseSlow: (response: Response) => void = () => {};
    liveReads = [() => new Promise<Response>((resolve) => { releaseSlow = resolve; })];
    await comeBack();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' })); });
    await act(async () => {});
    await act(async () => { releaseSlow(jsonResponse({}, false)); });
    // The run's here marks were not read again with it, so the strip names them too.
    expect(strip()).toHaveTextContent(/^Whether a session is running/);
    expect(within(strip()).getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(screen.getByRole('switch', { name: 'Allow on a TV' })).toHaveAttribute('aria-checked', 'true');
  });

  it('a late answer that says the session has ended still reaches the board after the TV switch answered', async () => {
    classes = [cls('a', '15:00', '20:00')];
    liveRun = running('S-live');
    scriptReads['S-live'] = [planFor('S-live', [block('l1')])];
    scriptReads['S-a'] = [planFor('S-a', [block('a1')])];
    await mount();
    let releaseSlow: (response: Response) => void = () => {};
    liveReads = [() => new Promise<Response>((resolve) => { releaseSlow = resolve; })];
    await comeBack();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Allow on a TV' })); });
    await act(async () => {});
    await act(async () => { releaseSlow(jsonResponse({ run: null })); });
    await act(async () => {});
    expect(screen.queryByRole('switch', { name: 'Allow on a TV' })).toBeNull();
    expect(steps()).toHaveTextContent('Workout: Plan S-a for Class a');
  });

  it('a workout taken out of use mid-session keeps its steps, with one line above them', async () => {
    classes = [cls('a', '15:00', '20:00')];
    liveRun = running('S-live');
    scriptReads['S-live'] = [planFor('S-live', [block('l1')], { authoring_state: 'retired' })];
    await mount();
    expect(steps()).toHaveTextContent(STEP_WORDS.retiredStillRuns);
    expect(steps()).toHaveTextContent('Step l1');
  });
});
