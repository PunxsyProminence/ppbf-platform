/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';

import ParentFamilyThreads, { type GuardianThreadView, MARK_RETRY_MS, MARK_TRIES, useParentFamilyThreads } from './ParentFamilyThreads';

// REREAD-6, 14B-F4: a failed read-mark is watched again after a wait and when Messages is reopened,
// at most MARK_TRIES times in a visit; it is never repeated at once.

const THREAD: GuardianThreadView = {
  thread_id: 't1',
  athlete_id: 'ath_2',
  created_at: '2026-11-25T03:00:00.000Z',
  posts: [
    { post_id: 'p2', from: 'staff', staff_name: 'Coach Name', text: 'Yes, see you Saturday.', created_at: '2026-11-25T04:00:00.000Z', new_to_me: true },
  ],
};
const NAMES = new Map([['ath_2', 'Second Child']]);

class FakeObserver {
  static instances: FakeObserver[] = [];
  observed = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeObserver.instances.push(this);
  }
  observe(element: Element) { this.observed.add(element); }
  unobserve(element: Element) { this.observed.delete(element); }
  disconnect() { this.observed.clear(); }
  show(postId: string) {
    const target = [...this.observed].find((element) => (element as HTMLElement).dataset.readPost === postId);
    if (!target) return;
    this.callback([{
      target, isIntersecting: true, intersectionRatio: 0.9, intersectionRect: { height: 0 }, rootBounds: { height: 800 },
    } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}
const show = (postId: string) => FakeObserver.instances.forEach((observer) => observer.show(postId));
const watched = () => FakeObserver.instances.flatMap((observer) => [...observer.observed])
  .map((element) => (element as HTMLElement).dataset.readPost);

function Hub({ onTab = true }: Readonly<{ onTab?: boolean }>) {
  const threads = useParentFamilyThreads();
  return onTab ? <ParentFamilyThreads threads={threads} childNames={NAMES} activeChildId="ath_2" /> : null;
}

let marks: number;
function install(markOk: () => boolean) {
  marks = 0;
  global.fetch = jest.fn(async (url: string) => {
    if (String(url).endsWith('/family-thread-reads')) {
      marks += 1;
      const ok = markOk();
      return { ok, status: ok ? 200 : 500, json: async () => ({}) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, items: [THREAD] }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  FakeObserver.instances = [];
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = FakeObserver;
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  delete (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
});

async function openAndFailOnce() {
  const view = render(<Hub />);
  await flush();
  await screen.findByText('Yes, see you Saturday.');
  expect(watched()).toEqual(['p2']);
  await act(async () => show('p2'));
  await flush();
  expect(marks).toBe(1);
  return view;
}

test('a failed read-mark is not repeated at once, and is watched again after the wait', async () => {
  install(() => false);
  await openAndFailOnce();
  expect(marks).toBe(1);
  await act(async () => { jest.advanceTimersByTime(MARK_RETRY_MS - 1); });
  expect(marks).toBe(1);
  await act(async () => { jest.advanceTimersByTime(1); });
  await flush();
  expect(watched()).toEqual(['p2']);
});

test('the retry that succeeds records the reply and it is watched no more', async () => {
  let ok = false;
  install(() => ok);
  await openAndFailOnce();
  ok = true;
  await act(async () => { jest.advanceTimersByTime(MARK_RETRY_MS); });
  await flush();
  await act(async () => show('p2'));
  await flush();
  expect(marks).toBe(2);
  await act(async () => { jest.advanceTimersByTime(MARK_RETRY_MS * 3); });
  await flush();
  expect(watched()).toEqual([]);
  expect(marks).toBe(2);
});

test('reopening Messages after a failed mark watches the reply again at once', async () => {
  install(() => false);
  const { rerender } = await openAndFailOnce();
  rerender(<Hub onTab={false} />);
  rerender(<Hub />);
  await flush();
  expect(watched()).toEqual(['p2']);
});

test(`a refusal that keeps coming back stops after ${MARK_TRIES} tries`, async () => {
  install(() => false);
  await openAndFailOnce();
  for (let attempt = 2; attempt <= MARK_TRIES; attempt += 1) {
    await act(async () => { jest.advanceTimersByTime(MARK_RETRY_MS); });
    await flush();
    await act(async () => show('p2'));
    await flush();
    expect(marks).toBe(attempt);
  }
  await act(async () => { jest.advanceTimersByTime(MARK_RETRY_MS * 5); });
  await flush();
  expect(watched()).toEqual([]);
  expect(marks).toBe(MARK_TRIES);
});

test('a reply whose tries ran out is watched again when Messages is opened again', async () => {
  install(() => false);
  const { rerender } = await openAndFailOnce();
  for (let attempt = 2; attempt <= MARK_TRIES; attempt += 1) {
    await act(async () => { jest.advanceTimersByTime(MARK_RETRY_MS); });
    await flush();
    await act(async () => show('p2'));
    await flush();
  }
  expect(watched()).toEqual([]);
  rerender(<Hub onTab={false} />);
  rerender(<Hub />);
  await flush();
  expect(watched()).toEqual(['p2']);
});

test('each reply waits its own 30 seconds: another reply\'s timer does not use up its tries', async () => {
  const second = { ...THREAD.posts[0], post_id: 'p3', text: 'Bring water.' };
  const two: GuardianThreadView = { ...THREAD, posts: [THREAD.posts[0], second] };
  const marked: string[] = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/family-thread-reads')) {
      marked.push(String(JSON.parse(String(init?.body)).post_id));
      return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, items: [two] }) } as unknown as Response;
  }) as unknown as typeof fetch;
  const Two = () => {
    const threads = useParentFamilyThreads();
    return <ParentFamilyThreads threads={threads} childNames={NAMES} activeChildId="ath_2" />;
  };
  render(<Two />);
  await flush();
  await act(async () => show('p2'));
  await flush();
  await act(async () => { jest.advanceTimersByTime(10_000); });
  await act(async () => show('p3'));
  await flush();
  expect(marked).toEqual(['p2', 'p3']);

  // p2's wait ends at 30 s: only p2 is watched. p3 (failed at 10 s) waits until 40 s.
  await act(async () => { jest.advanceTimersByTime(MARK_RETRY_MS - 10_000); });
  await flush();
  expect(watched()).toEqual(['p2']);
  await act(async () => { jest.advanceTimersByTime(10_000); });
  await flush();
  expect(watched().sort()).toEqual(['p2', 'p3']);
});
