/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import BehaviourSampleWindow from './BehaviourSampleWindow';

// Saying which way is better for a name already on the list (SIA-22), from the window panel that lists it. Who may
// say it is the route's to decide (app/api/pilot/coach/behaviour-keys/route.test.ts).

const KEYS = '/api/pilot/coach/behaviour-keys';
const UNSAID = { behaviour_key: 'k_drop', label: 'Drops the lead hand', status: 'active', improvement_direction: null };
const SKILL = { behaviour_key: 'k_step', label: 'Steps out after the cross', status: 'active', improvement_direction: 'increase' };

const respond = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as Response;
let sent: Array<{ method: string; body: unknown; credentials?: string }>;

/** The routes as the screen sees them: a saved direction is on the list from the next read. */
function serve(names: Array<Record<string, unknown>> = [UNSAID, SKILL], save?: () => Response | Promise<Response>) {
  sent = [];
  let list = names;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === KEYS && init?.method) {
      const body = JSON.parse(String(init.body)) as { behaviourKey: string; improvementDirection: string };
      sent.push({ method: init.method, body, credentials: init.credentials });
      if (save) return save();
      list = list.map((name) => (name.behaviour_key === body.behaviourKey ? { ...name, improvement_direction: body.improvementDirection } : name));
      return respond({ ok: true, key: list.find((name) => name.behaviour_key === body.behaviourKey) });
    }
    if (url === KEYS) return respond({ ok: true, keys: list, skillCodes: ['SK-JAB-01'] });
    return respond({ ok: true, windows: [] });
  }) as unknown as typeof fetch;
}

const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const picker = (name = 'Drops the lead hand') => screen.getByLabelText(`Better when it shows (${name})`);
const say = (value: string, name?: string) => act(async () => { fireEvent.change(picker(name), { target: { value } }); });
const pick = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
async function showList(runId: string | undefined = 'run-1') {
  await act(async () => { render(<BehaviourSampleWindow runId={runId} athleteId="ath-1" athleteName="Ada Reyes" />); });
  await press(/Watch a behaviour|Join on/);
}

test('a name nobody has spoken for says so; a coach says it, and the panel then shows it', async () => {
  serve();
  await showList();
  expect(screen.getByText(/^Drops the lead hand: nobody has said yet/)).toBeInTheDocument();
  expect(picker()).toHaveValue('');
  await say('decrease');
  await press('Save it');
  expect(sent).toEqual([{ method: 'PATCH', body: { behaviourKey: 'k_drop', from: null, improvementDirection: 'decrease' }, credentials: 'include' }]);
  expect(screen.getByText('Drops the lead hand: better when it shows less often.')).toBeInTheDocument();
  expect(screen.getByText('Saved.')).toBeInTheDocument();
  expect(picker()).toHaveValue('');
  // A new pick is not saved yet, so the last save's word goes.
  await say('increase');
  expect(screen.queryByText('Saved.')).toBeNull();
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_drop');
});

test('it follows the name picked, and a stored direction can be changed', async () => {
  serve();
  await showList();
  await say('decrease');
  await pick('Behaviour', 'k_step');
  expect(screen.getByText('Steps out after the cross: better when it shows more often.')).toBeInTheDocument();
  // What was picked for the other name is not carried onto this one.
  expect(picker('Steps out after the cross')).toHaveValue('');
  await say('decrease', 'Steps out after the cross');
  await press('Change it');
  expect(sent.map((call) => call.body)).toEqual([{ behaviourKey: 'k_step', from: 'increase', improvementDirection: 'decrease' }]);
  expect(screen.getByText('Steps out after the cross: better when it shows less often.')).toBeInTheDocument();
});

