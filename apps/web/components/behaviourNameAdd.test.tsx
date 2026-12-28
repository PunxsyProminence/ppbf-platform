/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import BehaviourSampleWindow from './BehaviourSampleWindow';

// Adding a behaviour name from the class screen (A-004; OD-2026-10-17-022 ruling 1). Who may add is
// the route's to decide (app/api/pilot/coach/behaviour-keys/route.test.ts); this suite asserts that
// the form is offered only after the route gave this caller the list, what it sends, what it says,
// and that the new name can then be tapped.

const KEYS = '/api/pilot/coach/behaviour-keys';
const WINDOWS = '/api/pilot/coach/behaviour-windows';
const OLD = { behaviour_key: 'k_drop', label: 'Drops the lead hand after the jab', status: 'active', improvement_direction: null };
const NEW = { behaviour_key: 'k_new', label: 'Steps out after the cross', status: 'active', improvement_direction: 'decrease' };
const ROW = {
  window_id: 'win-1', athlete_id: 'ath-1', behaviour_key: 'k_new', context_kind: 'context', context_id: 'session',
  task_constraint: 'controlled', chances: 10, closed_at: null,
};

const respond = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as Response;

interface Call { url: string; method: string; body: Record<string, unknown> | null; credentials?: string }
let calls: Call[];

interface Server { names?: unknown[]; skillCodes?: unknown; list?: () => Response | Promise<Response>; save?: () => Response | Promise<Response> }

/** The row the writer answers an add with: what was sent, under its key. */
const savedAs = (body: Record<string, unknown> | null, behaviour_key = NEW.behaviour_key) => ({
  behaviour_key, label: String(body?.label).trim(), status: 'active', skill_id: body?.skillId, improvement_direction: body?.improvementDirection,
});
const SENT = { label: NEW.label, skillId: 'SK-JAB-01', improvementDirection: 'decrease' };

/** The routes as the screen sees them: the saved name is on the list from the next read. */
function serve({ names = [OLD], skillCodes = ['SK-JAB-01', 'SK-STANCE-01'], list, save }: Server = {}) {
  calls = [];
  let saved = false;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null, credentials: init?.credentials };
    calls.push(call);
    if (call.url === KEYS && call.method === 'POST') {
      const answer = await (save ? save() : respond({ ok: true, key: savedAs(call.body) }, 201));
      saved = answer.ok;
      return answer;
    }
    if (call.url === KEYS) return saved && list ? list() : respond({ ok: true, keys: saved ? [...names, NEW] : names, skillCodes });
    if (call.url === `${WINDOWS}?open=gym`) return respond({ ok: true, windows: [] });
    if (call.url === WINDOWS && call.method === 'POST') return respond({ ok: true, window: ROW }, 201);
    if (call.url === `${WINDOWS}/win-1`) return respond({ ok: true, window: ROW, currentChance: 1, myTaps: [] });
    throw new Error(`unexpected ${call.method} ${call.url}`);
  }) as unknown as typeof fetch;
}

