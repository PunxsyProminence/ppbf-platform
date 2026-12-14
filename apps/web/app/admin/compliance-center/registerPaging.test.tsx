/**
 * @jest-environment jsdom
 */

// COMPREG-1 PR a: the compliance register reaches records older than its
// newest page, filters severity on the server, and a close or an escalate
// keeps what was typed until the server has answered. Only a 4xx is a
// refusal; a 5xx, a dropped connection or a send that never answers leaves it
// not known, and the page reads the row again and says what the record shows.

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import ComplianceCenterPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

type Row = Record<string, unknown>;

function violation(overrides: Row = {}): Row {
  return {
    violation_id: 'v1',
    rule_id: 'rule-1',
    athlete_id: 'ath-1',
    severity: 'high',
    status: 'acknowledged',
    created_at: '2026-08-10T00:00:00.000Z',
    ...overrides,
  };
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
  jest.clearAllMocks();
});

const json = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const page = (items: Row[], nextBefore: string | null = null) => json({ items, limit: 50, next_before: nextBefore });

function deferred<T>() {
  let release!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
}

function paramsOf(input: RequestInfo | URL): URLSearchParams {
  return new URL(String(input), 'http://localhost').searchParams;
}

const isRegister = (input: RequestInfo | URL) => String(input).includes('/api/pilot/compliance/violations');

/**
 * A server for the register. `list` answers a list read, `row` a one-row
 * re-read, `write` a PATCH or the escalate POST. Anything else (the deletion
 * queue on the same page) gets an empty answer.
 */
function serve(handlers: {
  list: (params: URLSearchParams, init: RequestInit) => Response | Promise<Response>;
  row?: (id: string) => Response | Promise<Response>;
  write?: (url: string, init: RequestInit) => Response | Promise<Response>;
}) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PATCH' || url.includes('/compliance/escalate')) {
      return handlers.write ? handlers.write(url, init ?? {}) : json({ ok: true });
    }
    if (!isRegister(input)) return json({ requests: [], items: [] });
    const params = paramsOf(input);
    const one = params.get('violation_id');
    if (one) return handlers.row ? handlers.row(one) : page([]);
    return handlers.list(params, init ?? {});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderPage() {
  await act(async () => {
    render(<ComplianceCenterPage />);
  });
}

async function openClose(name: 'Resolve' | 'Dismiss', reason: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: reason } });
  return dialog;
}

async function press(dialog: HTMLElement, name: string) {
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name }));
  });
}

const WORDS = 'Coach retrained; footage reviewed with the athlete and guardian.';