const UNCONFIRMED = 'Drops the lead hand: what is stored is not known just now.';
function expectUnconfirmed() {
  expect(screen.getByText(UNCONFIRMED)).toBeInTheDocument();
  expect(screen.queryByText(/^Drops the lead hand: (nobody has said yet|better when)/)).toBeNull();
  expect(screen.queryByLabelText(/^Better when it shows/)).toBeNull();
  expect(screen.queryByRole('button', { name: /^(Save|Change) it$/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Read it again' })).toBeInTheDocument();
}

test('a plain refusal is shown as the server says it: nothing was stored, so what is shown still stands', async () => {
  serve(undefined, () => respond({ ok: false, error: 'Say which way is better.' }, 400));
  await showList();
  await press('Save it');
  expect(screen.getByText('Not saved: Say which way is better.')).toBeInTheDocument();
  expect(screen.getByText(/nobody has said yet/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save it' })).toBeEnabled();
});

test.each([
  ['a server error', () => respond({}, 500)],
  ['no answer', () => Promise.reject(new Error('offline'))],
  ['a success with no name in it', () => respond({ ok: true })],
  ['a success that does not say which way', () => respond({ ok: true, key: { behaviour_key: 'k_drop', label: 'x', status: 'active' } })],
  ['a success about another name', () => respond({ ok: true, key: SKILL })],
])('after %s it is not known what is stored: nothing is shown as stored or can be saved until a read succeeds', async (_how, save) => {
  serve(undefined, save);
  await showList();
  await say('decrease');
  await press('Save it');
  expect(screen.getByText('It is not known whether that was saved. Read it again to see what is stored.')).toBeInTheDocument();
  expectUnconfirmed();
  await press('Read it again');
  expect(screen.getByText(/^Drops the lead hand: nobody has said yet/)).toBeInTheDocument();
  expect(screen.queryByText(/It is not known whether/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Save it' })).toBeEnabled();
});

test.each([[401], [403], [404], [409]])('a %i makes what is shown unconfirmed at once, while the list is still being read again', async (status) => {
  serve(undefined, () => respond({ ok: false, error: 'No.' }, status));
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === KEYS && !init?.method) {
      reads += 1;
      if (reads > 1) return new Promise<Response>(() => {});
    }
    return answered(input, init);
  }) as unknown as typeof fetch;
  await showList();
  await say('decrease');
  await press('Save it');
  expect(reads).toBe(2);
  expect(screen.getByText('Not saved: No.')).toBeInTheDocument();
  expectUnconfirmed();
});

test('while it is saving, nothing else on the panel can be sent', async () => {
  let answer: (response: Response) => void = () => {};
  serve(undefined, () => new Promise<Response>((resolve) => { answer = resolve; }));
  await showList();
  await press('Save it');
  await press('Save it');
  expect(sent).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Open the window' })).toBeDisabled();
  expect(screen.getByLabelText('Behaviour')).toBeDisabled();
  await act(async () => answer(respond({}, 500)));
  expect(screen.getByRole('button', { name: 'Open the window' })).toBeEnabled();
});

test('it is not offered to a coach who only joins, or for a name whose direction was not read', async () => {
  serve();
  await act(async () => { render(<BehaviourSampleWindow athleteId="ath-1" athleteName="Ada Reyes" />); });
  await press(/^Join on/);
  expect(screen.queryByLabelText(/^Better when it shows/)).toBeNull();
  serve([{ behaviour_key: 'k_drop', label: 'Drops the lead hand', status: 'active' }]);
  await showList();
  expect(screen.queryByLabelText(/^Better when it shows/)).toBeNull();
});

test('the words mean what is stored: less often is decrease, more often is increase', async () => {
  serve();
  await showList();
  const options = Array.from((picker() as HTMLSelectElement).options).map((option) => [option.value, option.textContent]);
  expect(options).toEqual([['', 'Pick one'], ['decrease', 'Less often (a fault)'], ['increase', 'More often (a skill)']]);
});

test('an answer another coach gave since is not overwritten: the refusal is shown and the list says what they said', async () => {
  const words = 'Not changed: someone has since said it is better when it shows more often.';
  let stored: string | null = null;
  serve([UNSAID], () => { stored = 'increase'; return respond({ ok: false, error: words }, 409); });
  const answered = global.fetch;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input) === KEYS && !init?.method
    ? Promise.resolve(respond({ ok: true, keys: [{ ...UNSAID, improvement_direction: stored }], skillCodes: [] })) : answered(input, init))) as unknown as typeof fetch;
  await showList();
  await say('decrease');
  await press('Save it');
  expect(screen.getByText(`Not saved: ${words}`)).toBeInTheDocument();
  expect(screen.getByText('Drops the lead hand: better when it shows more often.')).toBeInTheDocument();
});

test('when the list cannot be read after a refusal, the old answer is not shown as stored; reading it again shows the new one', async () => {
  const words = 'Not changed: someone has since said it is better when it shows more often.';
  serve([UNSAID], () => respond({ ok: false, error: words }, 409));
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== KEYS || init?.method) return answered(input, init);
    reads += 1;
    if (reads === 2) return Promise.resolve(respond({}, 500));
    if (reads === 3) return Promise.reject(new Error('offline'));
    return Promise.resolve(respond({ ok: true, keys: [{ ...UNSAID, improvement_direction: reads === 1 ? null : 'increase' }], skillCodes: [] }));
  }) as unknown as typeof fetch;
  await showList();
  await say('decrease');
  await press('Save it');
  expect(screen.getByText(`Not saved: ${words}`)).toBeInTheDocument();
  expectUnconfirmed();
  await press('Read it again');
  expectUnconfirmed();
  await press('Read it again');
  expect(screen.getByText('Drops the lead hand: better when it shows more often.')).toBeInTheDocument();
  expect(picker()).toBeEnabled();
  expect(reads).toBe(4);
});