async function press(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

async function showList() {
  await act(async () => {
    render(<BehaviourSampleWindow runId="run-1" athleteId="ath-1" athleteName="Ada Reyes" />);
  });
  await press(/Watch a behaviour/);
}

async function fill(label: string, skill: string, better = 'decrease') {
  await press('Add a behaviour name');
  await act(async () => {
    fireEvent.change(screen.getByLabelText('New behaviour name'), { target: { value: label } });
    fireEvent.change(screen.getByLabelText('Skill'), { target: { value: skill } });
    fireEvent.change(screen.getByLabelText('Better when it shows (the new name)'), { target: { value: better } });
  });
}

const behaviourNames = () => Array.from((screen.getByLabelText('Behaviour') as HTMLSelectElement).options).map((o) => o.textContent);
const posts = () => calls.filter((call) => call.method === 'POST' && call.url === KEYS);

test('with no active name yet, a coach adds one and can open a window and tap it', async () => {
  serve({ names: [] });
  await showList();
  expect(screen.getByText(/no active behaviour name yet/)).toBeInTheDocument();
  expect(screen.queryByLabelText('New behaviour name')).toBeNull();
  await fill('Steps out after the cross', 'SK-STANCE-01', 'increase');
  await press('Save the name');
  expect(posts().map((call) => call.body)).toEqual([{ label: 'Steps out after the cross', skillId: 'SK-STANCE-01', improvementDirection: 'increase' }]);
  expect(posts()[0].credentials).toBe('include');
  expect(screen.getByText('Saved: Steps out after the cross')).toBeInTheDocument();
  expect(screen.getByLabelText('New behaviour name')).toHaveValue('');
  expect(screen.getByLabelText('Better when it shows (the new name)')).toHaveValue('');
  expect(screen.queryByText(/no active behaviour name yet/)).toBeNull();
  await press('Open the window');
  expect(calls.find((call) => call.method === 'POST' && call.url === WINDOWS)?.body).toMatchObject({ behaviourKey: 'k_new' });
  expect(screen.getByRole('button', { name: /^Shown for Ada Reyes, chance 1/ })).toBeInTheDocument();
});

test('beside names already there, the list is read again and the new name is the one picked', async () => {
  serve({ list: () => respond({ ok: true, keys: [OLD, NEW, { behaviour_key: 'k_other', label: 'Added by another coach', status: 'active' }] }) });
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  expect(behaviourNames()).toEqual([OLD.label, NEW.label, 'Added by another coach']);
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_new');
});

test.each([
  ['refused', () => respond({ ok: false }, 500)],
  ['without the list', () => respond({ ok: true })],
])('a saved name is put on the list when the second read is %s', async (_how, list) => {
  serve({ list });
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  expect(behaviourNames()).toEqual([OLD.label, `${NEW.label} (SK-JAB-01)`]);
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_new');
});

test('a name the server gives back because it was already there is not listed twice', async () => {
  serve({ save: () => respond({ ok: true, key: savedAs({ ...SENT, label: OLD.label }, OLD.behaviour_key) }, 201), list: () => respond({}, 500) });
  await showList();
  await fill(OLD.label, 'SK-JAB-01');
  await press('Save the name');
  expect(behaviourNames()).toEqual([`${OLD.label} (SK-JAB-01)`]);
});

test('no skill and no better way is picked for the coach; the server\'s refusal is shown as it says it and the words are kept', async () => {
  const reason = 'A behaviour name sits under one skill code from the skill graph, such as SK-JAB-01.';
  serve({ save: () => respond({ ok: false, error: reason }, 400) });
  await showList();
  await press('Add a behaviour name');
  expect(screen.getByLabelText('Skill')).toHaveValue('');
  expect(screen.getByLabelText('Better when it shows (the new name)')).toHaveValue('');
  await act(async () => {
    fireEvent.change(screen.getByLabelText('New behaviour name'), { target: { value: 'Drops it' } });
  });
  await press('Save the name');
  expect(posts()[0].body).toEqual({ label: 'Drops it', skillId: '', improvementDirection: '' });
  expect(screen.getByText(`Not added: ${reason}`)).toBeInTheDocument();
  expect(screen.getByLabelText('New behaviour name')).toHaveValue('Drops it');
  expect(behaviourNames()).toEqual([OLD.label]);
});

test('a name another coach added the other way round is refused, put on the list, and what was typed is kept', async () => {
  const words = 'That name is already on the list as better when it shows less often. Pick it in the list to change that.';
  let names: unknown[] = [OLD];
  serve({ save: () => { names = [OLD, NEW]; return respond({ ok: false, error: words }, 409); } });
  const answered = global.fetch;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input) === KEYS && !init?.method
    ? Promise.resolve(respond({ ok: true, keys: names, skillCodes: ['SK-JAB-01'] })) : answered(input, init))) as unknown as typeof fetch;
  await showList();
  await fill(NEW.label, 'SK-JAB-01', 'increase');
  await press('Save the name');
  expect(screen.getByText(`Not added: ${words}`)).toBeInTheDocument();
  expect(behaviourNames()).toEqual([OLD.label, NEW.label]);
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_drop');
  expect(screen.getByLabelText('New behaviour name')).toHaveValue(NEW.label);
});

test.each([
  ['a server error', () => respond({ ok: false }, 500)],
  ['a success with no name in it', () => respond({ ok: true }, 201)],
  ['no answer', () => Promise.reject(new Error('offline'))],
])('%s is not called a refusal or a save', async (_how, save) => {
  serve({ save });
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  expect(screen.getByText('It is not known whether the name was added. Saving it again will not add it twice.')).toBeInTheDocument();
  expect(screen.getByLabelText('New behaviour name')).toHaveValue(NEW.label);
  expect(screen.getByRole('button', { name: 'Save the name' })).toBeEnabled();
});

