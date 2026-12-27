/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import BehaviourSampleWindow from './BehaviourSampleWindow';

// Retiring a behaviour name (SIA-01), from the window panel that lists it. Who may retire one, and when it is
// refused, is the route's and the writer's to decide (app/api/pilot/coach/behaviour-keys/route.test.ts).

const KEYS = '/api/pilot/coach/behaviour-keys';
const DROP = { behaviour_key: 'k_drop', label: 'Drops the lead hand', skill_id: 'SK-JAB-01', status: 'active', improvement_direction: 'decrease' };
const STEP = { behaviour_key: 'k_step', label: 'Steps out after the cross', skill_id: 'SK-CROSS-01', status: 'active', improvement_direction: 'increase' };
const UNKNOWN = 'It is not known whether the name was retired. Trying again is safe.';

const respond = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as Response;
let sent: Array<{ method: string; body: unknown; credentials?: string }>;
let listReads: number;

/** The routes as the screen sees them: a retired name is retired from the next read. */
function serve(options: {
  names?: Array<Record<string, unknown>>;
  save?: () => Response | Promise<Response>;
  reread?: () => Response | Promise<Response>;
  open?: () => Response;
} = {}) {
  sent = [];
  listReads = 0;
  let list = options.names ?? [DROP, STEP];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === KEYS && init?.method) {
      const body = JSON.parse(String(init.body)) as { behaviourKey: string };
      sent.push({ method: init.method, body, credentials: init.credentials });
      if (options.save) return options.save();
      list = list.map((name) => (name.behaviour_key === body.behaviourKey ? { ...name, status: 'retired' } : name));
      return respond({ ok: true, key: list.find((name) => name.behaviour_key === body.behaviourKey) });
    }
    if (url === KEYS) {
      listReads += 1;
      if (listReads > 1 && options.reread) return options.reread();
      return respond({ ok: true, keys: list, skillCodes: ['SK-JAB-01'] });
    }
    if (init?.method === 'POST' && options.open) return options.open();
    return respond({ ok: true, windows: [] });
  }) as unknown as typeof fetch;
}

const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const picker = () => screen.getByLabelText('Behaviour');
const offered = () => Array.from((picker() as HTMLSelectElement).options).map((option) => option.value);
const pick = (value: string) => act(async () => { fireEvent.change(picker(), { target: { value } }); });
const retireIt = async () => {
  await press(/^Retire this name/);
  await press(/^Yes, retire it/);
};
async function showList(runId: string | undefined = 'run-1') {
  await act(async () => { render(<BehaviourSampleWindow runId={runId} athleteId="ath-1" athleteName="Ada Reyes" />); });
  await press(/Watch a behaviour|Join on/);
}

test('asked twice: the question names the name and what stops, and only the yes sends it', async () => {
  serve();
  await showList();
  await press('Retire this name (Drops the lead hand (SK-JAB-01))');
  expect(screen.getByText('Retire Drops the lead hand (SK-JAB-01) for the whole gym? No new window, tap or report can be filed under it, and filed reports cannot be corrected. Reports already filed are kept. Test plans that name it stay active and can still be started, but get no new reports on it. This cannot be undone. Adding the same words again makes a new name with no reports.')).toBeInTheDocument();
  await press(/^Keep it/);
  expect(screen.queryByRole('button', { name: /^Yes, retire it/ })).toBeNull();
  expect(sent).toEqual([]);
});

test('the question is about one name: picking another puts it away, and picking it back does not bring it', async () => {
  serve();
  await showList();
  await press(/^Retire this name/);
  await pick('k_step');
  expect(screen.queryByRole('button', { name: /^Yes, retire it/ })).toBeNull();
  await pick('k_drop');
  expect(screen.queryByRole('button', { name: /^Yes, retire it/ })).toBeNull();
});

test('retired: it leaves the picker, the other name is picked, and the panel says which went', async () => {
  serve();
  await showList();
  await retireIt();
  expect(sent).toEqual([{ method: 'PATCH', body: { behaviourKey: 'k_drop', status: 'retired' }, credentials: 'include' }]);
  expect(offered()).toEqual(['k_step']);
  expect(picker()).toHaveValue('k_step');
  expect(screen.getByText('Retired: Drops the lead hand')).toBeInTheDocument();
  expect(listReads).toBe(2);
});

