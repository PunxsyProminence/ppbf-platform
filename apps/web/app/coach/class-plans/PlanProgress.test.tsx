/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import PlanProgress from './PlanProgress';

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const json = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;

const ROSTER = { items: [{ athlete_id: 'ath-1', full_name: 'Test Athlete One' }] };
const ON_PLAN = [{ athlete_id: 'ath-1', full_name: 'Test Athlete One', last_marked_on: '2026-12-02' }];
const TEMPLATE = { template_id: 'wt-1', name: 'Hold Position', withdrawn: false };
function session(id: string, week: number, state: 'done' | 'skipped' | null, template: typeof TEMPLATE | null = TEMPLATE) {
  return { block_session_id: id, ordinal: week, week, day: 'Monday', template, state, marked_on: state ? '2026-12-02' : null, issue_id: null };
}
function plan(overrides: Record<string, unknown> = {}) {
  return {
    track_id: 'trk_1',
    track_name: 'Plan',
    start_number: 1,
    next: { block_id: 'b2', block_order: 2, block_session_id: 's3', ordinal: 3, week: 3, day: 'Monday', template: TEMPLATE },
    last_marked_on: '2026-12-02',
    blocks: [
      { block_id: 'b1', block_order: 1, title: 'Week 1: Stance', status: 'completed', starts_on: '2026-12-01', ends_on: '2026-12-07', sessions: [session('s1', 1, 'done'), session('s2', 2, 'skipped')] },
      { block_id: 'b2', block_order: 2, title: 'Week 2: Move', status: 'active', starts_on: '2026-12-08', ends_on: '2026-12-14', sessions: [session('s3', 3, null), session('s4', 4, null, null)] },
    ],
    ...overrides,
  };
}

function calls(): Array<[string, RequestInit | undefined]> {
  return (global.fetch as jest.Mock).mock.calls as Array<[string, RequestInit | undefined]>;
}

function mockServer(plans: unknown[], extra: (url: string, init?: RequestInit) => Response | null = () => null) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const custom = extra(url, init);
    if (custom) return custom;
    if (url.endsWith('/coach/athletes')) return json(ROSTER);
    if (url.includes('/class-plans/athletes?')) return json({ ok: true, track_id: 'trk_1', athletes: ON_PLAN });
    if (url.includes('/class-plans/progress?')) return json({ ok: true, athlete_id: 'ath-1', plans });
    return json({ ok: true });
  }) as unknown as typeof fetch;
}

async function openFor() {
  render(<PlanProgress trackId="trk_1" />);
  fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
  const picker = await screen.findByLabelText('Which athlete');
  await waitFor(() => expect(picker).not.toBeDisabled());
  fireEvent.change(picker, { target: { value: 'ath-1' } });
}