test.each([
  ['about another name', { label: 'Another name' }],
  ['about the name under another skill', { skill_id: 'SK-STANCE-01' }],
  ['with the other direction', { improvement_direction: 'increase' }],
  ['with no direction', { improvement_direction: null }],
  ['with no words', { label: undefined }],
  ['with a number for its words', { label: 7 }],
  // JSON cannot carry this one. It is the one non-string with a trim() of its own, so only the type check refuses it.
  ['with a wrapped string for its words', { label: Object(NEW.label) as string }],
  ['with no status', { status: undefined }],
  ['about a retired name', { status: 'retired' }],
  ['with no key', { behaviour_key: undefined }],
  ['with no skill', { skill_id: undefined }],
])('a success %s is not taken as the save', async (_how, wrong) => {
  serve({ save: () => respond({ ok: true, key: { ...savedAs(SENT), ...wrong } }, 201) });
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  expect(screen.getByText('It is not known whether the name was added. Saving it again will not add it twice.')).toBeInTheDocument();
  expect(screen.queryByText(/^Saved/)).toBeNull();
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_drop');
  expect(behaviourNames()).toEqual([OLD.label]);
  expect(screen.getByLabelText('New behaviour name')).toHaveValue(NEW.label);
  expect(screen.getByText(`${OLD.label}: what is stored is not known just now.`)).toBeInTheDocument();
});

test.each([[''], ['   ']])('a blank name (%j) answered by a row with a blank name is not taken as the save', async (blank) => {
  serve({ save: () => respond({ ok: true, key: { ...savedAs(SENT), label: blank } }, 201) });
  await showList();
  await fill(blank, 'SK-JAB-01');
  await press('Save the name');
  expect(posts()).toHaveLength(1);
  expect(screen.getByText('It is not known whether the name was added. Saving it again will not add it twice.')).toBeInTheDocument();
  expect(screen.queryByText(/^Saved/)).toBeNull();
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_drop');
  expect(behaviourNames()).toEqual([OLD.label]);
});

test('the same words in another case, as the writer matches them, are the save', async () => {
  serve({ save: () => respond({ ok: true, key: { ...savedAs(SENT), label: ` ${NEW.label} ` } }, 201) });
  await showList();
  await fill(`  ${NEW.label.toUpperCase()}`, 'SK-JAB-01');
  await press('Save the name');
  expect(screen.getByText(`Saved: ${NEW.label}`)).toBeInTheDocument();
});

test('an add whose answer is lost may have said something about a name already here, so what is stored is unconfirmed', async () => {
  serve({ save: () => Promise.reject(new Error('offline')) });
  await showList();
  await fill(OLD.label, 'SK-JAB-01');
  await press('Save the name');
  expect(screen.getByText(`${OLD.label}: what is stored is not known just now.`)).toBeInTheDocument();
  await press('Read it again');
  expect(screen.getByText(new RegExp(`^${OLD.label}: nobody has said yet`))).toBeInTheDocument();
  // The list now says whether the name was added.
  expect(screen.queryByText(/It is not known whether the name was added/)).toBeNull();
});

test.each([[401], [403], [409]])('an add refused with %i after the panel was hidden and opened again makes that list be read again', async (status) => {
  let answer: (response: Response) => void = () => {};
  serve({ save: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === KEYS && !init?.method) {
      reads += 1;
      if (reads > 2) return new Promise<Response>(() => {});
    }
    return answered(input, init);
  }) as unknown as typeof fetch;
  await showList();
  await fill(OLD.label, 'SK-JAB-01');
  await press('Save the name');
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  expect(screen.getByText(new RegExp(`^${OLD.label}: nobody has said yet`))).toBeInTheDocument();
  await act(async () => answer(respond({ ok: false, error: 'No.' }, status)));
  expect(reads).toBe(3);
  expect(screen.getByText(`${OLD.label}: what is stored is not known just now.`)).toBeInTheDocument();
});

