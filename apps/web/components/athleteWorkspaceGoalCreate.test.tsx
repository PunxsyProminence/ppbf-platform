/**
 * @jest-environment jsdom
 */

// The server picks a new goal's id (A-013): the athlete page sends none, and a
// progress report on the new card names the id that came back.
// A save with no usable answer is read back before a retry is offered (A-013b).

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import AthleteWorkspace, { isSameSender } from './AthleteWorkspace';

const posts: Array<{ url: string; body: Record<string, unknown> }> = [];

/* The goal create and the goal list, with each way a reply can go missing.
   The store keeps what the server keeps: a picked id, the trimmed words and
   the page's own created_at. */
type Reply = 'ok' | 'stored-reply-lost' | 'stored-500' | 'stored-unreadable' | 'stored-no-id' | 'never-stored' | 'refused' | '401' | '403' | '429';
let reply: Reply;
let listAnswer: 'ok' | 'down' | 'error' | 'no-items' | 'items-not-a-list' | 'items-false' | 'signed-out' | 'forbidden-wordless' | 'signed-out-null';
let stored: Array<Record<string, unknown>>;
let listUrls: string[];
let session: Record<string, unknown> | 'unreadable' | 'error' | 'null' | 'hangs';
let sessionCalls: number;
let onSession: (call: number) => void;
/** Runs as a create or a list read is being answered: a switch, a late commit. */
let onCreate: () => void;
let onList: () => void;
let hold: Promise<void> | null;
let holdReply: Promise<void> | null;
let holdSession: Promise<void> | null;
let holdUpdate: Promise<void> | null;
let holdCounts: Promise<void> | null;
let listFailures: number;

const ME = { authenticated: true, organization_id: 'gym_a', account_id: 'acct_a', athlete_id: 'ath_test' };

const store = (body: Record<string, unknown>) => {
  const row = { ...body, goal_id: `stored-${stored.length + 1}`, title: String(body.title).trim(), metric: String(body.metric).trim() };
  stored.push(row);
  return row;
};

beforeEach(() => {
  posts.length = 0;
  reply = 'ok';
  listAnswer = 'ok';
  stored = [];
  listUrls = [];
  session = ME;
  sessionCalls = 0;
  onSession = () => {};
  onCreate = () => {};
  onList = () => {};
  hold = null;
  holdCounts = null;
  holdReply = null;
  holdSession = null;
  holdUpdate = null;
  listFailures = 0;
  Element.prototype.scrollIntoView = jest.fn();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => ({ ok: true, json: async () => body }) as unknown as Response;
    if (init?.method === 'POST' && typeof init.body === 'string') posts.push({ url, body: JSON.parse(init.body) });
    if (url.includes('/api/pilot/auth/session')) {
      onSession(++sessionCalls);
      if (holdSession) await holdSession;
      if (session === 'unreadable') throw new TypeError('Failed to fetch');
      if (session === 'error') return { ok: false, status: 503, json: async () => ME } as unknown as Response;
      if (session === 'null') return json(null);
      if (session === 'hangs') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return json(session);
    }
    if (url.endsWith('/api/pilot/goals')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const status = (code: number, payload: unknown) => ({ ok: false, status: code, json: async () => payload }) as unknown as Response;
      if (hold) await hold;
      onCreate();
      if (reply === 'refused') return status(400, { error: 'That date is not allowed.' });
      if (reply === '401') return status(401, {});
      if (reply === '403') return status(403, null);
      if (reply === '429') return status(429, null);
      if (reply === 'never-stored') throw new TypeError('Failed to fetch');
      const row = store(body);
      if (holdReply) await holdReply;
      if (reply === 'stored-reply-lost') throw new TypeError('Failed to fetch');
      if (reply === 'stored-500') return status(500, { error: 'Internal server error' });
      if (reply === 'stored-unreadable') return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } } as unknown as Response;
      if (reply === 'stored-no-id') return json({ ok: true });
      return json({ ok: true, goal_id: row.goal_id });
    }
    if (url.endsWith('/api/pilot/goals/update')) {
      if (holdUpdate) await holdUpdate;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      // Stored as the server would, and replaced, so an earlier read keeps the old row.
      stored = stored.map((row) => (row.goal_id === body.goal_id ? { ...row, progress_percent: body.progress_percent } : row));
      return json({ ok: true });
    }
    if (url.includes('/api/pilot/goals/list')) {
      if (listAnswer === 'down') throw new TypeError('Failed to fetch');
      if (listAnswer === 'error') return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
      if (listAnswer === 'no-items') return json({});
      if (listAnswer === 'items-not-a-list') return json({ items: 'none' });
      if (listAnswer === 'items-false') return json({ items: false });
      if (listAnswer === 'signed-out') return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) } as unknown as Response;
      if (listAnswer === 'forbidden-wordless') return { ok: false, status: 403, json: async () => ({}) } as unknown as Response;
      if (listAnswer === 'signed-out-null') return { ok: false, status: 401, json: async () => null } as unknown as Response;
      if (listFailures > 0) {
        listFailures -= 1;
        throw new TypeError('Failed to fetch');
      }
      listUrls.push(url);
      const query = new URL(url, 'http://test').searchParams;
      const offset = Number(query.get('offset'));
      // What this read sees is fixed before anything that commits after it.
      const page = stored.slice(offset, offset + Number(query.get('limit')));
      onList();
      return json({ items: page });
    }
    if (url.includes('/api/pilot/goals/active-count') && holdCounts) await holdCounts;
    if (url.includes('/api/pilot/goals/active-count')) return json({ own_words_active: 0, own_words_total: 0 });
    if (url.includes('/api/pilot/announcements/get')) return json({ ok: true, announcements: [] });
    if (url.includes('/api/pilot/drill-library')) return json({ drills: [] });
    if (url.includes('/api/pilot/athlete/check-in')) return json({ today: null, recent: [] });
    return json({ items: [] });
  }) as unknown as typeof fetch;
});

const sent = (suffix: string) => posts.filter((post) => post.url.endsWith(suffix)).map((post) => post.body);

const SAVED = "Goal's on the board. Now go work it.";
const NOT_SAVED = 'That goal is not on your list. Press Create Goal to try again.';
const NOT_KNOWN = 'It is not known whether that goal saved. Check your goal list before trying again.';