describe('a close keeps its dialog and its words until the server has answered', () => {
  test('while the send is out, Cancel and Escape do nothing and the words stay', async () => {
    const held = deferred<Response>();
    serve({ list: () => page([violation()]), write: () => held.promise });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');

    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    // aria-disabled, not disabled: focus stays inside the dialog while the send is out.
    expect(dialog.contains(document.activeElement)).toBe(true);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(WORDS);

    await act(async () => {
      held.release(json({ ok: true }));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a 500 is not a refusal: it is not known, the row is read again, and the record is stated with the words kept', async () => {
    const rowReads: string[] = [];
    serve({
      list: () => page([violation()]),
      write: () => json({ error: 'Internal server error' }, 500),
      row: (id) => {
        rowReads.push(id);
        return page([violation()]);
      },
    });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');

    await waitFor(() => expect(within(dialog).getByText(
      'It is not known whether this was recorded. The record still says acknowledged. You can try again.',
    )).toBeTruthy());
    expect(rowReads).toEqual(['v1']);
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(WORDS);
    expect(within(dialog).queryByText(/Internal server error/)).toBeNull();
    // The way out works again once the answer is in.
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('false');
  });

  test('a dropped connection after which the record reads resolved says what the record says, never that the reason was saved', async () => {
    serve({
      list: () => page([violation()]),
      write: () => Promise.reject(new TypeError('Failed to fetch')),
      row: () => page([violation({ status: 'resolved' })]),
    });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');

    await waitFor(() => expect(within(dialog).getByText(
      'It is not known whether this was recorded. The record now says resolved.',
    )).toBeTruthy());
    expect(within(dialog).queryByText(/saved|nothing was recorded/i)).toBeNull();
  });

  test('after an unknown answer a row that left this read is "no longer on this list", not "nothing was recorded"', async () => {
    serve({
      list: () => page([violation()]),
      write: () => json({}, 502),
      row: () => page([]),
    });
    await renderPage();

    const dialog = await openClose('Dismiss', WORDS);
    await press(dialog, 'Dismiss');

    await waitFor(() => expect(within(dialog).getByText(
      'It is not known whether this was recorded. It is no longer on this list.',
    )).toBeTruthy());
  });

  test('a 409 is a refusal, shown in the dialog in the server’s words, with the words kept', async () => {
    serve({
      list: () => page([violation()]),
      write: () => json({ error: 'This violation cannot be resolved from its current state.', status: 'dismissed' }, 409),
      row: () => page([violation({ status: 'dismissed' })]),
    });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');

    await waitFor(() => expect(within(dialog).getByText('This violation cannot be resolved from its current state.')).toBeTruthy());
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(WORDS);
    expect(within(dialog).queryByText(/not known/)).toBeNull();
  });

  test('a send that never answers is given up after 30 seconds as not known, and the dialog can be left again', async () => {
    jest.useFakeTimers();
    serve({
      list: () => page([violation()]),
      write: (_url, init) => new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
      row: () => page([violation()]),
    });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('true');

    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await waitFor(() => expect(within(dialog).getByText(/^It is not known whether this was recorded\./)).toBeTruthy());
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('false');
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(WORDS);
  });
});

describe('the escalate dialog says its own answer, in the dialog', () => {
  async function escalate() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Escalate' }));
    });
    const dialog = await screen.findByRole('dialog');
    await press(dialog, 'Escalate');
    return dialog;
  }

  test('a refused escalate says it cannot be escalated now and what the record says, not the server’s text', async () => {
    serve({
      list: () => page([violation({ status: 'new' })]),
      write: () => json({ error: 'Unsupported: violation is not in an escalatable state' }, 400),
      row: () => page([violation({ status: 'escalated' })]),
    });
    await renderPage();

    const dialog = await escalate();

    await waitFor(() => expect(within(dialog).getByText('It cannot be escalated now. The record now says escalated.')).toBeTruthy());
    expect(screen.queryByText(/Unsupported/)).toBeNull();
    expect(screen.getByRole('dialog')).toBe(dialog);
  });

  test('a 500 on escalate is not known, and the row is read again', async () => {
    serve({
      list: () => page([violation({ status: 'new' })]),
      write: () => json({}, 500),
      row: () => page([violation({ status: 'new' })]),
    });
    await renderPage();

    const dialog = await escalate();

    await waitFor(() => expect(within(dialog).getByText(
      'It is not known whether this was escalated. The record still says new. You can try again.',
    )).toBeTruthy());
  });
});

