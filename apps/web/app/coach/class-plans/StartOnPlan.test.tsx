/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import StartOnPlan from './StartOnPlan';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const json = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;

const ROSTER = { items: [{ athlete_id: 'ath-1', full_name: 'Test Athlete One' }, { athlete_id: 'ath-2', full_name: 'Test Athlete Two' }] };
const BLOCKS = [
  { block_id: 'b1', block_order: 1, title: 'Week 1: Hold Position', starts_on: '2026-12-01', ends_on: '2026-12-07' },
  { block_id: 'b2', block_order: 2, title: 'Week 2: Move and Stop', starts_on: '2026-12-08', ends_on: '2026-12-14' },
];
const STARTED = { ok: true, created: true, track_id: 'trk_1', track_name: 'Plan', blocks: BLOCKS };

function calls(): Array<[string, RequestInit | undefined]> {
  return (global.fetch as jest.Mock).mock.calls as Array<[string, RequestInit | undefined]>;
}
function startCalls() {
  return calls().filter(([url]) => url.endsWith('/api/pilot/coach/class-plans/start'));
}

async function openAndChoose(athlete = 'ath-1') {
  fireEvent.click(screen.getByRole('button', { name: 'Start an athlete on this plan' }));
  const picker = await screen.findByLabelText('Which athlete');
  await waitFor(() => expect(picker).not.toBeDisabled());
  fireEvent.change(picker, { target: { value: athlete } });
  fireEvent.change(screen.getByLabelText('First day of the first block'), { target: { value: '2026-12-01' } });
}