async function openGoalForm(title = 'Land the jab') {
  render(<AthleteWorkspace />);
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
  fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
  fireEvent.click(await screen.findByRole('button', { name: '+ New SMART Goal' }));
  // The board's own first read has finished, so what follows is the save's.
  await waitFor(() => expect(screen.queryByText('Loading your goals...')).toBeNull());
  fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: title } });
  fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2027-03-01' } });
  fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps' } });
}

// Lets every read the press started finish before an absence is asserted.
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const pressCreate = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Goal' })); });
};
const cards = (title = 'Land the jab') => screen.queryAllByRole('combobox', { name: `Report progress for ${title}` });
const creates = () => sent('/api/pilot/goals');

test('creating a goal sends no id, and reporting progress on it names the server id', async () => {
  await openGoalForm();
  await pressCreate();

  const report = await screen.findByRole('combobox', { name: 'Report progress for Land the jab' });
  expect(sent('/api/pilot/goals')).toHaveLength(1);
  expect(sent('/api/pilot/goals')[0]).not.toHaveProperty('goal_id');

  fireEvent.change(report, { target: { value: '30' } });
  await waitFor(() => expect(sent('/api/pilot/goals/update')).toHaveLength(1));
  expect(sent('/api/pilot/goals/update')[0]).toMatchObject({ goal_id: 'stored-1', progress_percent: 30 });
});

describe('a goal save with no usable answer (A-013b)', () => {
  test.each<Reply>(['stored-reply-lost', 'stored-500', 'stored-unreadable', 'stored-no-id'])(
    'the goal landed (%s): it says saved, offers no retry and sends once',
    async (how) => {
      reply = how;
      // Trailing spaces: the server trims the title and the metric it stores.
      await openGoalForm('Land the jab ');
      fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps ' } });
      await pressCreate();

      expect(await screen.findByText(SAVED)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Create Goal' })).toBeNull();
      expect(cards()).toHaveLength(1);
      expect(creates()).toHaveLength(1);

      // The card is the stored goal: a report on it names the stored id.
      fireEvent.change(cards()[0], { target: { value: '30' } });
      await waitFor(() => expect(sent('/api/pilot/goals/update')).toHaveLength(1));
      expect(sent('/api/pilot/goals/update')[0]).toMatchObject({ goal_id: 'stored-1' });
    },
  );

  test('the goal did not land: it says so, and the retry saves one goal', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();

    expect(await screen.findByText(NOT_SAVED)).toBeTruthy();
    expect(cards()).toHaveLength(0);
    expect((screen.getByLabelText('Goal title') as HTMLInputElement).value).toBe('Land the jab');

    reply = 'ok';
    await pressCreate();
    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(stored).toHaveLength(1);
    expect(cards()).toHaveLength(1);
  });

  test('a first send that lands after the screen looked is not sent again', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    store(creates()[0]);
    reply = 'ok';
    await pressCreate();

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(creates()).toHaveLength(1);
    expect(cards()).toHaveLength(1);
  });

  test.each<typeof listAnswer>(['down', 'error', 'no-items'])(
    'the re-read fails too (%s): not known, and nothing more is sent until the list reads',
    async (how) => {
      reply = 'stored-reply-lost';
      await openGoalForm();
      listAnswer = how;
      await pressCreate();

      expect(await screen.findByText(NOT_KNOWN)).toBeTruthy();
      expect(screen.queryByText(SAVED)).toBeNull();
      expect(screen.queryByText(NOT_SAVED)).toBeNull();

      await pressCreate();
      expect(screen.getByText(NOT_KNOWN)).toBeTruthy();
      expect(creates()).toHaveLength(1);

      listAnswer = 'ok';
      await pressCreate();
      expect(await screen.findByText(SAVED)).toBeTruthy();
      expect(creates()).toHaveLength(1);
      expect(cards()).toHaveLength(1);
    },
  );

  test('an older goal with the same title is not taken for this send', async () => {
    store({ title: 'Land the jab', metric: 'reps', target_date: '2027-03-01', created_at: '2026-01-01T00:00:00.000Z' });
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();

    expect(await screen.findByText(NOT_SAVED)).toBeTruthy();
    expect(screen.queryByText(SAVED)).toBeNull();
  });

  test('a retry that also goes unanswered still finds the first send when it lands', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();
    await screen.findByText(NOT_SAVED);
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    store(creates()[0]);
    await pressCreate();

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(creates()).toHaveLength(2);
    expect(stored).toHaveLength(1);
  });

  test('a stray space typed after an unanswered send is the same goal', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'down';
    await pressCreate();
    await screen.findByText(NOT_KNOWN);

    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Land the jab ' } });
    fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: ' reps' } });
    listAnswer = 'ok';
    await pressCreate();

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Goal' })).toBeNull();
    expect(creates()).toHaveLength(1);
  });

  test('not known, with the board unreadable: the board says it did not load', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'error';
    await pressCreate();

    expect(await screen.findByRole('button', { name: 'Try loading your goals again' })).toBeTruthy();
  });

  test.each<typeof listAnswer>(['no-items', 'items-not-a-list', 'items-false'])(
    'a list answer with no list (%s): the board says it did not load, not that it is empty',
    async (how) => {
      reply = 'stored-reply-lost';
      await openGoalForm();
      listAnswer = how;
      await pressCreate();

      expect(await screen.findByRole('button', { name: 'Try loading your goals again' })).toBeTruthy();
      expect(screen.queryByText(/Nothing on the board yet/)).toBeNull();
    },
  );

  test('a changed goal after an unanswered one: the earlier one is shown and the new one is kept, then sent', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'down';
    await pressCreate();
    await screen.findByText(NOT_KNOWN);

    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Double end bag' } });
    listAnswer = 'ok';
    reply = 'ok';
    await pressCreate();

    expect(await screen.findByText('Your earlier goal did save. Press Create Goal again to add this one.')).toBeTruthy();
    expect(creates()).toHaveLength(1);
    expect(cards()).toHaveLength(1);

    await pressCreate();
    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(creates()).toHaveLength(2);
    expect(cards('Double end bag')).toHaveLength(1);
    expect(cards()).toHaveLength(1);
  });

  test('a refusal keeps the server\'s own words and claims nothing else', async () => {
    reply = 'refused';
    await openGoalForm();
    await pressCreate();

    expect(await screen.findByText('That date is not allowed.')).toBeTruthy();
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
    expect(screen.queryByText(NOT_KNOWN)).toBeNull();
  });
});

