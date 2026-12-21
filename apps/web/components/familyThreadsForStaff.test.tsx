/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';

import { formatGymDateTimeShort } from '@/src/lib/gymTime';

import FamilyThreadsForStaff, { FamilyThreadsUnread, type StaffThreadView } from './FamilyThreadsForStaff';

// The staff panel for messages a guardian started (W4 item 4, PM-2). Who may read, answer and
// mark read is proved on Postgres in familyThreadsStaff.pg.test.ts; here: what the panel shows,
// what it sends, and that a failure is said, never shown as "no messages".

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 400): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

const THREAD: StaffThreadView = {
  thread_id: 't1',
  athlete_id: 'ath-1',
  created_at: '2026-11-25T03:00:00.000Z',
  guardian_name: 'First Guardian',
  posts: [
    { post_id: 'p1', from: 'guardian', staff_name: null, text: 'Is practice on Saturday?', created_at: '2026-11-25T03:00:00.000Z', new_to_me: true },
    { post_id: 'p2', from: 'staff', staff_name: 'Coach Name', text: 'Yes, see you Saturday.', created_at: '2026-11-25T04:00:00.000Z', new_to_me: false },
    { post_id: 'p3', from: 'guardian', staff_name: null, text: 'Thank you!', created_at: '2026-11-25T05:00:00.000Z', new_to_me: false },
  ],
};

type Handler = (init?: RequestInit) => Response | Promise<Response>;

type DraftHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;
// PMD-1b: the draft route is off unless a test turns it on (404, as the server answers while the feature is off), and its calls
// are kept apart from the family-threads calls so the existing call counts mean what they meant.
function install(
  list: Handler,
  post: Handler = () => jsonResponse({ ok: true }, true, 201),
  read: Handler = () => jsonResponse({ ok: true }),
  draft: DraftHandler = () => jsonResponse({ error: 'Not found' }, false, 404),
) {
  const draftMock = jest.fn(draft);
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    const key = String(url);
    if (key.includes('/api/pilot/coach/family-thread-reads')) return read(init);
    if (key.includes('/api/pilot/coach/family-threads?athlete_id=ath-1') && init?.method !== 'POST') return list(init);
    if (key.endsWith('/api/pilot/coach/family-threads') && init?.method === 'POST') return post(init);
    throw new Error(`Unexpected fetch: ${key}`);
  });
  global.fetch = ((url: string, init?: RequestInit) =>
    String(url).includes('/api/pilot/shadow/family-reply-draft') ? draftMock(String(url), init) : fetchMock(url, init)) as unknown as typeof fetch;
  (fetchMock as unknown as { draftMock: jest.Mock }).draftMock = draftMock;
  return fetchMock;
}

function bodies(fetchMock: jest.Mock, path: string): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter((call) => String(call[0]).endsWith(path) && (call[1] as RequestInit | undefined)?.method === 'POST')
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