describe('Start an athlete on this plan', () => {
  it('is closed at first and reads no roster until the coach opens it', () => {
    global.fetch = jest.fn(async () => json(ROSTER)) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    expect(screen.getByRole('button', { name: 'Start an athlete on this plan' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Which athlete')).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('loads the coach\'s own roster, will not start without an athlete, and posts exactly what was chosen', async () => {
    global.fetch = jest.fn(async (url: string) => (url.endsWith('/coach/athletes') ? json(ROSTER) : json(STARTED, true))) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Start an athlete on this plan' }));
    const picker = await screen.findByLabelText('Which athlete');
    await waitFor(() => expect(picker).not.toBeDisabled());
    expect(calls()[0][0]).toBe('/api/pilot/coach/athletes');
    expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeDisabled();

    fireEvent.change(picker, { target: { value: 'ath-2' } });
    fireEvent.change(screen.getByLabelText('First day of the first block'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));

    expect(await screen.findByText('Test Athlete Two is started: 2 draft blocks written.')).toBeInTheDocument();
    expect(startCalls()).toHaveLength(1);
    expect(startCalls()[0][1]?.method).toBe('POST');
    expect(JSON.parse(String(startCalls()[0][1]?.body))).toEqual({
      athlete_id: 'ath-2',
      track_id: 'trk_1',
      starts_on: '2026-12-01',
      load_tick: false,
    });
    expect(screen.getByText('Week 1: Hold Position: 2026-12-01 to 2026-12-07')).toBeInTheDocument();
    expect(screen.getByText('Week 2: Move and Stop: 2026-12-08 to 2026-12-14')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review them on Development blocks' })).toHaveAttribute('href', '/coach/development-blocks');
  });

  it('shows the tick only when the server asks for it, and sends it only once it is ticked', async () => {
    let first = true;
    global.fetch = jest.fn(async (url: string) => {
      if (url.endsWith('/coach/athletes')) return json(ROSTER);
      if (first) {
        first = false;
        return json({ error: 'This plan carries load or taper percentages. Tick the box to confirm.', code: 'TRACK_NEEDS_LOAD_TICK' }, false);
      }
      return json(STARTED);
    }) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_9" />);
    await openAndChoose();
    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Tick the box to confirm.');
    const tick = await screen.findByRole('checkbox');
    expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeDisabled();
    expect(screen.queryByText(/draft blocks written/)).toBeNull();

    fireEvent.click(tick);
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    expect(await screen.findByText(/is started: 2 draft blocks written/)).toBeInTheDocument();
    expect(startCalls().map(([, init]) => JSON.parse(String(init?.body)).load_tick)).toEqual([false, true]);
  });

  it('says so when the same start already existed, without claiming it wrote anything', async () => {
    global.fetch = jest.fn(async (url: string) => (url.endsWith('/coach/athletes') ? json(ROSTER) : json({ ...STARTED, created: false }))) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    await openAndChoose();
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    expect(await screen.findByText('Test Athlete One was already started on this plan from this day. Nothing new was written.')).toBeInTheDocument();
    expect(screen.queryByText(/draft blocks written/)).toBeNull();
  });

  it('shows the server\'s refusal as it is and reports no start', async () => {
    global.fetch = jest.fn(async (url: string) =>
      url.endsWith('/coach/athletes') ? json(ROSTER) : json({ error: 'Block 2 of this plan has no week count yet, so it cannot be dated. Add its weeks first.' }, false)) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    await openAndChoose();
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Block 2 of this plan has no week count yet');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says a failed start was not confirmed when the request itself fails', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (url.endsWith('/coach/athletes')) return json(ROSTER);
      throw new Error('network');
    }) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    await openAndChoose();
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was confirmed');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says a failed roster read is a failure, not an empty roster, and keeps the picker shut', async () => {
    global.fetch = jest.fn(async () => json({}, false)) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Start an athlete on this plan' }));
    expect(await screen.findByText(/failure to load, not an empty roster/)).toBeInTheDocument();
    expect(screen.getByLabelText('Which athlete')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeDisabled();
  });
});

describe('W6-FIX #2272:82', () => {
  it('a roster that failed to load can be tried again without reloading the page', async () => {
    let fail = true;
    global.fetch = jest.fn(async () => (fail ? json({}, false) : json(ROSTER))) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Start an athlete on this plan' }));
    expect(await screen.findByText(/failure to load, not an empty roster/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByLabelText('Which athlete')).not.toBeDisabled());
    expect(screen.queryByText(/failure to load, not an empty roster/)).toBeNull();
    expect(calls().filter(([url]) => url.endsWith('/coach/athletes'))).toHaveLength(2);
  });
  it('STARTWEEKS-1: asks for the weeks of an uncounted block, then sends them with the start', async () => {
    let starts = 0;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/coach/athletes')) return json(ROSTER);
      starts += 1;
      const sent = JSON.parse(String(init?.body));
      if (!sent.block_weeks) {
        return json({ error: 'Type the weeks.', code: 'TRACK_BLOCK_WITHOUT_WEEKS', blocks_needing_weeks: [{ track_block_id: 'trb_9', block_order: 2, title: 'Buffering block' }] }, false);
      }
      return json(STARTED, true);
    }) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    await openAndChoose();
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    const field = await screen.findByLabelText('Weeks for Buffering block');
    expect(screen.getByText(/Saved on this athlete's blocks only\. The plan is not changed\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeDisabled();
    for (const bad of ['0', '2.5', '53']) {
      fireEvent.change(field, { target: { value: bad } });
      expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeDisabled();
    }
    fireEvent.change(field, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    await screen.findByRole('status');
    expect(starts).toBe(2);
    expect(JSON.parse(String(startCalls()[1][1]?.body)).block_weeks).toEqual({ trb_9: 3 });
  });
});

// CLASSRUN-1 (R2 B-F2): the picker stays open during a slow start. An answer paints only under the
// athlete it was asked for, and another athlete's start never sends a tick asked for the first.
describe('an answer belongs to the athlete it was asked for', () => {
  function heldStart() {
    const release: Array<{ resolve: (response: Response) => void; reject: (reason: unknown) => void }> = [];
    let held = true;
    global.fetch = jest.fn((url: string) => {
      if (url.endsWith('/coach/athletes')) return Promise.resolve(json(ROSTER));
      if (held) {
        held = false;
        return new Promise<Response>((resolve, reject) => { release.push({ resolve, reject }); });
      }
      return Promise.resolve(json(STARTED));
    }) as unknown as typeof fetch;
    return (response: Response | Error) => (response instanceof Error ? release[0].reject(response) : release[0].resolve(response));
  }

  it('A\'s "needs load confirmation" answering after the coach chose B shows no tick under B; B\'s start sends none; back on A it shows', async () => {
    const answer = heldStart();
    render(<StartOnPlan trackId="trk_9" />);
    await openAndChoose('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    answer(json({ error: 'This plan carries load or taper percentages. Tick the box to confirm.', code: 'TRACK_NEEDS_LOAD_TICK' }, false));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeEnabled());
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    expect(await screen.findByText('Test Athlete Two is started: 2 draft blocks written.')).toBeInTheDocument();
    const sent = startCalls().map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
    expect(sent.map((body) => [body.athlete_id, body.load_tick])).toEqual([['ath-1', false], ['ath-2', false]]);

    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Tick the box to confirm.');
    expect(screen.queryByText(/Test Athlete Two is started/)).toBeNull();
  });

  it('A\'s result answering after the coach chose B is not shown under B, and is named under A', async () => {
    const answer = heldStart();
    render(<StartOnPlan trackId="trk_9" />);
    await openAndChoose('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    answer(json(STARTED));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeEnabled());
    expect(screen.queryByText(/is started/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    expect(screen.getByText('Test Athlete One is started: 2 draft blocks written.')).toBeInTheDocument();
  });

  it('a lost reply for A is said under A only, as not confirmed', async () => {
    const answer = heldStart();
    render(<StartOnPlan trackId="trk_9" />);
    await openAndChoose('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    answer(new TypeError('Failed to fetch'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing was confirmed; check the Development blocks page');
  });

  it('a reply whose body cannot be read is said as not confirmed, never "already started" or "Nothing was written"', async () => {
    for (const ok of [true, false]) {
      global.fetch = jest.fn(async (url: string) => (url.endsWith('/coach/athletes')
        ? json(ROSTER)
        : ({ ok, json: async () => { throw new SyntaxError('Unexpected token <'); } } as unknown as Response))) as unknown as typeof fetch;
      const view = render(<StartOnPlan trackId="trk_9" />);
      await openAndChoose('ath-1');
      fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was confirmed; check the Development blocks page');
      expect(screen.queryByText(/already started|Nothing was written|is started/)).toBeNull();
      view.unmount();
    }
  });

  it('a result is shown beside the day it was sent with only: the day changed during the start does not carry it', async () => {
    const answer = heldStart();
    render(<StartOnPlan trackId="trk_9" />);
    await openAndChoose('ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    fireEvent.change(screen.getByLabelText('First day of the first block'), { target: { value: '2026-12-15' } });
    answer(json({ ...STARTED, created: false }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start on this plan' })).toBeEnabled());
    expect(screen.queryByText(/already started on this plan from this day/)).toBeNull();
    fireEvent.change(screen.getByLabelText('First day of the first block'), { target: { value: '2026-12-01' } });
    expect(screen.getByText('Test Athlete One was already started on this plan from this day. Nothing new was written.')).toBeInTheDocument();
    expect(JSON.parse(String(startCalls()[0][1]?.body)).starts_on).toBe('2026-12-01');
  });

  it('locks the first-day box while a start is running, so the answer cannot be hidden by editing it (36-F2)', async () => {
    let release: (response: Response) => void = () => {};
    global.fetch = jest.fn((url: string) =>
      url.endsWith('/coach/athletes')
        ? Promise.resolve(json(ROSTER))
        : new Promise<Response>((resolve) => { release = resolve; })) as unknown as typeof fetch;
    render(<StartOnPlan trackId="trk_1" />);
    await openAndChoose();
    fireEvent.click(screen.getByRole('button', { name: 'Start on this plan' }));
    await waitFor(() => expect(screen.getByLabelText('First day of the first block')).toBeDisabled());
    release(json(STARTED, true));
    await waitFor(() => expect(screen.getByLabelText('First day of the first block')).not.toBeDisabled());
  });
});