const SWITCHED = 'The sign-in on this screen changed. Reload the page before you save a goal.';
const RELOAD = 'It is not known whether that goal saved. Reload the page and check your goal list before trying again.';
const NOT_SENT = 'The screen could not check who is signed in, so that goal was not sent. Reload the page before you save a goal.';
type Session = typeof session;
const UNCONFIRMED: Array<[string, Session]> = [
  ['errors', 'unreadable'],
  ['is not a 2xx', 'error'],
  ['is a null body', 'null'],
  ['says signed out', { authenticated: false }],
];
const noClaim = () => {
  for (const words of [SAVED, NOT_SAVED, NOT_KNOWN]) expect(screen.queryByText(words)).toBeNull();
  expect(cards()).toHaveLength(0);
};

describe('a goal answer that lands under another sign-in', () => {
  const others: Array<[string, Record<string, unknown>]> = [
    ['gym', { ...ME, organization_id: 'gym_b' }],
    ['account', { ...ME, account_id: 'acct_b' }],
    ['athlete', { ...ME, athlete_id: 'ath_other' }],
  ];

  test.each(others)('a different %s during the save: the answer is dropped', async (_what, other) => {
    await openGoalForm();
    onCreate = () => { session = other; };
    await pressCreate();

    expect(await screen.findByText(SWITCHED)).toBeTruthy();
    noClaim();
  });

  test.each<Reply>(['stored-reply-lost', 'never-stored', 'refused'])('a switch during a save answered %s is dropped too', async (how) => {
    reply = how;
    await openGoalForm();
    onCreate = () => { session = { ...ME, account_id: 'acct_b' }; };
    await pressCreate();

    expect(await screen.findByText(SWITCHED)).toBeTruthy();
    expect(screen.queryByText('That date is not allowed.')).toBeNull();
    noClaim();
  });

  test('a switch during the list read: the found goal is not shown, and the send is forgotten', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    onList = () => { session = { ...ME, organization_id: 'gym_b' }; };
    await pressCreate();

    expect(await screen.findByText(SWITCHED)).toBeTruthy();
    noClaim();
  });

  test('a switch during the read before a retry: nothing is sent', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    onList = () => { session = { ...ME, account_id: 'acct_b' }; };
    await pressCreate();

    expect(await screen.findByText(SWITCHED)).toBeTruthy();
    expect(creates()).toHaveLength(1);
  });

  test.each(UNCONFIRMED)('a session check after the save that %s: nothing is shown, not known', async (_how, bad) => {
    await openGoalForm();
    onCreate = () => { session = bad; };
    await pressCreate();

    expect(await screen.findByText(RELOAD)).toBeTruthy();
    noClaim();
    expect((screen.getByLabelText('Goal title') as HTMLInputElement).value).toBe('Land the jab');

    // The send stays held: once the sign-in reads again it is found, not re-sent.
    onCreate = () => {};
    session = ME;
    await pressCreate();
    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(creates()).toHaveLength(1);
  });

  test('a session check that never answers is given up on after ten seconds: not known', async () => {
    await openGoalForm();
    onCreate = () => { session = 'hangs'; };
    jest.useFakeTimers();
    try {
      await pressCreate();
      await act(async () => { await jest.advanceTimersByTimeAsync(9_000); });
      expect(screen.queryByText(RELOAD)).toBeNull();
      await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
      expect(screen.getByText(RELOAD)).toBeTruthy();
      noClaim();
    } finally {
      jest.useRealTimers();
    }
  });

  test.each(UNCONFIRMED)('a session check before the first send that %s: nothing is sent', async (_how, bad) => {
    await openGoalForm();
    session = bad;
    await pressCreate();

    expect(await screen.findByText(NOT_SENT)).toBeTruthy();
    expect(creates()).toHaveLength(0);
  });

  test('another sign-in before the first send: nothing is sent', async () => {
    await openGoalForm();
    session = { ...ME, organization_id: 'gym_b' };
    await pressCreate();

    expect(await screen.findByText(SWITCHED)).toBeTruthy();
    expect(creates()).toHaveLength(0);
  });

  test('a retry is not sent while the sign-in cannot be confirmed', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    session = 'error';
    await pressCreate();
    expect(await screen.findByText(RELOAD)).toBeTruthy();
    expect(creates()).toHaveLength(1);
  });

  test.each<[string, Session, number]>([
    ['the same sign-in', ME, 1],
    ['another sign-in', { ...ME, account_id: 'acct_b' }, 0],
    ['no confirmed sign-in', 'error', 0],
  ])('the board re-read after "not known" is applied only for %s', async (_who, then, shown) => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    // A row the recovery read cannot check, which the board can still draw.
    onCreate = () => { stored.push({ goal_id: 'untitled', title: '', created_at: '2026-01-01T00:00:00.000Z' }); };
    // 1: before the send. 2: before "not known". 3: the board re-read.
    onSession = (call) => { if (call === 3) session = then; };
    sessionCalls = 0;
    await pressCreate();

    // Another sign-in replaces the line: the earlier athlete's board is taken down.
    expect(await screen.findByText(_who === 'another sign-in' ? SWITCHED : NOT_KNOWN)).toBeTruthy();
    await waitFor(() => expect(sessionCalls).toBe(3));
    await waitFor(() => expect(screen.queryByText('Loading your goals...')).toBeNull());
    expect(cards()).toHaveLength(shown);
  });
});

const INCOMPLETE: Array<[string, Session]> = [
  ['no gym', { ...ME, organization_id: undefined }],
  ['a blank account', { ...ME, account_id: '  ' }],
  ['no account', { ...ME, account_id: undefined }],
  ['a blank athlete', { ...ME, athlete_id: '' }],
];

describe('a session answer that does not name gym, account and athlete', () => {
  test.each(INCOMPLETE)('after the save, with %s: not known', async (_what, partial) => {
    await openGoalForm();
    onCreate = () => { session = partial; };
    await pressCreate();

    expect(await screen.findByText(RELOAD)).toBeTruthy();
    noClaim();
  });

  test.each(INCOMPLETE.slice(0, 3))('at load and ever after, with %s: two half answers never match', async (_what, partial) => {
    session = partial;
    await openGoalForm();
    await pressCreate();

    expect(await screen.findByText(NOT_SENT)).toBeTruthy();
    expect(creates()).toHaveLength(0);
  });

  test('a board whose first load failed, then a dropped re-read: still "did not load", not empty', async () => {
    reply = 'never-stored';
    listFailures = 1;
    await openGoalForm();
    expect(screen.getByRole('button', { name: 'Try loading your goals again' })).toBeTruthy();
    // The recovery read fails; the board re-read answers, and its check does not.
    listFailures = 1;
    sessionCalls = 0;
    onSession = (call) => { if (call === 3) session = 'error'; };
    await pressCreate();
    await screen.findByText(NOT_KNOWN);
    await settle();

    expect(sessionCalls).toBe(3);
    expect(screen.getByRole('button', { name: 'Try loading your goals again' })).toBeTruthy();
    expect(screen.queryByText(/Nothing on the board yet/)).toBeNull();
  });
});