test('a picked name that comes back retired is no longer the one picked', async () => {
  serve({ names: [OLD, { ...NEW, behaviour_key: 'k_two', label: 'Leans in' }], save: () => Promise.reject(new Error('offline')) });
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== KEYS || init?.method) return answered(input, init);
    reads += 1;
    return reads === 1 ? answered(input, init)
      : Promise.resolve(respond({ ok: true, keys: [{ ...OLD, status: 'retired' }, { ...NEW, behaviour_key: 'k_two', label: 'Leans in' }], skillCodes: [] }));
  }) as unknown as typeof fetch;
  await showList();
  await fill('Another', 'SK-JAB-01');
  await press('Save the name');
  await press('Read it again');
  expect(screen.getByText('Leans in: better when it shows less often.')).toBeInTheDocument();
  await press('Open the window');
  expect(calls.find((call) => call.method === 'POST' && call.url === WINDOWS)?.body).toMatchObject({ behaviourKey: 'k_two' });
});

test('an add refused over an empty list that then cannot be read offers to read it again', async () => {
  let reads = 0;
  serve({ names: [], save: () => respond({ ok: false, error: 'Already there.' }, 409) });
  const answered = global.fetch;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== KEYS || init?.method) return answered(input, init);
    reads += 1;
    if (reads === 1) return answered(input, init);
    return Promise.resolve(reads === 2 ? respond({}, 500) : respond({ ok: true, keys: [NEW], skillCodes: ['SK-JAB-01'] }));
  }) as unknown as typeof fetch;
  await showList();
  await fill(NEW.label, 'SK-JAB-01', 'increase');
  await press('Save the name');
  expect(screen.getByText('Not added: Already there.')).toBeInTheDocument();
  expect(screen.getByText('The list of behaviour names may be out of date.')).toBeInTheDocument();
  expect(screen.queryByText(/no active behaviour name yet/)).toBeNull();
  await press('Read it again');
  expect(behaviourNames()).toEqual([NEW.label]);
  // The name the picker shows is the one a window is opened on.
  await press('Open the window');
  expect(calls.find((call) => call.method === 'POST' && call.url === WINDOWS)?.body).toMatchObject({ behaviourKey: 'k_new' });
  expect(screen.queryByText('The list of behaviour names may be out of date.')).toBeNull();
});

test('while the save is out: no second save, no window opened on the old list, nothing typed or picked to lose', async () => {
  let answer: (response: Response) => void = () => {};
  serve({ save: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  await press('Save the name');
  expect(posts()).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Open the window' })).toBeDisabled();
  expect(screen.getByLabelText('Behaviour')).toBeDisabled();
  expect(screen.getByLabelText('New behaviour name')).toHaveAttribute('readonly');
  expect(screen.getByLabelText('Skill')).toBeDisabled();
  expect(screen.getByLabelText('Better when it shows (the new name)')).toBeDisabled();
  await act(async () => answer(respond({ ok: true, key: savedAs(SENT) }, 201)));
  expect(screen.getByRole('button', { name: 'Open the window' })).toBeEnabled();
  expect(screen.getByLabelText('Behaviour')).toBeEnabled();
  expect(screen.getByText(`Saved: ${NEW.label}`)).toBeInTheDocument();
});

test('an answer for a panel since hidden and opened again changes nothing on it', async () => {
  let answer: (response: Response) => void = () => {};
  serve({ save: () => new Promise<Response>((resolve) => { answer = resolve; }) });
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await act(async () => answer(respond({ ok: true, key: savedAs(SENT) }, 201)));
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_drop');
  expect(screen.queryByText(/^Saved:/)).toBeNull();
  // The panel is not left busy by the dropped answer.
  expect(screen.getByRole('button', { name: 'Open the window' })).toBeEnabled();
});

test('a second read that lands after the panel was hidden and opened again changes nothing on it', async () => {
  let land: (response: Response) => void = () => {};
  let reads = 0;
  serve({
    list: () => {
      reads += 1;
      return reads === 1 ? new Promise<Response>((resolve) => { land = resolve; }) : respond({ ok: true, keys: [OLD, NEW], skillCodes: ['SK-JAB-01'] });
    },
  });
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await act(async () => land(respond({ ok: true, keys: [OLD, NEW] })));
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_drop');
});

test('a name cannot be saved while a window is being opened', async () => {
  serve();
  const answered = global.fetch;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input) === WINDOWS && init?.method === 'POST'
    ? new Promise<Response>(() => {})
    : answered(input, init))) as unknown as typeof fetch;
  await showList();
  await fill(NEW.label, 'SK-JAB-01');
  await press('Open the window');
  expect(screen.getByRole('button', { name: 'Save the name' })).toBeDisabled();
});