describe('Show older reads by the server’s position and keeps what is shown', () => {
  const NEXT = '2026-08-10T00:00:00.000123Z|v50';

  test('it sends the exact position with the view, appends, skips a row already shown, and moves focus to the first row it added', async () => {
    const lists: URLSearchParams[] = [];
    serve({
      list: (params) => {
        lists.push(params);
        if (!params.get('before')) {
          return page([violation({ violation_id: 'v51', athlete_name: 'Newest Kid' }), violation({ violation_id: 'v50' })], NEXT);
        }
        return page([violation({ violation_id: 'v50' }), violation({ violation_id: 'v49', athlete_name: 'Older Kid' })]);
      },
    });
    await renderPage();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Severity:'), { target: { value: 'high' } });
    });

    expect(screen.getByText(/Show older reads the next 50\./)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    const older = lists[lists.length - 1];
    expect(older.get('before')).toBe(NEXT);
    expect(older.get('severity')).toBe('high');
    expect(screen.getByText('Athlete: Newest Kid')).toBeTruthy();
    expect(screen.getByText('Athlete: Older Kid')).toBeTruthy();
    expect(screen.getByText(/Violations \(3 shown\)/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(screen.getByText(/There are no older ones in this view\./)).toBeTruthy();
    expect((document.activeElement as HTMLElement).textContent).toContain('Older Kid');
  });

  test('a failed older read keeps the rows and says so, and says the next older page could not be read', async () => {
    serve({
      list: (params) => (params.get('before') ? json({}, 503) : page([violation({ athlete_name: 'Shown Kid' })], NEXT)),
    });
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    expect(await screen.findByText('Older violations could not be read. Try again.')).toBeTruthy();
    expect(screen.getByText('Athlete: Shown Kid')).toBeTruthy();
    expect(screen.getByText(/The next older page could not be read/)).toBeTruthy();
    expect(screen.queryByText(/may be out of date/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
  });

  test('an action on a row from the older page keeps both pages; the row shows its new state from the server', async () => {
    serve({
      list: (params) => (params.get('before')
        ? page([violation({ violation_id: 'v-old', status: 'new', athlete_name: 'Older Kid' })])
        : page([violation({ violation_id: 'v-new', status: 'new', athlete_name: 'Newer Kid' })], NEXT)),
      row: (id) => page([violation({ violation_id: id, status: 'acknowledged', athlete_name: 'Older Kid' })]),
    });
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    const olderCard = screen.getByText('Athlete: Older Kid').closest('.mat-leather--raised') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(olderCard).getByRole('button', { name: 'Acknowledge' }));
    });

    await waitFor(() => expect(within(olderCard).queryByRole('button', { name: 'Acknowledge' })).toBeNull());
    expect(screen.getByText('Athlete: Newer Kid')).toBeTruthy();
    expect(screen.getByText('Athlete: Older Kid')).toBeTruthy();
  });

  test('an older answer for a view the admin has left is dropped', async () => {
    const heldOlder = deferred<Response>();
    serve({
      list: (params) => {
        if (params.get('before')) return heldOlder.promise;
        if (params.get('status') === 'resolved') return page([violation({ violation_id: 'v-res', status: 'resolved', athlete_name: 'Resolved Kid' })]);
        return page([violation({ athlete_name: 'All Kid' })], NEXT);
      },
    });
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'resolved' }));
    });
    await screen.findByText('Athlete: Resolved Kid');

    await act(async () => {
      heldOlder.release(page([violation({ violation_id: 'v-stale', athlete_name: 'Stale Kid' })]));
    });

    expect(screen.queryByText('Athlete: Stale Kid')).toBeNull();
    expect(screen.getByText(/Violations \(1 shown\)/)).toBeTruthy();
  });
});

describe('severity is asked of the server', () => {
  test('picking a severity reads it from the server; the other tiles say "Not in this view", never 0', async () => {
    const lists: URLSearchParams[] = [];
    serve({
      list: (params) => {
        lists.push(params);
        return params.get('severity') === 'critical'
          ? page([violation({ violation_id: 'v-crit', severity: 'critical', athlete_name: 'Old Critical Kid' })])
          : page([violation({ severity: 'low' })]);
      },
    });
    await renderPage();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Severity:'), { target: { value: 'critical' } });
    });

    expect(lists[lists.length - 1].get('severity')).toBe('critical');
    expect(await screen.findByText('Athlete: Old Critical Kid')).toBeTruthy();
    for (const label of [/High \(this view\)/, /Medium \(this view\)/, /Low \(this view\)/]) {
      const tile = screen.getByText(label).closest('article') as HTMLElement;
      expect(within(tile).getByText('Not in this view')).toBeTruthy();
      expect(within(tile).queryByText('0')).toBeNull();
    }
    const critical = screen.getByText(/Critical \(this view\)/).closest('article') as HTMLElement;
    expect(within(critical).getByText('1')).toBeTruthy();
  });

  test('a late answer for the old severity is dropped', async () => {
    const heldLow = deferred<Response>();
    let lowReads = 0;
    serve({
      list: (params) => {
        if (params.get('severity') === 'low') {
          lowReads += 1;
          return heldLow.promise;
        }
        if (params.get('severity') === 'critical') return page([violation({ severity: 'critical', athlete_name: 'Critical Kid' })]);
        return page([]);
      },
    });
    await renderPage();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Severity:'), { target: { value: 'low' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Severity:'), { target: { value: 'critical' } });
    });
    await screen.findByText('Athlete: Critical Kid');

    await act(async () => {
      heldLow.release(page([violation({ violation_id: 'v-low', severity: 'low', athlete_name: 'Low Kid' })]));
    });

    expect(lowReads).toBe(1);
    expect(screen.queryByText('Athlete: Low Kid')).toBeNull();
    expect(screen.getByText('Athlete: Critical Kid')).toBeTruthy();
  });
});

