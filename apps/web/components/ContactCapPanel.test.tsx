/**
 * @jest-environment jsdom
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ContactCapPanel, { CAP_STAGE_ORDER } from './ContactCapPanel';
// The shared ladder athleteContactCaps.ts's CONTACT_STAGES is read from
// (vocabularies.ts imports nothing server-side, so jsdom can load it).
import { VOCABULARIES } from '@/src/server/pilot/contentImport/vocabularies';

const CAP = {
  cap_id: 'cap-1',
  athlete_id: 'ath-1',
  highest_allowed_stage: 'controlled_sparring',
  max_hard_open_sessions_per_7_days: 1,
  note: 'Only with Coach Jason present',
  set_by_account_id: 'acct-coach',
  set_by_role: 'coach',
  set_by_name: 'Coach Jason',
  set_at: '2026-10-04T12:00:00.000Z',
};

const GET_URL = '/api/pilot/coach/athlete-contact-caps?athlete_id=ath-1';
const POST_URL = '/api/pilot/coach/athlete-contact-caps';

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

interface Call { url: string; init?: RequestInit }
let gets: Call[];
let posts: Call[];
let bodies: Array<Record<string, unknown>>;

/**
 * Records every request; asserting on them happens in the test body, never
 * inside the double, where a failed expect would be swallowed by the panel's
 * own catch and read as "unavailable".
 */
function serve(get: () => Response | Promise<Response>, post?: () => Response | Promise<Response>) {
  gets = [];
  posts = [];
  bodies = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    if (init?.method === 'POST') {
      posts.push(call);
      bodies.push(JSON.parse(String(init.body)));
      return post ? post() : respond({ ok: true, cap: CAP, written: CAP });
    }
    gets.push(call);
    return get();
  }) as unknown as typeof fetch;
}

function openPanel() {
  render(<ContactCapPanel athleteId="ath-1" athleteName="Sam" />);
  fireEvent.click(screen.getByRole('button', { name: 'Sparring cap' }));
}

const stageField = () => screen.getByLabelText('Highest contact stage allowed') as HTMLSelectElement;
const sessionsField = () => screen.getByLabelText(/Most hard or open sparring sessions/) as HTMLInputElement;
const noteField = () => screen.getByLabelText('Staff note (optional)') as HTMLInputElement;

afterEach(() => {
  jest.restoreAllMocks();
});

test("the ladder offered is the server's ladder, in the same order", () => {
  expect([...CAP_STAGE_ORDER]).toEqual([...VOCABULARIES.contact_level.values]);
});