describe('a goal that may be stored but is not confirmed: the board never reads as empty', () => {
  const unread = (then?: Session) => {
    expect(screen.queryByText(/Nothing on the board yet/)).toBeNull();
    // Another sign-in: reload is the only way on. Otherwise the read can be retried.
    if (typeof then === 'object' && then && 'account_id' in then && then.account_id === 'acct_b') {
      expect(screen.getByText('The sign-in on this screen changed. Reload the page.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Try loading your goals again' })).toBeNull();
    } else {
      expect(screen.getByRole('button', { name: 'Try loading your goals again' })).toBeTruthy();
    }
  };
  const emptyBoard = async () => {
    await openGoalForm();
    expect(screen.getByText(/Nothing on the board yet/)).toBeTruthy();
  };

  test.each<[string, Reply, Session]>([
    ['a lost reply, sign-in unknown', 'stored-reply-lost', 'error'],
    ['a lost reply, another sign-in', 'stored-reply-lost', { ...ME, account_id: 'acct_b' }],
    ['an OK with an id, sign-in unknown', 'ok', 'error'],
    ['an OK with an id, another sign-in', 'ok', { ...ME, account_id: 'acct_b' }],
  ])('%s', async (_what, how, then) => {
    reply = how;
    await emptyBoard();
    onCreate = () => { session = then; };
    await pressCreate();
    await settle();

    unread(then);
  });

  test('the read after a lost reply is refused', async () => {
    reply = 'stored-reply-lost';
    await emptyBoard();
    listAnswer = 'signed-out';
    await pressCreate();
    await screen.findByText('Unauthorized');

    unread();
  });

  test.each<[string, () => void]>([
    ['is refused', () => { listAnswer = 'signed-out'; }],
    ['cannot be read', () => { listAnswer = 'down'; }],
    ['has its sign-in unconfirmed', () => { session = 'error'; }],
  ])('the read before a retry %s', async (_what, arrange) => {
    reply = 'never-stored';
    await emptyBoard();
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    arrange();
    await pressCreate();
    await settle();

    unread();
  });
});

