/**
 * @jest-environment jsdom
 */

/*
 * SHADOW-2 PR b (21G-F1, 21G-F2).
 *
 * F1: a Heavy Bag conversation reopened while its answer is still being written
 * picks the answer up when it lands, as a fresh question's page does.
 * F2: a reopened conversation labels each answer with the tier that answer was
 * written under (staff Details line only), not one tier for the whole thread.
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import ShadowChatPage from './page';
import { listOwnedShadowSessions, loadOwnedShadowSessionMessages, ShadowSessionsRequestError } from '@/client/shadowSessions';

const router = { replace: jest.fn(), push: jest.fn() };
const searchParams = { get: () => null };
let mockRole = 'coach';

jest.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => searchParams,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

jest.mock('@/components/roleSession', () => ({
  readRoleSession: () => ({ role: mockRole, expiresAt: 8.64e15 }),
  clearRoleSession: jest.fn(),
}));

jest.mock('@/client/shadowSessions', () => {
  const actual = jest.requireActual('@/client/shadowSessions');
  return { ...actual, listOwnedShadowSessions: jest.fn(), loadOwnedShadowSessionMessages: jest.fn() };
});

const mockListSessions = listOwnedShadowSessions as jest.MockedFunction<typeof listOwnedShadowSessions>;
const mockLoadMessages = loadOwnedShadowSessionMessages as jest.MockedFunction<typeof loadOwnedShadowSessionMessages>;
const originalFetch = global.fetch;

function mockServer() {
  global.fetch = jest.fn(async (url: string) => {
    const target = String(url);
    if (target.includes('/api/pilot/auth/session')) {
      return { ok: true, json: async () => ({ authenticated: true, role: mockRole }) };
    }
    if (target.includes('/api/pilot/shadow/capabilities')) {
      return {
        ok: true,
        json: async () => ({
          success: true,
          capabilities: { allowedSessionTypes: ['quick_round', 'heavy_bag'], mode: mockRole === 'athlete' ? 'scoped' : 'full' },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  }) as unknown as typeof fetch;
}

function session(sessionType: string) {
  return {
    conversationId: 'conv-1',
    title: 'Footwork talk',
    athleteId: null,
    sessionType,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
  };
}

function stored(overrides: Record<string, unknown>) {
  return {
    messageId: 'm',
    role: 'assistant',
    content: 'x',
    responseState: 'ok',
    evidenceTier: 'EMERGING',
    handoff: null,
    createdAt: '2026-12-10T10:00:01.000Z',
    citations: [],
    ...overrides,
  };
}

const QUESTION = stored({ messageId: 'q1', role: 'user', content: 'Plan my bag round.', responseState: null, evidenceTier: null });
const ANSWER = stored({ messageId: 'a1', content: 'Work the jab, then the pivot.', sessionType: 'heavy_bag' });
const QUEUED = 'Your Heavy Bag Session is queued.';

async function openSession(sessionType: string) {
  mockListSessions.mockResolvedValue([session(sessionType)] as never);
  await act(async () => {
    render(<ShadowChatPage />);
  });
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: /Footwork talk/ }));
  });
}

async function wait(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'coach';
  mockServer();
  Element.prototype.scrollIntoView = jest.fn();
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
});

describe('each restored answer keeps its own tier label (21G-F2)', () => {
  test('a Quick Round answer and a Heavy Bag answer in one conversation each show their own', async () => {
    mockLoadMessages.mockResolvedValue([
      stored({ messageId: 'a-quick', content: 'Quick answer.', sessionType: 'quick_round' }),
      stored({ messageId: 'a-heavy', content: 'Heavy answer.', sessionType: 'heavy_bag' }),
    ] as never);
    await openSession('heavy_bag');

    await screen.findByText('Quick answer.');
    expect(screen.getAllByText('Quick Round')).toHaveLength(1);
    expect(screen.getAllByText('Heavy Bag')).toHaveLength(1);
  });

  test('a row that names no tier falls back to the conversation\'s', async () => {
    mockLoadMessages.mockResolvedValue([stored({ messageId: 'a-old', content: 'Old answer.', sessionType: null })] as never);
    await openSession('quick_round');

    await screen.findByText('Old answer.');
    expect(screen.getAllByText('Quick Round')).toHaveLength(1);
    expect(screen.queryByText('Heavy Bag')).toBeNull();
  });

  test('a family-facing role sees no tier label at all', async () => {
    mockRole = 'athlete';
    mockLoadMessages.mockResolvedValue([
      stored({ messageId: 'a-quick', content: 'Quick answer.', sessionType: 'quick_round' }),
      stored({ messageId: 'a-heavy', content: 'Heavy answer.', sessionType: 'heavy_bag' }),
    ] as never);
    await openSession('heavy_bag');

    await screen.findByText('Quick answer.');
    expect(screen.queryByText('Quick Round')).toBeNull();
    expect(screen.queryByText('Heavy Bag')).toBeNull();
  });
});

describe('a reopened pending conversation picks its answer up when it lands (21G-F1)', () => {
  test('shows the waiting line, then the stored answer, with no second reopen, and stops reading', async () => {
    jest.useFakeTimers();
    mockLoadMessages
      .mockResolvedValueOnce([QUESTION] as never)
      .mockResolvedValueOnce([QUESTION] as never)
      .mockResolvedValue([QUESTION, ANSWER] as never);
    await openSession('heavy_bag');

    expect(screen.getByText(QUEUED)).toBeTruthy();
    expect(screen.queryByText('Work the jab, then the pivot.')).toBeNull();

    await wait(2_000);
    expect(screen.getByText(QUEUED)).toBeTruthy();
    await wait(2_000);
    expect(screen.getByText('Work the jab, then the pivot.')).toBeTruthy();
    expect(screen.queryByText(QUEUED)).toBeNull();

    const reads = mockLoadMessages.mock.calls.length;
    await wait(60_000);
    expect(mockLoadMessages.mock.calls.length).toBe(reads);
  });

  test('a failed read does not end the watch; the next read can still bring the answer', async () => {
    jest.useFakeTimers();
    mockLoadMessages
      .mockResolvedValueOnce([QUESTION] as never)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue([QUESTION, ANSWER] as never);
    await openSession('heavy_bag');

    await wait(2_000);
    expect(screen.getByText(QUEUED)).toBeTruthy();
    await wait(2_000);
    expect(screen.getByText('Work the jab, then the pivot.')).toBeTruthy();
  });

  test('a read that says the conversation is gone ends the watch', async () => {
    jest.useFakeTimers();
    mockLoadMessages
      .mockResolvedValueOnce([QUESTION] as never)
      .mockRejectedValue(new ShadowSessionsRequestError(404, 'gone'));
    await openSession('heavy_bag');
    await wait(60_000);

    expect(mockLoadMessages).toHaveBeenCalledTimes(2);
  });

  test('sending a new question ends the watch and the old waiting line stops saying it is waiting', async () => {
    jest.useFakeTimers();
    mockLoadMessages.mockResolvedValue([QUESTION] as never);
    await openSession('heavy_bag');
    await wait(2_000);
    const reads = mockLoadMessages.mock.calls.length;

    fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Another question' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ask SHADOW' }));
    });
    await wait(60_000);

    expect(mockLoadMessages.mock.calls.length).toBe(reads);
    expect(screen.queryByText(QUEUED)).toBeNull();
  });

  test('a new chat ends the watch', async () => {
    jest.useFakeTimers();
    mockLoadMessages.mockResolvedValue([QUESTION] as never);
    await openSession('heavy_bag');
    await wait(2_000);
    const reads = mockLoadMessages.mock.calls.length;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    });
    await wait(60_000);

    expect(mockLoadMessages.mock.calls.length).toBe(reads);
    expect(screen.queryByText(QUEUED)).toBeNull();
  });

  test('when the answer never lands, the window ends on the "still processing" line', async () => {
    jest.useFakeTimers();
    mockLoadMessages.mockResolvedValue([QUESTION] as never);
    await openSession('heavy_bag');

    await wait(30 * 2_000 + 45 * 10_000 + 1_000);

    expect(screen.getByText(/Still processing\. This page stopped checking/)).toBeTruthy();
    expect(screen.queryByText(QUEUED)).toBeNull();
  });

  test('a conversation that already has its answer starts no watch', async () => {
    jest.useFakeTimers();
    mockLoadMessages.mockResolvedValue([QUESTION, ANSWER] as never);
    await openSession('heavy_bag');
    await wait(60_000);

    expect(mockLoadMessages).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(QUEUED)).toBeNull();
  });

  test('a quick round conversation ending in a question starts no watch', async () => {
    jest.useFakeTimers();
    mockLoadMessages.mockResolvedValue([QUESTION] as never);
    await openSession('quick_round');
    await wait(60_000);

    expect(mockLoadMessages).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(QUEUED)).toBeNull();
  });
});