test('the last name retired: nothing is left to open a window on, and the answer stays on screen', async () => {
  serve({ names: [DROP] });
  await showList();
  await retireIt();
  expect(screen.getByText('This gym has no active behaviour name yet, so a window cannot be opened.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Retire this name/ })).toBeNull();
  expect(screen.getByText('Retired: Drops the lead hand')).toBeInTheDocument();
});

test.each([
  ['cannot be read', () => Promise.reject(new Error('offline'))],
  ['is refused', () => respond({}, 500)],
])('a retire that lands takes the name off the picker even when the list then %s', async (_how, reread) => {
  serve({ reread });
  await showList();
  await retireIt();
  expect(offered()).toEqual(['k_step']);
  expect(picker()).toHaveValue('k_step');
  expect(screen.getByText('Retired: Drops the lead hand')).toBeInTheDocument();
});

test('a refusal is shown as the server says it, the name stays, and under another name the words say which', async () => {
  serve({ save: () => respond({ ok: false, error: 'A window is open on this behaviour. Close it, or wait for its session to end.' }, 409) });
  await showList();
  await retireIt();
  const words = 'Not retired: A window is open on this behaviour. Close it, or wait for its session to end.';
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(offered()).toEqual(['k_drop', 'k_step']);
  await pick('k_step');
  expect(screen.getByText(`Drops the lead hand (SK-JAB-01): ${words}`)).toBeInTheDocument();
  // The next press is about the next name: the old words go.
  await press(/^Retire this name/);
  expect(screen.queryByText(/Not retired/)).toBeNull();
});

test('a refusal outlives a read that takes its name off the picker: a colleague retired it meanwhile', async () => {
  serve({
    save: () => respond({ ok: false, error: 'A window is open on this behaviour. Close it, or wait for its session to end.' }, 409),
    reread: () => respond({ ok: true, keys: [{ ...DROP, status: 'retired' }, STEP], skillCodes: ['SK-JAB-01'] }),
  });
  await showList();
  await retireIt();
  expect(offered()).toEqual(['k_step']);
  expect(screen.getByText('Drops the lead hand (SK-JAB-01): Not retired: A window is open on this behaviour. Close it, or wait for its session to end.')).toBeInTheDocument();
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const status = (words: string) => screen.getByText(words, { selector: '[role="status"]' });

test('the keyboard keeps its place: asked, focus is on Keep it with the warning tied to both answers; kept, it goes back', async () => {
  serve();
  await showList();
  await press(/^Retire this name/);
  const warning = screen.getByText(/^Retire Drops the lead hand/);
  expect(document.activeElement).toBe(button('Keep it (Drops the lead hand (SK-JAB-01))'));
  expect(button('Yes, retire it (Drops the lead hand (SK-JAB-01))')).toBeInTheDocument();
  for (const described of [button(/^Keep it/), button(/^Yes, retire it/), screen.getByRole('group', { name: 'Retire this name' })]) {
    expect(described).toHaveAccessibleDescription(warning.textContent!);
  }
  await press(/^Keep it/);
  expect(document.activeElement).toBe(button(/^Retire this name/));
});

test.each([
  ['it is retired', undefined, 'Retired: Drops the lead hand'],
  ['it is refused', () => respond({ ok: false, error: 'No.' }, 409), 'Not retired: No.'],
])('after yes, focus is on the words that say what happened: %s', async (_how, save, words) => {
  serve({ save });
  await showList();
  await retireIt();
  expect(document.activeElement).toBe(status(words));
});

test('picking another name puts the question away without taking focus from the picker', async () => {
  serve();
  await showList();
  await press(/^Retire this name/);
  picker().focus();
  await pick('k_step');
  expect(document.activeElement).toBe(picker());
});

test.each([
  ['a server error', () => respond({}, 500)],
  ['no answer', () => Promise.reject(new Error('offline'))],
  ['a success with no name in it', () => respond({ ok: true })],
  ['a success that leaves it active', () => respond({ ok: true, key: DROP })],
  ['a success about another name', () => respond({ ok: true, key: { ...STEP, status: 'retired' } })],
])('after %s it is not known whether it was retired; a read says, and the words go', async (_how, save) => {
  serve({ save });
  await showList();
  await retireIt();
  expect(screen.getByText(UNKNOWN)).toBeInTheDocument();
  expect(offered()).toEqual(['k_drop', 'k_step']);
  await press('Read it again');
  expect(screen.queryByText(UNKNOWN)).toBeNull();
  // A later doubt, about an add, does not bring the resolved words back.
  await press('Add a behaviour name');
  await act(async () => { fireEvent.submit(screen.getByRole('form', { name: 'Add a behaviour name' })); });
  expect(screen.getByRole('button', { name: 'Read it again' })).toBeInTheDocument();
  expect(screen.queryByText(/whether the name was retired/)).toBeNull();
});

test('a window refused because the name was retired since the list was read takes it off the picker', async () => {
  serve({
    open: () => respond({ ok: false, error: 'That behaviour name is not on the active list.' }, 400),
    reread: () => respond({ ok: true, keys: [{ ...DROP, status: 'retired' }, STEP], skillCodes: ['SK-JAB-01'] }),
  });
  await showList();
  await press('Open the window');
  expect(screen.getByText('Not opened: That behaviour name is not on the active list.')).toBeInTheDocument();
  expect(offered()).toEqual(['k_step']);
  expect(picker()).toHaveValue('k_step');
});

test('a coach with no live session of their own is offered no retire, as they are offered no add', async () => {
  serve();
  await act(async () => { render(<BehaviourSampleWindow athleteId="ath-1" athleteName="Ada Reyes" />); });
  await press(/Join on/);
  expect(screen.queryByRole('button', { name: /^Retire this name/ })).toBeNull();
});

test('while it is saving, no window is opened on the old list; a confirm left open waits on another save', async () => {
  let answer: (response: Response) => void = () => {};
  serve({ save: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  await showList();
  await retireIt();
  expect(screen.getByRole('button', { name: 'Open the window' })).toBeDisabled();
  expect(screen.getByRole('button', { name: /^Retire this name/ })).toBeDisabled();
  await act(async () => { answer(respond({ ok: false, error: 'No.' }, 400)); });
  expect(screen.getByRole('button', { name: 'Open the window' })).toBeEnabled();

  await press(/^Retire this name/);
  await press('Add a behaviour name');
  await act(async () => { fireEvent.submit(screen.getByRole('form', { name: 'Add a behaviour name' })); });
  expect(screen.getByRole('button', { name: /^Yes, retire it/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: /^Keep it/ })).toBeDisabled();
});

test.each([[401], [403], [404], [409]])('a %i refusal reads the list again', async (status) => {
  serve({ save: () => respond({ ok: false, error: 'No.' }, status) });
  await showList();
  await retireIt();
  expect(listReads).toBe(2);
});

test('the panel hidden while a retire is out: its answer is dropped, and an open list is read again', async () => {
  let answer: (response: Response) => void = () => {};
  serve({ save: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  await showList();
  await retireIt();
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  const before = listReads;
  await act(async () => { answer(respond({ ok: true, key: { ...DROP, status: 'retired' } })); });
  expect(listReads).toBe(before + 1);
  expect(screen.queryByText('Retired: Drops the lead hand')).toBeNull();
});

test('a direction saved on a name retired meanwhile: the panel says so after the name has left the picker', async () => {
  serve({
    save: () => respond({ ok: false, error: 'That behaviour name is retired.' }, 409),
    reread: () => respond({ ok: true, keys: [{ ...DROP, status: 'retired' }, STEP], skillCodes: ['SK-JAB-01'] }),
  });
  await showList();
  await act(async () => { fireEvent.change(screen.getByLabelText(/^Better when it shows \(Drops/), { target: { value: 'increase' } }); });
  await press('Change it');
  expect(offered()).toEqual(['k_step']);
  expect(screen.getByText('Not saved: That behaviour name is retired.')).toBeInTheDocument();
});