describe('FamilyThreadsForStaff', () => {
  // ADULTWORDS-2 (21I-F2; OD-2026-10-07-008): for an adult athlete the reply box is not offered; the thread stays readable.
  test('canReply false: posts still shown, no reply box or Send reply button', async () => {
    install(() => jsonResponse({ ok: true, items: [THREAD] }));
    render(<FamilyThreadsForStaff athleteId="ath-1" canReply={false} />);
    expect(await screen.findByText('Is practice on Saturday?')).toBeInTheDocument();
    expect(screen.queryByLabelText('Reply to First Guardian')).toBeNull();
    expect(screen.queryByRole('button', { name: /Send reply/ })).toBeNull();
  });

  test('canReply flipping back to true brings the reply box back', async () => {
    install(() => jsonResponse({ ok: true, items: [THREAD] }));
    const { rerender } = render(<FamilyThreadsForStaff athleteId="ath-1" canReply={false} />);
    expect(await screen.findByText('Is practice on Saturday?')).toBeInTheDocument();
    expect(screen.queryByLabelText('Reply to First Guardian')).toBeNull();
    rerender(<FamilyThreadsForStaff athleteId="ath-1" canReply />);
    expect(screen.getByLabelText('Reply to First Guardian')).toBeInTheDocument();
  });

  test("shows each message with the guardian's name, the replies, and New on what this staff member has not seen", async () => {
    install(() => jsonResponse({ ok: true, items: [THREAD] }));
    render(<FamilyThreadsForStaff athleteId="ath-1" />);

    const thread = await screen.findByRole('list', { name: 'Message from First Guardian' });
    const posts = within(thread).getAllByRole('listitem');
    expect(posts.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^First Guardian.*New.*Is practice on Saturday\?$/),
      expect.stringMatching(/^Coach Name.*Yes, see you Saturday\.$/),
      expect.stringMatching(/^First Guardian.*Thank you!$/),
    ]);
    expect(within(posts[2]).queryByText('New')).toBeNull();
    // The time in gym time, not the stored instant (Q4.4 A).
    const gymTime = formatGymDateTimeShort(THREAD.posts[0].created_at);
    expect(gymTime).toBeTruthy();
    expect(posts[0]).toHaveTextContent(`First Guardian · ${gymTime}`);
    expect(posts[0].textContent).not.toContain(THREAD.posts[0].created_at);
    expect(screen.getByLabelText('Reply to First Guardian')).toBeInTheDocument();
    expect(screen.getByText(/The gym's staff can read them; of the family, only the guardian\s+who wrote one sees it/)).toBeInTheDocument();
  });

  test('none yet says so; a failed read says so and Check again reads again', async () => {
    let fail = true;
    const fetchMock = install(() => (fail ? jsonResponse({ error: 'down' }, false, 500) : jsonResponse({ ok: true, items: [] })));
    render(<FamilyThreadsForStaff athleteId="ath-1" />);

    expect(await screen.findByRole('alert')).toHaveTextContent('This is not a statement that there are none.');
    expect(screen.queryByText('No messages from the family yet.')).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('No messages from the family yet.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('a reply is sent for its thread, the box empties, the list is read again, and New stays for the visit', async () => {
    let reads = 0;
    let releaseSecond: () => void = () => {};
    const fetchMock = install(() => {
      reads += 1;
      // On the second read p1 has been seen: New stays all the same.
      const posts = THREAD.posts.map((post) => ({ ...post, new_to_me: reads === 1 && post.new_to_me }));
      const response = jsonResponse({ ok: true, items: [{ ...THREAD, posts }] });
      return reads === 1 ? response : new Promise<Response>((resolve) => { releaseSecond = () => resolve(response); });
    });
    render(<FamilyThreadsForStaff athleteId="ath-1" />);
    const box = await screen.findByLabelText('Reply to First Guardian');

    fireEvent.change(box, { target: { value: '  See you then.  ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
    });

    expect(bodies(fetchMock, '/api/pilot/coach/family-threads')).toEqual([{ thread_id: 't1', text: 'See you then.' }]);
    // While it is read again, the list stays on screen.
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByText('Is practice on Saturday?')).toBeInTheDocument();
    expect(screen.queryByText('Loading messages from the family…')).toBeNull();
    await act(async () => releaseSecond());
    expect(box).toHaveValue('');
    expect(within(screen.getByText('Is practice on Saturday?').closest('li') as HTMLElement).getByText('New')).toBeInTheDocument();
  });

  test('a blank reply is not sent; a refused one keeps the words and says why; a server fault does not repeat its text', async () => {
    let status = 400;
    const fetchMock = install(
      () => jsonResponse({ ok: true, items: [THREAD] }),
      () => jsonResponse({ error: status === 400 ? 'A message is at most 2000 characters.' : 'internal detail' }, false, status),
    );
    render(<FamilyThreadsForStaff athleteId="ath-1" />);
    const box = await screen.findByLabelText('Reply to First Guardian');

    fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
    expect(await screen.findByText('Write a reply before sending.')).toBeInTheDocument();
    expect(bodies(fetchMock, '/api/pilot/coach/family-threads')).toEqual([]);

    fireEvent.change(box, { target: { value: 'Long words' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
    });
    expect(await screen.findByText(/not sent; it is still in the box\. A message is at most 2000 characters\./)).toBeInTheDocument();
    expect(box).toHaveValue('Long words');
    // On the same athlete: no word of "another athlete".
    expect(screen.queryByText(/for another athlete/)).toBeNull();

    status = 500;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
    });
    await waitFor(() => expect(screen.queryByText(/2000 characters/)).toBeNull());
    expect(screen.getByText('Your reply was not sent; it is still in the box.')).toBeInTheDocument();
    expect(screen.queryByText(/internal detail/)).toBeNull();
  });

  test('while a reply is sent, only its thread is held: its button is disabled and says so, its box is read-only, a second tap sends nothing', async () => {
    const second: StaffThreadView = {
      ...THREAD, thread_id: 't2', guardian_name: 'Second Guardian',
      posts: [{ post_id: 'q1', from: 'guardian', staff_name: null, text: 'Can she move up a class?', created_at: '2026-11-25T06:00:00.000Z', new_to_me: false }],
    };
    let release: (response: Response) => void = () => {};
    const fetchMock = install(
      () => jsonResponse({ ok: true, items: [THREAD, second] }),
      () => new Promise<Response>((resolve) => { release = resolve; }),
    );
    render(<FamilyThreadsForStaff athleteId="ath-1" />);
    const box = await screen.findByLabelText('Reply to First Guardian');
    fireEvent.change(box, { target: { value: 'See you then.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
    });

    const held = screen.getByRole('button', { name: 'Sending reply to First Guardian' });
    expect(held).toBeDisabled();
    expect(held).toHaveTextContent('Sending…');
    expect(box).toHaveAttribute('readonly');
    fireEvent.click(held);
    expect(bodies(fetchMock, '/api/pilot/coach/family-threads')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Send reply to Second Guardian' })).toBeEnabled();
    expect(screen.getByLabelText('Reply to Second Guardian')).not.toHaveAttribute('readonly');

    await act(async () => release(jsonResponse({ ok: true }, true, 201)));
    expect(await screen.findByRole('button', { name: 'Send reply to First Guardian' })).toBeEnabled();
  });

  test('two submits of one reply box in the same tick send it once, per thread (Overwatch 7183603899 on #2210)', async () => {
    const second: StaffThreadView = {
      ...THREAD, thread_id: 't2', guardian_name: 'Second Guardian',
      posts: [{ post_id: 'q1', from: 'guardian', staff_name: null, text: 'Can she move up a class?', created_at: '2026-11-25T06:00:00.000Z', new_to_me: false }],
    };
    let releases: Array<(response: Response) => void> = [];
    const fetchMock = install(
      () => jsonResponse({ ok: true, items: [THREAD, second] }),
      () => new Promise<Response>((resolve) => { releases.push(resolve); }),
    );
    render(<FamilyThreadsForStaff athleteId="ath-1" />);
    const firstBox = await screen.findByLabelText('Reply to First Guardian');
    const secondBox = screen.getByLabelText('Reply to Second Guardian');
    fireEvent.change(firstBox, { target: { value: 'See you then.' } });
    fireEvent.change(secondBox, { target: { value: 'Yes, from next week.' } });

    // A double press: both submits land before React re-renders the disabled button.
    act(() => {
      fireEvent.submit(firstBox.closest('form') as HTMLFormElement);
      fireEvent.submit(firstBox.closest('form') as HTMLFormElement);
      fireEvent.submit(secondBox.closest('form') as HTMLFormElement);
      fireEvent.submit(secondBox.closest('form') as HTMLFormElement);
    });
    expect(bodies(fetchMock, '/api/pilot/coach/family-threads')).toEqual([
      { thread_id: 't1', text: 'See you then.' },
      { thread_id: 't2', text: 'Yes, from next week.' },
    ]);

    // Once a send has answered, the box sends again.
    await act(async () => {
      for (const release of releases) release(jsonResponse({ error: 'down' }, false, 500));
      releases = [];
    });
    await act(async () => {
      fireEvent.submit(firstBox.closest('form') as HTMLFormElement);
    });
    expect(bodies(fetchMock, '/api/pilot/coach/family-threads')).toHaveLength(3);
  });

  test('a reply that fails while its athlete is on screen is told under its thread only; moving on adds no notice', async () => {
    const fetchMock = jest.fn((url: string, init?: RequestInit) => {
      const key = String(url);
      if (key.includes('/api/pilot/shadow/family-reply-draft')) return Promise.resolve(jsonResponse({ error: 'Not found' }, false, 404));
      if (key.endsWith('/api/pilot/coach/family-threads') && init?.method === 'POST') {
        return Promise.resolve(jsonResponse({ error: 'down' }, false, 500));
      }
      if (key.includes('athlete_id=ath-1')) return Promise.resolve(jsonResponse({ ok: true, items: [THREAD] }));
      if (key.includes('athlete_id=ath-2')) return Promise.resolve(jsonResponse({ ok: true, items: [] }));
      throw new Error(`Unexpected fetch: ${key}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { rerender } = render(<FamilyThreadsForStaff athleteId="ath-1" />);
    fireEvent.change(await screen.findByLabelText('Reply to First Guardian'), { target: { value: 'See you then.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
    });
    expect(await screen.findByText('Your reply was not sent; it is still in the box.')).toBeInTheDocument();

    rerender(<FamilyThreadsForStaff athleteId="ath-2" />);
    expect(await screen.findByText('No messages from the family yet.')).toBeInTheDocument();
    expect(screen.queryByText(/for another athlete/)).toBeNull();
  });

  test('a reply that fails after the coach has moved to another athlete is told on the athlete now on screen', async () => {
    let release: (response: Response) => void = () => {};
    const fetchMock = jest.fn((url: string, init?: RequestInit) => {
      const key = String(url);
      if (key.includes('/api/pilot/shadow/family-reply-draft')) return Promise.resolve(jsonResponse({ error: 'Not found' }, false, 404));
      if (key.endsWith('/api/pilot/coach/family-threads') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { release = resolve; });
      }
      if (key.includes('athlete_id=ath-1')) return Promise.resolve(jsonResponse({ ok: true, items: [THREAD] }));
      if (key.includes('athlete_id=ath-2')) return Promise.resolve(jsonResponse({ ok: true, items: [] }));
      throw new Error(`Unexpected fetch: ${key}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { rerender } = render(<FamilyThreadsForStaff athleteId="ath-1" />);
    fireEvent.change(await screen.findByLabelText('Reply to First Guardian'), { target: { value: 'See you then.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
    });

    rerender(<FamilyThreadsForStaff athleteId="ath-2" />);
    expect(await screen.findByText('No messages from the family yet.')).toBeInTheDocument();
    await act(async () => release(jsonResponse({ error: 'down' }, false, 500)));
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('A reply you wrote for another athlete was not sent. It is still in its box under their messages.');
    // No name from the other athlete's thread on this athlete's screen.
    expect(notice).not.toHaveTextContent('First Guardian');

    // Back on that athlete, the words are in the box and the failure is under its thread.
    rerender(<FamilyThreadsForStaff athleteId="ath-1" />);
    expect(await screen.findByLabelText('Reply to First Guardian')).toHaveValue('See you then.');
    expect(screen.getByText('Your reply was not sent; it is still in the box.')).toBeInTheDocument();
    expect(screen.queryByText(/for another athlete/)).toBeNull();

    // Seen there, the notice is done: moving away again does not bring it back.
    rerender(<FamilyThreadsForStaff athleteId="ath-2" />);
    expect(await screen.findByText('No messages from the family yet.')).toBeInTheDocument();
    expect(screen.queryByText(/for another athlete/)).toBeNull();
  });

  test('a reply that fails in the same moment the coach moves to another athlete is still told there (Codex 4702043483)', async () => {
    // Outside act, with React's own scheduling, as in a browser: the failure is released in the commit
    // that puts the next athlete on screen, so the reply's callbacks run before React's passive effects.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const wasActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    let release: (response: Response) => void = () => {};
    const fetchMock = jest.fn((url: string, init?: RequestInit) => {
      const key = String(url);
      if (key.includes('/api/pilot/shadow/family-reply-draft')) return Promise.resolve(jsonResponse({ error: 'Not found' }, false, 404));
      if (key.endsWith('/api/pilot/coach/family-threads') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { release = resolve; });
      }
      if (key.includes('athlete_id=ath-1')) return Promise.resolve(jsonResponse({ ok: true, items: [THREAD] }));
      if (key.includes('athlete_id=ath-2')) return Promise.resolve(jsonResponse({ ok: true, items: [] }));
      throw new Error(`Unexpected fetch: ${key}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    function FailInTheSwitchCommit({ athleteId }: Readonly<{ athleteId: string }>) {
      useLayoutEffect(() => {
        if (athleteId === 'ath-2') release(jsonResponse({ error: 'down' }, false, 500));
      }, [athleteId]);
      return null;
    }
    const until = async <T,>(read: () => T | null | undefined | false): Promise<T> => {
      for (let waited = 0; waited < 3000; waited += 10) {
        const value = read();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('timed out');
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const view = (athleteId: string) => (
      <>
        <FamilyThreadsForStaff athleteId={athleteId} />
        <FailInTheSwitchCommit athleteId={athleteId} />
      </>
    );
    try {
      root.render(view('ath-1'));
      const box = await until(() => container.querySelector('textarea'));
      fireEvent.change(box, { target: { value: 'See you then.' } });
      fireEvent.click(await until(() => container.querySelector('button[type="submit"]')));
      await until(() => fetchMock.mock.calls.some((call) => (call[1] as RequestInit | undefined)?.method === 'POST'));

      root.render(view('ath-2'));
      await until(() => container.textContent?.includes('No messages from the family yet.'));
      await until(() => container.textContent?.includes('A reply you wrote for another athlete was not sent.'));
    } finally {
      root.unmount();
      container.remove();
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment;
    }
  });

  test("after a switch, the last child's messages are not shown while the next child's are read; an unsent reply is kept", async () => {
    let releaseB: (response: Response) => void = () => {};
    const fetchMock = jest.fn((url: string) => {
      const key = String(url);
      if (key.includes('/api/pilot/shadow/family-reply-draft')) return Promise.resolve(jsonResponse({ error: 'Not found' }, false, 404));
      if (key.includes('athlete_id=ath-1')) return Promise.resolve(jsonResponse({ ok: true, items: [THREAD] }));
      if (key.includes('athlete_id=ath-2')) return new Promise<Response>((resolve) => { releaseB = resolve; });
      throw new Error(`Unexpected fetch: ${key}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    // Looks at the page as the render for the next child reaches it, before the panel's own
    // effects run: the last child's words must not be there even for that one paint.
    const underNext: string[] = [];
    function Probe({ athleteId }: Readonly<{ athleteId: string }>) {
      useLayoutEffect(() => {
        if (athleteId === 'ath-2' && document.body.textContent?.includes('Is practice on Saturday?')) underNext.push(athleteId);
      });
      return null;
    }
    const both = (athleteId: string) => (
      <>
        <FamilyThreadsForStaff athleteId={athleteId} />
        <Probe athleteId={athleteId} />
      </>
    );
    const { rerender } = render(both('ath-1'));
    fireEvent.change(await screen.findByLabelText('Reply to First Guardian'), { target: { value: 'Half written' } });

    rerender(both('ath-2'));
    expect(underNext).toEqual([]);
    expect(screen.queryByText('Is practice on Saturday?')).toBeNull();
    expect(screen.queryByLabelText('Reply to First Guardian')).toBeNull();
    expect(screen.getByText('Loading messages from the family…')).toBeInTheDocument();
    await act(async () => releaseB(jsonResponse({ ok: true, items: [] })));
    expect(await screen.findByText('No messages from the family yet.')).toBeInTheDocument();

    rerender(both('ath-1'));
    expect(await screen.findByLabelText('Reply to First Guardian')).toHaveValue('Half written');
  });

  test("a late answer for the last child, arriving after the next child's, does not replace it", async () => {
    let releaseA: (response: Response) => void = () => {};
    let readsOfA = 0;
    global.fetch = jest.fn((url: string) => {
      const key = String(url);
      if (key.includes('/api/pilot/shadow/family-reply-draft')) return Promise.resolve(jsonResponse({ error: 'Not found' }, false, 404));
      if (key.includes('athlete_id=ath-1')) {
        readsOfA += 1;
        return new Promise<Response>((resolve) => { releaseA = resolve; });
      }
      if (key.includes('athlete_id=ath-2')) return Promise.resolve(jsonResponse({ ok: true, items: [] }));
      throw new Error(`Unexpected fetch: ${key}`);
    }) as unknown as typeof fetch;
    const { rerender } = render(<FamilyThreadsForStaff athleteId="ath-1" />);
    await waitFor(() => expect(readsOfA).toBe(1));
    rerender(<FamilyThreadsForStaff athleteId="ath-2" />);
    expect(await screen.findByText('No messages from the family yet.')).toBeInTheDocument();

    await act(async () => releaseA(jsonResponse({ ok: true, items: [THREAD] })));
    expect(screen.getByText('No messages from the family yet.')).toBeInTheDocument();
    expect(screen.queryByText('Is practice on Saturday?')).toBeNull();
  });

  test('coming back to a child is a new visit: a post read on the last visit is not New again', async () => {
    let readsOfA = 0;
    global.fetch = jest.fn((url: string) => {
      const key = String(url);
      if (key.includes('/api/pilot/shadow/family-reply-draft')) return Promise.resolve(jsonResponse({ error: 'Not found' }, false, 404));
      if (key.includes('athlete_id=ath-1')) {
        readsOfA += 1;
        const posts = THREAD.posts.map((post) => ({ ...post, new_to_me: readsOfA === 1 && post.new_to_me }));
        return Promise.resolve(jsonResponse({ ok: true, items: [{ ...THREAD, posts }] }));
      }
      if (key.includes('athlete_id=ath-2')) return Promise.resolve(jsonResponse({ ok: true, items: [] }));
      throw new Error(`Unexpected fetch: ${key}`);
    }) as unknown as typeof fetch;
    const { rerender } = render(<FamilyThreadsForStaff athleteId="ath-1" />);
    const first = await screen.findByText('Is practice on Saturday?');
    expect(within(first.closest('li') as HTMLElement).getByText('New')).toBeInTheDocument();

    rerender(<FamilyThreadsForStaff athleteId="ath-2" />);
    await screen.findByText('No messages from the family yet.');
    rerender(<FamilyThreadsForStaff athleteId="ath-1" />);
    await waitFor(() => expect(readsOfA).toBe(2));
    const again = await screen.findByText('Is practice on Saturday?');
    expect(within(again.closest('li') as HTMLElement).queryByText('New')).toBeNull();
  });

  describe('seeing a guardian post (half on screen, FC-05 Q-1 A)', () => {
    class FakeObserver {
      static instances: FakeObserver[] = [];
      observed = new Set<Element>();
      constructor(private readonly callback: IntersectionObserverCallback) {
        FakeObserver.instances.push(this);
      }
      observe(element: Element) { this.observed.add(element); }
      unobserve(element: Element) { this.observed.delete(element); }
      disconnect() { this.observed.clear(); }
      show(postId: string, ratio: number, visibleHeight: number, times: number) {
        const target = [...this.observed].find((element) => (element as HTMLElement).dataset.readPost === postId);
        if (!target) return;
        const entry = {
          target, isIntersecting: ratio > 0, intersectionRatio: ratio, intersectionRect: { height: visibleHeight }, rootBounds: { height: 800 },
        } as unknown as IntersectionObserverEntry;
        this.callback(Array.from({ length: times }, () => entry), this as unknown as IntersectionObserver);
      }
    }
    const show = (postId: string, ratio: number, visibleHeight = 0, times = 1) =>
      FakeObserver.instances.forEach((observer) => observer.show(postId, ratio, visibleHeight, times));
    const watched = () => FakeObserver.instances.flatMap((observer) => [...observer.observed])
      .map((element) => (element as HTMLElement).dataset.readPost);

    beforeEach(() => {
      FakeObserver.instances = [];
      (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver;
    });
    afterEach(() => {
      delete (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    });

    test('only a new guardian post is watched; under half is not a read; half is, once, and tells the page', async () => {
      const fetchMock = install(() => jsonResponse({ ok: true, items: [THREAD] }));
      const onSeen = jest.fn();
      render(<FamilyThreadsForStaff athleteId="ath-1" onSeen={onSeen} />);
      await screen.findByText('Is practice on Saturday?');
      await waitFor(() => expect(watched()).toEqual(['p1']));

      await act(async () => show('p1', 0.4));
      expect(bodies(fetchMock, '/api/pilot/coach/family-thread-reads')).toEqual([]);

      // One batch naming the post twice still sends it once; once sent it is no longer watched.
      await act(async () => show('p1', 0.5, 0, 2));
      expect(watched()).toEqual([]);
      await act(async () => show('p1', 0.9));
      expect(bodies(fetchMock, '/api/pilot/coach/family-thread-reads')).toEqual([{ post_id: 'p1' }]);
      await waitFor(() => expect(onSeen).toHaveBeenCalledTimes(1));
    });

    test('a post taller than the screen counts once it fills half the screen', async () => {
      const fetchMock = install(() => jsonResponse({ ok: true, items: [THREAD] }));
      render(<FamilyThreadsForStaff athleteId="ath-1" />);
      await waitFor(() => expect(watched()).toEqual(['p1']));
      await act(async () => show('p1', 0.2, 399));
      expect(bodies(fetchMock, '/api/pilot/coach/family-thread-reads')).toEqual([]);
      await act(async () => show('p1', 0.2, 400));
      expect(bodies(fetchMock, '/api/pilot/coach/family-thread-reads')).toEqual([{ post_id: 'p1' }]);
    });

    test('a failed write is not sent again at once (no loop on a refusal); the next read of the list watches it again', async () => {
      const fetchMock = install(
        () => jsonResponse({ ok: true, items: [THREAD] }),
        undefined,
        () => jsonResponse({ error: 'Forbidden: no active staff seat in this gym.' }, false, 403),
      );
      const onSeen = jest.fn();
      render(<FamilyThreadsForStaff athleteId="ath-1" onSeen={onSeen} />);
      await screen.findByText('Is practice on Saturday?');
      await waitFor(() => expect(watched()).toEqual(['p1']));

      await act(async () => show('p1', 0.9));
      await waitFor(() => expect(bodies(fetchMock, '/api/pilot/coach/family-thread-reads')).toHaveLength(1));
      await act(async () => show('p1', 0.9));
      expect(watched()).toEqual([]);
      expect(bodies(fetchMock, '/api/pilot/coach/family-thread-reads')).toHaveLength(1);
      expect(onSeen).not.toHaveBeenCalled();

      // A reply re-reads the list: the post is watched again.
      fireEvent.change(screen.getByLabelText('Reply to First Guardian'), { target: { value: 'Yes.' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Send reply to First Guardian' }));
      });
      await waitFor(() => expect(watched()).toEqual(['p1']));
    });
  });
});

describe('FamilyThreadsUnread', () => {
  const ROSTER = [
    { athlete_id: 'ath-1', full_name: 'Athlete One' },
    { athlete_id: 'ath-2', full_name: '  ' },
    { athlete_id: 'ath-3', full_name: 'Athlete Three' },
  ];

  function installUnread(answer: () => Response) {
    const fetchMock = jest.fn(async (url: string) => {
      if (String(url).endsWith('/api/pilot/coach/family-threads/unread')) return answer();
      throw new Error(`Unexpected fetch: ${String(url)}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  test('names each athlete on the roster with new messages and how many; a tap chooses that athlete', async () => {
    installUnread(() => jsonResponse({ ok: true, items: [
      { athlete_id: 'ath-1', unseen: 2 }, { athlete_id: 'ath-2', unseen: 1 }, { athlete_id: 'ath-not-listed', unseen: 4 },
      { athlete_id: 'ath-3', unseen: 0 },
    ] }));
    const onChoose = jest.fn();
    render(<FamilyThreadsUnread athletes={ROSTER} refreshKey="" onChoose={onChoose} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Athlete One (2 new)' }));
    expect(onChoose).toHaveBeenCalledWith('ath-1');
    expect(screen.getByRole('button', { name: 'Unnamed athlete (1 new)' })).toBeInTheDocument();
    expect(screen.queryByText(/4 new/)).toBeNull();
    expect(screen.queryByText(/Athlete Three/)).toBeNull();
    expect(screen.getByRole('group', { name: 'New messages from families' })).toBeInTheDocument();
  });

  test('until the first answer it says it is checking, never "nothing new"', async () => {
    let release: (response: Response) => void = () => {};
    installUnread(() => new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response);
    render(<FamilyThreadsUnread athletes={ROSTER} refreshKey="" onChoose={jest.fn()} />);
    expect(screen.getByText('Checking for new messages from families…')).toBeInTheDocument();
    await act(async () => release(jsonResponse({ ok: true, items: [{ athlete_id: 'ath-1', unseen: 1 }] })));
    expect(await screen.findByRole('button', { name: 'Athlete One (1 new)' })).toBeInTheDocument();
    expect(screen.queryByText('Checking for new messages from families…')).toBeNull();
  });

  test('nothing new shows nothing; a failed read says so and reads again on request', async () => {
    let fail = true;
    const fetchMock = installUnread(() => (fail ? jsonResponse({ error: 'down' }, false, 500) : jsonResponse({ ok: true, items: [] })));
    const { container } = render(<FamilyThreadsUnread athletes={ROSTER} refreshKey="" onChoose={jest.fn()} />);

    expect(await screen.findByText('New messages from families could not be checked.')).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Check for new messages again' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  test('reads again when the chosen athlete changes, keeping what it showed until the answer (no "Checking" flash)', async () => {
    let calls = 0;
    let release: (response: Response) => void = () => {};
    const fetchMock = installUnread(() => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ ok: true, items: [{ athlete_id: 'ath-1', unseen: 1 }] })
        : (new Promise<Response>((resolve) => { release = resolve; }) as unknown as Response);
    });
    const { rerender } = render(<FamilyThreadsUnread athletes={ROSTER} refreshKey="" onChoose={jest.fn()} />);
    expect(await screen.findByRole('button', { name: 'Athlete One (1 new)' })).toBeInTheDocument();
    rerender(<FamilyThreadsUnread athletes={ROSTER} refreshKey="ath-1" onChoose={jest.fn()} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Athlete One (1 new)' })).toBeInTheDocument();
    expect(screen.queryByText('Checking for new messages from families…')).toBeNull();
    await act(async () => release(jsonResponse({ ok: true, items: [] })));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Athlete One (1 new)' })).toBeNull());
  });
});

// PMD-1b: SHADOW drafts a reply for the coach.
describe('FamilyThreadsForStaff: SHADOW drafts a reply (PMD-1b)', () => {
  const ok = (draft: string) => jsonResponse({ ok: true, draft });
  const draftRoute = (answer: () => Response | Promise<Response>): DraftHandler => (url, init) =>
    init?.method === 'POST' ? answer() : jsonResponse({ ok: true });
  const listOne = () => jsonResponse({ ok: true, items: [THREAD] });
  const drafting = (fetchMock: jest.Mock) => (fetchMock as unknown as { draftMock: jest.Mock }).draftMock;
  const posts = (fetchMock: jest.Mock) => drafting(fetchMock).mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
  async function open() {
    render(<FamilyThreadsForStaff athleteId="ath-1" />);
    await screen.findByRole('button', { name: 'Draft a reply with SHADOW' });
  }

  it('the button is hidden when the route answers 404 (the feature is off), and no call is made until it is shown', async () => {
    const fetchMock = install(listOne);
    render(<FamilyThreadsForStaff athleteId="ath-1" />);
    await screen.findByText('Reply to First Guardian', { exact: false });
    await waitFor(() => expect(drafting(fetchMock)).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Draft a reply with SHADOW' })).toBeNull();
    expect(posts(fetchMock)).toHaveLength(0);
  });

  it('the button is not offered when replies are not (canReply false): no availability call is made', async () => {
    const fetchMock = install(listOne, undefined, undefined, draftRoute(() => ok('x')));
    render(<FamilyThreadsForStaff athleteId="ath-1" canReply={false} />);
    await screen.findByText('No', { exact: false }).catch(() => undefined);
    expect(drafting(fetchMock)).not.toHaveBeenCalled();
  });

  it('a draft fills only the preview, rendered as plain text; the reply box is untouched until "Put draft in reply box"', async () => {
    const fetchMock = install(listOne, undefined, undefined, draftRoute(() => ok('<b>Thanks</b>, see you Friday.')));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Draft a reply with SHADOW' }));
    const preview = await screen.findByLabelText('SHADOW draft');
    expect(preview.textContent).toContain('<b>Thanks</b>, see you Friday.');
    expect(preview.querySelector('b')).toBeNull();
    expect((screen.getByLabelText(/Reply to First Guardian/) as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Put draft in reply box' }));
    expect((screen.getByLabelText(/Reply to First Guardian/) as HTMLTextAreaElement).value).toBe('<b>Thanks</b>, see you Friday.');
    expect(posts(fetchMock)).toHaveLength(1);
    const sent = JSON.parse(String((posts(fetchMock)[0][1] as RequestInit).body));
    expect(sent).toEqual({ athlete_id: 'ath-1', thread_id: 't1' });
  });

  it('the note goes with the request, trimmed, and an empty note sends no note field', async () => {
    const fetchMock = install(listOne, undefined, undefined, draftRoute(() => ok('Thanks.')));
    await open();
    fireEvent.change(screen.getByLabelText('What should the reply say? (optional)'), { target: { value: '  say yes  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Draft a reply with SHADOW' }));
    await screen.findByLabelText('SHADOW draft');
    expect(JSON.parse(String((posts(fetchMock)[0][1] as RequestInit).body)).note).toBe('say yes');
  });

  it('with text already in the reply box it asks first, and Keep mine leaves the box alone', async () => {
    install(listOne, undefined, undefined, draftRoute(() => ok('The draft.')));
    await open();
    const box = screen.getByLabelText(/Reply to First Guardian/) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'What I typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Draft a reply with SHADOW' }));
    await screen.findByLabelText('SHADOW draft');
    fireEvent.click(screen.getByRole('button', { name: 'Put draft in reply box' }));
    expect(screen.getByText('Replace what you typed with the draft?')).toBeInTheDocument();
    expect(box.value).toBe('What I typed');
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    expect(box.value).toBe('What I typed');
    fireEvent.click(screen.getByRole('button', { name: 'Put draft in reply box' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(box.value).toBe('The draft.');
  });

  it.each([
    ['a refusal with nothing newer', () => jsonResponse({ ok: false, reason: 'nothing_newer' }, false, 422), 'There is nothing newer to reply to, so SHADOW has no draft. You can write the reply yourself.'],
    ['a draft that failed the check', () => jsonResponse({ ok: false, reason: 'no_draft' }, false, 422), 'SHADOW could not write a draft. You can write the reply yourself.'],
    ['an unavailable model', () => jsonResponse({ ok: false, reason: 'unavailable' }, false, 503), 'SHADOW is unavailable right now. You can write the reply yourself.'],
    ['a rate limit', () => jsonResponse({ ok: false, error: 'slow down' }, false, 429), 'SHADOW has reached its limit for now. You can write the reply yourself.'],
    ['a late 404', () => jsonResponse({ error: 'Not found' }, false, 404), 'SHADOW could not write a draft. You can write the reply yourself.'],
  ])('%s says so as an alert and the reply box keeps what was typed', async (_label, answer, words) => {
    install(listOne, undefined, undefined, draftRoute(answer as () => Response));
    await open();
    const box = screen.getByLabelText(/Reply to First Guardian/) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Keep this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Draft a reply with SHADOW' }));
    const alert = await screen.findByText(words);
    expect(alert).toHaveAttribute('role', 'alert');
    expect(box.value).toBe('Keep this');
    expect(screen.queryByLabelText('SHADOW draft')).toBeNull();
  });

  it('a second press while a call is outstanding sends nothing', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetchMock = install(listOne, undefined, undefined, draftRoute(async () => { await gate; return ok('Done.'); }));
    await open();
    const button = screen.getByRole('button', { name: 'Draft a reply with SHADOW' });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'SHADOW is drafting…' }));
    expect(posts(fetchMock)).toHaveLength(1);
    await act(async () => { release(); await Promise.resolve(); });
    await screen.findByLabelText('SHADOW draft');
  });

  it('after 30 seconds the screen says SHADOW is slow and the reply box works; a late answer is dropped; the button returns when the call settles', async () => {
    jest.useFakeTimers();
    try {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const fetchMock = install(listOne, undefined, undefined, draftRoute(async () => { await gate; return ok('Too late.'); }));
      render(<FamilyThreadsForStaff athleteId="ath-1" />);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      fireEvent.click(await screen.findByRole('button', { name: 'Draft a reply with SHADOW' }));
      await act(async () => { jest.advanceTimersByTime(30_000); });
      expect(screen.getByText('SHADOW is slow. You can write the reply yourself.')).toHaveAttribute('role', 'alert');
      fireEvent.change(screen.getByLabelText(/Reply to First Guardian/), { target: { value: 'Typed meanwhile' } });
      expect((screen.getByLabelText(/Reply to First Guardian/) as HTMLTextAreaElement).value).toBe('Typed meanwhile');
      // Still off while the call is outstanding.
      fireEvent.click(screen.getByRole('button', { name: 'SHADOW is drafting…' }));
      expect(posts(fetchMock)).toHaveLength(1);
      await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
      expect(screen.queryByLabelText('SHADOW draft')).toBeNull();
      expect(screen.getByRole('button', { name: 'Draft a reply with SHADOW' })).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('editing the note while a call is outstanding drops its answer and clears the preview', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    install(listOne, undefined, undefined, draftRoute(async () => { await gate; return ok('For the old note.'); }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Draft a reply with SHADOW' }));
    fireEvent.change(screen.getByLabelText('What should the reply say? (optional)'), { target: { value: 'a new note' } });
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.queryByLabelText('SHADOW draft')).toBeNull();
    expect(screen.queryByText('For the old note.')).toBeNull();
  });

  it('after a switch of athlete the preview and the note are gone, and a late answer for the last athlete does not land on the next', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetchMock = install(
      () => jsonResponse({ ok: true, items: [THREAD] }),
      undefined,
      undefined,
      (url, init) => (init?.method === 'POST' ? (async () => { await gate; return ok('For ath-1.'); })() : jsonResponse({ ok: true })),
    );
    const view = render(<FamilyThreadsForStaff athleteId="ath-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Draft a reply with SHADOW' }));
    fireEvent.change(screen.getByLabelText('What should the reply say? (optional)'), { target: { value: 'note for one' } });
    view.rerender(<FamilyThreadsForStaff athleteId="ath-2" />);
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.queryByText('For ath-1.')).toBeNull();
    expect(screen.queryByLabelText('SHADOW draft')).toBeNull();
    expect(fetchMock).toBeDefined();
  });
});