describe('Where an athlete is on this plan', () => {
  it('reads nothing until opened, then shows the next session, last marked day and the block holding the next session, facts only', async () => {
    mockServer([plan()]);
    render(<PlanProgress trackId="trk_1" />);
    expect(global.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    const picker = await screen.findByLabelText('Which athlete');
    await waitFor(() => expect(picker).not.toBeDisabled());
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    expect(await screen.findByText('Next session: week 3, Monday, Hold Position')).toBeInTheDocument();
    expect(screen.getByText('Last marked on 2026-12-02')).toBeInTheDocument();
    expect(screen.getByLabelText('Show block')).toHaveValue('b2');
    expect(screen.getByText(/Target: 2026-12-08 to 2026-12-14/)).toBeInTheDocument();
    expect(screen.getByText('Week 4, Monday: no workout template named')).toBeInTheDocument();
    // No figure and no lateness anywhere on the screen.
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\b(behind|late|overdue|percent|remaining|ratio|pace)\b|%|\d+ of \d+/i);
    expect(calls().map(([url]) => url).sort()).toEqual([
      '/api/pilot/coach/athletes',
      '/api/pilot/coach/class-plans/athletes?track_id=trk_1',
      '/api/pilot/coach/class-plans/progress?athlete_id=ath-1&track_id=trk_1',
    ]);
  });

  it('shows another block\'s marked sessions with their days, and says so for an athlete not started on the plan', async () => {
    mockServer([plan()]);
    await openFor();
    fireEvent.change(await screen.findByLabelText('Show block'), { target: { value: 'b1' } });
    expect(screen.getByText('Done on 2026-12-02')).toBeInTheDocument();
    expect(screen.getByText('Skipped on 2026-12-02')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2);
  });

  it('says plainly when the athlete has no start of this plan, and asks the server for this plan only', async () => {
    mockServer([]);
    await openFor();
    expect(await screen.findByText('This athlete has not been started on this plan.')).toBeInTheDocument();
    expect(calls().some(([url]) => url === '/api/pilot/coach/class-plans/progress?athlete_id=ath-1&track_id=trk_1')).toBe(true);
  });

  it('marks done with the stated day, skips, undoes, and reloads after each', async () => {
    mockServer([plan()]);
    await openFor();
    await screen.findByText(/Next session/);
    fireEvent.change(screen.getByLabelText('Marked on'), { target: { value: '2026-12-09' } });
    const row = screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Mark done' }));
    expect(await screen.findByText('Marked done.')).toBeInTheDocument();
    const mark = calls().find(([url, init]) => url === '/api/pilot/coach/class-plans/progress' && init?.method === 'POST');
    expect(JSON.parse(mark![1]!.body as string)).toEqual({ block_id: 'b2', block_session_id: 's3', state: 'done', marked_on: '2026-12-09', issue_id: '' });
    fireEvent.click(within(row).getByRole('button', { name: 'Skip' }));
    await screen.findByText('Marked skipped.');
    expect(JSON.parse(calls().filter(([, init]) => init?.method === 'POST').at(-1)![1]!.body as string)).toMatchObject({ state: 'skipped', issue_id: '' });
    fireEvent.change(screen.getByLabelText('Show block'), { target: { value: 'b1' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0]);
    await screen.findByText('Mark taken back.');
    const undo = calls().find(([, init]) => init?.method === 'DELETE');
    expect(JSON.parse(undo![1]!.body as string)).toEqual({ block_id: 'b1', block_session_id: 's1' });
    expect(calls().filter(([url]) => url.includes('/progress?')).length).toBe(4);
  });

  it('shows the server\'s refusal as written and does not claim the mark worked', async () => {
    mockServer([plan()], (url, init) =>
      url === '/api/pilot/coach/class-plans/progress' && init?.method === 'POST'
        ? json({ error: 'A session cannot be marked for a day that has not happened yet.' }, false)
        : null);
    await openFor();
    await screen.findByText(/Next session/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark done' })[0]);
    expect(await screen.findByText('A session cannot be marked for a day that has not happened yet.')).toBeInTheDocument();
    expect(screen.queryByText('Marked done.')).toBeNull();
  });

  it('says a withdrawn template is withdrawn and offers no Issue for it (26D-F12)', async () => {
    const withdrawn = { ...TEMPLATE, withdrawn: true };
    mockServer([plan({ blocks: [{ block_id: 'b2', block_order: 2, title: 'Week 2', status: 'active', starts_on: '2026-12-08', ends_on: '2026-12-14', sessions: [session('s3', 3, null, withdrawn)] }] })]);
    await openFor();
    const row = (await screen.findByText('Week 3, Monday: Hold Position')).closest('li') as HTMLElement;
    expect(within(row).queryByRole('button', { name: 'Issue this session' })).toBeNull();
    expect(within(row).getByText('This workout template has been withdrawn, so it cannot be issued.')).toBeInTheDocument();
  });

  it('shows a skipped session of a completed block without a day and without Undo (26D-F6)', async () => {
    const derived = { ...session('s9', 1, 'skipped'), marked_on: null };
    mockServer([plan({ next: null, blocks: [{ block_id: 'b1', block_order: 1, title: 'Week 1', status: 'completed', starts_on: '2026-12-01', ends_on: '2026-12-07', sessions: [derived] }] })]);
    await openFor();
    const row = (await screen.findByText('Week 1, Monday: Hold Position')).closest('li') as HTMLElement;
    expect(within(row).getByText('Skipped (block completed)')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('issues through the existing issue route, marks nothing, and names the issue on the next Mark done only', async () => {
    mockServer([plan()], (url) =>
      url === '/api/pilot/workout-templates/issue' ? json({ ok: true, issue_id: '00000000-0000-4000-8000-000000000001' }) : null);
    await openFor();
    await screen.findByText(/Next session/);
    const row = screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Issue this session' }));
    expect(await screen.findByText('Issued. It is not marked: mark it yourself when it is done.')).toBeInTheDocument();
    const issue = calls().find(([url]) => url === '/api/pilot/workout-templates/issue');
    expect(JSON.parse(issue![1]!.body as string)).toMatchObject({ template_id: 'wt-1', athlete_id: 'ath-1' });
    expect(calls().some(([url, init]) => url === '/api/pilot/coach/class-plans/progress' && init?.method === 'POST')).toBe(false);
    fireEvent.click(within(row).getByRole('button', { name: 'Mark done' }));
    await screen.findByText('Marked done.');
    const mark = calls().find(([url, init]) => url === '/api/pilot/coach/class-plans/progress' && init?.method === 'POST');
    expect(JSON.parse(mark![1]!.body as string).issue_id).toBe('00000000-0000-4000-8000-000000000001');
    // A session with no template has nothing to issue.
    expect(within(screen.getByText('Week 4, Monday: no workout template named').closest('li') as HTMLElement).queryByRole('button', { name: 'Issue this session' })).toBeNull();
  });

  it('offers Complete this block only on a block that is not finished, and sends each block click once', async () => {
    mockServer([plan()]);
    await openFor();
    await screen.findByText(/Next session/);
    fireEvent.click(screen.getByRole('button', { name: 'Complete this block and open the next' }));
    expect(await screen.findByText('Block completed, and the next block opened if it was a draft.')).toBeInTheDocument();
    expect(JSON.parse(calls().find(([url]) => url.endsWith('/class-plans/advance'))![1]!.body as string)).toEqual({ block_id: 'b2' });
    fireEvent.click(screen.getByRole('button', { name: 'Re-date the rest from today' }));
    expect(await screen.findByText('The remaining blocks now start from today.')).toBeInTheDocument();
    expect(JSON.parse(calls().find(([url]) => url.endsWith('/class-plans/redate'))![1]!.body as string)).toEqual({ block_id: 'b2' });
    fireEvent.change(screen.getByLabelText('Show block'), { target: { value: 'b1' } });
    expect(screen.queryByRole('button', { name: 'Complete this block and open the next' })).toBeNull();
  });

  it('says a failed load is a failed load, for the roster and for the plan', async () => {
    global.fetch = jest.fn(async () => json({}, false)) as unknown as typeof fetch;
    render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    expect(await screen.findByText(/failure to load, not an empty roster/)).toBeInTheDocument();
  });

  it('says a failed plan read is a failure, not an empty plan', async () => {
    global.fetch = jest.fn(async (url: string) => (url.endsWith('/coach/athletes') ? json(ROSTER) : json({ error: 'x' }, false))) as unknown as typeof fetch;
    await openFor();
    expect(await screen.findByText(/failure to load, not an empty plan/)).toBeInTheDocument();
    expect(screen.queryByText('This athlete has not been started on this plan.')).toBeNull();
  });
  it('lists the athletes started on this plan with the day last marked, and opens one with a click, no picker needed', async () => {
    mockServer([plan()]);
    render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    const entry = await screen.findByRole('button', { name: 'Test Athlete One · last marked 2026-12-02' });
    expect(screen.getByText('Athletes on this plan')).toBeInTheDocument();
    fireEvent.click(entry);
    expect(await screen.findByText('Next session: week 3, Monday, Hold Position')).toBeInTheDocument();
    expect(calls().some(([url]) => url === '/api/pilot/coach/class-plans/progress?athlete_id=ath-1&track_id=trk_1')).toBe(true);
    // Facts only: no count of the athletes and nothing about how far along anyone is.
    expect(document.body.textContent ?? '').not.toMatch(/\b(behind|late|overdue|percent|remaining)\b|%|\d+ athletes?/i);
  });

  it('says so when nobody has been started on the plan, and says a failed list is a failure', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/class-plans/athletes?')) return json({ ok: true, athletes: [] });
      return json(ROSTER);
    }) as unknown as typeof fetch;
    const { unmount } = render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    expect(await screen.findByText('No athlete has been started on this plan yet.')).toBeInTheDocument();
    unmount();

    global.fetch = jest.fn(async (url: string) => (url.includes('/class-plans/athletes?') ? json({ error: 'x' }, false) : json(ROSTER))) as unknown as typeof fetch;
    render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    expect(await screen.findByText(/failure to load, not an empty list/)).toBeInTheDocument();
    expect(screen.queryByText('No athlete has been started on this plan yet.')).toBeNull();
  });
  it('starts clean for the next athlete: nothing issued, no block chosen and no issue id carries over from the last one', async () => {
    const TWO = { items: [{ athlete_id: 'ath-1', full_name: 'Test Athlete One' }, { athlete_id: 'ath-2', full_name: 'Test Athlete Two' }] };
    global.fetch = jest.fn(async (url: string) => {
      if (url.endsWith('/coach/athletes')) return json(TWO);
      if (url.includes('/class-plans/athletes?')) return json({ ok: true, athletes: [] });
      if (url.includes('/class-plans/progress?')) return json({ ok: true, plans: [plan()] });
      if (url === '/api/pilot/workout-templates/issue') return json({ ok: true, issue_id: '00000000-0000-4000-8000-000000000001' });
      return json({ ok: true });
    }) as unknown as typeof fetch;
    render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    const picker = await screen.findByLabelText('Which athlete');
    await waitFor(() => expect(picker).not.toBeDisabled());
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    await screen.findByText(/Next session/);
    fireEvent.change(screen.getByLabelText('Show block'), { target: { value: 'b1' } });
    fireEvent.change(screen.getByLabelText('Show block'), { target: { value: 'b2' } });
    const row = screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Issue this session' }));
    expect(await screen.findByText('Issued from here', { exact: false })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Show block'), { target: { value: 'b1' } });

    // The next athlete: the block shown goes back to the one holding their next session, and nothing reads as issued.
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    await waitFor(() => expect(screen.getByLabelText('Show block')).toHaveValue('b2'));
    expect(screen.queryByText('Issued from here', { exact: false })).toBeNull();
    const nextRow = screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    fireEvent.click(within(nextRow).getByRole('button', { name: 'Mark done' }));
    await screen.findByText('Marked done.');
    const mark = calls().filter(([url, init]) => url === '/api/pilot/coach/class-plans/progress' && init?.method === 'POST').at(-1)!;
    expect(JSON.parse(mark[1]!.body as string)).toMatchObject({ block_id: 'b2', issue_id: '' });
  });
});

// W6-FIX: Codex's findings on #2277, #2279 and #2272 (docs/content-review/w6-fix/W6_FIX_PLAN.md).
describe('W6-FIX: the right athlete, the hold warning, the request key, the list and the roster retry', () => {
  const TWO = { items: [{ athlete_id: 'ath-1', full_name: 'Test Athlete One' }, { athlete_id: 'ath-2', full_name: 'Test Athlete Two' }] };
  const ISSUE_ID = '00000000-0000-4000-8000-000000000001';
  const withStatus = (body: unknown, status: number) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  function deferred() {
    let resolve!: (value: Response) => void;
    const promise = new Promise<Response>((done) => { resolve = done; });
    return { promise, resolve };
  }

  /** Athlete two's plan: a different block id and title, so whose plan is on screen can be read. */
  const PLAN_TWO = plan({
    next: { block_id: 'c2', block_order: 2, block_session_id: 's3', ordinal: 3, week: 3, day: 'Monday', template: TEMPLATE },
    blocks: [
      { block_id: 'c2', block_order: 2, title: 'Week 2: Athlete two', status: 'active', starts_on: '2026-12-08', ends_on: '2026-12-14', sessions: [session('s3', 3, null)] },
    ],
  });

  function twoAthleteServer(extra: (url: string, init?: RequestInit) => Response | Promise<Response> | null = () => null) {
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const custom = extra(url, init);
      if (custom) return custom;
      if (url.endsWith('/coach/athletes')) return json(TWO);
      if (url.includes('/class-plans/athletes?')) return json({ ok: true, athletes: [] });
      if (url.includes('athlete_id=ath-2')) return json({ ok: true, plans: [PLAN_TWO] });
      if (url.includes('/class-plans/progress?')) return json({ ok: true, plans: [plan()] });
      return json({ ok: true });
    }) as unknown as typeof fetch;
  }

  async function openAndPick(athleteId: string) {
    render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    const picker = await screen.findByLabelText('Which athlete');
    await waitFor(() => expect(picker).not.toBeDisabled());
    fireEvent.change(picker, { target: { value: athleteId } });
    await screen.findByText(/Next session/);
    return picker;
  }

  const progressReads = () => calls().filter(([url]) => url.includes('/class-plans/progress?')).map(([url]) => url);
  const issueBodies = () => calls().filter(([url]) => url === '/api/pilot/workout-templates/issue').map(([, init]) => JSON.parse(init!.body as string));

  it('#2277:119: a plan read for athlete one that answers after the coach chose athlete two never shows under two', async () => {
    const lateRead = deferred();
    twoAthleteServer((url) => (url.includes('/class-plans/progress?') && url.includes('athlete_id=ath-1') ? lateRead.promise : null));
    render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    const picker = await screen.findByLabelText('Which athlete');
    await waitFor(() => expect(picker).not.toBeDisabled());
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    await screen.findByRole('option', { name: 'Week 2: Athlete two (active)' });
    lateRead.resolve(json({ ok: true, plans: [plan()] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByLabelText('Show block')).toHaveValue('c2');
    expect(screen.getAllByRole('button', { name: 'Mark done' })).toHaveLength(1);
  });

  it('#2277:119/#2277:200: while a write runs no other athlete can be chosen, and its answer, a refusal included, shows under the athlete it was for', async () => {
    const markAnswer = deferred();
    twoAthleteServer((url, init) => {
      if (url === '/api/pilot/coach/class-plans/progress' && init?.method === 'POST') return markAnswer.promise;
      if (url.includes('/class-plans/athletes?')) return json({ ok: true, athletes: [{ athlete_id: 'ath-2', full_name: 'Test Athlete Two', last_marked_on: null }] });
      return null;
    });
    const picker = await openAndPick('ath-1');
    const row = screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(picker).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Test Athlete Two · nothing marked yet' })).toBeDisabled();
    // Even a change that gets through is refused while the write runs.
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    expect(progressReads().every((url) => url.includes('athlete_id=ath-1'))).toBe(true);

    markAnswer.resolve(json({ error: 'Refused for One.' }, false));
    expect(await screen.findByText('Refused for One.')).toBeInTheDocument();
    await waitFor(() => expect(picker).not.toBeDisabled());
    expect(picker).toHaveValue('ath-1');
    expect(screen.getByRole('option', { name: 'Week 2: Move (active)' })).toBeInTheDocument();
  });

  it('#2277:200/#2277:170: an issue answer, with its hold warning, shows under the athlete it was issued to, and not under the next one', async () => {
    const issueAnswer = deferred();
    twoAthleteServer((url) => (url === '/api/pilot/workout-templates/issue' ? issueAnswer.promise : null));
    const picker = await openAndPick('ath-1');
    const row = screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Issue this session' }));
    await waitFor(() => expect(picker).toBeDisabled());
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    issueAnswer.resolve(withStatus({ ok: true, issue_id: ISSUE_ID, hold_warning: { scope: 'all_training' } }, 201));
    expect(await screen.findByText(/active training hold \(ALL TRAINING\)/)).toBeInTheDocument();
    expect(screen.getByText('Issued from here', { exact: false })).toBeInTheDocument();
    expect(picker).toHaveValue('ath-1');

    await waitFor(() => expect(picker).not.toBeDisabled());
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    await screen.findByRole('option', { name: 'Week 2: Athlete two (active)' });
    expect(screen.queryByText('Issued from here', { exact: false })).toBeNull();
    expect(screen.queryByText(/training hold/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await screen.findByText('Marked done.');
    const mark = calls().filter(([url, init]) => url === '/api/pilot/coach/class-plans/progress' && init?.method === 'POST').at(-1)!;
    expect(JSON.parse(mark[1]!.body as string)).toMatchObject({ block_id: 'c2', issue_id: '' });
  });

  it('#2277:167: an issue whose outcome is unknown says so in the issue screen\'s words, never "did not go through" or "reload"', async () => {
    const answers: Array<() => Response> = [
      () => withStatus({ error: 'internal detail' }, 503),
      () => { throw new TypeError('network'); },
      () => ({ ok: true, status: 201, json: async () => { throw new SyntaxError('bad body'); } }) as unknown as Response,
    ];
    mockServer([plan()], (url) => (url === '/api/pilot/workout-templates/issue' ? answers.shift()!() : null));
    await openFor();
    await screen.findByText(/Next session/);
    const press = () => fireEvent.click(within(screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement).getByRole('button', { name: 'Issue this session' }));
    press();
    expect(await screen.findByText("This screen could not tell whether the session was issued. Check the athlete's Coach Cards before trying again.")).toBeInTheDocument();
    expect(screen.queryByText(/internal detail/)).toBeNull();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Issue this session' })[0]).not.toBeDisabled());
    press();
    expect(await screen.findByText("No answer came back, so this session may or may not have been issued. Check the athlete's Coach Cards before trying again.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Issue this session' })[0]).not.toBeDisabled());
    press();
    expect(await screen.findByText("Issued, but the details could not be read here. Check the athlete's Coach Cards rather than issuing it again.")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/did not go through|reload/i);
  });

  it('#2277:167: a browser that cannot make a random id sends no request key, as the issue screen does', async () => {
    const original = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      mockServer([plan()], (url) => (url === '/api/pilot/workout-templates/issue' ? withStatus({ ok: true, issue_id: ISSUE_ID }, 201) : null));
      await openFor();
      await screen.findByText(/Next session/);
      fireEvent.click(within(screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement).getByRole('button', { name: 'Issue this session' }));
      await screen.findByText('Issued. It is not marked: mark it yourself when it is done.');
      expect(issueBodies()[0]).not.toHaveProperty('request_key');
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: original, configurable: true });
    }
  });

  it('#2277:170: shows the training hold the issue answer carries, warn only, and says when it cannot be read', async () => {
    let answer: Response = withStatus({ ok: true, issue_id: ISSUE_ID, hold_warning: { scope: 'contact_only' } }, 201);
    mockServer([plan()], (url) => (url === '/api/pilot/workout-templates/issue' ? answer : null));
    await openFor();
    await screen.findByText(/Next session/);
    const row = () => screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    fireEvent.click(within(row()).getByRole('button', { name: 'Issue this session' }));
    expect(await screen.findByText(
      'This athlete has an active training hold (CONTACT WORK). Issuing was NOT blocked; confirm the hold\'s scope covers these drills.',
    )).toBeInTheDocument();
    expect(screen.getByText('Issued. It is not marked: mark it yourself when it is done.')).toBeInTheDocument();

    // A repeat the server had already issued says the hold again.
    answer = withStatus({ ok: true, already_issued: true, issue_id: ISSUE_ID, hold_warning: { scope: 'all_training' } }, 200);
    fireEvent.click(within(row()).getByRole('button', { name: 'Issue this session' }));
    expect(await screen.findByText(/active training hold \(ALL TRAINING\)/)).toBeInTheDocument();

    // A hold the screen cannot read is unknown, not "not held".
    answer = withStatus({ ok: true, issue_id: ISSUE_ID, hold_warning: { scope: 'something new' } }, 201);
    fireEvent.click(within(row()).getByRole('button', { name: 'Issue this session' }));
    expect(await screen.findByText(
      'Whether this athlete is under a training hold could not be read; check the training holds record.',
    )).toBeInTheDocument();
    expect(screen.queryByText(/active training hold \(/)).toBeNull();

    // No hold: nothing about holds.
    answer = withStatus({ ok: true, issue_id: ISSUE_ID }, 201);
    fireEvent.click(within(row()).getByRole('button', { name: 'Issue this session' }));
    await waitFor(() => expect(screen.queryByText(/training hold/)).toBeNull());
  });

  it('#2277:167: keeps the request key through an unsettled answer, and a settled one ends it', async () => {
    // Each press's answer, in order: a 503, a 502, a lost answer (a throw), a 201, then a 201 for the next press.
    const answers: Array<() => Response> = [
      () => withStatus({ error: 'x' }, 503),
      () => withStatus({}, 502),
      () => { throw new TypeError('network'); },
      () => withStatus({ ok: true, issue_id: ISSUE_ID }, 201),
      () => withStatus({ ok: true, issue_id: ISSUE_ID }, 201),
    ];
    mockServer([plan()], (url) => (url === '/api/pilot/workout-templates/issue' ? answers.shift()!() : null));
    await openFor();
    await screen.findByText(/Next session/);
    const row = () => screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement;
    for (let press = 1; press <= 5; press += 1) {
      fireEvent.click(within(row()).getByRole('button', { name: 'Issue this session' }));
      await waitFor(() => expect(issueBodies()).toHaveLength(press));
      await waitFor(() => expect(within(row()).getByRole('button', { name: 'Issue this session' })).not.toBeDisabled());
    }
    const keys = issueBodies().map((body) => body.request_key);
    expect(keys[0]).toEqual(expect.any(String));
    // The 503, the 502 and the lost answer settle nothing: the same key goes again, up to the 201.
    expect(keys.slice(0, 4)).toEqual([keys[0], keys[0], keys[0], keys[0]]);
    // The 201 settled it: the next press is a new issue with a new key.
    expect(keys[4]).not.toBe(keys[0]);
  });

  it('#2277:167: switching athletes neither drops athlete one\'s unsettled key nor gives it to athlete two', async () => {
    twoAthleteServer((url) => (url === '/api/pilot/workout-templates/issue' ? withStatus({}, 503) : null));
    const picker = await openAndPick('ath-1');
    fireEvent.click(within(screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement).getByRole('button', { name: 'Issue this session' }));
    await waitFor(() => expect(issueBodies()).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Issue this session' })[0]).not.toBeDisabled());
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    await screen.findByRole('option', { name: 'Week 2: Athlete two (active)' });
    fireEvent.click(screen.getByRole('button', { name: 'Issue this session' }));
    await waitFor(() => expect(issueBodies()).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Issue this session' })).not.toBeDisabled());
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    await screen.findByRole('option', { name: 'Week 2: Move (active)' });
    fireEvent.change(screen.getByLabelText('Show block'), { target: { value: 'b2' } });
    fireEvent.click(within(screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement).getByRole('button', { name: 'Issue this session' }));
    await waitFor(() => expect(issueBodies()).toHaveLength(3));
    const [one, two, oneAgain] = issueBodies();
    expect(one.athlete_id).toBe('ath-1');
    expect(two.athlete_id).toBe('ath-2');
    expect(two.request_key).not.toBe(one.request_key);
    expect(oneAgain.request_key).toBe(one.request_key);
  });

  it('#2279:239: reads "Athletes on this plan" again after a mark or an undo', async () => {
    let lastMarked = '2026-12-02';
    mockServer([plan()], (url) => (url.includes('/class-plans/athletes?')
      ? json({ ok: true, athletes: [{ athlete_id: 'ath-1', full_name: 'Test Athlete One', last_marked_on: lastMarked }] })
      : null));
    await openFor();
    await screen.findByText(/Next session/);
    expect(screen.getByRole('button', { name: 'Test Athlete One · last marked 2026-12-02' })).toBeInTheDocument();
    lastMarked = '2026-12-09';
    fireEvent.click(within(screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement).getByRole('button', { name: 'Mark done' }));
    expect(await screen.findByRole('button', { name: 'Test Athlete One · last marked 2026-12-09' })).toBeInTheDocument();
    lastMarked = '2026-12-02';
    fireEvent.change(screen.getByLabelText('Show block'), { target: { value: 'b1' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0]);
    expect(await screen.findByRole('button', { name: 'Test Athlete One · last marked 2026-12-02' })).toBeInTheDocument();
  });

  it('a roster that failed to load can be tried again without reloading the page', async () => {
    let fail = true;
    global.fetch = jest.fn(async (url: string) => {
      if (url.endsWith('/coach/athletes')) return fail ? json({}, false) : json(ROSTER);
      return json({ ok: true, athletes: [] });
    }) as unknown as typeof fetch;
    render(<PlanProgress trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'See where an athlete is on this plan' }));
    expect(await screen.findByText(/failure to load, not an empty roster/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByLabelText('Which athlete')).not.toBeDisabled());
    expect(screen.queryByText(/failure to load, not an empty roster/)).toBeNull();
    expect(calls().filter(([url]) => url.endsWith('/coach/athletes'))).toHaveLength(2);
  });
});

// P14 notes on a sparring-level workout issued from a plan (lane BB2-FU, FU-7; plan PR #2379 Q2 A).
describe('the notes a sparring-level issue answers with', () => {
  const ISSUE_ID = '00000000-0000-4000-8000-000000000001';
  const withStatus = (body: unknown, status: number) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
  const NOTE = {
    key: 'under_8_contact', athlete_id: 'ath-1', text: 'Under 8 on the sparring day.', sources: ['Test source'],
    display: 'full', event_id: '00000000-0000-4000-8000-000000000004',
  };
  const press = () => fireEvent.click(within(screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement).getByRole('button', { name: 'Issue this session' }));

  async function issueWith(answer: () => Response) {
    mockServer([plan()], (url) => (url === '/api/pilot/workout-templates/issue' ? answer() : null));
    await openFor();
    await screen.findByText(/Next session/);
    press();
  }

  it('the notes show after the issue, with the seen tap, and go with the next action', async () => {
    await issueWith(() => withStatus({ ok: true, issue_id: ISSUE_ID, app_notes: { notes: [NOTE], unchecked: [] } }, 201));
    const notes = await screen.findByTestId('plan-issue-app-notes');
    expect(within(notes).getByText('Under 8 on the sparring day.')).toBeInTheDocument();
    expect(within(notes).getByRole('button', { name: /seen/i })).toHaveClass('btn');

    const markDone = () => within(screen.getByText('Week 3, Monday: Hold Position').closest('li') as HTMLElement).getByRole('button', { name: 'Mark done' });
    await waitFor(() => expect(markDone()).not.toBeDisabled());
    fireEvent.click(markDone());
    await screen.findByText('Marked done.');
    expect(screen.queryByTestId('plan-issue-app-notes')).toBeNull();
  });

  it('below sparring the answer has no app_notes, and nothing is shown', async () => {
    await issueWith(() => withStatus({ ok: true, issue_id: ISSUE_ID }, 201));
    await screen.findByText('Issued. It is not marked: mark it yourself when it is done.');
    expect(screen.queryByTestId('plan-issue-app-notes')).toBeNull();
  });

  it('app_notes null says the notes could not be checked, never none', async () => {
    await issueWith(() => withStatus({ ok: true, issue_id: ISSUE_ID, app_notes: null }, 201));
    expect(within(await screen.findByTestId('plan-issue-app-notes')).getByTestId('app-notes-not-checked')).toBeInTheDocument();
  });

  it('a 201 whose body cannot be read says the notes could not be checked', async () => {
    await issueWith(() => ({ ok: true, status: 201, json: async () => { throw new SyntaxError('bad body'); } }) as unknown as Response);
    await screen.findByText("Issued, but the details could not be read here. Check the athlete's Coach Cards rather than issuing it again.");
    expect(within(screen.getByTestId('plan-issue-app-notes')).getByTestId('app-notes-not-checked')).toBeInTheDocument();
  });

  it('a repeat (its first answer may never have arrived) says the notes could not be checked', async () => {
    await issueWith(() => withStatus({ ok: true, already_issued: true, issue_id: ISSUE_ID, app_notes: null }, 200));
    expect(within(await screen.findByTestId('plan-issue-app-notes')).getByTestId('app-notes-not-checked')).toBeInTheDocument();
  });

  it("choosing another athlete takes the last athlete's notes away", async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/pilot/workout-templates/issue') return withStatus({ ok: true, issue_id: ISSUE_ID, app_notes: { notes: [NOTE], unchecked: [] } }, 201);
      if (url.endsWith('/coach/athletes')) return json({ items: [...ROSTER.items, { athlete_id: 'ath-2', full_name: 'Test Athlete Two' }] });
      if (url.includes('/class-plans/athletes?')) return json({ ok: true, athletes: [] });
      if (url.includes('/class-plans/progress?')) return json({ ok: true, plans: [plan()] });
      return json({ ok: true });
    }) as unknown as typeof fetch;
    await openFor();
    await screen.findByText(/Next session/);
    press();
    await screen.findByTestId('plan-issue-app-notes');

    await waitFor(() => expect(screen.getByLabelText('Which athlete')).not.toBeDisabled());
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    expect(screen.queryByTestId('plan-issue-app-notes')).toBeNull();
  });

  it('an answer that did not issue shows no notes', async () => {
    await issueWith(() => withStatus({ error: 'x' }, 503));
    await screen.findByText("This screen could not tell whether the session was issued. Check the athlete's Coach Cards before trying again.");
    expect(screen.queryByTestId('plan-issue-app-notes')).toBeNull();
  });
});

// CLASSRUN-1 (R2 B-F4, what remains): the stored workout link of a marked session is in the plan read
// (athletePlanProgress.ts, issue_id), so after a reload the session still reads "Issued from here".
describe('the stored workout link after a reload', () => {
  it('a session whose saved mark carries an issue reads "Issued from here" on a fresh load; one without does not', async () => {
    const linked = { ...session('s1', 1, 'done'), issue_id: 'iss-1' };
    mockServer([plan({
      next: { block_id: 'b1', block_order: 1, block_session_id: 's2', ordinal: 2, week: 2, day: 'Monday', template: TEMPLATE },
      blocks: [
        { block_id: 'b1', block_order: 1, title: 'Week 1: Stance', status: 'active', starts_on: '2026-12-01', ends_on: '2026-12-07', sessions: [linked, session('s2', 2, 'done')] },
      ],
    })]);
    await openFor();
    const rows = [await screen.findByText(/^Week 1, Monday/), screen.getByText(/^Week 2, Monday/)];
    expect(rows[0].closest('li')).toHaveTextContent('Issued from here');
    expect(rows[1].closest('li')).not.toHaveTextContent('Issued from here');
  });
});

