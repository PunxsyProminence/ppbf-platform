/**
 * @jest-environment jsdom
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import MinorLimitsPanel, { LIMIT_TYPES, describeLimit } from './MinorLimitsPanel';
// The server's own constants, so a fourth type or a changed bound fails here.
// athleteMinorLimits.ts reaches pg through db.ts, which jsdom cannot load, so
// db is stubbed; nothing below calls it.
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
import { MINOR_LIMIT_TYPES, NOTE_MAX, SUPERVISION_TEXT_MAX } from '@/src/server/pilot/athleteMinorLimits';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const HEAT = {
  limit_id: 'lim-heat',
  athlete_id: 'ath-1',
  limit_type: 'heat_exposure_minutes_per_session',
  value_number: 20,
  value_text: null,
  unit: 'minutes',
  note: 'Asthma; parent asked',
  set_by_account_id: 'acct-coach',
  set_by_role: 'coach',
  set_by_name: 'Coach Jason',
  set_at: '2026-10-07T12:00:00.000Z',
};
const SUPERVISION = {
  ...HEAT,
  limit_id: 'lim-sup',
  limit_type: 'supervision',
  value_number: null,
  value_text: 'Coach within arm’s reach for all pad work',
  unit: 'text',
  note: '',
};
const CLEARED_CUT = {
  ...HEAT,
  limit_id: 'lim-cut-cleared',
  limit_type: 'weight_cut_max_percent_body_weight',
  value_number: null,
  unit: 'percent_body_weight',
  note: 'No longer cutting',
};

const NONE = { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null };
const LIMITS_URL = '/api/pilot/coach/athlete-minor-limits';
const CAPS_URL = '/api/pilot/coach/athlete-contact-caps';

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

interface Call { url: string; init?: RequestInit }
let calls: Call[];
let bodies: Array<Record<string, unknown>>;

/** Records every request; assertions happen in the test body, never inside the double. */
function serve(handlers: {
  limits?: () => Response;
  caps?: () => Response;
  post?: () => Response;
} = {}) {
  calls = [];
  bodies = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (init?.method === 'POST') {
      bodies.push(JSON.parse(String(init.body)));
      return handlers.post ? handlers.post() : respond({ ok: true, limit: HEAT, written: HEAT });
    }
    if (url.includes(CAPS_URL)) return handlers.caps ? handlers.caps() : respond({ ok: true, cap: null, history: [] });
    return handlers.limits
      ? handlers.limits()
      : respond({ ok: true, athlete_is_minor: true, limit_types: MINOR_LIMIT_TYPES, limits: NONE, history: [] });
  }) as unknown as typeof fetch;
}

function openPanel() {
  render(<MinorLimitsPanel athleteId="ath-1" athleteName="Sam" />);
  fireEvent.click(screen.getByRole('button', { name: 'Limits' }));
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the panel’s three types are the server’s three, in its order', () => {
  expect([...LIMIT_TYPES]).toEqual([...MINOR_LIMIT_TYPES]);
});

test('reads nothing until opened, then reads limits and the contact cap for that athlete with credentials', async () => {
  serve();
  render(<MinorLimitsPanel athleteId="ath-1" athleteName="Sam" />);
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Limits' }));
  await screen.findByText(/Minor — these limits/);
  const urls = calls.map((c) => c.url);
  expect(urls).toContain(`${LIMITS_URL}?athlete_id=ath-1`);
  expect(urls).toContain(`${CAPS_URL}?athlete_id=ath-1`);
  expect(calls.every((c) => c.init?.credentials === 'include')).toBe(true);
});

test('with no limit set, every type says so, no field holds a suggested value, and Clear is not offered', async () => {
  serve();
  openPanel();
  await screen.findByText(/Minor — these limits/);
  expect(screen.getAllByText(/No limit set\. The app never picks one/)).toHaveLength(3);
  for (const id of ['ath-1-heat_exposure_minutes_per_session', 'ath-1-weight_cut_max_percent_body_weight', 'ath-1-supervision']) {
    expect((document.getElementById(`minor-limits-${id}`) as HTMLInputElement).value).toBe('');
  }
  expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  expect(screen.getByText('No sparring cap set.')).toBeTruthy();
});