describe('the card', () => {
  test('a Film Study filing says so in words; no description line is read from the row', async () => {
    serve({
      list: () => page([
        violation({ violation_id: 'v-film', filed_from_film_study: true, athlete_name: 'Film Kid', description: 'should never show' }),
        violation({ violation_id: 'v-hand', filed_from_film_study: false, athlete_name: 'Hand Kid' }),
      ]),
    });
    await renderPage();

    const film = screen.getByText('Athlete: Film Kid').closest('.mat-leather--raised') as HTMLElement;
    const hand = screen.getByText('Athlete: Hand Kid').closest('.mat-leather--raised') as HTMLElement;
    expect(within(film).getByText('Filed from a Film Study suggestion')).toBeTruthy();
    expect(within(hand).queryByText('Filed from a Film Study suggestion')).toBeNull();
    expect(screen.queryByText('should never show')).toBeNull();
  });

  // OVERWATCH GO item 9: an older read of a row never replaces a newer one.
  test('a late answer to an earlier read of the same row does not undo a newer one', async () => {
    const firstRowRead = deferred<Response>();
    let rowReads = 0;
    serve({
      list: () => page([violation({ status: 'new', athlete_name: 'Jordan T.' })]),
      row: () => {
        rowReads += 1;
        return rowReads === 1 ? firstRowRead.promise : page([violation({ status: 'escalated', athlete_name: 'Jordan T.' })]);
      },
    });
    await renderPage();

    // Acknowledge answers; its row read is held. Then an escalate answers and
    // its row read lands first.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Escalate' }));
    });
    await press(await screen.findByRole('dialog'), 'Escalate');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resolve' })).toBeTruthy());

    await act(async () => {
      firstRowRead.release(page([violation({ status: 'acknowledged', athlete_name: 'Jordan T.' })]));
    });

    expect(screen.getByRole('button', { name: 'Resolve' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  test('a row that leaves its tab after an action moves focus to the next row', async () => {
    serve({
      list: () => page([
        violation({ violation_id: 'v-a', status: 'new', athlete_name: 'First Kid' }),
        violation({ violation_id: 'v-b', status: 'new', athlete_name: 'Second Kid' }),
      ]),
      row: (id) => page([violation({ violation_id: id, status: 'acknowledged' })]),
    });
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'new' }));
    });
    const first = screen.getByText('Athlete: First Kid').closest('.mat-leather--raised') as HTMLElement;
    const ack = within(first).getByRole('button', { name: 'Acknowledge' });
    ack.focus();
    await act(async () => {
      fireEvent.click(ack);
    });

    await waitFor(() => expect(screen.queryByText('Athlete: First Kid')).toBeNull());
    expect((document.activeElement as HTMLElement).textContent).toContain('Second Kid');
  });
});

// A request held until the page gives up on it: the page's own 30-second
// deadline aborts it.
const neverAnswers = (init: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
});

