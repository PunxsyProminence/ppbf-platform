/**
 * @jest-environment jsdom
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import GymTvPanel, { describeRefusal, type GymTvPanelLiveRun } from './GymTvPanel';
import type { GymTvListItem } from '@/src/server/pilot/gymTvs';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

const LIST_URL = '/api/pilot/gym-tvs';
const ME = 'acct_coach_1';
const LIVE = { run_id: 'run_mine', show_on_wall: true };

function tv(overrides: Partial<GymTvListItem> = {}): GymTvListItem {
  return {
    tv_id: 'gymtv_1',
    tv_name: 'Ring wall',
    status: 'paired',
    created_by_account_id: ME,
    created_at: '2026-10-01T12:00:00.000Z',
    pair_code_expires_at: null,
    paired_at: '2026-10-01T12:05:00.000Z',
    last_seen_at: '2026-10-08T15:00:00.000Z',
    revoked_at: null,
    current_run_id: null,
    current_run_set_by_account_id: null,
    ...overrides,
  };
}

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

interface Call { url: string; method: string; body: Record<string, unknown> | null }
let calls: Call[];

type Handler = (call: Call) => Response | Promise<Response>;

/**
 * Records every request; the assertions live in the test bodies, never in the
 * double, where a failed expect would be swallowed by the panel's own catch
 * and read as "unavailable".
 */
function serve(handler: Handler) {
  calls = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
}

const listOf = (rows: GymTvListItem[]): Handler => (call) => {
  if (call.method === 'GET') return respond({ tvs: rows });
  throw new Error(`Unexpected ${call.method} ${call.url}`);
};

const gets = () => calls.filter((c) => c.method === 'GET');
const writes = () => calls.filter((c) => c.method !== 'GET');

interface PanelProps {
  liveRun?: GymTvPanelLiveRun | null;
  liveRunKnown?: boolean;
  coachAccountId?: string;
  onRunStale?: () => void;
  onTvsChanged?: () => void;
  sendsSessions?: boolean;
  tvSwitch?: { name: string; place: string };
}

function panel(props: PanelProps = {}) {
  return (
    <GymTvPanel
      liveRun={props.liveRun ?? null}
      liveRunKnown={props.liveRunKnown ?? true}
      coachAccountId={props.coachAccountId ?? ME}
      onRunStale={props.onRunStale}
      onTvsChanged={props.onTvsChanged}
      sendsSessions={props.sendsSessions}
      tvSwitch={props.tvSwitch}
    />
  );
}