test.each<[string, (press: () => void) => void]>([
  ['the list read', (press) => { onList = () => { onList = () => {}; press(); }; }],
  ['the sign-in check', (press) => { onSession = () => { onSession = () => {}; press(); }; }],
])('Cancel during %s before a retry, the goal having landed late: the board does not read as empty', async (_when, during) => {
  reply = 'never-stored';
  await openGoalForm();
  await pressCreate();
  await screen.findByText(NOT_SAVED);
  expect(screen.getByText(/Nothing on the board yet/)).toBeTruthy();

  store(creates()[0]);
  during(() => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
  await pressCreate();
  await settle();

  expect(screen.queryByText(/Nothing on the board yet/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Try loading your goals again' })).toBeTruthy();
  expect(creates()).toHaveLength(1);
});

describe('a board read that was out while a goal was saved', () => {
  test.each(['first', 'manual'])('the %s read answers empty afterwards: the saved card stays', async (which) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    if (which === 'first') holdCounts = held;
    else listFailures = 1;
    render(<AthleteWorkspace />);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
    if (which === 'manual') {
      const again = await screen.findByRole('button', { name: 'Try loading your goals again' });
      holdCounts = held;
      await act(async () => { fireEvent.click(again); });
    }
    await settle();
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Land the jab' } });
    fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2027-03-01' } });
    fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps' } });
    await pressCreate();
    await screen.findByText(SAVED);
    expect(cards()).toHaveLength(1);

    holdCounts = null;
    await act(async () => { release(); });
    await settle();

    expect(screen.queryByText('Loading your goals...')).toBeNull();
    expect(cards()).toHaveLength(1);
  });
});

test.each(['answers empty', 'fails'])(
  'an older board read that %s after a newer one changes nothing',
  async (how) => {
    let release = () => {};
    let fail = () => {};
    holdCounts = new Promise<void>((resolve, reject) => { release = resolve; fail = () => reject(new TypeError('late')); });
    render(<AthleteWorkspace />);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Land the jab' } });
    fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2027-03-01' } });
    fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps' } });
    // The save is stored, its reply lost and its read back fails: the newer
    // board read is the one that shows the goal.
    holdCounts = null;
    reply = 'stored-reply-lost';
    listFailures = 1;
    await pressCreate();
    await settle();
    expect(cards()).toHaveLength(1);

    await act(async () => { if (how === 'fails') fail(); else release(); });
    await settle();

    expect(cards()).toHaveLength(1);
    expect(screen.queryByText(/Nothing on the board yet/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try loading your goals again' })).toBeNull();
  },
);

test('reconciling a send leaves a card the board already shows as it is, progress and all', async () => {
  reply = 'stored-reply-lost';
  await openGoalForm();
  listFailures = 1;
  await pressCreate();
  await settle();
  await act(async () => { fireEvent.change(cards()[0], { target: { value: '60' } }); });
  await settle();
  expect((cards()[0] as HTMLSelectElement).value).toBe('60');

  await pressCreate();
  expect(await screen.findByText(SAVED)).toBeTruthy();
  expect((cards()[0] as HTMLSelectElement).value).toBe('60');
});

test('a board read still out when recovery finds another sign-in applies nothing', async () => {
  store({ title: 'Land the jab', metric: 'reps', target_date: '2027-03-01', created_at: '2026-01-01T00:00:00.000Z' });
  let release = () => {};
  holdCounts = new Promise<void>((resolve) => { release = resolve; });
  render(<AthleteWorkspace />);
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
  fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
  await settle();
  fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
  fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Double end bag' } });
  fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2027-03-01' } });
  fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps' } });
  holdCounts = null;
  reply = 'stored-reply-lost';
  onCreate = () => { session = { ...ME, account_id: 'acct_b' }; };
  await pressCreate();
  await screen.findByText(SWITCHED);

  await act(async () => { release(); });
  await settle();

  expect(cards()).toHaveLength(0);
  expect(screen.queryByText('Loading your goals...')).toBeNull();
  expect(screen.getByText('The sign-in on this screen changed. Reload the page.')).toBeTruthy();
});

test('an older board read that names a card changed since keeps the newer card and its progress', async () => {
  reply = 'stored-reply-lost';
  await openGoalForm();
  onCreate = () => { session = 'error'; };
  await pressCreate();
  await screen.findByText(RELOAD);
  onCreate = () => {};
  session = ME;

  // A read that already sees the goal, with no progress, and answers late.
  let release = () => {};
  holdCounts = new Promise<void>((resolve) => { release = resolve; });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try loading your goals again' })); });
  await settle();
  holdCounts = null;
  await pressCreate();
  await screen.findByText(SAVED);
  await act(async () => { fireEvent.change(cards()[0], { target: { value: '60' } }); });
  await settle();

  await act(async () => { release(); });
  await settle();

  expect(cards()).toHaveLength(1);
  expect((cards()[0] as HTMLSelectElement).value).toBe('60');
});

test.each<[string, Reply]>([['the save', 'ok'], ['its reconciliation', 'stored-reply-lost']])(
  'while %s is unresolved the board does not say it is empty',
  async (what, how) => {
    reply = how;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await openGoalForm();
    expect(screen.getByText(/Nothing on the board yet/)).toBeTruthy();
    if (what === 'the save') holdReply = held;
    else onList = () => { onList = () => {}; holdSession = held; };
    await pressCreate();
    await settle();

    expect(stored).toHaveLength(1);
    expect(screen.queryByText(/Nothing on the board yet/)).toBeNull();

    holdSession = null;
    await act(async () => { release(); });
    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(cards()).toHaveLength(1);
  },
);

test('progress reported while an older board read is out stays when it answers', async () => {
  store({ title: 'Older goal', metric: 'reps', target_date: '2027-03-01', created_at: '2026-01-01T00:00:00.000Z' });
  reply = 'never-stored';
  await openGoalForm();
  // The read for the lost send fails, so the board is read again, and slowly.
  listFailures = 1;
  let release = () => {};
  holdCounts = new Promise<void>((resolve) => { release = resolve; });
  await pressCreate();
  await settle();

  await act(async () => { fireEvent.change(cards('Older goal')[0], { target: { value: '60' } }); });
  await settle();
  holdCounts = null;
  await act(async () => { release(); });
  await settle();

  expect((cards('Older goal')[0] as HTMLSelectElement).value).toBe('60');
});

describe('another sign-in positively named: none of the earlier goals stay on screen', () => {
  const OTHER = { ...ME, account_id: 'acct_b' };
  const older = () => store({ title: 'Older goal', metric: 'reps', target_date: '2027-03-01', created_at: '2026-01-01T00:00:00.000Z' });
  const gone = () => {
    expect(screen.getByText(SWITCHED)).toBeTruthy();
    expect(cards('Older goal')).toHaveLength(0);
    expect(cards()).toHaveLength(0);
    expect(screen.queryByText('In your own words')).toBeNull();
    expect(screen.queryByText(/Nothing on the board yet/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try loading your goals again' })).toBeNull();
    expect(screen.queryByText('Loading your goals...')).toBeNull();
  };

  test.each<[string, () => void]>([
    ['before the first send', () => { session = OTHER; }],
    ['a coach of the same gym, who has no athlete', () => { session = { ...ME, account_id: 'acct_coach', athlete_id: null }; }],
    ['a sign-in of another gym with no athlete', () => { session = { ...ME, organization_id: 'gym_b', athlete_id: undefined }; }],
    ['after the save', () => { onCreate = () => { session = OTHER; }; }],
    ['on a refusal', () => { reply = '403'; onCreate = () => { session = OTHER; }; }],
    ['on a refused read-back', () => { reply = 'stored-reply-lost'; listAnswer = 'forbidden-wordless'; onCreate = () => { session = OTHER; }; }],
    ['on the board re-read', () => {
      reply = 'never-stored';
      listFailures = 1;
      // 1: before the send. 2: before "not known". 3: the board re-read.
      sessionCalls = 0;
      onSession = (call) => { if (call === 3) session = OTHER; };
    }],
  ])('%s: the cards already shown are hidden', async (_when, arrange) => {
    older();
    await openGoalForm();
    expect(cards('Older goal')).toHaveLength(1);
    expect(screen.getByText('In your own words')).toBeTruthy();

    arrange();
    await pressCreate();
    await settle();

    gone();
  });

  test.each(['is still pending', 'then fails'])(
    'an overtaken board re-read that finds another sign-in still takes the cards down (newer read %s)',
    async (how) => {
      older();
      await openGoalForm();
      // The read for the lost send fails; the board re-read waits on its sign-in check.
      reply = 'never-stored';
      listFailures = 1;
      let answer = () => {};
      const check = new Promise<void>((resolve) => { answer = resolve; });
      sessionCalls = 0;
      onSession = (call) => { if (call === 3) holdSession = check; };
      await pressCreate();
      await settle();
      holdSession = null;
      expect(cards('Older goal')).toHaveLength(1);

      // The own-words board saves and asks for the board again: a newer read.
      let fail = () => {};
      holdCounts = new Promise<void>((_resolve, reject) => { fail = () => reject(new TypeError('late')); });
      fireEvent.change(screen.getByLabelText('What do you want to be able to do?'), { target: { value: 'Skip for a minute' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Put it on the board' })); });
      await settle();
      expect(cards('Older goal')).toHaveLength(1);

      session = OTHER;
      await act(async () => { answer(); });
      await settle();
      if (how === 'then fails') {
        await act(async () => { fail(); });
        await settle();
      }

      gone();
    },
  );

  test('a board read started while the refusal is being checked is not applied', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'forbidden-wordless';
    let answer = () => {};
    const check = new Promise<void>((resolve) => { answer = resolve; });
    sessionCalls = 0;
    onSession = (call) => { if (call === 2) holdSession = check; };
    await pressCreate();
    await settle();

    // The board is marked unread already; the athlete presses Try again.
    listAnswer = 'ok';
    let release = () => {};
    holdCounts = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try loading your goals again' })); });
    await settle();
    holdSession = null;
    session = OTHER;
    await act(async () => { answer(); });
    await settle();
    await act(async () => { release(); });
    await settle();

    gone();
  });

  test('once another sign-in was named, a later board read brings nothing back before a reload', async () => {
    older();
    await openGoalForm();
    session = OTHER;
    await pressCreate();
    await settle();
    gone();

    // The first sign-in is back, and a lost send asks for the board again.
    session = ME;
    reply = 'never-stored';
    listFailures = 1;
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Land the jab' } });
    fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2027-03-01' } });
    fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps' } });
    await pressCreate();
    await settle();

    expect(cards('Older goal')).toHaveLength(0);
    expect(screen.queryByText('In your own words')).toBeNull();
  });

  test('the same sign-in confirmed: a later read applies as usual', async () => {
    older();
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'forbidden-wordless';
    await pressCreate();
    await settle();

    listAnswer = 'ok';
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try loading your goals again' })); });
    await settle();

    expect(cards('Older goal')).toHaveLength(1);
    expect(cards()).toHaveLength(1);
    expect(screen.getByText('In your own words')).toBeTruthy();
  });
});

test('a board read that answers before the progress report is confirmed does not leave the old value', async () => {
  store({ title: 'Older goal', metric: 'reps', target_date: '2027-03-01', created_at: '2026-01-01T00:00:00.000Z' });
  reply = 'never-stored';
  await openGoalForm();
  let confirm = () => {};
  holdUpdate = new Promise<void>((resolve) => { confirm = resolve; });
  await act(async () => { fireEvent.change(cards('Older goal')[0], { target: { value: '60' } }); });
  listFailures = 1;
  await pressCreate();
  await settle();
  await act(async () => { confirm(); });
  await settle();

  expect((cards('Older goal')[0] as HTMLSelectElement).value).toBe('60');
});

test('a board read that began while a progress report was out keeps the confirmed progress', async () => {
  store({ title: 'Older goal', metric: 'reps', target_date: '2027-03-01', created_at: '2026-01-01T00:00:00.000Z' });
  reply = 'never-stored';
  await openGoalForm();
  let confirm = () => {};
  holdUpdate = new Promise<void>((resolve) => { confirm = resolve; });
  await act(async () => { fireEvent.change(cards('Older goal')[0], { target: { value: '60' } }); });

  // The board is read again, after the report started and before it is stored.
  listFailures = 1;
  let release = () => {};
  holdCounts = new Promise<void>((resolve) => { release = resolve; });
  await pressCreate();
  await settle();
  await act(async () => { confirm(); });
  await settle();
  holdCounts = null;
  await act(async () => { release(); });
  await settle();

  expect(stored[0].progress_percent).toBe(60);
  expect((cards('Older goal')[0] as HTMLSelectElement).value).toBe('60');
});

describe('which sign-in a send belongs to', () => {
  test('an unconfirmed sign-in owns nothing, not even another unconfirmed one', () => {
    expect(isSameSender(null, null)).toBe(false);
    expect(isSameSender('a', null)).toBe(false);
    expect(isSameSender('a', 'b')).toBe(false);
    expect(isSameSender('a', 'a')).toBe(true);
  });

  test('a load answer whose authenticated is not true names nobody: nothing is sent', async () => {
    session = { ...ME, authenticated: 'yes' };
    await openGoalForm();
    session = ME;
    await pressCreate();
    await settle();

    expect(screen.queryByText(SAVED)).toBeNull();
    expect(creates()).toHaveLength(0);
  });
});

describe('what the read before a retry accepts', () => {
  test.each([
    ['no goal_id', { goal_id: undefined }],
    ['an empty goal_id', { goal_id: '' }],
    ['a blank goal_id', { goal_id: '   ' }],
    ['no title', { title: undefined }],
    ['no created_at', { created_at: undefined }],
    ['an unreadable created_at', { created_at: 'soon' }],
  ])('a row with %s is not known, neither there nor absent', async (_what, broken) => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    onCreate = () => {
      stored.push({ goal_id: 'other', title: 'Older', created_at: '2026-01-01T00:00:00.000Z', ...broken });
    };
    await pressCreate();

    expect(await screen.findByText(NOT_KNOWN)).toBeTruthy();
    expect(screen.queryByText(SAVED)).toBeNull();
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
  });

  test.each([['', 'empty'], ['   ', 'blank']])('the board itself does not draw a row with a goal_id that is %s (%s)', async (goalId) => {
    stored.push({ goal_id: goalId, title: 'Ghost', created_at: '2026-01-01T00:00:00.000Z' });
    render(<AthleteWorkspace />);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    fireEvent.click(screen.getByRole('button', { name: 'Goals' }));

    expect(await screen.findByRole('button', { name: 'Try loading your goals again' })).toBeTruthy();
    expect(cards('Ghost')).toHaveLength(0);
  });

  test('it asks for this athlete\'s SMART goals and reads past the first page', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    for (let i = 0; i < 200; i += 1) {
      store({ title: `Older ${i}`, metric: 'reps', target_date: '2027-03-01', created_at: '2026-01-01T00:00:00.000Z' });
    }
    listUrls.length = 0;
    await pressCreate();

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(listUrls).toHaveLength(2);
    expect(listUrls[0]).toContain('athlete_id=ath_test&smart_only=1&limit=200&offset=0');
    expect(listUrls[1]).toContain('offset=200');
  });

  test.each<[typeof listAnswer, string]>([
    ['signed-out', 'Unauthorized'],
    ['signed-out-null', 'You are signed out. Sign in again, then check your goal list.'],
    ['forbidden-wordless', 'This sign-in is not allowed to see those goals. Check who is signed in, then check your goal list.'],
  ])('a refused read (%s) says the refusal, not "not known"', async (how, words) => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = how;
    onCreate = () => { session = { authenticated: false }; };
    await pressCreate();
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByText(NOT_KNOWN)).toBeNull();

    // And again from the read before a retry, which sends nothing.
    await pressCreate();
    expect(screen.getByText(words)).toBeTruthy();
    expect(creates()).toHaveLength(1);
  });

  test.each<[Reply, string]>([
    ['401', 'That goal did not save. You are signed out. Sign in again.'],
    ['403', 'That goal did not save. This sign-in is not allowed to add it.'],
  ])('a wordless %s on the save says its own refusal', async (how, words) => {
    reply = how;
    await openGoalForm();
    await pressCreate();

    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByText(NOT_KNOWN)).toBeNull();
    expect(screen.queryByText(RELOAD)).toBeNull();
  });

  test('a 401 whose session check fails still says the signed-out refusal (on the save and on the read)', async () => {
    reply = '401';
    await openGoalForm();
    onCreate = () => { session = 'unreadable'; };
    await pressCreate();
    expect(await screen.findByText('That goal did not save. You are signed out. Sign in again.')).toBeTruthy();

    onCreate = () => { session = 'unreadable'; };
    session = ME;
    reply = 'stored-reply-lost';
    listAnswer = 'signed-out-null';
    await pressCreate();
    expect(await screen.findByText('You are signed out. Sign in again, then check your goal list.')).toBeTruthy();
    expect(screen.queryByText(RELOAD)).toBeNull();
  });

  test('a 403 on the read whose check names another account says the sign-in changed', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'forbidden-wordless';
    onCreate = () => { session = { ...ME, account_id: 'acct_b' }; };
    await pressCreate();

    expect(await screen.findByText(SWITCHED)).toBeTruthy();
    expect(screen.queryByText(/not allowed/)).toBeNull();
  });

  test('a refusal is not said to another sign-in', async () => {
    reply = '403';
    await openGoalForm();
    onCreate = () => { session = { ...ME, account_id: 'acct_b' }; };
    await pressCreate();

    expect(await screen.findByText(SWITCHED)).toBeTruthy();
  });
});

describe('Cancel pressed while the save is still out', () => {
  async function cancelThenAnswer(how: Reply, arrange: () => void = () => {}) {
    reply = how;
    let release = () => {};
    hold = new Promise<void>((resolve) => { release = resolve; });
    await openGoalForm();
    arrange();
    await pressCreate();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    await act(async () => { release(); });
  }
  const noRetryLine = () => {
    expect(screen.queryByText(/Press Create Goal|before trying again/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create Goal' })).toBeNull();
  };

  test('not on the list: said without inviting a retry, and the send is still looked for', async () => {
    await cancelThenAnswer('never-stored');
    expect(await screen.findByText('That goal is not on your list.')).toBeTruthy();
    noRetryLine();

    // It landed late; the same goal typed again is found, not sent twice.
    store(creates()[0]);
    hold = null;
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    await pressCreate();
    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(creates()).toHaveLength(1);
  });

  test('list unreadable: not known, without inviting a retry', async () => {
    await cancelThenAnswer('stored-reply-lost', () => { listAnswer = 'error'; });
    expect(await screen.findByText('It is not known whether that goal saved. Check your goal list.')).toBeTruthy();
    noRetryLine();
  });

  test('sign-in unconfirmed: not known, without inviting a retry', async () => {
    await cancelThenAnswer('ok', () => { onCreate = () => { session = 'error'; }; });
    expect(await screen.findByText('It is not known whether that goal saved. Reload the page and check your goal list.')).toBeTruthy();
    noRetryLine();
  });

  test('a retry line already showing is taken down by Cancel', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
  });

  test('a refusal with no words of its own does not say to try it again', async () => {
    await cancelThenAnswer('429');
    expect(await screen.findByText('That goal did not save.')).toBeTruthy();
    expect(screen.queryByText(/Try it again/)).toBeNull();
  });

  test.each<[string, typeof listAnswer, string]>([
    ['the earlier goal is found and the form holds another', 'ok', 'Double end bag'],
    ['the list cannot be read', 'down', 'Land the jab'],
  ])('Cancel while the check before a retry is out, %s: no retry line', async (_what, list, title) => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'down';
    await pressCreate();
    await screen.findByText(NOT_KNOWN);

    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: title } });
    listAnswer = list;
    onSession = () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); };
    await pressCreate();
    await settle();

    expect(screen.queryByText(/Press Create Goal again/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create Goal' })).toBeNull();
    expect(creates()).toHaveLength(1);
  });

  test('Cancel while a failing check before a first send is out: nothing is said', async () => {
    await openGoalForm();
    onSession = () => {
      session = 'error';
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    };
    await pressCreate();
    await settle();

    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(creates()).toHaveLength(0);
  });

  test('Cancel while the check before a first send is out: nothing is sent', async () => {
    await openGoalForm();
    onSession = () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); };
    await pressCreate();
    await settle();

    expect(creates()).toHaveLength(0);
    expect(screen.queryByText(/before you save a goal/)).toBeNull();
  });
});