describe('every request has one deadline, and the dialog is free once the send has answered', () => {
  test('after a refusal the dialog can be left while the row is still being read', async () => {
    const rowRead = deferred<Response>();
    serve({
      list: () => page([violation()]),
      write: () => json({ error: 'This violation cannot be resolved from its current state.' }, 409),
      row: () => rowRead.promise,
    });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');

    await waitFor(() => expect(within(dialog).getByText(/being read again/)).toBeTruthy());
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('false');
    await act(async () => {
      rowRead.release(page([violation()]));
    });
  });

  test('a row read that never answers is given up after 30 seconds, and its row says it could not be read', async () => {
    jest.useFakeTimers();
    serve({
      list: () => page([violation({ status: 'new' })]),
      row: () => new Promise<Response>(() => undefined),
    });
    // The fetch mock ignores the signal for rows; read the abort instead.
    const base = global.fetch;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (
      paramsOf(input).get('violation_id') ? neverAnswers(init ?? {}) : base(input, init)
    )) as unknown as typeof fetch;
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    });
    expect(screen.queryByText('Its current state could not be read. Reload to see it.')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await waitFor(() => expect(screen.getByText('Its current state could not be read. Reload to see it.')).toBeTruthy());
    expect(screen.getByText(/A row could not be read again after a change, so these figures may be out of date\./)).toBeTruthy();
  });

  test('a stuck older read is given up after 30 seconds, and the row acted on meanwhile is read again after it', async () => {
    jest.useFakeTimers();
    let rowReads = 0;
    serve({
      list: (params, init) => (params.get('before')
        ? neverAnswers(init)
        : page([violation({ status: 'new' })], '2026-08-10T00:00:00.000123Z|v1')),
      row: () => {
        rowReads += 1;
        return page([violation({ status: 'acknowledged' })]);
      },
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    });
    await waitFor(() => expect(rowReads).toBe(1));
    await act(async () => {
      jest.advanceTimersByTime(30_000);
    });
    await waitFor(() => expect(screen.getByText('Older violations could not be read. Try again.')).toBeTruthy());
    await waitFor(() => expect(rowReads).toBe(2));
  });
});

describe('what an answer says, and where focus goes', () => {
  test('an acknowledge that answers after the list failed to load leaves the list’s failure on screen', async () => {
    const write = deferred<Response>();
    serve({
      list: (params) => (params.get('status') === 'new' ? json({}, 500) : page([violation({ status: 'new' })])),
      write: () => write.promise,
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'new' }));
    });
    await waitFor(() => expect(screen.getByText('Unable to load compliance violations')).toBeTruthy());
    await act(async () => {
      write.release(json({ ok: true }));
    });
    expect(screen.getByText('Unable to load compliance violations')).toBeTruthy();
  });

  test('a 404 says the violation could not be found, not a bare "Not found"', async () => {
    serve({
      list: () => page([violation()]),
      write: () => json({ error: 'Not found' }, 404),
      row: () => page([]),
    });
    await renderPage();

    const dialog = await openClose('Dismiss', WORDS);
    await press(dialog, 'Dismiss');

    await waitFor(() => expect(within(dialog).getByText('This violation could not be found, so nothing was recorded.')).toBeTruthy());
    expect(within(dialog).queryByText('Not found')).toBeNull();
  });

  test('a last older page that adds nothing moves focus to the list heading', async () => {
    serve({
      list: (params) => (params.get('before')
        ? page([violation()])
        : page([violation()], '2026-08-10T00:00:00.000123Z|v1')),
    });
    await renderPage();

    const older = screen.getByRole('button', { name: 'Show older' });
    older.focus();
    await act(async () => {
      fireEvent.click(older);
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: /Violations \(1 shown\)/ }));
  });

  test('after an escalate, when the button that had focus goes with the old row, focus goes to the row', async () => {
    serve({
      list: () => page([violation({ status: 'new', athlete_name: 'Jordan T.' })]),
      row: () => page([violation({ status: 'escalated', athlete_name: 'Jordan T.' })]),
    });
    await renderPage();

    const trigger = screen.getByRole('button', { name: 'Escalate' });
    trigger.focus();
    await act(async () => {
      fireEvent.click(trigger);
    });
    await press(await screen.findByRole('dialog'), 'Escalate');

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Escalate' })).toBeNull());
    const card = screen.getByText('Athlete: Jordan T.').closest('.mat-leather--raised');
    await waitFor(() => expect(document.activeElement).toBe(card));
  });
});

