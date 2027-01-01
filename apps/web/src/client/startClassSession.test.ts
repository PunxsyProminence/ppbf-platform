// The one start helper (lane U2-6a): exactly one POST per start, the body the
// route expects, and every answer said back as a kind a screen can word.

import { startClassSession, startRefusalWords, unconfirmedStartWords } from './startClassSession';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const RUN = { run_id: 'ssrun_1', run_state: 'in_progress' };

function respond(...answers: Array<{ ok: boolean; status?: number; body?: unknown } | Error>) {
  // The arguments are named so the calls are typed (the body reads none of them).
  const fetchMock = jest.fn(async (_input?: RequestInfo | URL, _init?: RequestInit) => {
    void _input;
    void _init;
    const answer = answers.shift();
    if (!answer) throw new Error('unexpected fetch');
    if (answer instanceof Error) throw answer;
    return { ok: answer.ok, status: answer.status ?? (answer.ok ? 200 : 400), json: async () => answer.body } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

test('a plain start tied to a class sends one POST with class_id only, and returns the run', async () => {
  const fetchMock = respond({ ok: true, body: { run: RUN } });
  await expect(startClassSession({ scriptId: null, classId: 'cls-1' })).resolves.toEqual({ kind: 'started', run: RUN });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/api/pilot/session-scripts/runs');
  expect(init.method).toBe('POST');
  expect(JSON.parse(String(init.body))).toEqual({ class_id: 'cls-1' });
  expect(mockSounds).toEqual(['bell']);
});

test('a plan started as open gym sends script_id only', async () => {
  const fetchMock = respond({ ok: true, body: { run: RUN } });
  await startClassSession({ scriptId: 'scr-1', classId: null });
  expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ script_id: 'scr-1' });
});

// Codex P1 on #2241: the class's own plan is resolved by the server when Start is committed.
test('the class\'s own plan sends class_id and class_plan, never a plan id, and returns what the server resolved', async () => {
  const resolved = { script_id: 'scr-2', name: 'Footwork night', retired: true, has_blocks: true };
  const fetchMock = respond({ ok: true, body: { run: RUN, class_plan: resolved } });
  await expect(startClassSession({ scriptId: 'scr-1', classId: 'cls-1', classPlan: true }))
    .resolves.toEqual({ kind: 'started', run: RUN, classPlan: resolved });
  expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)))
    .toEqual({ class_id: 'cls-1', class_plan: true });
});

test('the class\'s own plan for a class with none returns classPlan null', async () => {
  respond({ ok: true, body: { run: RUN, class_plan: null } });
  await expect(startClassSession({ scriptId: null, classId: 'cls-1', classPlan: true }))
    .resolves.toEqual({ kind: 'started', run: RUN, classPlan: null });
});

test.each([
  ['missing', undefined],
  ['a string', 'scr-2'],
  ['missing its name', { script_id: 'scr-2', retired: false, has_blocks: true }],
  ['with retired as text', { script_id: 'scr-2', name: 'Footwork night', retired: 'no', has_blocks: true }],
])('a resolved plan answered %s is read as none, never shown', async (_label, classPlan) => {
  respond({ ok: true, body: { run: RUN, class_plan: classPlan } });
  await expect(startClassSession({ scriptId: null, classId: 'cls-1', classPlan: true }))
    .resolves.toEqual({ kind: 'started', run: RUN, classPlan: null });
});

test('the class\'s own plan with an empty class id is a plain open-gym start', async () => {
  const fetchMock = respond({ ok: true, body: { run: RUN } });
  await startClassSession({ scriptId: null, classId: '', classPlan: true });
  expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({});
});

test('the class\'s own plan with no class is a plain open-gym start', async () => {
  const fetchMock = respond({ ok: true, body: { run: RUN } });
  await expect(startClassSession({ scriptId: null, classId: null, classPlan: true })).resolves.toEqual({ kind: 'started', run: RUN });
  expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({});
});

test('already live: the running session is read and returned, never a second start', async () => {
  const fetchMock = respond({ ok: false, body: { error: 'SESSION_RUN_ALREADY_LIVE' } }, { ok: true, body: { run: RUN } });
  await expect(startClassSession({ scriptId: null, classId: null })).resolves.toEqual({ kind: 'already_live', run: RUN });
  expect(fetchMock.mock.calls.map(([, init]) => (init as RequestInit | undefined)?.method)).toEqual(['POST', 'GET']);
  expect(mockSounds).toEqual([]); // nothing started
});

test('already live but unreadable: says so, and Session Plans words it as before', async () => {
  respond({ ok: false, body: { error: 'SESSION_RUN_ALREADY_LIVE' } }, { ok: false, body: {} });
  const outcome = await startClassSession({ scriptId: null, classId: null });
  expect(outcome).toEqual({ kind: 'already_live', run: null });
  expect(startRefusalWords(outcome)).toBe(
    'The server reports a session already in progress, but it could not be loaded. Reload this page to recover it.',
  );
});

