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

import AthleteWorkspace from './AthleteWorkspace';

const posts: Array<{ url: string; body: Record<string, unknown> }> = [];

/* The goal create and the goal list, with each way a reply can go missing.
   The store keeps what the server keeps: a picked id, the trimmed title and
   the page's own created_at. */
type Reply = 'ok' | 'stored-reply-lost' | 'stored-500' | 'stored-unreadable' | 'stored-no-id' | 'never-stored' | 'refused';
let reply: Reply;
let listAnswer: 'ok' | 'down' | 'error' | 'no-items';
let stored: Array<Record<string, unknown>>;

const store = (body: Record<string, unknown>) => {
  const row = { ...body, goal_id: `stored-${stored.length + 1}`, title: String(body.title).trim() };
  stored.push(row);
  return row;
};

beforeEach(() => {
  posts.length = 0;
  reply = 'ok';
  listAnswer = 'ok';
  stored = [];
  Element.prototype.scrollIntoView = jest.fn();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => ({ ok: true, json: async () => body }) as unknown as Response;
    if (init?.method === 'POST' && typeof init.body === 'string') posts.push({ url, body: JSON.parse(init.body) });
    if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, athlete_id: 'ath_test' });
    if (url.endsWith('/api/pilot/goals')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const status = (code: number, payload: unknown) => ({ ok: false, status: code, json: async () => payload }) as unknown as Response;
      if (reply === 'refused') return status(400, { error: 'That date is not allowed.' });
      if (reply === 'never-stored') throw new TypeError('Failed to fetch');
      const row = store(body);
      if (reply === 'stored-reply-lost') throw new TypeError('Failed to fetch');
      if (reply === 'stored-500') return status(500, { error: 'Internal server error' });
      if (reply === 'stored-unreadable') return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } } as unknown as Response;
      if (reply === 'stored-no-id') return json({ ok: true });
      return json({ ok: true, goal_id: row.goal_id });
    }
    if (url.includes('/api/pilot/goals/list')) {
      if (listAnswer === 'down') throw new TypeError('Failed to fetch');
      if (listAnswer === 'error') return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
      if (listAnswer === 'no-items') return json({});
      return json({ items: stored });
    }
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
      // A trailing space: the server trims the title it stores.
      await openGoalForm('Land the jab ');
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
