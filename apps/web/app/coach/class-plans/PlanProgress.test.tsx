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
const TEMPLATE = { template_id: 'wt-1', name: 'Hold Position' };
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