test('a caller the route refuses the list to is offered no form', async () => {
  global.fetch = jest.fn(async () => respond({ ok: false, error: 'Forbidden.' }, 403)) as unknown as typeof fetch;
  await showList();
  expect(screen.getByText(/could not be read just now/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add a behaviour name' })).toBeNull();
});

test('a list that came with no skill codes offers no form', async () => {
  serve({ skillCodes: null });
  await showList();
  expect(screen.getByLabelText('Behaviour')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add a behaviour name' })).toBeNull();
});

test.each([
  ['k_drop', 'SK-JAB-01'],
  ['k_twin', 'SK-STANCE-01'],
])('the same words under two skills are told apart by the skill, and %s is the one opened and named', async (key, skill) => {
  const twins = [{ ...OLD, skill_id: 'SK-JAB-01' }, { ...OLD, behaviour_key: 'k_twin', skill_id: 'SK-STANCE-01' }];
  const row = { ...ROW, behaviour_key: key };
  const sent: unknown[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === KEYS) return respond({ ok: true, keys: twins, skillCodes: [] });
    if (url === `${WINDOWS}?open=gym`) return respond({ ok: true, windows: [row] });
    if (url === WINDOWS && init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)).behaviourKey);
      return respond({ ok: true, window: row }, 201);
    }
    return respond({ ok: true, window: row, currentChance: 1, myTaps: [] });
  }) as unknown as typeof fetch;
  await showList();
  expect(behaviourNames()).toEqual([`${OLD.label} (SK-JAB-01)`, `${OLD.label} (SK-STANCE-01)`]);
  expect(screen.getByRole('button', { name: /^Join:/ })).toHaveTextContent(`Join: ${OLD.label} (${skill})`);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Behaviour'), { target: { value: key } });
  });
  await press('Open the window');
  expect(sent).toEqual([key]);
  expect(screen.getByText(`${OLD.label} (${skill}): Ada Reyes (Controlled, Session)`)).toBeInTheDocument();
});

test.each([
  ['the list is read again', async () => { await press(/^Hide/); await press(/Watch a behaviour/); }],
  ['a window is opened over it and refused', async () => { await press('Open the window'); }],
])('no name is saved while a join is out, until %s', async (_how, leave) => {
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === KEYS) return Promise.resolve(respond({ ok: true, keys: [OLD], skillCodes: ['SK-JAB-01'] }));
    if (url === `${WINDOWS}?open=gym`) return Promise.resolve(respond({ ok: true, windows: [ROW] }));
    if (url === WINDOWS && init?.method === 'POST') return Promise.resolve(respond({ ok: false, error: 'No.' }, 400));
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  await showList();
  await press('Add a behaviour name');
  await press(/^Join:/);
  expect(screen.getByRole('button', { name: 'Save the name' })).toBeDisabled();
  await leave();
  if (!screen.queryByRole('button', { name: 'Save the name' })) await press('Add a behaviour name');
  expect(screen.getByRole('button', { name: 'Save the name' })).toBeEnabled();
});

test('an earlier list read that lands after a name was saved does not take the pick back', async () => {
  let landEarlier: (response: Response) => void = () => {};
  serve();
  const answered = global.fetch;
  let reads = 0;
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === KEYS && !init?.method) {
      reads += 1;
      if (reads === 1) return new Promise<Response>((resolve) => { landEarlier = resolve; });
    }
    return answered(input, init);
  }) as unknown as typeof fetch;
  await showList();
  await press(/^Hide/);
  await press(/Watch a behaviour/);
  await fill(NEW.label, 'SK-JAB-01');
  await press('Save the name');
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_new');
  await act(async () => landEarlier(respond({ ok: true, keys: [OLD], skillCodes: ['SK-JAB-01'] })));
  expect(screen.getByLabelText('Behaviour')).toHaveValue('k_new');
  await press('Open the window');
  expect(calls.find((call) => call.method === 'POST' && call.url === WINDOWS)?.body).toMatchObject({ behaviourKey: 'k_new' });
});