test('an adult is labelled adult, from the server, and limits still show', async () => {
  serve({
    limits: () => respond({ ok: true, athlete_is_minor: false, limits: { ...NONE, heat_exposure_minutes_per_session: HEAT }, history: [HEAT] }),
  });
  openPanel();
  await screen.findByText(/Adult — limits are recorded/);
  expect(screen.getByText('Heat exposure: at most 20 minutes per session')).toBeTruthy();
  expect(screen.getByText('Reason: Asthma; parent asked')).toBeTruthy();
  expect(screen.getByText(/Set by Coach Jason on/)).toBeTruthy();
  // The form starts from the coach's own number.
  expect((document.getElementById('minor-limits-ath-1-heat_exposure_minutes_per_session') as HTMLInputElement).value).toBe('20');
  expect(screen.getAllByRole('button', { name: 'Clear' })).toHaveLength(1);
});

test('with a limit in force the value field starts from it, but the reason field starts EMPTY, so an old reason is never recorded against a new write', async () => {
  serve({
    limits: () => respond({ ok: true, athlete_is_minor: true, limits: { ...NONE, heat_exposure_minutes_per_session: HEAT }, history: [HEAT] }),
  });
  openPanel();
  await screen.findByText('Reason: Asthma; parent asked');
  expect((document.getElementById('minor-limits-ath-1-heat_exposure_minutes_per_session') as HTMLInputElement).value).toBe('20');
  expect((document.getElementById('minor-limits-ath-1-heat_exposure_minutes_per_session-note') as HTMLInputElement).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({ athlete_id: 'ath-1', limit_type: 'heat_exposure_minutes_per_session', value: null, note: '' });
});

test('saving one type keeps what the coach has typed, unsaved, in the other two, says Saved, and shows no Reading flash', async () => {
  serve();
  openPanel();
  await screen.findByText(/Minor — these limits/);
  const heat = document.getElementById('minor-limits-ath-1-heat_exposure_minutes_per_session') as HTMLInputElement;
  const heatNote = document.getElementById('minor-limits-ath-1-heat_exposure_minutes_per_session-note') as HTMLInputElement;
  fireEvent.change(heat, { target: { value: '30' } });
  fireEvent.change(heatNote, { target: { value: 'not saved yet' } });
  fireEvent.change(document.getElementById('minor-limits-ath-1-supervision')!, { target: { value: 'In view' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save supervision' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(screen.queryByText('Reading…')).toBeNull();
  expect(await screen.findByText('Saved')).toBeTruthy();
  expect(calls.filter((c) => c.url === `${LIMITS_URL}?athlete_id=ath-1`)).toHaveLength(2);
  expect(heat.value).toBe('30');
  expect(heatNote.value).toBe('not saved yet');
});

test.each([['.5', 0.5], ['5.', 5], ['007', 7], ['2.50', 2.5]])('accepts %s as a coach would type it on a tablet', async (typed, sent) => {
  serve();
  openPanel();
  await screen.findByText(/Minor — these limits/);
  fireEvent.change(document.getElementById('minor-limits-ath-1-weight_cut_max_percent_body_weight')!, { target: { value: typed } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Save limit' })[1]);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0].value).toBe(sent);
});

test.each([['null', null], ['absent', undefined], ['blank', '   ']])('a writer the server could not name (%s) reads "a coach" in force and in history', async (_label, name) => {
  const row = { ...HEAT, set_by_name: name };
  if (name === undefined) delete (row as Partial<typeof HEAT>).set_by_name;
  serve({
    limits: () => respond({ ok: true, athlete_is_minor: false, limits: { ...NONE, heat_exposure_minutes_per_session: row }, history: [row] }),
  });
  openPanel();
  await screen.findByText(/Adult — limits are recorded/);
  expect(screen.getByText(/Set by a coach on/)).toBeTruthy();
  expect(screen.queryByText(/null|undefined/)).toBeNull();
});

test.each([['a number', 7], ['an object', {}], ['a boolean', false]])('a writer name that is %s is unreadable, never "a coach"', async (_label, name) => {
  const row = { ...HEAT, set_by_name: name };
  serve({
    limits: () => respond({ ok: true, athlete_is_minor: false, limits: { ...NONE, heat_exposure_minutes_per_session: row }, history: [HEAT] }),
  });
  openPanel();
  expect(await screen.findByText(/This athlete’s limits could not be read just now/)).toBeTruthy();
  expect(screen.queryByText(/Adult — limits are recorded/)).toBeNull();
  expect(screen.queryByText(/a coach on/)).toBeNull();
});

test('the contact cap is shown read-only with a link to its own page, and is never set here', async () => {
  serve({
    caps: () => respond({ ok: true, cap: { cap_id: 'cap-1', highest_allowed_stage: 'controlled_sparring', max_hard_open_sessions_per_7_days: 1 }, history: [] }),
  });
  openPanel();
  await screen.findByText(/Cap in force: highest stage/);
  expect(screen.getByText(/at most 1 hard or open sessions in any 7 days/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Sparring Caps' }).getAttribute('href')).toBe('#sparring-caps');
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getAllByRole('button').map((b) => b.textContent)).not.toContain('Save cap');
});

test('saving a heat limit posts that ONE type with the number and the reason; the form reloads after', async () => {
  serve();
  openPanel();
  await screen.findByText(/Minor — these limits/);
  fireEvent.change(document.getElementById('minor-limits-ath-1-heat_exposure_minutes_per_session')!, { target: { value: '20' } });
  fireEvent.change(document.getElementById('minor-limits-ath-1-heat_exposure_minutes_per_session-note')!, { target: { value: 'Asthma' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Save limit' })[0]);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({ athlete_id: 'ath-1', limit_type: 'heat_exposure_minutes_per_session', value: 20, note: 'Asthma' });
  await waitFor(() => expect(calls.filter((c) => c.url === `${LIMITS_URL}?athlete_id=ath-1`)).toHaveLength(2));
});

test('saving supervision posts the coach’s words as text', async () => {
  serve();
  openPanel();
  await screen.findByText(/Minor — these limits/);
  fireEvent.change(document.getElementById('minor-limits-ath-1-supervision')!, { target: { value: '  Within arm’s reach  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save supervision' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({ athlete_id: 'ath-1', limit_type: 'supervision', value: 'Within arm’s reach', note: '' });
});

test('Clear sends value null for that one type and keeps the reason typed', async () => {
  serve({
    limits: () => respond({ ok: true, athlete_is_minor: true, limits: { ...NONE, supervision: SUPERVISION }, history: [SUPERVISION] }),
  });
  openPanel();
  await screen.findByRole('button', { name: 'Clear' });
  fireEvent.change(document.getElementById('minor-limits-ath-1-supervision-note')!, { target: { value: 'Now 16 and cleared by coach' } });
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({ athlete_id: 'ath-1', limit_type: 'supervision', value: null, note: 'Now 16 and cleared by coach' });
});

test.each([
  ['a blank number', 'heat_exposure_minutes_per_session', '', /Enter a number, 0 or more/],
  ['a non-number', 'weight_cut_max_percent_body_weight', '1e2', /Enter a number, 0 or more/],
  ['three decimals', 'weight_cut_max_percent_body_weight', '2.555', /at most two decimal places/],
  ['a negative', 'heat_exposure_minutes_per_session', '-5', /Enter a number, 0 or more/],
  ['blank supervision', 'supervision', '   ', /Write the supervision you require/],
  ['a number past the column', 'heat_exposure_minutes_per_session', '1000000', /holds numbers up to 999999\.99/],
])('refuses %s on screen and sends nothing', async (_label, type, typed, message) => {
  serve();
  openPanel();
  await screen.findByText(/Minor — these limits/);
  fireEvent.change(document.getElementById(`minor-limits-ath-1-${type}`)!, { target: { value: typed } });
  const label = type === 'supervision' ? 'Save supervision' : 'Save limit';
  const index = type === 'heat_exposure_minutes_per_session' ? 0 : 1;
  fireEvent.click(screen.getAllByRole('button', { name: label })[type === 'supervision' ? 0 : index]);
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.getByText('NOT SAVED')).toBeTruthy();
  expect(bodies).toHaveLength(0);
});

test('the server’s refusal is shown under the type it refused, in its own words', async () => {
  serve({ post: () => respond({ ok: false, error: 'a percentage of body weight cannot be more than 100' }, 400) });
  openPanel();
  await screen.findByText(/Minor — these limits/);
  fireEvent.change(document.getElementById('minor-limits-ath-1-weight_cut_max_percent_body_weight')!, { target: { value: '150' } });
  fireEvent.click(screen.getAllByRole('button', { name: 'Save limit' })[1]);
  expect(await screen.findByText('a percentage of body weight cannot be more than 100')).toBeTruthy();
  expect(bodies).toHaveLength(1);
});

// HOLDFORM-1 PR c (5B-F5): a save with no clear answer is never reported as
// saved or not saved. The panel reads again and says what the record shows.
describe('a save with no clear answer reads the limits again', () => {
  const HEAT_ID = 'minor-limits-ath-1-heat_exposure_minutes_per_session';
  const SENT = { ...HEAT, limit_id: 'lim-heat-2', value_number: 10, note: 'Hot week' };
  const heatValue = () => document.getElementById(HEAT_ID) as HTMLInputElement;
  const heatNote = () => document.getElementById(`${HEAT_ID}-note`) as HTMLInputElement;
  const minor = (limits: Record<string, unknown>, history: unknown[] = []) =>
    respond({ ok: true, athlete_is_minor: true, limit_types: MINOR_LIMIT_TYPES, limits: { ...NONE, ...limits }, history });

  /** Opens on no limits, types a heat limit, presses Save; reads after the save answer `after`. */
  async function saveWithNoAnswer(post: () => Response, after: () => Response) {
    let saveSent = false;
    serve({ post: () => { saveSent = true; return post(); }, limits: () => (saveSent ? after() : minor({})) });
    openPanel();
    await screen.findByText(/Minor — these limits/);
    fireEvent.change(heatValue(), { target: { value: '10' } });
    fireEvent.change(heatNote(), { target: { value: ' Hot week  ' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save limit' })[0]);
    await waitFor(() => expect(calls.filter((c) => c.init?.method !== 'POST' && c.url.includes(LIMITS_URL))).toHaveLength(2));
  }

  const expectNoGuess = () => {
    expect(screen.queryByText(/Nothing changed/)).toBeNull();
    expect(screen.queryByText(/NOT SAVED/)).toBeNull();
    expect(screen.queryByText(/not saved/i)).toBeNull();
    expect(screen.queryByText('Saved')).toBeNull();
  };

  test.each([
    ['the connection fails', () => { throw new Error('offline'); }],
    ['the server fails (500)', () => respond({ error: 'boom' }, 500)],
    ['a 502 with no body', () => respond(null, 502)],
    ['a success comes back unreadable', () => respond(null, 200)],
  ])('%s, and the limit in force is the one sent: it says so and refills that type', async (_how, post) => {
    await saveWithNoAnswer(post, () => minor({ heat_exposure_minutes_per_session: SENT }, [SENT]));
    expect(await screen.findByText('The save got no clear answer, so the screen read the limit again: the limit in force is the one you sent.'))
      .toBeTruthy();
    expectNoGuess();
    expect(screen.getAllByText('Heat exposure: at most 10 minutes per session').length).toBeGreaterThan(0);
    expect(heatValue().value).toBe('10');
    // Refilled as after a normal save: the reason box is empty for the next change.
    expect(heatNote().value).toBe('');
    expect(bodies).toHaveLength(1);
  });

  test('the limit in force is not the one sent: the record is shown and the typing is kept', async () => {
    await saveWithNoAnswer(() => respond({ error: 'boom' }, 503), () => minor({ heat_exposure_minutes_per_session: HEAT }, [HEAT]));
    expect(await screen.findByText(/the limit in force is not the one you sent\. It is shown above, and what you typed is still in the form\./))
      .toBeTruthy();
    expectNoGuess();
    expect(screen.getAllByText('Heat exposure: at most 20 minutes per session').length).toBeGreaterThan(0);
    expect(heatValue().value).toBe('10');
    expect(heatNote().value).toBe(' Hot week  ');
    expect(bodies).toHaveLength(1);
  });

  const UNKNOWN = 'The save got no clear answer, so it is not known whether the limit saved, and the screen could not read it again. Check the limit before you save it again.';
  const heatSection = () => heatValue().closest('section') as HTMLElement;

  test('the read again fails too: it is not known, and only the limit sent is called old', async () => {
    await saveWithNoAnswer(() => { throw new Error('offline'); }, () => { throw new Error('offline'); });
    expect(await screen.findByText(UNKNOWN)).toBeTruthy();
    expectNoGuess();
    expect(within(heatSection()).getByText('When last read, before your save, no limit was set.')).toBeTruthy();
    expect(within(heatSection()).queryByText(/No limit set/)).toBeNull();
    // The other limits were not sent: they keep their own words.
    expect(screen.getAllByText(/No limit set/)).toHaveLength(LIMIT_TYPES.length - 1);
    expect(heatValue().value).toBe('10');
    expect(heatNote().value).toBe(' Hot week  ');
    expect(screen.queryByText(/could not be read just now/)).toBeNull();
  });

  test('the read again fails too, over a limit that was set: it is shown as last read, before the save', async () => {
    let saveSent = false;
    serve({ post: () => { saveSent = true; return respond(null, 503); }, limits: () => { if (saveSent) throw new Error('offline'); return minor({ heat_exposure_minutes_per_session: HEAT }, [HEAT]); } });
    openPanel();
    await screen.findByText('Heat exposure: at most 20 minutes per session');
    fireEvent.change(heatValue(), { target: { value: '10' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save limit' })[0]);
    expect(await screen.findByText(UNKNOWN)).toBeTruthy();
    expect(within(heatSection()).getByText('As last read, before your save:')).toBeTruthy();
    expect(within(heatSection()).getByText('Heat exposure: at most 20 minutes per session')).toBeTruthy();
    expect(screen.getAllByText(/before your save/)).toHaveLength(1);
  });

  test('Check again runs the same check, keeps what was typed, and a good read clears the old-value words', async () => {
    let readWorks = false;
    await saveWithNoAnswer(
      () => { throw new Error('offline'); },
      () => { if (!readWorks) throw new Error('offline'); return minor({ heat_exposure_minutes_per_session: SENT }, [SENT]); },
    );
    await screen.findByText(UNKNOWN);
    fireEvent.change(heatNote(), { target: { value: 'Typed after' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(calls.filter((c) => c.init?.method !== 'POST' && c.url.includes(LIMITS_URL))).toHaveLength(3));
    expect(await screen.findByText(UNKNOWN)).toBeTruthy();
    expect(screen.getByText('When last read, before your save, no limit was set.')).toBeTruthy();
    readWorks = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('The save got no clear answer, so the screen read the limit again: the limit in force is the one you sent.')).toBeTruthy();
    expect(screen.queryByText(/before your save/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(screen.getByText('Heat exposure: at most 10 minutes per session')).toBeTruthy();
    expect(heatNote().value).toBe('Typed after');
    expect(bodies).toHaveLength(1);
  });

  test('a save of another limit keeps the old-value words of the first, and a failed read of its own adds its own', async () => {
    let saveSent = false;
    serve({ post: () => { saveSent = true; throw new Error('offline'); }, limits: () => { if (saveSent) throw new Error('offline'); return minor({}); } });
    openPanel();
    await screen.findByText(/Minor — these limits/);
    fireEvent.change(heatValue(), { target: { value: '10' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save limit' })[0]);
    await screen.findByText(UNKNOWN);
    const weight = document.getElementById('minor-limits-ath-1-weight_cut_max_percent_body_weight') as HTMLInputElement;
    // Refused by the form: nothing is read, and the heat limit is still called old.
    fireEvent.change(weight, { target: { value: 'lots' } });
    fireEvent.click(within(weight.closest('section') as HTMLElement).getByRole('button', { name: 'Save limit' }));
    expect(within(heatSection()).getByText('When last read, before your save, no limit was set.')).toBeTruthy();
    // Sent with no clear answer, and its read fails too: both are called old.
    fireEvent.change(weight, { target: { value: '3' } });
    fireEvent.click(within(weight.closest('section') as HTMLElement).getByRole('button', { name: 'Save limit' }));
    await waitFor(() => expect(screen.getAllByText(UNKNOWN)).toHaveLength(2));
    expect(screen.getAllByText('When last read, before your save, no limit was set.')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Check again' })).toHaveLength(2);
  });

  test('supervision is compared as stored: trimmed text and note', async () => {
    const SUP = { ...SUPERVISION, value_text: 'Coach present', note: 'Parent asked' };
    let saveSent = false;
    serve({ post: () => { saveSent = true; throw new Error('offline'); }, limits: () => (saveSent ? minor({ supervision: SUP }, [SUP]) : minor({})) });
    openPanel();
    await screen.findByText(/Minor — these limits/);
    fireEvent.change(document.getElementById('minor-limits-ath-1-supervision')!, { target: { value: '  Coach present ' } });
    fireEvent.change(document.getElementById('minor-limits-ath-1-supervision-note')!, { target: { value: 'Parent asked ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save supervision' }));
    expect(await screen.findByText(/the limit in force is the one you sent/)).toBeTruthy();
  });

  test('a 4xx refusal keeps the server’s own words and does not read again', async () => {
    serve({ post: () => respond({ error: 'This account may not set limits for this athlete.' }, 403) });
    openPanel();
    await screen.findByText(/Minor — these limits/);
    fireEvent.change(heatValue(), { target: { value: '10' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save limit' })[0]);
    expect(await screen.findByText('This account may not set limits for this athlete.')).toBeTruthy();
    expect(screen.getByText(/NOT SAVED/)).toBeTruthy();
    expect(calls.filter((c) => c.init?.method !== 'POST' && c.url.includes(LIMITS_URL))).toHaveLength(1);
  });
});

test.each([
  ['a 403', () => respond({ error: 'no' }, 403)],
  ['a malformed body', () => respond({ ok: true, limits: {} })],
  ['a type missing', () => respond({ ok: true, athlete_is_minor: true, limits: { supervision: null }, history: [] })],
  ['an in-force row with no value', () => respond({ ok: true, athlete_is_minor: true, limits: { ...NONE, supervision: CLEARED_CUT }, history: [] })],
])('%s reads as unavailable, never as "no limit set"', async (_label, limits) => {
  serve({ limits });
  openPanel();
  expect(await screen.findByText(/could not be read just now\. Unknown is not “no limit set”/)).toBeTruthy();
  expect(screen.queryByText(/No limit set/)).toBeNull();
  // Law 3: the state carries a glyph as well as words.
  expect(screen.getByRole('alert').textContent).toContain('▲');
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(calls.filter((c) => c.url.startsWith(LIMITS_URL))).toHaveLength(2));
});

test('a cap that cannot be read says so without hiding the limits', async () => {
  serve({ caps: () => respond({}, 500) });
  openPanel();
  await screen.findByText(/Minor — these limits/);
  expect(await screen.findByText(/The sparring cap could not be read just now/)).toBeTruthy();
  expect(screen.queryByText('No sparring cap set.')).toBeNull();
});

test('history lists every write newest first, cleared rows included, with the reason', async () => {
  serve({
    limits: () => respond({ ok: true, athlete_is_minor: true, limits: { ...NONE, heat_exposure_minutes_per_session: HEAT }, history: [CLEARED_CUT, HEAT, SUPERVISION] }),
  });
  openPanel();
  await screen.findByText('Limit history (3)');
  const items = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
  expect(items[0]).toContain('Weight cut limit cleared');
  expect(items[0]).toContain('No longer cutting');
  expect(items[1]).toContain('Heat exposure: at most 20 minutes per session');
  expect(items[2]).toContain('Supervision: Coach within arm’s reach');
});

test('closing the panel drops a read that lands late, so it never reopens itself', async () => {
  let release: (() => void) | null = null;
  serve({
    limits: () => {
      // Returned through a promise the test releases after the panel closes.
      return new Promise<Response>((resolve) => {
        release = () => resolve(respond({ ok: true, athlete_is_minor: true, limits: NONE, history: [] }));
      }) as unknown as Response;
    },
  });
  openPanel();
  expect(screen.getByText('Reading…')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide limits' }));
  release!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByText(/No limit set/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Limits' })).toBeTruthy();
});

test('field lengths mirror the server’s bounds', async () => {
  serve();
  openPanel();
  await screen.findByText(/Minor — these limits/);
  expect((document.getElementById('minor-limits-ath-1-supervision') as HTMLInputElement).maxLength).toBe(SUPERVISION_TEXT_MAX);
  expect((document.getElementById('minor-limits-ath-1-supervision-note') as HTMLInputElement).maxLength).toBe(NOTE_MAX);
});

test('describeLimit names each type and its clearing', () => {
  expect(describeLimit(HEAT as never)).toBe('Heat exposure: at most 20 minutes per session');
  expect(describeLimit(SUPERVISION as never)).toBe('Supervision: Coach within arm’s reach for all pad work');
  expect(describeLimit(CLEARED_CUT as never)).toBe('Weight cut limit cleared');
  expect(describeLimit({ ...HEAT, value_number: 2.5, limit_type: 'weight_cut_max_percent_body_weight' } as never)).toBe('Weight cut: at most 2.5% of body weight');
});

// Lane AS-5 (#2131 QR3 = A; #2134 re-review): on Sparring and Limits a picked
// athlete's panel opens at once, and a cap saved in the Sparring Caps section
// moves capVersion so an open panel reads the cap again. Two cap reads can
// overlap; only the newest may land, so an older "no cap" never replaces the
// cap a coach just set.
test('openAtStart opens the panel; after a cap save the newest cap read wins over an older one', async () => {
  const SET_CAP = {
    cap_id: 'cap-new', set_at: '2026-11-23T08:00:00.000Z', set_by_name: 'Coach J', note: '',
    highest_allowed_stage: 'none', max_hard_open_sessions_per_7_days: null,
  };
  const capReplies: Array<(body: unknown) => void> = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes(CAPS_URL)) {
      return new Promise<Response>((resolve) => { capReplies.push((body) => resolve(respond(body))); });
    }
    return respond({ ok: true, athlete_is_minor: true, limits: NONE, history: [] });
  }) as unknown as typeof fetch;

  const { rerender } = render(<MinorLimitsPanel athleteId="ath-1" athleteName="Rosa" openAtStart capVersion={0} />);
  await waitFor(() => expect(capReplies).toHaveLength(1));
  rerender(<MinorLimitsPanel athleteId="ath-1" athleteName="Rosa" openAtStart capVersion={1} />);
  await waitFor(() => expect(capReplies).toHaveLength(2));

  // The newer read (after the save) answers first, with the cap just set...
  await act(async () => { capReplies[1]({ ok: true, cap: SET_CAP, history: [SET_CAP] }); });
  expect(await screen.findByText(/Cap in force: highest stage No contact/)).toBeTruthy();
  // ...then the older opening read answers "no cap". It must not land.
  await act(async () => { capReplies[0]({ ok: true, cap: null, history: [] }); });
  expect(screen.getByText(/Cap in force: highest stage No contact/)).toBeTruthy();
  expect(screen.queryByText('No sparring cap set.')).toBeNull();
});
