/**
 * @jest-environment jsdom
 */

/**
 * A review queue that is worse than no queue.
 *
 * pilot.shadow_data_deletion_requests has been written since the SHADOW
 * runtime slice and read by exactly one query: its own writer's idempotency
 * check. POST /api/pilot/shadow/data answers `fulfillment:
 * 'manual_review_required'` for a review nothing surfaced.
 *
 * Putting a screen on it is only an improvement if the screen tells the truth.
 * These cases are the ways it would not: reporting a count it was rendered
 * with rather than the one the server cleared, showing an unreadable queue as
 * an empty one, or claiming a completed request erased more than it did.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ShadowDataDeletionQueue, { type ShadowDeletionRequestRow } from './ShadowDataDeletionQueue';

function row(overrides: Partial<ShadowDeletionRequestRow> = {}): ShadowDeletionRequestRow {
  return {
    requestId: 'req-1',
    accountId: 'acct-child',
    status: 'pending',
    requestedAt: '2026-08-20T10:00:00.000Z',
    completedAt: null,
    processedBy: null,
    conversationsPending: 11,
    ...overrides,
  };
}

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

interface Routes {
  list?: () => Response;
  /** Successive answers to POST, so a reload after an action can differ. */
  act?: (body: { request_id?: string; action?: string }) => Response;
}