test('the picker is described by what is stored', async () => {
  serve();
  await showList();
  await pick('Behaviour', 'k_step');
  expect(picker('Steps out after the cross')).toHaveAccessibleDescription('Steps out after the cross: better when it shows more often.');
});

test('the same words under two skills are told apart', async () => {
  serve([{ ...UNSAID, skill_id: 'SK-JAB-01' }]);
  await showList();
  expect(screen.getByText(/^Drops the lead hand \(SK-JAB-01\): nobody has said yet/)).toBeInTheDocument();
});

test('a save that lands after the panel was hidden and opened again shows on it, and moves no pick', async () => {
  let land: () => void = () => {};
  serve([UNSAID, SKILL], () => new Promise<Response>((resolve) => { land = () => resolve(respond({ ok: true, key: { ...UNSAID, improvement_direction: 'decrease' } })); }));
  const answered = global.fetch;
  let names = [UNSAID, SKILL] as Array<Record<string, unknown>>;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input) === KEYS && !init?.method
    ? Promise.resolve(respond({ ok: true, keys: names, skillCodes: [] })) : answered(input, init))) as unknown as typeof fetch;
  await showList();
  await say('decrease');
  await press('Save it');
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await pick('Behaviour', 'k_step');
  names = [{ ...UNSAID, improvement_direction: 'decrease' }, SKILL];
  await act(async () => land());
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_step');
  await pick('Behaviour', 'k_drop');
  expect(screen.getByText('Drops the lead hand: better when it shows less often.')).toBeInTheDocument();
});

test('when the read after a save fails, the saved name stays where it was on the list', async () => {
  serve();
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === KEYS && !init?.method) {
      reads += 1;
      if (reads > 1) return Promise.resolve(respond({}, 500));
    }
    return answered(input, init);
  }) as unknown as typeof fetch;
  await showList();
  await say('decrease');
  await press('Save it');
  expect(screen.getByText('Drops the lead hand: better when it shows less often.')).toBeInTheDocument();
  expect(Array.from((screen.getByLabelText('Behaviour') as HTMLSelectElement).options).map((option) => option.value)).toEqual(['k_drop', 'k_step']);
});

test('no direction is saved while a join is out', async () => {
  const row = { window_id: 'w', athlete_id: 'ath-1', behaviour_key: 'k_step', context_kind: 'context', context_id: 'session', task_constraint: 'controlled', chances: 10, closed_at: null };
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    if (String(input) === KEYS) return Promise.resolve(respond({ ok: true, keys: [UNSAID, SKILL], skillCodes: [] }));
    if (String(input).endsWith('?open=gym')) return Promise.resolve(respond({ ok: true, windows: [row] }));
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  await showList();
  await press(/^Join:/);
  expect(screen.getByRole('button', { name: 'Save it' })).toBeDisabled();
});

test('a save whose answer is lost while the reopened list is being read leaves that list unconfirmed', async () => {
  let lose: () => void = () => {};
  let land: (response: Response) => void = () => {};
  serve(undefined, () => new Promise<Response>((_resolve, reject) => { lose = () => reject(new Error('offline')); }));
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === KEYS && !init?.method) {
      reads += 1;
      if (reads === 2) return new Promise<Response>((resolve) => { land = resolve; });
    }
    return answered(input, init);
  }) as unknown as typeof fetch;
  await showList();
  await say('decrease');
  await press('Save it');
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await act(async () => lose());
  await act(async () => land(respond({ ok: true, keys: [UNSAID, SKILL], skillCodes: [] })));
  expectUnconfirmed();
  await press('Read it again');
  expect(screen.getByText(/^Drops the lead hand: nobody has said yet/)).toBeInTheDocument();
});

test('the saved row is shown as stored as soon as the server answers with it, before the list is read again', async () => {
  serve();
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === KEYS && !init?.method) {
      reads += 1;
      if (reads > 1) return new Promise<Response>(() => {});
    }
    return answered(input, init);
  }) as unknown as typeof fetch;
  await showList();
  await say('decrease');
  await press('Save it');
  expect(screen.getByText('Drops the lead hand: better when it shows less often.')).toBeInTheDocument();
});