describe('sends that are a new goal, and sends that are not', () => {
  test('Cancel forgets the unanswered send: the same goal typed again is really sent', async () => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'down';
    await pressCreate();
    await screen.findByText(NOT_KNOWN);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    listAnswer = 'ok';
    reply = 'ok';
    // The form is empty, so one press cannot send the old goal a second time.
    expect((screen.getByLabelText('Goal title') as HTMLInputElement).value).toBe('');
    await pressCreate();
    expect(creates()).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Land the jab' } });
    fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2027-03-01' } });
    fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: 'reps' } });
    await pressCreate();

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(creates()).toHaveLength(2);
  });

  test('Cancel with nothing unanswered keeps what was typed, as before', async () => {
    await openGoalForm();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    expect((screen.getByLabelText('Goal title') as HTMLInputElement).value).toBe('Land the jab');
  });

  test('Cancel while the read before a retry is out: nothing is sent after it', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    reply = 'ok';
    onList = () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); };
    await pressCreate();

    await act(async () => { await Promise.resolve(); });
    expect(creates()).toHaveLength(1);
    expect(stored).toHaveLength(0);
  });

  test.each([
    ['Goal target date', '2027-04-01'],
    ['Success metric', 'rounds'],
    ['Goal category', 'Fitness'],
  ])('a changed %s is a different goal: the earlier one is shown, nothing sent', async (label, value) => {
    reply = 'stored-reply-lost';
    await openGoalForm();
    listAnswer = 'down';
    await pressCreate();
    await screen.findByText(NOT_KNOWN);

    const field = screen.getByLabelText(label) as HTMLInputElement;
    const before = field.value;
    fireEvent.change(field, { target: { value } });
    expect(field.value).not.toBe(before);
    listAnswer = 'ok';
    await pressCreate();

    expect(await screen.findByText('Your earlier goal did save. Press Create Goal again to add this one.')).toBeTruthy();
    expect(creates()).toHaveLength(1);
  });

  test('a slow board re-read cannot drop the card of a later save', async () => {
    reply = 'never-stored';
    await openGoalForm();
    // The read for the lost send fails; the board re-read after it gets an
    // empty list and then waits on the counts.
    listFailures = 1;
    let release = () => {};
    holdCounts = new Promise<void>((resolve) => { release = resolve; });
    await pressCreate();
    await screen.findByText(NOT_KNOWN);
    await settle();

    // Pressed again while that re-read is still out.
    reply = 'ok';
    if (screen.queryByRole('button', { name: 'Create Goal' })) await pressCreate();
    await settle();
    holdCounts = null;
    await act(async () => { release(); });
    await settle();
    if (screen.queryByRole('button', { name: 'Create Goal' })) await pressCreate();
    await settle();

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(stored).toHaveLength(1);
    expect(cards()).toHaveLength(1);
  });

  test('a second press while the send is in flight sends nothing', async () => {
    let release = () => {};
    hold = new Promise<void>((resolve) => { release = resolve; });
    await openGoalForm();
    await pressCreate();
    const button = screen.getByRole('button', { name: 'Creating...' });
    await act(async () => { fireEvent.click(button); });
    await act(async () => { release(); });

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(creates()).toHaveLength(1);
  });

  // A known limit, pinned so A-013c (a server key) changes it on purpose.
  test('known limit: a first send that commits after the retry\'s read leaves two goals', async () => {
    reply = 'never-stored';
    await openGoalForm();
    await pressCreate();
    await screen.findByText(NOT_SAVED);

    reply = 'ok';
    onList = () => { store(creates()[0]); onList = () => {}; };
    await pressCreate();

    expect(await screen.findByText(SAVED)).toBeTruthy();
    expect(stored).toHaveLength(2);
  });

});