function installFetch(routes: Routes = {}): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/api/pilot/admin/shadow-data-requests')) {
      throw new Error(`Unexpected fetch: ${url}`);
    }
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as { request_id?: string; action?: string };
      return routes.act
        ? routes.act(body)
        : jsonResponse({ ok: true, requestId: body.request_id, status: 'completed', conversationsCleared: 3 });
    }
    return routes.list ? routes.list() : jsonResponse({ ok: true, items: [row()] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderQueue(routes: Routes = {}): Promise<jest.Mock> {
  const fetchMock = installFetch(routes);
  await act(async () => {
    render(<ShadowDataDeletionQueue />);
  });
  return fetchMock;
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('an unreadable queue is never shown as an empty one', () => {
  it('says the read failed rather than "no requests"', async () => {
    // "Nobody has asked" and "nobody could tell whether anybody asked" are
    // opposite facts about a queue of children's data requests. Collapsing
    // them is how an unread queue looks handled.
    await renderQueue({ list: () => jsonResponse({}, { ok: false, status: 500 }) });

    expect(screen.getByText(/could not be read/)).not.toBeNull();
    expect(screen.queryByText(/No requests are waiting/)).toBeNull();
  });

  it('treats a malformed payload the same way', async () => {
    await renderQueue({ list: () => jsonResponse({ ok: true }) });

    expect(screen.getByText(/could not be read/)).not.toBeNull();
    expect(screen.queryByText(/No requests are waiting/)).toBeNull();
  });

  it('says the queue is clear only when it actually read one', async () => {
    await renderQueue({ list: () => jsonResponse({ ok: true, items: [] }) });

    expect(screen.getByText('No requests are waiting on a decision.')).not.toBeNull();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });
});

describe('working a request', () => {
  it('asks before clearing a person\'s history', async () => {
    const fetchMock = await renderQueue();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });

    // Armed, not fired.
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST'))
      .toHaveLength(0);
    expect(screen.getByText(/clears their SHADOW conversation history now/)).not.toBeNull();
  });

  it('reports the count the SERVER cleared, not the one the row was drawn with', async () => {
    // THE CASE THIS FILE EXISTS FOR. conversationsPending was counted when the
    // queue loaded; the person can have deleted conversations themselves
    // since. Echoing it would tell an admin eleven were cleared when three
    // were, on a record of a data-deletion request.
    await renderQueue({
      act: () => jsonResponse({ ok: true, status: 'completed', conversationsCleared: 3 }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toContain('Cleared 3 conversations');
    expect(notice.textContent).not.toContain('11');
  });

  it('says how many typed correction texts the SERVER cleared, and that the records are kept', async () => {
    // FIX-PRIV item 5, Q4 A: the completion says what it cleared.
    await renderQueue({
      act: () => jsonResponse({ ok: true, status: 'completed', conversationsCleared: 3, correctionTextsCleared: 2 }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toBe(
      'Cleared 3 conversations. Cleared what they typed into 2 memory corrections; '
      + 'the record of each correction is kept.',
    );
  });

  it.each([
    ['with counts', () => jsonResponse({ ok: true, status: 'completed', conversationsCleared: 3 })],
    ['with no counts', () => jsonResponse({ ok: true, status: 'completed' })],
  ])('never says corrections were kept untouched (%s)', async (_label, answer) => {
    // Scope is conversation history and the words typed into corrections. A
    // notice still saying "memory corrections are kept" would tell the admin
    // the typed text survived when it did not.
    await renderQueue({ act: answer });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    const notice = await screen.findByRole('status');
    expect(notice.textContent).not.toContain('memory corrections are kept');
    // With no count from the server, no number is made up for one.
    expect(notice.textContent).not.toMatch(/memory correction/);
  });

  it('says "1 memory correction" for one', async () => {
    await renderQueue({
      act: () => jsonResponse({ ok: true, status: 'completed', conversationsCleared: 1, correctionTextsCleared: 1 }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toBe(
      'Cleared 1 conversation. Cleared what they typed into 1 memory correction; '
      + 'the record of each correction is kept.',
    );
  });

  it('reports zero cleared as zero rather than hiding it', async () => {
    // Somebody who deleted everything themselves before the admin arrived has
    // had their request honoured, and the record should say so plainly.
    await renderQueue({
      act: () => jsonResponse({ ok: true, status: 'completed', conversationsCleared: 0 }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toContain('Cleared 0 conversations');
  });

  it('denies without a confirm step, and says nothing was deleted', async () => {
    // Denying destroys nothing, so it does not need the second act that
    // clearing does. What it does need is to be on the record.
    const fetchMock = await renderQueue({
      act: () => jsonResponse({ ok: true, status: 'denied', conversationsCleared: 0 }),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });

    const posted = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'POST');
    expect(JSON.parse(String((posted?.[1] as RequestInit).body)))
      .toEqual({ request_id: 'req-1', action: 'deny' });
    const notice = await screen.findByRole('status');
    expect(notice.textContent).toContain('Nothing was deleted');
    expect(notice.textContent).toContain('on the record with your name against it');
  });

  it('re-reads the queue after acting rather than trusting its own copy', async () => {
    const fetchMock = await renderQueue();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    await waitFor(() => {
      const gets = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'GET');
      expect(gets.length).toBeGreaterThanOrEqual(2);
    });
  });
});

describe('an action that did not happen', () => {
  it('surfaces a conflict verbatim and leaves the row alone', async () => {
    // 409 is what the route answers when a colleague already handled the row.
    await renderQueue({
      act: () => jsonResponse(
        { ok: false, error: 'That request is no longer open. Reload the queue.' },
        { ok: false, status: 409 },
      ),
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    expect(await screen.findByText('That request is no longer open. Reload the queue.')).not.toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  // COMPREG-1 item 9: a lost reply is not "nothing was changed". The queue is
  // read again and the row says what it shows.
  it('a lost reply is not known; the queue is read again and the row says it is still waiting', async () => {
    const fetchMock = await renderQueue({
      act: () => {
        throw new Error('offline');
      },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });

    expect(await screen.findByText(
      'It is not known whether this was recorded. The queue still shows this request waiting. You can try again.',
    )).not.toBeNull();
    expect(screen.queryByText(/nothing was changed/)).toBeNull();
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'GET')).toHaveLength(2);
  });
});

describe('a handled request stays visible and says how it was handled', () => {
  it('shows a completed request without action buttons', async () => {
    // A queue that hides what it did is a queue nobody can audit.
    await renderQueue({
      list: () => jsonResponse({
        ok: true,
        items: [row({
          status: 'completed',
          completedAt: '2026-08-21T09:00:00.000Z',
          processedBy: 'admin-1',
        })],
      }),
    });

    expect(screen.getByText(/CLEARED/)).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Deny/ })).toBeNull();
  });

  it('does not paint a waiting request in the safeguarding red', async () => {
    // badge--locked means the top of the safety ladder -- a person who may
    // not participate. A data request waiting on an admin is work owed.
    await renderQueue();

    const badge = screen.getByText(/AWAITING REVIEW/);
    expect(badge.className).toContain('badge--restricted');
    expect(badge.className).not.toContain('badge--locked');
  });
});

/* What the office is told completing a request does (lane HF7). Clearing
   deletes what the member typed and keeps SHADOW's replies with their account
   and names taken off; a chat flagged for review is kept for two years
   (OD-2026-10-06-012, -023, -027). "Flagged for review", not "under a
   safeguarding review": a row the Library-empty notice writes cannot be told
   apart from a safety row, and holds a chat too (Overwatch, Q3 = A + C on
   #2062). Each sentence must be true. */
describe('the words say what clearing does', () => {
  it('says what a completion deletes, what it keeps, and that a flagged chat is kept for two years', async () => {
    await renderQueue();

    expect(screen.getByText(
      'A member asked for their SHADOW conversation history to be cleared. Completing a request '
      + 'clears it now, except a conversation flagged for review, which is kept for two years. '
      + 'It also clears what they typed into a memory correction; the record of each correction is '
      + 'kept. Nothing here touches their account, sessions or records.',
    )).not.toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    expect(screen.getByText(
      "This clears their SHADOW conversation history now: what they typed is deleted, and SHADOW's "
      + 'replies are kept with their account and the names on record for them taken off. A conversation '
      + 'flagged for review is kept as it is for two years, then cleared the same way. What they '
      + 'typed into a memory correction is cleared too; the record of each correction is kept. It '
      + 'cannot be undone from here.',
    )).not.toBeNull();
  });

  it('counts the held chats apart, and only when there are any', async () => {
    await renderQueue({
      list: () => jsonResponse({ ok: true, items: [row({ conversationsPending: 4, conversationsHeld: 1 })] }),
    });
    expect(screen.getByText(
      '4 conversations would be cleared. 1 flagged for review would be kept for two years.',
    )).not.toBeNull();
  });

  it('says nothing about held chats when there are none', async () => {
    await renderQueue({
      list: () => jsonResponse({ ok: true, items: [row({ conversationsPending: 4, conversationsHeld: 0 })] }),
    });
    expect(screen.getByText('4 conversations would be cleared.')).not.toBeNull();
  });

  it('reports the held count the server gives back', async () => {
    await renderQueue({
      act: () => jsonResponse({
        ok: true, status: 'completed', conversationsCleared: 3, conversationsHeld: 1, correctionTextsCleared: 0,
      }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toBe(
      'Cleared 3 conversations. Kept 1 flagged for review for two years. '
      + 'Cleared what they typed into 0 memory corrections; the record of each correction is kept.',
    );
  });
});

// COMPREG-1 PR b, with OVERWATCH's GO changes: a 2xx is done whatever its
// body; every request has a 30-second deadline; a failed re-read keeps the
// rows; only the newest read lands; buttons off while a decision is out are
// aria-disabled.
describe('what the queue says after a decision whose answer is lost or odd', () => {
  function deferred<T>() {
    let release!: (value: T) => void;
    const promise = new Promise<T>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }
  const gets = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'GET');
  const posts = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST');

  it('a 200 whose body cannot be read is done: "Request completed.", no numbers, and the queue is read again', async () => {
    let reads = 0;
    const fetchMock = await renderQueue({
      list: () => {
        reads += 1;
        return jsonResponse({ ok: true, items: [row(reads === 1 ? {} : { status: 'completed', completedAt: '2026-08-21T10:00:00.000Z' })] });
      },
      act: () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear the history' }));
    });

    expect(await screen.findByText('Request completed.')).not.toBeNull();
    expect(screen.queryByText(/not updated|not known/)).toBeNull();
    expect(gets(fetchMock)).toHaveLength(2);
    expect(screen.getByText(/CLEARED/)).not.toBeNull();
  });

  it('a send that never answers is given up after 30 seconds as not known', async () => {
    jest.useFakeTimers();
    try {
      installFetch({});
      global.fetch = jest.fn(async (_input: unknown, init?: RequestInit) => {
        if (init?.method === 'POST') {
          return new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        }
        return jsonResponse({ ok: true, items: [row()] });
      }) as unknown as typeof fetch;
      await act(async () => {
        render(<ShadowDataDeletionQueue />);
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
      });
      expect(screen.queryByText(/not known/)).toBeNull();
      await act(async () => {
        jest.advanceTimersByTime(30_000);
      });
      await waitFor(() => expect(screen.getByText(
        'It is not known whether this was recorded. The queue still shows this request waiting. You can try again.',
      )).not.toBeNull());
    } finally {
      jest.useRealTimers();
    }
  });

  it('a 500 is not known, and the row says what the queue now shows', async () => {
    let reads = 0;
    await renderQueue({
      list: () => {
        reads += 1;
        return jsonResponse({ ok: true, items: [row(reads === 1 ? {} : { status: 'denied', completedAt: '2026-08-21T10:00:00.000Z' })] });
      },
      act: () => jsonResponse({ ok: false, error: 'Internal server error' }, { ok: false, status: 500 }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });

    expect(await screen.findByText(
      'It is not known whether this was recorded. The queue now shows this request as denied.',
    )).not.toBeNull();
    expect(screen.queryByText(/Internal server error|not updated/)).toBeNull();
  });

  it('a failed re-read keeps the rows and says the queue may be out of date', async () => {
    let reads = 0;
    await renderQueue({
      list: () => {
        reads += 1;
        return reads === 1 ? jsonResponse({ ok: true, items: [row()] }) : jsonResponse({}, { ok: false, status: 503 });
      },
      act: () => jsonResponse({}, { ok: false, status: 502 }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });

    expect(await screen.findByText(
      'It is not known whether this was recorded. The queue could not be read again. Reload before acting on it.',
    )).not.toBeNull();
    expect(screen.getByText('acct-child')).not.toBeNull();
    expect(screen.getByText(/The queue could not be read again, so what is shown may be out of date/)).not.toBeNull();
    expect(screen.queryByText('No requests are waiting on a decision.')).toBeNull();
  });

  it('after a 409 the words stay and the queue is read again, so the row shows how it was decided', async () => {
    let reads = 0;
    await renderQueue({
      list: () => {
        reads += 1;
        return jsonResponse({ ok: true, items: [row(reads === 1 ? {} : { status: 'completed', completedAt: '2026-08-21T10:00:00.000Z' })] });
      },
      act: () => jsonResponse({ ok: false, error: 'That request is no longer open. Reload the queue.' }, { ok: false, status: 409 }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });

    expect(await screen.findByText('That request is no longer open. Reload the queue.')).not.toBeNull();
    await waitFor(() => expect(screen.getByText(/CLEARED/)).not.toBeNull());
    expect(screen.queryByRole('button', { name: /^Deny/ })).toBeNull();
  });

  it('only the newest read lands: an older answer arriving last does not replace it', async () => {
    const first = deferred<Response>();
    let reads = 0;
    installFetch({});
    global.fetch = jest.fn(async () => {
      reads += 1;
      if (reads === 1) return first.promise;
      return jsonResponse({ ok: true, items: [row({ status: 'completed', completedAt: '2026-08-21T10:00:00.000Z' })] });
    }) as unknown as typeof fetch;
    // StrictMode runs the mount effect twice: two first loads overlap.
    const { StrictMode } = await import('react');
    await act(async () => {
      render(<StrictMode><ShadowDataDeletionQueue /></StrictMode>);
    });
    expect(await screen.findByText(/CLEARED/)).not.toBeNull();
    await act(async () => {
      first.release(jsonResponse({ ok: true, items: [row()] }));
    });
    expect(screen.getByText(/CLEARED/)).not.toBeNull();
    expect(screen.queryByText(/AWAITING REVIEW/)).toBeNull();
  });

  it('while a decision is out, every row’s buttons are aria-disabled, none disabled, and a second press sends nothing', async () => {
    const answer = deferred<Response>();
    const fetchMock = await renderQueue({
      list: () => jsonResponse({ ok: true, items: [row(), row({ requestId: 'req-2', accountId: 'acct-other' })] }),
      act: () => answer.promise as unknown as Response,
    });
    const deny = screen.getByRole('button', { name: 'Deny the deletion request from acct-child' });
    deny.focus();
    await act(async () => {
      fireEvent.click(deny);
    });
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.hasAttribute('disabled')).toBe(false);
    }
    expect(document.activeElement).toBe(deny);
    await act(async () => {
      fireEvent.click(deny);
      fireEvent.click(screen.getByRole('button', { name: 'Deny the deletion request from acct-other' }));
      fireEvent.click(screen.getByRole('button', { name: 'Review the deletion request from acct-other' }));
    });
    expect(posts(fetchMock)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Clear the history' })).toBeNull();
    await act(async () => {
      answer.release(jsonResponse({ ok: true, requestId: 'req-1', status: 'denied' }));
    });
  });

  it('after a decision, focus goes to the line that says what happened', async () => {
    await renderQueue({ act: () => jsonResponse({ ok: true, requestId: 'req-1', status: 'denied' }) });
    const deny = screen.getByRole('button', { name: /^Deny/ });
    deny.focus();
    await act(async () => {
      fireEvent.click(deny);
    });

    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Request denied\./));
  });

  it('says when more decided requests are on file than are shown, and not otherwise', async () => {
    await renderQueue({
      list: () => jsonResponse({ ok: true, items: [row({ status: 'denied' })], decidedLimit: 200, moreDecided: true }),
    });
    expect(screen.getByText(
      'Showing the 200 most recently decided requests. Older decided requests are on file and not shown here.',
    )).not.toBeNull();
  });

  it('says nothing about older decided requests when there are none', async () => {
    await renderQueue({ list: () => jsonResponse({ ok: true, items: [], decidedLimit: 200, moreDecided: false }) });
    expect(screen.queryByText(/most recently decided/)).toBeNull();
    expect(screen.getByText('No requests are waiting on a decision.')).not.toBeNull();
  });
});

describe('focus and what is said after a decision (review)', () => {
  it('focus the admin moved elsewhere stays there, and focus moves never scroll', async () => {
    const focusSpy = jest.spyOn(HTMLElement.prototype, 'focus');
    let answer!: (value: Response) => void;
    await renderQueue({
      list: () => jsonResponse({ ok: true, items: [row(), row({ requestId: 'req-2', accountId: 'acct-other' })] }),
      act: () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response,
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Deny the deletion request from acct-child' }));
    });
    const elsewhere = screen.getByRole('button', { name: 'Deny the deletion request from acct-other' });
    elsewhere.focus();
    focusSpy.mockClear();
    await act(async () => {
      answer(jsonResponse({ ok: true, requestId: 'req-1', status: 'denied' }));
    });
    await screen.findByText(/^Request denied\./);
    expect(document.activeElement).toBe(elsewhere);
    expect(focusSpy).not.toHaveBeenCalled();

    // And when focus is free, it moves without scrolling.
    focusSpy.mockClear();
    (document.activeElement as HTMLElement).blur();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Deny the deletion request from acct-other' }));
    });
    await act(async () => {
      answer(jsonResponse({ ok: true, requestId: 'req-2', status: 'denied' }));
    });
    await waitFor(() => expect(focusSpy).toHaveBeenCalled());
    for (const call of focusSpy.mock.calls) expect(call[0]).toEqual({ preventScroll: true });
  });

  it('a decision that was recorded, then a re-read that fails: the notice stands and the rows stay, marked out of date', async () => {
    let reads = 0;
    await renderQueue({
      list: () => {
        reads += 1;
        return reads === 1 ? jsonResponse({ ok: true, items: [row()] }) : jsonResponse({}, { ok: false, status: 503 });
      },
      act: () => jsonResponse({ ok: true, requestId: 'req-1', status: 'denied' }),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });

    expect(await screen.findByText(/^Request denied\./)).not.toBeNull();
    expect(screen.getByText(/The queue could not be read again, so what is shown may be out of date/)).not.toBeNull();
    expect(screen.getByText('acct-child')).not.toBeNull();
  });

  it('the row line that changes after the re-read is announced', async () => {
    await renderQueue({ act: () => jsonResponse({}, { ok: false, status: 502 }) });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });
    const line = await screen.findByText(/^It is not known whether this was recorded\./);
    expect(line.getAttribute('aria-live')).toBe('polite');
  });

  it('a refusal whose error is not a string says it plainly', async () => {
    await renderQueue({ act: () => jsonResponse({ ok: false, error: { code: 'x' } }, { ok: false, status: 400 }) });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });
    expect(await screen.findByText('The request was not updated.')).not.toBeNull();
  });
});