// Lane FLOOR-1 (27D-F4): the route commits the start before answering, so a lost answer may have
// started it. The live session is read again before anything is said.
describe('an answer that proves nothing', () => {
  const CHECKED = 'No clear answer came back, so the start may not have gone through. No live session was found when this screen checked again; you can start it again.';
  const UNCHECKED = 'No clear answer came back, so the start may not have gone through, and this screen could not check. '
    + 'Starting again is safe: if it did start, that session is opened, not started twice.';
  const lost = [
    ['no answer at all', new Error('offline')],
    ['a gateway failure with no body', { ok: false, status: 502 }],
    ['a server failure with a code', { ok: false, status: 500, body: { error: 'INTERNAL' } }],
    ['a refusal with no code', { ok: false, status: 403, body: {} }],
    // The route answers 2xx only once the start committed: a yes whose run did not come back readable.
    ['a yes with no run', { ok: true, status: 201, body: {} }],
    ['a yes whose body is JSON null', { ok: true, status: 201, body: null }],
  ] as const;

  test.each(lost)('%s: the start went through, so the live session is opened', async (_label, answer) => {
    const fetchMock = respond(answer, { ok: true, body: { run: RUN } });
    // recovered: this press may be what started it, so a screen does not say "restored".
    await expect(startClassSession({ scriptId: null, classId: 'cls-1' })).resolves.toEqual({ kind: 'already_live', run: RUN, recovered: true });
    // One start, then the read: never a second start.
    expect(fetchMock.mock.calls.map(([, init]) => (init as RequestInit | undefined)?.method)).toEqual(['POST', 'GET']);
  });

  test.each(lost)('%s, and no live session now: it may not have gone through, and it can be started again', async (_label, answer) => {
    respond(answer, { ok: true, body: { run: null } });
    const outcome = await startClassSession({ scriptId: null, classId: null });
    expect(outcome).toEqual({ kind: 'unconfirmed', checked: true });
    expect(startRefusalWords(outcome)).toBe(CHECKED);
  });

  test.each(lost)('%s, and the read fails too: reload before starting again', async (_label, answer) => {
    respond(answer, { ok: false, status: 503, body: {} });
    const outcome = await startClassSession({ scriptId: null, classId: null });
    expect(outcome).toEqual({ kind: 'unconfirmed', checked: false });
    expect(startRefusalWords(outcome)).toBe(UNCHECKED);
    respond(answer, new Error('still offline'));
    await expect(startClassSession({ scriptId: null, classId: null })).resolves.toEqual({ kind: 'unconfirmed', checked: false });
  });

  test('a gateway page that is not JSON at all: read as no fields, then the live session is read', async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (_input?: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init?.method ?? 'GET');
      if (init?.method === 'POST') return { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } } as unknown as Response;
      return { ok: true, status: 200, json: async () => ({ run: RUN }) } as Response;
    }) as unknown as typeof fetch;
    await expect(startClassSession({ scriptId: null, classId: null })).resolves.toEqual({ kind: 'already_live', run: RUN, recovered: true });
    expect(calls).toEqual(['POST', 'GET']);
  });

  test('never says no session was started', () => {
    for (const checked of [true, false]) expect(unconfirmedStartWords(checked)).not.toMatch(/no session was started/i);
  });
});

// FLOOR-1: a second press after a lost answer breaks both one-live rules; the database may name the class's.
test('the class already live with the coach\'s own session: it is opened, never a second start', async () => {
  const fetchMock = respond({ ok: false, status: 409, body: { error: 'SESSION_CLASS_ALREADY_LIVE', message: 'Another live session is already running this class.' } }, { ok: true, body: { run: RUN } });
  await expect(startClassSession({ scriptId: null, classId: 'cls-1' })).resolves.toEqual({ kind: 'already_live', run: RUN });
  expect(fetchMock.mock.calls.map(([, init]) => (init as RequestInit | undefined)?.method)).toEqual(['POST', 'GET']);
});

test('the class already live with another coach\'s session (the coach has none, or it cannot be read): the refusal stands', async () => {
  const refusal = { error: 'SESSION_CLASS_ALREADY_LIVE', message: 'Another live session is already running this class.' };
  for (const read of [{ ok: true, body: { run: null } }, { ok: false, status: 500, body: {} }]) {
    respond({ ok: false, status: 409, body: refusal }, read);
    await expect(startClassSession({ scriptId: null, classId: 'cls-1' })).resolves.toEqual({
      kind: 'refused', code: 'SESSION_CLASS_ALREADY_LIVE', message: 'Another live session is already running this class.',
    });
  }
});

test('refusals keep the route code and words; Session Plans words them as it did before', async () => {
  respond({ ok: false, body: { error: 'SESSION_SCRIPT_HAS_NO_BLOCKS' } });
  expect(startRefusalWords(await startClassSession({ scriptId: 'scr-1', classId: null }))).toBe(
    'This plan has no blocks, so there is nothing to deliver. It stays start-disabled until blocks exist.',
  );
  respond({ ok: false, body: { error: 'SESSION_SCRIPT_NOT_FOUND' } });
  expect(startRefusalWords(await startClassSession({ scriptId: 'scr-1', classId: null }))).toBe(
    'That plan could not be found, so no session was started.',
  );
  respond({ ok: false, body: { error: 'SESSION_CLASS_HELD', message: 'Another live session is running that class.' } });
  const held = await startClassSession({ scriptId: null, classId: 'cls-1' });
  expect(held).toEqual({ kind: 'refused', code: 'SESSION_CLASS_HELD', message: 'Another live session is running that class.' });
  expect(startRefusalWords(held)).toBe('Another live session is running that class.');
  respond({ ok: false, body: { error: 'SESSION_SOMETHING_NEW' } });
  expect(startRefusalWords(await startClassSession({ scriptId: null, classId: null }))).toBe('The server refused to start the session: SESSION_SOMETHING_NEW');
});

test('a 2xx with no run is not a refusal: the live session is read (FLOOR-1)', async () => {
  respond({ ok: true, body: {} }, { ok: true, body: { run: null } });
  await expect(startClassSession({ scriptId: null, classId: null })).resolves.toEqual({ kind: 'unconfirmed', checked: true });
});