/* A goal is known again only by every field the page sent (A-013b-2). A row that
   shares the title and the stamp but is not this goal, or a second row that is
   just like it, leaves the save unknown. */
describe('a listed goal that is not certainly the one sent', () => {
  // This send's own words: they show only on a card built from the form.
  const OWN_METRIC = 'my own reps';

  async function lostSend(rows: (sentBody: Record<string, unknown>) => Array<Record<string, unknown>>) {
    reply = 'never-stored';
    await openGoalForm();
    fireEvent.change(screen.getByLabelText('Success metric'), { target: { value: OWN_METRIC } });
    onCreate = () => {
      rows(creates()[0]).forEach((row, index) => stored.push({ goal_id: `listed-${index + 1}`, ...row }));
      onCreate = () => {};
    };
    await pressCreate();
    await settle();
  }

  const nothingConfirmed = () => {
    expect(screen.getByText(NOT_KNOWN)).toBeTruthy();
    expect(screen.queryByText(SAVED)).toBeNull();
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
    expect(screen.queryByText(/Your earlier goal did save/)).toBeNull();
  };

  test.each<[string, Record<string, unknown>]>([
    ['success metric', { metric: 'from another tab' }],
    ['target date', { target_date: '2027-04-01' }],
    ['category', { category: 'Fitness' }],
    ['no category', { category: null }],
    ['status', { status: 'completed' }],
  ])('same title and stamp, another %s: not confirmed, no card for this send, no retry', async (_field, other) => {
    await lostSend((body) => [{ ...body, ...other }]);
    nothingConfirmed();

    // The re-read board lists the stored goal itself, as stored, and nothing else.
    expect(cards()).toHaveLength(1);
    expect(screen.queryAllByText(OWN_METRIC)).toHaveLength('metric' in other ? 0 : 1);

    // Another press sends nothing and still claims nothing.
    await pressCreate();
    await settle();
    nothingConfirmed();
    expect(creates()).toHaveLength(1);
    expect(stored).toHaveLength(1);
  });

  test('with the board unreadable too, no card is made from the form', async () => {
    await lostSend((body) => {
      // Read once for the send; the board re-read after it fails.
      onList = () => { listFailures = 1; };
      return [{ ...body, metric: 'from another tab' }];
    });

    nothingConfirmed();
    expect(cards()).toHaveLength(0);
  });

  test('two goals that both match: not confirmed, and nothing more is sent', async () => {
    await lostSend((body) => [body, body]);
    nothingConfirmed();

    await pressCreate();
    await settle();
    nothingConfirmed();
    expect(creates()).toHaveLength(1);
  });

  test('a match beside a goal of the same title and stamp that differs: not confirmed', async () => {
    await lostSend((body) => [body, { ...body, metric: 'from another tab' }]);
    nothingConfirmed();
  });

  test('a second match on a later page is still seen', async () => {
    await lostSend((body) => [
      body,
      ...Array.from({ length: 199 }, (_, i) => ({ ...body, title: `Other ${i}` })),
      body,
    ]);
    nothingConfirmed();
  });

  test('one goal listed on two pages is one goal: confirmed', async () => {
    await lostSend((body) => [
      ...Array.from({ length: 199 }, (_, i) => ({ ...body, title: `Other ${i}` })),
      { ...body, goal_id: 'mine' },
      { ...body, goal_id: 'mine' },
    ]);
    expect(screen.getByText(SAVED)).toBeTruthy();
    expect(cards()).toHaveLength(1);
  });

  test('the exact goal is confirmed, and its card shows what is stored', async () => {
    // Stored since: progress the form never held.
    await lostSend((body) => [{ ...body, progress_percent: 40 }]);

    expect(screen.getByText(SAVED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Goal' })).toBeNull();
    expect(cards()).toHaveLength(1);
    expect((cards()[0] as HTMLSelectElement).value).toBe('40');
    expect(screen.getByText(OWN_METRIC)).toBeTruthy();
    expect(creates()).toHaveLength(1);

    // A report on it writes the stored goal back under its own id.
    fireEvent.change(cards()[0], { target: { value: '60' } });
    await waitFor(() => expect(sent('/api/pilot/goals/update')).toHaveLength(1));
    expect(sent('/api/pilot/goals/update')[0]).toMatchObject({
      goal_id: 'listed-1', title: 'Land the jab', target_date: '2027-03-01', metric: OWN_METRIC, category: 'Boxing', status: 'active',
    });
  });

  test('an earlier send found beside a different goal in the form shows the stored goal', async () => {
    // Not on the list yet; it lands afterwards, with progress already reported.
    await lostSend(() => []);
    stored.push({ goal_id: 'late', ...creates()[0], progress_percent: 40 });
    fireEvent.change(screen.getByLabelText('Goal title'), { target: { value: 'Double end bag' } });
    await pressCreate();

    expect(await screen.findByText('Your earlier goal did save. Press Create Goal again to add this one.')).toBeTruthy();
    expect((cards()[0] as HTMLSelectElement).value).toBe('40');
  });
});