test('reads nothing until a coach opens it, then reads this athlete', async () => {
  serve(() => respond({ ok: true, cap: null, history: [] }));
  render(<ContactCapPanel athleteId="ath-1" athleteName="Sam" />);
  expect(global.fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Sparring cap' }));
  await screen.findByText(/No cap set/);
  expect(gets).toHaveLength(1);
  expect(gets[0].url).toContain(GET_URL);
  expect(gets[0].init?.credentials).toBe('include');
});

test('no cap set is said as exactly that, and the form offers no number of its own', async () => {
  serve(() => respond({ ok: true, cap: null, history: [] }));
  openPanel();
  expect(await screen.findByText(/No cap set\. The app never picks one/)).toBeTruthy();
  expect(stageField().value).toBe('');
  expect(sessionsField().value).toBe('');
  expect((screen.getByRole('button', { name: 'Save cap' }) as HTMLButtonElement).disabled).toBe(true);
});

test("shows the cap in force, who set it, its history -- and starts the form from the coach's own cap", async () => {
  serve(() => respond({ ok: true, cap: CAP, history: [CAP] }));
  openPanel();
  expect(await screen.findByText('Highest stage: Controlled sparring')).toBeTruthy();
  expect(screen.getByText('Hard or open sessions in any 7 days: at most 1')).toBeTruthy();
  expect(screen.getByText(/Set by Coach Jason on/)).toBeTruthy();
  expect(screen.getByText('Cap history (1)')).toBeTruthy();
  expect(stageField().value).toBe('controlled_sparring');
  expect(sessionsField().value).toBe('1');
  expect(noteField().value).toBe('Only with Coach Jason present');
});

test('changing one limit keeps the other: saving sends the whole cap', async () => {
  serve(() => respond({ ok: true, cap: CAP, history: [CAP] }));
  openPanel();
  await screen.findByText('Highest stage: Controlled sparring');
  fireEvent.change(sessionsField(), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({
    athlete_id: 'ath-1',
    highest_allowed_stage: 'controlled_sparring',
    max_hard_open_sessions_per_7_days: 3,
    note: 'Only with Coach Jason present',
  });
});

test('the staff note is labelled to keep medical detail out (Jason: "Keep note, labelled")', async () => {
  serve(() => respond({ ok: true, cap: null, history: [] }));
  openPanel();
  await screen.findByText(/No cap set/);
  expect(screen.getByText(/No medical details here/)).toBeTruthy();
});

test('it says where going over a cap is warned about, and that it never blocks', async () => {
  serve(() => respond({ ok: true, cap: null, history: [] }));
  openPanel();
  await screen.findByText(/No cap set/);
  expect(screen.getByText(/shows a warning in the Sparring Record section when a segment is saved/)).toBeTruthy();
  expect(screen.getByText(/It never blocks/)).toBeTruthy();
  expect(screen.queryByText(/does not check caps yet/)).toBeNull();
});

test.each([
  ['a 500', () => respond({ error: 'boom' }, 500)],
  ['a 200 without history', () => respond({ ok: true, cap: null })],
  ['a 200 without a cap key', () => respond({ ok: true, history: [] })],
  ['a 200 with ok:false', () => respond({ ok: false, cap: null, history: [] })],
  ['a cap missing its limits', () => respond({ ok: true, cap: { cap_id: 'x', set_at: CAP.set_at, set_by_name: 'A', note: '' }, history: [] })],
  ['a "set" cap that limits nothing', () => respond({
    ok: true,
    cap: { ...CAP, highest_allowed_stage: null, max_hard_open_sessions_per_7_days: null },
    history: [],
  })],
  ['an invented stage', () => respond({ ok: true, cap: { ...CAP, highest_allowed_stage: 'hard' }, history: [CAP] })],
])('%s is unreadable -- never "no cap"', async (_label, reply) => {
  serve(reply);
  openPanel();
  expect(await screen.findByText(/could not be read just now\. Unknown is not “no cap”/)).toBeTruthy();
  expect(screen.queryByText(/No cap set/)).toBeNull();
});

test.each([['null', null], ['absent', undefined], ['blank', '   ']])('a writer the server could not name (%s) reads "a coach" in force and in history', async (_label, name) => {
  const row = { ...CAP, set_by_name: name };
  if (name === undefined) delete (row as Partial<typeof CAP>).set_by_name;
  serve(() => respond({ ok: true, cap: row, history: [row] }));
  openPanel();
  expect(await screen.findByText(/Set by a coach on/)).toBeTruthy();
  fireEvent.click(screen.getByText('Cap history (1)'));
  expect(screen.getAllByText(/ · a coach · /)).toHaveLength(1);
  expect(screen.queryByText(/null|undefined/)).toBeNull();
});

test.each([['a number', 7], ['an object', {}], ['a boolean', false]])('a writer name that is %s is unreadable, never "a coach"', async (_label, name) => {
  serve(() => respond({ ok: true, cap: { ...CAP, set_by_name: name }, history: [CAP] }));
  openPanel();
  expect(await screen.findByText(/could not be read just now\. Unknown is not “no cap”/)).toBeTruthy();
  expect(screen.queryByText(/a coach on/)).toBeNull();
});

test('"Check again" reads again and can recover', async () => {
  let first = true;
  serve(() => {
    if (first) {
      first = false;
      return respond({ error: 'boom' }, 500);
    }
    return respond({ ok: true, cap: null, history: [] });
  });
  openPanel();
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  expect(await screen.findByText(/No cap set/)).toBeTruthy();
  expect(gets).toHaveLength(2);
});

test('closing while a read is in flight stays closed when the reply lands', async () => {
  let release: (r: Response) => void = () => {};
  serve(() => new Promise<Response>((resolve) => { release = resolve; }));
  openPanel();
  expect(await screen.findByText('Reading…')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide sparring cap' }));
  await act(async () => {
    release(respond({ ok: true, cap: CAP, history: [CAP] }));
  });
  expect(screen.getByRole('button', { name: 'Sparring cap' }).getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Highest stage: Controlled sparring')).toBeNull();
});

test('closing while a save is in flight stays closed when the save lands', async () => {
  let release: (r: Response) => void = () => {};
  serve(
    () => respond({ ok: true, cap: null, history: [] }),
    () => new Promise<Response>((resolve) => { release = resolve; }),
  );
  openPanel();
  await screen.findByText(/No cap set/);
  fireEvent.change(stageField(), { target: { value: 'none' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
  await waitFor(() => expect(posts).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Hide sparring cap' }));
  await act(async () => {
    release(respond({ ok: true, cap: CAP, written: CAP }));
  });
  expect(screen.getByRole('button', { name: 'Sparring cap' }).getAttribute('aria-expanded')).toBe('false');
  expect(gets).toHaveLength(1);
});

test('saving sends exactly what the coach chose to the cap route, then shows the cap read back', async () => {
  let saved = false;
  serve(
    () => respond(saved
      ? { ok: true, cap: { ...CAP, highest_allowed_stage: 'light_technical', max_hard_open_sessions_per_7_days: 0, note: 'Back from layoff' }, history: [CAP] }
      : { ok: true, cap: null, history: [] }),
    () => {
      saved = true;
      return respond({ ok: true, cap: CAP, written: CAP });
    },
  );
  openPanel();
  await screen.findByText(/No cap set/);
  fireEvent.change(stageField(), { target: { value: 'light_technical' } });
  fireEvent.change(sessionsField(), { target: { value: ' 0 ' } });
  fireEvent.change(noteField(), { target: { value: 'Back from layoff' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(posts[0].url).toContain(POST_URL);
  expect(posts[0].url).not.toContain('?');
  expect(posts[0].init?.credentials).toBe('include');
  expect(bodies[0]).toEqual({
    athlete_id: 'ath-1',
    highest_allowed_stage: 'light_technical',
    max_hard_open_sessions_per_7_days: 0,
    note: 'Back from layoff',
  });
  expect(await screen.findByText('Highest stage: Light technical contact')).toBeTruthy();
  expect(stageField().value).toBe('light_technical');
});

test('a stage alone, with the count left blank, sends the count as empty', async () => {
  serve(() => respond({ ok: true, cap: null, history: [] }));
  openPanel();
  await screen.findByText(/No cap set/);
  fireEvent.change(stageField(), { target: { value: 'none' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ highest_allowed_stage: 'none', max_hard_open_sessions_per_7_days: null });
});

test("a high count is the coach's to choose: no ceiling of the app's own", async () => {
  serve(() => respond({ ok: true, cap: null, history: [] }));
  openPanel();
  await screen.findByText(/No cap set/);
  fireEvent.change(sessionsField(), { target: { value: '21' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ highest_allowed_stage: null, max_hard_open_sessions_per_7_days: 21 });
});

test.each(['2.5', '-1', '1e2', '0x10', 'three'])('a count of %s is refused before anything is sent', async (typed) => {
  serve(() => respond({ ok: true, cap: null, history: [] }));
  openPanel();
  await screen.findByText(/No cap set/);
  fireEvent.change(sessionsField(), { target: { value: typed } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
  expect(await screen.findByText(/whole number, 0 or more/)).toBeTruthy();
  expect(posts).toHaveLength(0);
});

test('clear sends both limits empty, whatever is in the form', async () => {
  serve(() => respond({ ok: true, cap: CAP, history: [CAP] }));
  openPanel();
  const clear = await screen.findByRole('button', { name: 'Clear cap' });
  fireEvent.change(stageField(), { target: { value: 'open_sparring' } });
  fireEvent.change(sessionsField(), { target: { value: '3' } });
  fireEvent.change(noteField(), { target: { value: 'half typed' } });
  fireEvent.click(clear);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({
    athlete_id: 'ath-1',
    highest_allowed_stage: null,
    max_hard_open_sessions_per_7_days: null,
    note: '',
  });
});

test('a refusal from the server is shown in its own words, and is gone after close and reopen', async () => {
  serve(
    () => respond({ ok: true, cap: null, history: [] }),
    () => respond({ error: 'This account may not read or set contact caps for this athlete.' }, 403),
  );
  openPanel();
  await screen.findByText(/No cap set/);
  fireEvent.change(stageField(), { target: { value: 'none' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
  expect(await screen.findByText('This account may not read or set contact caps for this athlete.')).toBeTruthy();
  expect(screen.getByText(/NOT SAVED/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Hide sparring cap' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sparring cap' }));
  await screen.findByText(/No cap set/);
  expect(screen.queryByText(/NOT SAVED/)).toBeNull();
});

// HOLDFORM-1 PR c (5B-F5): a save with no clear answer is never reported as
// saved or not saved. The panel reads again and says what the record shows.
describe('a save with no clear answer reads the cap again', () => {
  const SENT = { ...CAP, cap_id: 'cap-2', highest_allowed_stage: 'none', max_hard_open_sessions_per_7_days: 2, note: 'After the layoff' };

  /** Opens the panel on no cap, types a cap, and presses Save; the GET after the save answers `after`. */
  async function saveWithNoAnswer(post: () => Response | Promise<Response>, after: () => Response | Promise<Response>) {
    let saveSent = false;
    serve(
      () => (saveSent ? after() : respond({ ok: true, cap: null, history: [] })),
      () => { saveSent = true; return post(); },
    );
    const onSaved = jest.fn();
    render(<ContactCapPanel athleteId="ath-1" athleteName="Sam" onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sparring cap' }));
    await screen.findByText(/No cap set/);
    fireEvent.change(stageField(), { target: { value: 'none' } });
    fireEvent.change(sessionsField(), { target: { value: '2' } });
    fireEvent.change(noteField(), { target: { value: '  After the layoff ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
    await waitFor(() => expect(gets).toHaveLength(2));
    return onSaved;
  }

  const expectNoGuess = () => {
    expect(screen.queryByText(/Nothing changed/)).toBeNull();
    expect(screen.queryByText(/NOT SAVED/)).toBeNull();
    expect(screen.queryByText(/not saved/i)).toBeNull();
  };

  test.each([
    ['the connection fails', () => Promise.reject(new Error('offline'))],
    ['the server fails (500)', () => respond({ error: 'boom' }, 500)],
    ['a 503 with no body', () => respond(null, 503)],
    ['a success comes back unreadable', () => respond(null, 200)],
  ])('%s, and the cap in force is the one sent: it says so, refills the form, and invites no retry', async (_how, post) => {
    const onSaved = await saveWithNoAnswer(post, () => respond({ ok: true, cap: SENT, history: [SENT] }));
    expect(await screen.findByText('The save got no clear answer, so the screen read the cap again: the cap in force is the one you sent.'))
      .toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('the cap in force is the one you sent');
    expectNoGuess();
    expect(screen.getByText('Highest stage: No contact')).toBeTruthy();
    expect(noteField().value).toBe('After the layoff');
    expect(posts).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test('the cap in force is not the one sent: the record is shown and the typing is kept', async () => {
    const OTHER = { ...CAP, cap_id: 'cap-3', set_by_name: 'Coach Lee' };
    const onSaved = await saveWithNoAnswer(() => respond({ error: 'boom' }, 500), () => respond({ ok: true, cap: OTHER, history: [OTHER] }));
    expect(await screen.findByText(/the cap in force is not the one you sent\. It is shown above, and what you typed is still in the form\./))
      .toBeTruthy();
    expectNoGuess();
    expect(screen.getByText('Highest stage: Controlled sparring')).toBeTruthy();
    expect(screen.getByText(/Set by Coach Lee/)).toBeTruthy();
    expect(stageField().value).toBe('none');
    expect(sessionsField().value).toBe('2');
    expect(noteField().value).toBe('  After the layoff ');
    expect(posts).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test('the same limits with a different note are not the cap sent', async () => {
    await saveWithNoAnswer(() => Promise.reject(new Error('offline')), () => respond({ ok: true, cap: { ...SENT, note: 'Someone else' }, history: [] }));
    expect(await screen.findByText(/the cap in force is not the one you sent/)).toBeTruthy();
    expect(noteField().value).toBe('  After the layoff ');
  });

  const UNKNOWN = 'The save got no clear answer, so it is not known whether the cap saved, and the screen could not read it again. Check the cap before you save it again.';

  test('the read again fails too: it is not known, the cap on screen is called old, and other places read it again', async () => {
    const onSaved = await saveWithNoAnswer(() => Promise.reject(new Error('offline')), () => Promise.reject(new Error('offline')));
    expect(await screen.findByText(UNKNOWN)).toBeTruthy();
    expectNoGuess();
    expect(screen.getByText('When last read, before your save, no cap was set.')).toBeTruthy();
    expect(screen.queryByText(/No cap set/)).toBeNull();
    expect(stageField().value).toBe('none');
    expect(sessionsField().value).toBe('2');
    expect(posts).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  test('the read again fails too, over a cap that was set: it is shown as last read, before the save', async () => {
    let saveSent = false;
    serve(
      () => (saveSent ? Promise.reject(new Error('offline')) : respond({ ok: true, cap: CAP, history: [CAP] })),
      () => { saveSent = true; return respond({ error: 'boom' }, 502); },
    );
    render(<ContactCapPanel athleteId="ath-1" athleteName="Sam" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sparring cap' }));
    await screen.findByText('Highest stage: Controlled sparring');
    fireEvent.change(stageField(), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
    expect(await screen.findByText(UNKNOWN)).toBeTruthy();
    expect(screen.getByText('As last read, before your save:')).toBeTruthy();
    expect(screen.getByText('Highest stage: Controlled sparring')).toBeTruthy();
  });

  test('Check again runs the same check, keeps what was typed, and a good read clears the old-value words', async () => {
    let readWorks = false;
    const onSaved = await saveWithNoAnswer(
      () => Promise.reject(new Error('offline')),
      () => (readWorks ? respond({ ok: true, cap: SENT, history: [SENT] }) : Promise.reject(new Error('offline'))),
    );
    await screen.findByText(UNKNOWN);
    // A second failure keeps the button and the old-value words.
    fireEvent.change(sessionsField(), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(gets).toHaveLength(3));
    expect(await screen.findByText(UNKNOWN)).toBeTruthy();
    expect(screen.getByText('When last read, before your save, no cap was set.')).toBeTruthy();
    readWorks = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('The save got no clear answer, so the screen read the cap again: the cap in force is the one you sent.')).toBeTruthy();
    expect(screen.queryByText(/before your save/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(screen.getByText('Highest stage: No contact')).toBeTruthy();
    expect(sessionsField().value).toBe('3');
    expect(posts).toHaveLength(1);
    expect(onSaved).toHaveBeenCalledTimes(3);
  });

  test('only a read that lands clears the old-value words: a refused save keeps them', async () => {
    let refuse = false;
    let saveSent = false;
    serve(
      () => (saveSent ? Promise.reject(new Error('offline')) : respond({ ok: true, cap: null, history: [] })),
      () => { if (refuse) return respond({ error: 'That stage is not allowed.' }, 400); saveSent = true; return Promise.reject(new Error('offline')); },
    );
    render(<ContactCapPanel athleteId="ath-1" athleteName="Sam" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sparring cap' }));
    await screen.findByText(/No cap set/);
    fireEvent.change(stageField(), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
    await screen.findByText(UNKNOWN);
    // The form refuses it, before any request.
    fireEvent.change(sessionsField(), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
    expect(screen.getByText('When last read, before your save, no cap was set.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    // The server refuses it with its own words.
    fireEvent.change(sessionsField(), { target: { value: '2' } });
    refuse = true;
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
    expect(await screen.findByText('That stage is not allowed.')).toBeTruthy();
    expect(screen.getByText('When last read, before your save, no cap was set.')).toBeTruthy();
    expect(screen.queryByText(/No cap set/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  });

  test('while Check again is out, Save and Check again are locked', async () => {
    let answer: (r: Response) => void = () => undefined;
    let held = false;
    await saveWithNoAnswer(() => Promise.reject(new Error('offline')), () => (held ? new Promise<Response>((r) => { answer = r; }) : Promise.reject(new Error('offline'))));
    await screen.findByText(UNKNOWN);
    held = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByRole('button', { name: 'Save cap' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { answer(await respond({ ok: true, cap: SENT, history: [SENT] })); });
    expect(await screen.findByText(/the cap in force is the one you sent/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save cap' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('a clear with no clear answer, and no cap in force after it, is the cap sent', async () => {
    let saveSent = false;
    serve(
      () => respond(saveSent ? { ok: true, cap: null, history: [CAP] } : { ok: true, cap: CAP, history: [CAP] }),
      () => { saveSent = true; return Promise.reject(new Error('offline')); },
    );
    openPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear cap' }));
    expect(await screen.findByText(/the cap in force is the one you sent/)).toBeTruthy();
    expect(screen.getByText(/No cap set/)).toBeTruthy();
  });

  test('closed while the save was out: the read lands nowhere and the panel stays closed', async () => {
    let release: (r: Response) => void = () => {};
    let saveSent = false;
    serve(
      () => respond(saveSent ? { ok: true, cap: SENT, history: [SENT] } : { ok: true, cap: null, history: [] }),
      () => { saveSent = true; return new Promise<Response>((resolve) => { release = resolve; }); },
    );
    openPanel();
    await screen.findByText(/No cap set/);
    fireEvent.change(stageField(), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Hide sparring cap' }));
    await act(async () => {
      release(respond(null, 502));
    });
    await waitFor(() => expect(gets).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Sparring cap' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/clear answer/)).toBeNull();
  });
});