// OVERWATCH review at 08441dca: a disabled button drops focus to the body in
// a real browser, so the buttons are aria-disabled and guarded by a ref.
describe('buttons that are off while a send is out keep focus', () => {
  test('a row’s buttons are aria-disabled, never disabled, while its send is out; a second press sends nothing', async () => {
    const write = deferred<Response>();
    const fetchMock = serve({
      list: () => page([violation({ status: 'new' })]),
      write: () => write.promise,
      row: () => page([violation({ status: 'acknowledged' })]),
    });
    await renderPage();

    const ack = screen.getByRole('button', { name: 'Acknowledge' });
    ack.focus();
    await act(async () => {
      fireEvent.click(ack);
    });
    for (const name of ['Acknowledge', 'Escalate', 'Dismiss']) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.hasAttribute('disabled')).toBe(false);
    }
    expect(document.activeElement).toBe(ack);
    await act(async () => {
      fireEvent.click(ack);
      fireEvent.click(screen.getByRole('button', { name: 'Escalate' }));
    });
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      write.release(json({ ok: true }));
    });
  });

  test('a close’s confirm pressed twice sends once', async () => {
    const write = deferred<Response>();
    const fetchMock = serve({ list: () => page([violation()]), write: () => write.promise });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');
    const confirm = within(dialog).getByRole('button', { name: 'Resolve' });
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    expect(confirm.hasAttribute('disabled')).toBe(false);
    await press(dialog, 'Resolve');
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')).toHaveLength(1);
    await act(async () => {
      write.release(json({ ok: true }));
    });
  });

  test('Show older is aria-disabled while it reads, a second press sends nothing, and a retry clears the old failure', async () => {
    const reads: Array<ReturnType<typeof deferred<Response>>> = [];
    serve({
      list: (params) => {
        if (!params.get('before')) return page([violation()], '2026-08-10T00:00:00.000123Z|v1');
        const held = deferred<Response>();
        reads.push(held);
        return held.promise;
      },
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    const reading = screen.getByRole('button', { name: 'Reading older…' });
    expect(reading.getAttribute('aria-disabled')).toBe('true');
    expect(reading.hasAttribute('disabled')).toBe(false);
    await act(async () => {
      fireEvent.click(reading);
    });
    expect(reads).toHaveLength(1);
    await act(async () => {
      reads[0].release(json({}, 500));
    });
    expect(screen.getByText('Older violations could not be read. Try again.')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    expect(screen.queryByText('Older violations could not be read. Try again.')).toBeNull();
    await act(async () => {
      reads[1].release(json({}, 500));
    });
    expect(screen.getByText('Older violations could not be read. Try again.')).toBeTruthy();
  });

  test('when the last older page lands, focus the admin moved elsewhere stays there', async () => {
    const older = deferred<Response>();
    serve({
      list: (params) => (params.get('before')
        ? older.promise
        : page([violation({ status: 'new' })], '2026-08-10T00:00:00.000123Z|v1')),
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    const ack = screen.getByRole('button', { name: 'Acknowledge' });
    ack.focus();
    await act(async () => {
      older.release(page([violation({ violation_id: 'v0', status: 'new' })]));
    });
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(document.activeElement).toBe(ack);
  });
});

describe('what the record says, where the admin is looking', () => {
  test('a refused Acknowledge is said on its own card, not at the top of the page', async () => {
    serve({
      list: () => page([
        violation({ violation_id: 'v-a', status: 'new', athlete_name: 'First Kid' }),
        violation({ violation_id: 'v-b', status: 'new', athlete_name: 'Second Kid' }),
      ]),
      write: () => json({ error: 'This violation cannot be acknowledged from its current state.' }, 409),
      row: (id) => page([violation({ violation_id: id, status: 'new', athlete_name: id === 'v-a' ? 'First Kid' : 'Second Kid' })]),
    });
    await renderPage();

    const second = screen.getByText('Athlete: Second Kid').closest('.mat-leather--raised') as HTMLElement;
    await act(async () => {
      fireEvent.click(within(second).getByRole('button', { name: 'Acknowledge' }));
    });

    await waitFor(() => expect(within(second).getByText('This violation cannot be acknowledged from its current state.')).toBeTruthy());
    const first = screen.getByText('Athlete: First Kid').closest('.mat-leather--raised') as HTMLElement;
    expect(within(first).queryByText(/cannot be acknowledged/)).toBeNull();
    expect(screen.queryByText('Attention')).toBeNull();
  });

  test('a close whose answer is not known and whose row cannot be read keeps the words and says trying again is safe', async () => {
    serve({
      list: () => page([violation()]),
      write: () => json({}, 503),
      row: () => json({}, 500),
    });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');

    await waitFor(() => expect(within(dialog).getByText(
      'It is not known whether this was recorded. The record could not be read again. Trying again is safe.',
    )).toBeTruthy());
    expect(within(dialog).queryByText(/Reload/)).toBeNull();
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(WORDS);
    // The card keeps its own line.
    expect(screen.getByText('Its current state could not be read. Reload to see it.')).toBeTruthy();
  });
});

// OVERWATCH review at 6537e6f6: a 2xx whose body cannot be read is a failed
// read, never an empty register; and an answer's words go only to the dialog
// that sent it.
describe('a read whose answer cannot be read has failed', () => {
  // 200, then the body stalls until the page's own deadline aborts it.
  const stalls = (init: RequestInit) => ({
    ok: true,
    status: 200,
    json: () => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }),
  }) as unknown as Response;
  // 200 with a web page where the JSON should be.
  const webPage = () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
  }) as unknown as Response;

  // Routes every fetch through serve(), handing the row read its init.
  function serveWithInit(handlers: {
    list: (params: URLSearchParams, init: RequestInit) => Response | Promise<Response>;
    row?: (init: RequestInit) => Response | Promise<Response>;
  }) {
    const base = serve({ list: handlers.list });
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (
      handlers.row && paramsOf(input).get('violation_id') ? Promise.resolve(handlers.row(init ?? {})) : base(input, init)
    )) as unknown as typeof fetch;
  }

  for (const [name, answer] of [['a body that stalls', 'stall'], ['a web page', 'page']] as const) {
    test(`the list: ${name} is a failed read, not "no violations"`, async () => {
      if (answer === 'stall') jest.useFakeTimers();
      serveWithInit({ list: (_params, init) => (answer === 'stall' ? stalls(init) : webPage()) });
      await renderPage();
      if (answer === 'stall') {
        await act(async () => {
          jest.advanceTimersByTime(30_000);
        });
      }
      await waitFor(() => expect(screen.getByText('Unable to load compliance violations')).toBeTruthy());
      expect(screen.queryByText(/No violations match/)).toBeNull();
    });

    test(`Show older: ${name} is a failed read, not "no older ones"`, async () => {
      if (answer === 'stall') jest.useFakeTimers();
      serveWithInit({
        list: (params, init) => {
          if (!params.get('before')) return page([violation()], '2026-08-10T00:00:00.000123Z|v1');
          return answer === 'stall' ? stalls(init) : webPage();
        },
      });
      await renderPage();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
      });
      if (answer === 'stall') {
        await act(async () => {
          jest.advanceTimersByTime(30_000);
        });
      }
      await waitFor(() => expect(screen.getByText('Older violations could not be read. Try again.')).toBeTruthy());
      expect(screen.queryByText(/There are no older ones/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
    });

    test(`the row re-read: ${name} keeps the row and says it could not be read`, async () => {
      if (answer === 'stall') jest.useFakeTimers();
      serveWithInit({
        list: () => page([violation({ status: 'new', athlete_name: 'Jordan T.' })]),
        row: (init) => (answer === 'stall' ? stalls(init) : webPage()),
      });
      await renderPage();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
      });
      if (answer === 'stall') {
        await act(async () => {
          jest.advanceTimersByTime(30_000);
        });
      }
      await waitFor(() => expect(screen.getByText('Its current state could not be read. Reload to see it.')).toBeTruthy());
      expect(screen.getByText('Athlete: Jordan T.')).toBeTruthy();
    });
  }

  test('a 2xx without an items list is a failed read', async () => {
    serve({ list: () => json({ ok: true }) });
    await renderPage();
    await waitFor(() => expect(screen.getByText('Unable to load compliance violations')).toBeTruthy());
    expect(screen.queryByText(/No violations match/)).toBeNull();
  });
});