function openPanel(props: PanelProps = {}) {
  const view = render(panel(props));
  fireEvent.click(screen.getByRole('button', { name: 'Open Gym TVs' }));
  return view;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('reads nothing until a coach opens it, then reads the list once', async () => {
  serve(listOf([]));
  render(panel());
  expect(global.fetch).not.toHaveBeenCalled();
  expect(screen.getByRole('region', { name: 'Gym TVs' }).getAttribute('data-surface')).toBe('kiosk');
  fireEvent.click(screen.getByRole('button', { name: 'Open Gym TVs' }));
  await screen.findByText('No TV is paired right now.');
  expect(calls).toEqual([{ url: LIST_URL, method: 'GET', body: null }]);
});

test('"Refresh the list" reads again and keeps the rows on screen while it does', async () => {
  let release: () => void = () => {};
  let reads = 0;
  serve(() => {
    reads += 1;
    if (reads === 1) return respond({ tvs: [tv()] });
    return new Promise<Response>((resolve) => {
      release = () => resolve(respond({ tvs: [tv({ tv_name: 'Ring wall (renamed)' })] }));
    });
  });
  openPanel();
  await screen.findByText('Ring wall');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh the list' }));
  // In flight: the old row is still there, the button says so and is disabled.
  expect(screen.getByText('Ring wall')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Refreshing...' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => release());
  await screen.findByText('Ring wall (renamed)');
  expect(gets()).toHaveLength(2);
});

test('lists every TV with its status, last seen and what it is showing', async () => {
  serve(
    listOf([
      tv({ tv_id: 'a', tv_name: 'Ring wall', current_run_id: 'run_mine', current_run_set_by_account_id: ME }),
      tv({ tv_id: 'b', tv_name: 'Bag row', current_run_id: 'run_other', current_run_set_by_account_id: 'acct_other' }),
      tv({ tv_id: 'c', tv_name: 'Lobby', status: 'pending', paired_at: null, last_seen_at: null, pair_code_expires_at: '2026-10-08T15:05:00.000Z' }),
      tv({ tv_id: 'd', tv_name: 'Old', status: 'expired', paired_at: null, last_seen_at: null }),
      tv({ tv_id: 'e', tv_name: 'Gone', status: 'disconnected', revoked_at: '2026-10-07T00:00:00.000Z' }),
      tv({ tv_id: 'f', tv_name: 'Odd', status: 'something_new' as GymTvListItem['status'] }),
    ]),
  );
  openPanel({ liveRun: LIVE });
  const list = await screen.findByRole('list', { name: 'Paired TVs' });
  const items = within(list).getAllByRole('listitem');
  expect(items).toHaveLength(6);
  expect(within(items[0]).getByText('PAIRED')).toBeTruthy();
  expect(within(items[0]).getByText('Showing your session')).toBeTruthy();
  expect(within(items[1]).getByText("Showing another coach's session")).toBeTruthy();
  expect(within(items[2]).getByText('WAITING FOR CODE')).toBeTruthy();
  expect(within(items[2]).getByText('Last seen: never')).toBeTruthy();
  expect(within(items[3]).getByText('CODE EXPIRED')).toBeTruthy();
  expect(within(items[4]).getByText('DISCONNECTED')).toBeTruthy();
  // A status this build does not know renders as unknown rather than throwing the dashboard down.
  expect(within(items[5]).getByText('UNKNOWN STATE')).toBeTruthy();
  // A disconnected TV has no controls at all; a pending one can only be disconnected.
  expect(within(items[4]).queryAllByRole('button')).toHaveLength(0);
  expect(within(items[2]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Disconnect Lobby']);
});

test('a TV that can show nothing says so and is set apart (issue 1792 item 8)', async () => {
  serve(
    listOf([
      tv({ tv_id: 'a', tv_name: 'Ring wall' }),
      tv({ tv_id: 'c', tv_name: 'Lobby', status: 'pending', paired_at: null, last_seen_at: null, pair_code_expires_at: '2026-10-08T15:05:00.000Z' }),
      tv({ tv_id: 'd', tv_name: 'Tablet', status: 'expired', paired_at: null, last_seen_at: null }),
      tv({ tv_id: 'e', tv_name: 'Gone', status: 'disconnected', revoked_at: '2026-10-07T00:00:00.000Z' }),
    ]),
  );
  openPanel({ liveRun: LIVE });
  const list = await screen.findByRole('list', { name: 'Paired TVs' });
  const items = within(list).getAllByRole('listitem');
  expect(items.map((item) => item.getAttribute('data-connected'))).toEqual([null, null, 'no', 'no']);
  expect(within(items[2]).getByText(/^Not connected: its code ran out/)).toBeTruthy();
  expect(within(items[3]).getByText(/^Not connected: it was disconnected/)).toBeTruthy();
  expect(within(items[0]).queryByText(/Not connected/)).toBeNull();
  expect(within(items[1]).queryByText(/Not connected/)).toBeNull();
});

test('with the account id unknown, a session on a TV is not called another coach\'s', async () => {
  serve(listOf([tv({ current_run_id: 'run_x', current_run_set_by_account_id: ME })]));
  openPanel({ liveRun: null, coachAccountId: '' });
  await screen.findByText('Showing a live session');
  expect(screen.queryByText(/another coach/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Take off TV/ })).toBeNull();
});

test('a session this coach sent gets a take-off even when it is not the dashboard\'s live run', async () => {
  serve((call) => {
    if (call.method === 'DELETE') return respond({ tv: tv() });
    return respond({ tvs: [tv({ current_run_id: 'run_earlier', current_run_set_by_account_id: ME })] });
  });
  openPanel({ liveRun: null });
  await screen.findByText('Showing a session you sent');
  fireEvent.click(screen.getByRole('button', { name: 'Take off TV Ring wall' }));
  await screen.findByText('Showing nothing');
  expect(writes()).toEqual([{ url: `${LIST_URL}/gymtv_1/session`, method: 'DELETE', body: null }]);
});

test('a failed list read says so rather than showing an empty gym', async () => {
  serve(() => respond({ error: 'Forbidden' }, 403));
  openPanel();
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('The TV list could not be read');
  expect(screen.queryByText('No TV is paired right now.')).toBeNull();
});

test('pairing posts the name, shows the code once, and refreshes the list', async () => {
  let minted = false;
  serve((call) => {
    if (call.method === 'POST') {
      minted = true;
      return respond({ tv: { tv_id: 'gymtv_new', tv_name: 'Ring wall', code: 'ABC234', expires_at: '2026-10-08T15:05:00.000Z' } }, 201);
    }
    return respond({ tvs: minted ? [tv({ tv_id: 'gymtv_new', status: 'pending', paired_at: null, last_seen_at: null })] : [] });
  });
  openPanel();
  await screen.findByText('No TV is paired right now.');

  const make = screen.getByRole('button', { name: 'Make a pairing code' }) as HTMLButtonElement;
  expect(make.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('TV name'), { target: { value: '  Ring wall ' } });
  expect(make.disabled).toBe(false);
  fireEvent.click(make);

  await screen.findByText('ABC234');
  expect(writes()).toEqual([{ url: LIST_URL, method: 'POST', body: { tv_name: '  Ring wall ' } }]);
  expect(screen.getByRole('group', { name: 'Pairing code for Ring wall: A B C 2 3 4' })).toBeTruthy();
  const note = screen.getByText(/Type this code on the TV/).textContent ?? '';
  expect(note).toContain('shown only this once');
  expect(note).toContain('stay on this screen until the TV is paired');
  await screen.findByText('WAITING FOR CODE');
  expect((screen.getByLabelText('TV name') as HTMLInputElement).value).toBe('');

  fireEvent.click(screen.getByRole('button', { name: 'Done, hide the code' }));
  expect(screen.queryByText('ABC234')).toBeNull();
  expect(screen.queryByRole('group', { name: /Pairing code/ })).toBeNull();
});

test('two taps on "Make a pairing code" mint one code', async () => {
  let release: () => void = () => {};
  serve((call) => {
    if (call.method === 'POST') {
      return new Promise<Response>((resolve) => {
        release = () => resolve(respond({ tv: { tv_id: 'n', tv_name: 'Lobby', code: 'QQQ222', expires_at: '2026-10-08T15:05:00.000Z' } }, 201));
      });
    }
    return respond({ tvs: [] });
  });
  openPanel();
  await screen.findByText('No TV is paired right now.');
  fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Lobby' } });
  const make = screen.getByRole('button', { name: 'Make a pairing code' });
  fireEvent.click(make);
  fireEvent.click(make);
  await act(async () => release());
  await screen.findByText('QQQ222');
  expect(writes()).toHaveLength(1);
});

test('a refused pairing is written on screen and no code is shown', async () => {
  serve((call) => (call.method === 'POST' ? respond({ error: 'TV_PAIR_CODE_RATE_LIMITED' }, 429) : respond({ tvs: [] })));
  openPanel();
  await screen.findByText('No TV is paired right now.');
  fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Lobby' } });
  fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('Too many codes in the last 10 minutes');
  expect(screen.queryByRole('group', { name: /Pairing code/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Done, hide the code' })).toBeNull();
  // Editing the name clears the old refusal.
  fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Lobby 2' } });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('TV_NAME_LENGTH and a server answer without a code are both written on screen', async () => {
  let attempt = 0;
  serve((call) => {
    if (call.method === 'POST') {
      attempt += 1;
      return attempt === 1 ? respond({ error: 'TV_NAME_LENGTH' }, 400) : respond({ tv: { tv_id: 'n', tv_name: 'x' } }, 201);
    }
    return respond({ tvs: [] });
  });
  openPanel();
  await screen.findByText('No TV is paired right now.');
  fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Lobby' } });
  fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
  await screen.findByText(/must be 1 to 60 characters/);
  fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
  await screen.findByText(/answered without a code/);
  expect(screen.queryByRole('group', { name: /Pairing code/ })).toBeNull();
});

test('a network failure while pairing says the outcome is unknown, not "no code was made"', async () => {
  serve((call) => {
    if (call.method === 'POST') throw new Error('offline');
    return respond({ tvs: [] });
  });
  openPanel();
  await screen.findByText('No TV is paired right now.');
  fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Lobby' } });
  fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('could not confirm whether a code was made');
});

test('disconnect asks once, and "Keep it connected" sends nothing', async () => {
  serve(listOf([tv()]));
  openPanel();
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect Ring wall' }));
  expect(screen.getByText(/Disconnect Ring wall\? It stops showing anything now/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Keep it connected' }));
  expect(screen.queryByText(/Disconnect Ring wall\?/)).toBeNull();
  expect(writes()).toEqual([]);
});

test('the disconnect confirm names another coach\'s session when one is on the TV', async () => {
  serve(listOf([tv({ current_run_id: 'run_other', current_run_set_by_account_id: 'acct_other' })]));
  openPanel({ liveRun: LIVE });
  await screen.findByText("Showing another coach's session");
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect Ring wall' }));
  expect(screen.getByText(/including the session another coach has on it/)).toBeTruthy();
});

test('confirming the disconnect posts to that TV and shows the server\'s row', async () => {
  serve((call) => {
    if (call.method === 'POST') {
      return respond({ tv: tv({ status: 'disconnected', revoked_at: '2026-10-08T15:10:00.000Z' }) });
    }
    return respond({ tvs: [tv()] });
  });
  openPanel();
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect Ring wall' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yes, disconnect it' }));
  await screen.findByText('DISCONNECTED');
  expect(writes()).toEqual([{ url: `${LIST_URL}/gymtv_1/disconnect`, method: 'POST', body: null }]);
  expect(screen.queryByText('PAIRED')).toBeNull();
});

test('a refused disconnect (TV_NOT_FOUND) is kept on screen even when the re-read drops the TV', async () => {
  let reads = 0;
  serve((call) => {
    if (call.method === 'POST') return respond({ error: 'TV_NOT_FOUND' }, 404);
    reads += 1;
    return respond({ tvs: reads === 1 ? [tv()] : [] });
  });
  openPanel();
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect Ring wall' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yes, disconnect it' }));
  await screen.findByText('No TV is paired right now.');
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('Ring wall: This TV is no longer listed');
  expect(screen.queryByText(/Disconnect Ring wall\?/)).toBeNull();
});

test('a refusal survives a re-read that fails', async () => {
  let reads = 0;
  serve((call) => {
    if (call.method === 'POST') return respond({ error: 'TV_IN_USE' }, 409);
    reads += 1;
    return reads === 1 ? respond({ tvs: [tv()] }) : respond({ error: 'boom' }, 500);
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByText(/The TV list could not be read/);
  const alerts = screen.getAllByRole('alert').map((a) => a.textContent ?? '');
  expect(alerts.some((t) => t.includes('Ring wall: This TV is in use by another coach'))).toBe(true);
});

test('without a live session there is no send control and the panel says why', async () => {
  serve(listOf([tv()]));
  openPanel({ liveRun: null });
  await screen.findByText('PAIRED');
  expect(screen.queryByRole('button', { name: /Send to TV/ })).toBeNull();
  expect(screen.getByText('Start a session to send it to a TV.')).toBeTruthy();
});

test('when the live run could not be read, the panel says so instead of "start a session"', async () => {
  serve(listOf([tv()]));
  openPanel({ liveRun: null, liveRunKnown: false });
  await screen.findByText('PAIRED');
  expect(screen.queryByText('Start a session to send it to a TV.')).toBeNull();
  expect(screen.getByText(/Whether you have a session in progress could not be checked/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Send to TV/ })).toBeNull();
});

test('"Send to TV" posts the live run id and the row shows the session', async () => {
  serve((call) => {
    if (call.method === 'POST') {
      return respond({ tv: tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME }) });
    }
    return respond({ tvs: [tv()] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByText('Showing your session');
  expect(writes()).toEqual([{ url: `${LIST_URL}/gymtv_1/session`, method: 'POST', body: { run_id: 'run_mine' } }]);
  // Now it is on the TV, the control flips to take-off.
  expect(screen.queryByRole('button', { name: 'Send to TV Ring wall' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Take off TV Ring wall' })).toBeTruthy();
  expect(mockSounds).toEqual(['card']);
});

test('two taps on "Send to TV" send once, and every control waits while it is in flight', async () => {
  let release: () => void = () => {};
  serve((call) => {
    if (call.method === 'POST') {
      return new Promise<Response>((resolve) => {
        release = () => resolve(respond({ tv: tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME }) }));
      });
    }
    return respond({ tvs: [tv(), tv({ tv_id: 'b', tv_name: 'Bag row' })] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('Bag row');
  const send = screen.getByRole('button', { name: 'Send to TV Ring wall' });
  fireEvent.click(send);
  fireEvent.click(send);
  expect((screen.getByRole('button', { name: 'Sending...' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Send to TV Bag row' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Disconnect Bag row' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => release());
  await screen.findByText('Showing your session');
  expect(writes()).toHaveLength(1);
  expect((screen.getByRole('button', { name: 'Send to TV Bag row' }) as HTMLButtonElement).disabled).toBe(false);
});

test('TV_IN_USE is answered as "in use by another coach" and the list is re-read', async () => {
  serve((call) => {
    if (call.method === 'POST') return respond({ error: 'TV_IN_USE' }, 409);
    return respond({ tvs: [tv({ current_run_id: 'run_other', current_run_set_by_account_id: 'acct_other' })] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText("Showing another coach's session");
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('This TV is in use by another coach');
  await waitFor(() => expect(gets()).toHaveLength(2));
});

test('a session with "Allow on a TV" off is refused in words, and the panel says so beforehand', async () => {
  serve((call) => (call.method === 'POST' ? respond({ error: 'SESSION_RUN_NOT_ON_TV' }, 409) : respond({ tvs: [tv()] })));
  openPanel({ liveRun: { run_id: 'run_mine', show_on_wall: false } });
  await screen.findByText('PAIRED');
  expect(screen.getByText(/"Allow on a TV" switch is off/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('Switch "Allow on a TV" on for your session first');
});

test('a run the server says is no longer live is written on screen and the dashboard is told to re-read it', async () => {
  const onRunStale = jest.fn();
  serve((call) => (call.method === 'POST' ? respond({ error: 'SESSION_RUN_NOT_LIVE' }, 409) : respond({ tvs: [tv()] })));
  openPanel({ liveRun: LIVE, onRunStale });
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByText(/Your session is no longer live/);
  expect(onRunStale).toHaveBeenCalledTimes(1);
});

test('SESSION_RUN_NOT_FOUND is written on screen and also tells the dashboard', async () => {
  const onRunStale = jest.fn();
  serve((call) => (call.method === 'POST' ? respond({ error: 'SESSION_RUN_NOT_FOUND' }, 404) : respond({ tvs: [tv()] })));
  openPanel({ liveRun: LIVE, onRunStale });
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByText(/Your session could not be found/);
  expect(onRunStale).toHaveBeenCalledTimes(1);
});

test('when the live run changes under an open list, the list is re-read', async () => {
  let reads = 0;
  serve(() => {
    reads += 1;
    return respond({ tvs: reads === 1 ? [tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME })] : [tv()] });
  });
  const view = openPanel({ liveRun: LIVE });
  await screen.findByText('Showing your session');
  view.rerender(panel({ liveRun: null }));
  await screen.findByText('Showing nothing');
  expect(gets()).toHaveLength(2);
  expect(screen.queryByRole('button', { name: /Take off TV/ })).toBeNull();
});

test('a live run change while the panel is closed reads nothing', () => {
  serve(listOf([]));
  const view = render(panel({ liveRun: LIVE }));
  view.rerender(panel({ liveRun: null }));
  expect(global.fetch).not.toHaveBeenCalled();
});

test('"Take off TV" sends DELETE and the row shows nothing', async () => {
  serve((call) => {
    if (call.method === 'DELETE') return respond({ tv: tv() });
    return respond({ tvs: [tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME })] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('Showing your session');
  fireEvent.click(screen.getByRole('button', { name: 'Take off TV Ring wall' }));
  await screen.findByText('Showing nothing');
  expect(writes()).toEqual([{ url: `${LIST_URL}/gymtv_1/session`, method: 'DELETE', body: null }]);
  expect(screen.getByRole('button', { name: 'Send to TV Ring wall' })).toBeTruthy();
  expect(mockSounds).toEqual([]);
});

test('a refused take-off is written under the TV', async () => {
  serve((call) => {
    if (call.method === 'DELETE') return respond({ error: 'TV_IN_USE' }, 409);
    return respond({ tvs: [tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME })] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('Showing your session');
  fireEvent.click(screen.getByRole('button', { name: 'Take off TV Ring wall' }));
  await screen.findByText(/This TV is in use by another coach/);
});

test('every other refusal is written under the TV it was about', async () => {
  serve((call) => {
    if (call.method === 'POST') return respond({ error: 'TV_NOT_PAIRED' }, 409);
    return respond({ tvs: [tv({ tv_id: 'a', tv_name: 'A' }), tv({ tv_id: 'b', tv_name: 'B' })] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('A');
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV B' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('This TV is not paired yet');
  const items = within(screen.getByRole('list', { name: 'Paired TVs' })).getAllByRole('listitem');
  expect(within(items[1]).getByRole('alert')).toBe(alert);
  expect(within(items[0]).queryByRole('alert')).toBeNull();
});

test('a sign-in that expired mid-action is said in words', async () => {
  serve((call) => (call.method === 'POST' ? respond({ error: 'Unauthorized: session expired' }, 401) : respond({ tvs: [tv()] })));
  openPanel({ liveRun: LIVE });
  await screen.findByText('PAIRED');
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByText(/Your sign-in has expired/);
});

test('a network failure on an action says the outcome is unknown and re-reads the list', async () => {
  let reads = 0;
  serve((call) => {
    if (call.method === 'DELETE') throw new Error('offline');
    reads += 1;
    return respond({ tvs: [reads === 1 ? tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME }) : tv()] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('Showing your session');
  fireEvent.click(screen.getByRole('button', { name: 'Take off TV Ring wall' }));
  await screen.findByText('Showing nothing');
  expect(screen.getByRole('alert').textContent).toContain('could not confirm whether it went through');
  expect(gets()).toHaveLength(2);
});

test('an action on one TV does not close the disconnect prompt open on another', async () => {
  serve((call) => {
    if (call.method === 'POST') return respond({ tv: tv({ tv_id: 'a', tv_name: 'A', current_run_id: 'run_mine', current_run_set_by_account_id: ME }) });
    return respond({ tvs: [tv({ tv_id: 'a', tv_name: 'A' }), tv({ tv_id: 'b', tv_name: 'B' })] });
  });
  openPanel({ liveRun: LIVE });
  await screen.findByText('B');
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect B' }));
  expect(screen.getByText(/Disconnect B\?/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send to TV A' }));
  await screen.findByText('Showing your session');
  expect(screen.getByText(/Disconnect B\?/)).toBeTruthy();
});

test('the refusal dictionary says the right sentence for every code the gym-tvs routes can answer', () => {
  const table: Array<[string, number, RegExp]> = [
    ['TV_IN_USE', 409, /in use by another coach/],
    ['TV_NOT_PAIRED', 409, /not paired yet/],
    ['TV_NOT_FOUND', 404, /no longer listed/],
    ['SESSION_RUN_NOT_ON_TV', 409, /Switch "Allow on a TV" on/],
    ['SESSION_RUN_NOT_LIVE', 409, /no longer live/],
    ['SESSION_RUN_NOT_FOUND', 404, /could not be found/],
    ['TV_NAME_REQUIRED', 400, /Give the TV a name/],
    ['TV_NAME_LENGTH', 400, /1 to 60 characters/],
    ['TV_PAIR_CODE_RATE_LIMITED', 429, /Too many codes/],
    ['Unauthorized: session expired', 401, /sign-in has expired/],
    ['Forbidden', 403, /not allowed to manage gym TVs/],
  ];
  for (const [code, status, expected] of table) {
    expect(describeRefusal(code, status)).toMatch(expected);
  }
  // An unknown code or a bare status is words, never the code or the number (UXB-09).
  expect(describeRefusal('SOMETHING_NEW', 409)).toBe('That did not go through. Nothing was changed. Try again.');
  // A 500 may have written: nothing is claimed about it.
  expect(describeRefusal(undefined, 500)).toBe('That did not go through. Check what the screen shows before trying again.');
});

/* OFF-02 (lane SH): the office's Gym Setup page shows this panel with
   sendsSessions false. Pairing, the list and disconnect work as on coach
   home; nothing sends or takes off a session, and no line speaks of the
   viewer's own session. */
describe('on the office Gym Setup page (sendsSessions false)', () => {
  const office = { liveRun: null, liveRunKnown: true, coachAccountId: '', sendsSessions: false } as const;

  test('lists TVs with no send or take-off control and no live-session lines', async () => {
    serve(listOf([
      tv({ tv_id: 'a', tv_name: 'Ring wall', current_run_id: 'run_other', current_run_set_by_account_id: 'acct_other' }),
      tv({ tv_id: 'b', tv_name: 'Bag row' }),
    ]));
    openPanel(office);
    const list = await screen.findByRole('list', { name: 'Paired TVs' });
    const items = within(list).getAllByRole('listitem');
    expect(within(items[0]).getByText('Showing a live session')).toBeTruthy();
    expect(within(items[0]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Disconnect Ring wall']);
    expect(within(items[1]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Disconnect Bag row']);
    expect(screen.queryByRole('button', { name: /Send to TV|Take off TV/ })).toBeNull();
    expect(screen.queryByText('Start a session to send it to a TV.')).toBeNull();
    expect(screen.queryByText(/Whether you have a session in progress/)).toBeNull();
    expect(screen.queryByText(/Allow on a TV|Show on TV/)).toBeNull();
    expect(screen.queryByText(/your session|your live session/i)).toBeNull();
  });

  test('even holding a live run, it offers no send (the office has none to send)', async () => {
    serve(listOf([tv()]));
    openPanel({ ...office, liveRun: LIVE });
    await screen.findByText('PAIRED');
    expect(screen.queryByRole('button', { name: /Send to TV/ })).toBeNull();
  });

  test('a TV showing a session it set is still not offered a take-off', async () => {
    serve(listOf([tv({ current_run_id: 'run_x', current_run_set_by_account_id: ME })]));
    openPanel({ ...office, coachAccountId: ME });
    await screen.findByText('PAIRED');
    expect(screen.queryByRole('button', { name: /Take off TV/ })).toBeNull();
  });

  test('pairing works and shows the code', async () => {
    serve((call) => {
      if (call.method === 'POST') {
        return respond({ tv: { tv_id: 'gymtv_new', tv_name: 'Lobby', code: 'ABC234', expires_at: '2026-10-08T15:05:00.000Z' } }, 201);
      }
      return respond({ tvs: [] });
    });
    openPanel(office);
    await screen.findByText('No TV is paired right now.');
    fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Lobby' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
    await screen.findByText('ABC234');
    expect(writes()).toEqual([{ url: LIST_URL, method: 'POST', body: { tv_name: 'Lobby' } }]);
  });

  test('the disconnect confirm says "a coach", not "another coach"', async () => {
    serve(listOf([tv({ current_run_id: 'run_other', current_run_set_by_account_id: 'acct_other' })]));
    openPanel(office);
    await screen.findByText('PAIRED');
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect Ring wall' }));
    expect(screen.getByText(/including the session a coach has on it/)).toBeTruthy();
    expect(screen.queryByText(/another coach/)).toBeNull();
  });

  test('the closed panel speaks of pairing, not of the viewer\'s session', () => {
    render(panel(office));
    expect(screen.getByText("Pair the gym's TVs and see which are connected. Coaches put a live session on a TV from the coach workspace.")).toBeTruthy();
  });
});

test('coach home is unchanged: the closed panel still offers to put your live session on a TV', () => {
  render(panel());
  expect(screen.getByText("Pair the gym's TVs, see which are connected, and put your live session on one.")).toBeTruthy();
});

// Lane U2-6a (Overwatch Q10 = A): on the class screen the console's TV status reads the TVs again
// after each action here, whatever the answer -- a refused or unanswered one may have changed them.
test('onTvsChanged is called once after a send, once after a refused take-off, and never by reading the list', async () => {
  let refuse = false;
  serve((call) => {
    if (call.method !== 'GET') {
      return refuse
        ? respond({ error: 'TV_IN_USE' }, 409)
        : respond({ tv: tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME }) });
    }
    return respond({ tvs: [tv()] });
  });
  const onTvsChanged = jest.fn();
  openPanel({ liveRun: LIVE, onTvsChanged });
  await screen.findByText('PAIRED');
  expect(onTvsChanged).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
  await screen.findByText('Showing your session');
  expect(onTvsChanged).toHaveBeenCalledTimes(1);

  refuse = true;
  fireEvent.click(screen.getByRole('button', { name: 'Take off TV Ring wall' }));
  await screen.findByText(/This TV is in use by another coach/);
  expect(onTvsChanged).toHaveBeenCalledTimes(2);
});

// Lane U2-6a: on the class screen the switch is "Allow on a TV", above the panel; the panel names
// that one and its place ("above"), never the coach home's place under Today's Session.
test('the switch-off line and the not-on-TV refusal name the switch on the screen the panel is on', async () => {
  serve((call) => (call.method === 'POST' ? respond({ error: 'SESSION_RUN_NOT_ON_TV' }, 409) : respond({ tvs: [tv()] })));
  openPanel({ liveRun: { run_id: 'run_mine', show_on_wall: false }, tvSwitch: { name: 'Allow on a TV', place: 'above' } });
  await screen.findByText('PAIRED');
  expect(screen.getByText('Your session\'s "Allow on a TV" switch is off. Switch it on above before sending.')).toBeTruthy();
  expect(screen.queryByText(/Show on TV|Today's Session/)).toBeNull();
});

test('on the coach home (the default) the panel names "Allow on a TV" under Today\'s Session', async () => {
  serve(listOf([tv()]));
  openPanel({ liveRun: { run_id: 'run_mine', show_on_wall: false } });
  await screen.findByText('PAIRED');
  expect(screen.getByText('Your session\'s "Allow on a TV" switch is off. Switch it on under Today\'s Session before sending.')).toBeTruthy();
  expect(screen.queryByText(/Show on TV/)).toBeNull();
});

test('describeRefusal words the not-on-TV refusal with the switch it is given', () => {
  expect(describeRefusal('SESSION_RUN_NOT_ON_TV', 409, { name: 'Allow on a TV' })).toBe('Switch "Allow on a TV" on for your session first, then send it.');
  expect(describeRefusal('SESSION_RUN_NOT_ON_TV', 409)).toBe('Switch "Allow on a TV" on for your session first, then send it.');
});

// WEEKONE-1 PR b: while a pairing code is on screen, the list is re-read quietly every 5 seconds,
// so a TV that has paired shows as paired without a Refresh.
describe('the list re-reads itself while a pairing code is open (WEEKONE-1 PR b)', () => {
  const NOW = new Date('2026-12-14T15:00:00.000Z');
  const CODE = { tv_id: 'gymtv_new', tv_name: 'Ring wall', code: 'ABC234', expires_at: '2026-12-14T15:05:00.000Z' };
  const waiting = () => tv({ tv_id: 'gymtv_new', status: 'pending', paired_at: null, last_seen_at: null });
  const paired = () => tv({ tv_id: 'gymtv_new', status: 'paired', last_seen_at: '2026-12-14T15:00:04.000Z' });

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });

  /** Lets every pending promise settle (fetch doubles, setState). */
  const flush = async () => {
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
  };
  const fiveSeconds = async (times = 1) => {
    for (let i = 0; i < times; i += 1) {
      await act(async () => {
        jest.advanceTimersByTime(5000);
      });
      await flush();
    }
  };

  /** Serves the POST that mints, then each GET from `reads` in turn (the last one repeats). */
  function serveReads(reads: Array<() => Response | Promise<Response>>, onAction?: Handler) {
    let n = 0;
    serve((call) => {
      if (call.method === 'POST' && call.url === LIST_URL) return respond({ tv: CODE }, 201);
      if (call.method !== 'GET') {
        if (onAction) return onAction(call);
        throw new Error(`Unexpected ${call.method} ${call.url}`);
      }
      const read = reads[Math.min(n, reads.length - 1)];
      n += 1;
      return read();
    });
  }

  async function mint(props: PanelProps = {}) {
    openPanel(props);
    await flush();
    fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Ring wall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
    await flush();
    expect(screen.getByText('ABC234')).toBeTruthy();
  }

  test('a TV that pairs shows as paired within 5 seconds: the code comes off and the panel says so', async () => {
    serveReads([
      () => respond({ tvs: [] }),
      () => respond({ tvs: [waiting()] }),
      () => respond({ tvs: [paired()] }),
    ]);
    await mint({ liveRun: LIVE });
    expect(screen.getByText('WAITING FOR CODE')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send to TV Ring wall' })).toBeNull();
    expect(gets()).toHaveLength(2);

    await fiveSeconds();
    expect(gets()).toHaveLength(3);
    // Quiet: no "Refreshing..." at any point.
    expect(screen.queryByText('Refreshing...')).toBeNull();
    expect(screen.queryByText('ABC234')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Ring wall is paired.');
    expect(screen.getByRole('button', { name: 'Send to TV Ring wall' })).toBeTruthy();

    // Paired: the reading stops.
    await fiveSeconds(3);
    expect(gets()).toHaveLength(3);
  });

  test('no quiet read while the page is hidden; one as soon as it shows again', async () => {
    serveReads([() => respond({ tvs: [] }), () => respond({ tvs: [waiting()] })]);
    await mint();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await fiveSeconds(3);
    expect(gets()).toHaveLength(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    expect(gets()).toHaveLength(3);
  });

  test('the reads stop when the coach hides the code, and when the panel goes', async () => {
    serveReads([() => respond({ tvs: [] }), () => respond({ tvs: [waiting()] })]);
    const view = await (async () => {
      const v = openPanel();
      await flush();
      fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Ring wall' } });
      fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
      await flush();
      return v;
    })();
    await fiveSeconds();
    expect(gets()).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Done, hide the code' }));
    await fiveSeconds(3);
    expect(gets()).toHaveLength(3);

    // A new code starts the reading again; unmounting the panel ends it.
    fireEvent.change(screen.getByLabelText('TV name'), { target: { value: 'Ring wall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a pairing code' }));
    await flush();
    const afterSecondCode = gets().length;
    view.unmount();
    await fiveSeconds(3);
    expect(gets()).toHaveLength(afterSecondCode);
  });

  test('the reads stop once the code has run out', async () => {
    serveReads([() => respond({ tvs: [] }), () => respond({ tvs: [waiting()] })]);
    await mint();
    await fiveSeconds(); // 15:00:05
    const before = gets().length;
    await act(async () => {
      jest.setSystemTime(new Date('2026-12-14T15:05:00.000Z'));
    });
    await fiveSeconds(3);
    expect(gets()).toHaveLength(before);
  });

  test('a failed quiet read keeps the rows, and says beside the Send button that they may be out of date', async () => {
    serveReads([
      () => respond({ tvs: [] }),
      () => respond({ tvs: [tv(), waiting()] }),
      () => respond({ error: 'INTERNAL' }, 500),
      () => respond({ tvs: [tv(), waiting()] }),
    ]);
    await mint({ liveRun: LIVE });
    await fiveSeconds();
    // The rows are still there, and each row says so beside its buttons.
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    const row = screen.getByRole('button', { name: 'Send to TV Ring wall' }).closest('li') as HTMLElement;
    expect(within(row).getByText(/Could not re-read the TV list\. These rows may be out of date\./)).toBeTruthy();
    expect(screen.queryByText('The TV list could not be read. TVs may be paired that are not shown here.')).toBeNull();
    // The next good read takes the line away.
    await fiveSeconds();
    expect(screen.queryByText(/These rows may be out of date/)).toBeNull();
  });

  test('a dropped connection on a quiet read also keeps the rows and says so', async () => {
    serveReads([
      () => respond({ tvs: [] }),
      () => respond({ tvs: [waiting()] }),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ]);
    await mint();
    await fiveSeconds();
    expect(screen.getByText('WAITING FOR CODE')).toBeTruthy();
    expect(screen.getByText(/These rows may be out of date/)).toBeTruthy();
  });

  test.each([401, 403])('a quiet read answered %s stops the reading and leaves the line', async (status) => {
    serveReads([
      () => respond({ tvs: [] }),
      () => respond({ tvs: [waiting()] }),
      () => respond({ error: 'UNAUTHENTICATED' }, status),
    ]);
    await mint();
    await fiveSeconds();
    expect(gets()).toHaveLength(3);
    expect(screen.getByText(/These rows may be out of date/)).toBeTruthy();
    await fiveSeconds(5);
    expect(gets()).toHaveLength(3);
  });

  test('an older answer arriving after a newer one does not replace it', async () => {
    let releaseSlow: () => void = () => {};
    serveReads([
      () => respond({ tvs: [] }),
      () => respond({ tvs: [waiting()] }),
      // The first quiet read hangs, so the coach presses Refresh; that newer read answers first.
      () => new Promise<Response>((resolve) => {
        releaseSlow = () => resolve(respond({ tvs: [waiting()] }));
      }),
      () => respond({ tvs: [waiting(), tv({ tv_id: 'gymtv_2', tv_name: 'Bag wall' })] }),
    ]);
    await mint();
    await fiveSeconds();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh the list' }));
    await flush();
    expect(screen.getByText('Bag wall')).toBeTruthy();
    await act(async () => releaseSlow());
    await flush();
    expect(screen.getByText('Bag wall')).toBeTruthy();
  });

  test('a quiet read out while an action answers does not replace the row the action changed', async () => {
    let releaseQuiet: () => void = () => {};
    serveReads(
      [
        () => respond({ tvs: [] }),
        () => respond({ tvs: [tv(), waiting()] }),
        // The quiet read leaves before the send and answers after it, with the old row.
        () => new Promise<Response>((resolve) => {
          releaseQuiet = () => resolve(respond({ tvs: [tv(), waiting()] }));
        }),
      ],
      () => respond({ tv: tv({ current_run_id: 'run_mine', current_run_set_by_account_id: ME }) }),
    );
    await mint({ liveRun: LIVE });
    await fiveSeconds();
    fireEvent.click(screen.getByRole('button', { name: 'Send to TV Ring wall' }));
    await flush();
    expect(screen.getByText('Showing your session')).toBeTruthy();
    await act(async () => releaseQuiet());
    await flush();
    expect(screen.getByText('Showing your session')).toBeTruthy();
  });
});
