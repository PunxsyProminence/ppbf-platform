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
    if (url === KEYS) return respond({ ok: true, keys: list, skillCodes: [] });
    return respond({ ok: true, windows: [] });
  }) as unknown as typeof fetch;
}

const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const pick = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
async function showList(runId: string | undefined = 'run-1') {
  await act(async () => { render(<BehaviourSampleWindow runId={runId} athleteId="ath-1" athleteName="Ada Reyes" />); });
  await press(/Watch a behaviour|Join on/);
}

test('a name nobody has spoken for says so; a coach says it, and the panel then shows it', async () => {
  serve();
  await showList();
  expect(screen.getByText(/^Drops the lead hand: nobody has said yet/)).toBeInTheDocument();
  expect(screen.getByLabelText('Better when it shows')).toHaveValue('');
  await pick('Better when it shows', 'decrease');
  await press('Save it');
  expect(sent).toEqual([{ method: 'PATCH', body: { behaviourKey: 'k_drop', improvementDirection: 'decrease' }, credentials: 'include' }]);
  expect(screen.getByText('Drops the lead hand: better when it shows less often.')).toBeInTheDocument();
  expect(screen.getByText('Saved.')).toBeInTheDocument();
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_drop');
});

test('it follows the name picked, and a stored direction can be changed', async () => {
  serve();
  await showList();
  await pick('Better when it shows', 'decrease');
  await pick('Behaviour', 'k_step');
  expect(screen.getByText('Steps out after the cross: better when it shows more often.')).toBeInTheDocument();
  // What was picked for the other name is not carried onto this one.
  expect(screen.getByLabelText('Better when it shows')).toHaveValue('');
  await pick('Better when it shows', 'decrease');
  await press('Change it');
  expect(sent.map((call) => call.body)).toEqual([{ behaviourKey: 'k_step', improvementDirection: 'decrease' }]);
  expect(screen.getByText('Steps out after the cross: better when it shows less often.')).toBeInTheDocument();
});

test.each([
  ['a refusal, as the server says it', () => respond({ ok: false, error: 'Say which way is better.' }, 400), 'Not saved: Say which way is better.'],
  ['a server error', () => respond({}, 500), 'It is not known whether that was saved. It is safe to save it again.'],
  ['no answer', () => Promise.reject(new Error('offline')), 'It is not known whether that was saved. It is safe to save it again.'],
])('%s is never shown as saved', async (_how, save, words) => {
  serve(undefined, save);
  await showList();
  await press('Save it');
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(screen.getByText(/nobody has said yet/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save it' })).toBeEnabled();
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
  expect(screen.queryByLabelText('Better when it shows')).toBeNull();
  serve([{ behaviour_key: 'k_drop', label: 'Drops the lead hand', status: 'active' }]);
  await showList();
  expect(screen.queryByLabelText('Better when it shows')).toBeNull();
});