describe('an answer’s words go only to the dialog that sent it', () => {
  const two = () => page([
    violation({ violation_id: 'v-a', athlete_name: 'First Kid' }),
    violation({ violation_id: 'v-b', athlete_name: 'Second Kid' }),
  ]);
  const cardOf = (name: string) => screen.getByText(`Athlete: ${name}`).closest('.mat-leather--raised') as HTMLElement;

  test('not known, Cancel, Dismiss on another row: the first row’s read lands and says nothing there', async () => {
    const rowRead = deferred<Response>();
    serve({
      list: two,
      write: () => json({}, 503),
      row: (id) => (id === 'v-a' ? rowRead.promise : page([violation({ violation_id: id })])),
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(within(cardOf('First Kid')).getByRole('button', { name: 'Resolve' }));
    });
    const first = await screen.findByRole('dialog');
    fireEvent.change(within(first).getByRole('textbox'), { target: { value: WORDS } });
    await press(first, 'Resolve');
    await waitFor(() => expect(within(first).getByText(/being read again/)).toBeTruthy());
    await press(first, 'Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await act(async () => {
      fireEvent.click(within(cardOf('Second Kid')).getByRole('button', { name: 'Dismiss' }));
    });
    const second = await screen.findByRole('dialog');
    await act(async () => {
      rowRead.release(page([violation({ violation_id: 'v-a', status: 'resolved', athlete_name: 'First Kid' })]));
    });
    expect(within(second).queryByText(/The record (now|still) says|not known|read again|no longer on this list/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('not known, Cancel, and the read lands with no dialog open: the next dialog opens clean', async () => {
    const rowRead = deferred<Response>();
    serve({ list: two, write: () => json({}, 503), row: () => rowRead.promise });
    await renderPage();

    await act(async () => {
      fireEvent.click(within(cardOf('First Kid')).getByRole('button', { name: 'Resolve' }));
    });
    const first = await screen.findByRole('dialog');
    fireEvent.change(within(first).getByRole('textbox'), { target: { value: WORDS } });
    await press(first, 'Resolve');
    await press(first, 'Cancel');
    await act(async () => {
      rowRead.release(page([violation({ violation_id: 'v-a', status: 'resolved', athlete_name: 'First Kid' })]));
    });
    await act(async () => {
      fireEvent.click(within(cardOf('Second Kid')).getByRole('button', { name: 'Resolve' }));
    });
    const second = await screen.findByRole('dialog');
    expect(within(second).queryByText(/The record (now|still) says|not known|read again|no longer on this list/)).toBeNull();
  });

  test('a retry sent while the first answer’s read is out is not overwritten by it', async () => {
    const firstRead = deferred<Response>();
    const retry = deferred<Response>();
    let writes = 0;
    serve({
      list: () => page([violation()]),
      write: () => {
        writes += 1;
        return writes === 1 ? json({}, 503) : retry.promise;
      },
      row: () => firstRead.promise,
    });
    await renderPage();

    const dialog = await openClose('Resolve', WORDS);
    await press(dialog, 'Resolve');
    await waitFor(() => expect(within(dialog).getByText(/being read again/)).toBeTruthy());
    await press(dialog, 'Resolve');
    expect(writes).toBe(2);
    await act(async () => {
      firstRead.release(page([violation()]));
    });
    expect(within(dialog).queryByText(/The record still says/)).toBeNull();
    await act(async () => {
      retry.release(json({ ok: true }));
    });
  });

  test('an escalate answer does not show in the next escalate dialog', async () => {
    const rowRead = deferred<Response>();
    serve({
      list: () => page([
        violation({ violation_id: 'v-a', status: 'new', athlete_name: 'First Kid' }),
        violation({ violation_id: 'v-b', status: 'new', athlete_name: 'Second Kid' }),
      ]),
      write: () => json({}, 500),
      row: (id) => (id === 'v-a' ? rowRead.promise : page([violation({ violation_id: id, status: 'new' })])),
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(within(cardOf('First Kid')).getByRole('button', { name: 'Escalate' }));
    });
    const first = await screen.findByRole('dialog');
    await press(first, 'Escalate');
    await press(first, 'Cancel');
    await act(async () => {
      fireEvent.click(within(cardOf('Second Kid')).getByRole('button', { name: 'Escalate' }));
    });
    const second = await screen.findByRole('dialog');
    await act(async () => {
      rowRead.release(page([violation({ violation_id: 'v-a', status: 'escalated', athlete_name: 'First Kid' })]));
    });
    expect(within(second).queryByText(/escalated|not known/)).toBeNull();
  });
});
