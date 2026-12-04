/**
 * @jest-environment jsdom
 */

/**
 * MEM-1 on the SHADOW page: the "What SHADOW learned about you from your
 * feedback" section is shown to a role that may chat, and a role the page refuses (board) is shown
 * the refusal alone -- the memory read is never even sent for it, because the
 * server would only refuse it too (shadowConversations.ts, board refused).
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';

import ShadowChatPage from './page';
import { fetchOwnRememberedFacts } from '@/client/shadowMemory';
import { fetchOwnShadowDeletionRequest, listOwnedShadowSessions } from '@/client/shadowSessions';

const router = { replace: jest.fn(), push: jest.fn() };
const searchParams = { get: () => null };
let sessionRole = 'coach';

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
  readRoleSession: () => ({ role: sessionRole, expiresAt: 8.64e15 }),
  clearRoleSession: jest.fn(),
}));

jest.mock('@/client/shadowSessions', () => {
  const actual = jest.requireActual('@/client/shadowSessions');
  return {
    ...actual,
    listOwnedShadowSessions: jest.fn(),
    fetchOwnShadowDeletionRequest: jest.fn(),
  };
});

jest.mock('@/client/shadowMemory', () => {
  const actual = jest.requireActual('@/client/shadowMemory');
  return { ...actual, fetchOwnRememberedFacts: jest.fn() };
});

const mockListSessions = listOwnedShadowSessions as jest.MockedFunction<typeof listOwnedShadowSessions>;
const mockFetchRequest = fetchOwnShadowDeletionRequest as jest.MockedFunction<typeof fetchOwnShadowDeletionRequest>;
const mockFetchFacts = fetchOwnRememberedFacts as jest.MockedFunction<typeof fetchOwnRememberedFacts>;

const originalFetch = global.fetch;

beforeEach(() => {
  jest.clearAllMocks();
  mockListSessions.mockResolvedValue([]);
  mockFetchRequest.mockResolvedValue(null);
  mockFetchFacts.mockResolvedValue([{
    key: 'asks_follow_up_questions',
    value: 'true',
    support: 'single observation',
    firstObservedAt: null,
    updatedAt: '2026-11-21T10:00:00.000Z',
  }]);
  Element.prototype.scrollIntoView = jest.fn();

  global.fetch = jest.fn(async (url: string) => {
    if (String(url).includes('/api/pilot/auth/session')) {
      return { ok: true, json: async () => ({ authenticated: true, role: sessionRole }) };
    }
    if (String(url).includes('/api/pilot/shadow/capabilities')) {
      return {
        ok: true,
        json: async () => ({
          success: true,
          capabilities: { allowedSessionTypes: ['quick_round'], mode: 'scoped' },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  }) as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

async function renderPage(): Promise<void> {
  await act(async () => {
    render(<ShadowChatPage />);
  });
}

const HEADING = 'What SHADOW learned about you from your feedback';

test.each(['coach', 'athlete', 'parent'])('a %s sees what SHADOW learned from their feedback', async (role) => {
  sessionRole = role;
  await renderPage();

  expect(await screen.findByRole('heading', { name: HEADING })).toBeInTheDocument();
  expect(screen.getByText('You asked follow-up questions.')).toBeInTheDocument();
  expect(mockFetchFacts).toHaveBeenCalledTimes(1);
});

test('board gets the page\'s refusal and no memory section; nothing is read', async () => {
  sessionRole = 'board';
  await renderPage();

  // The refusal is on screen first, so the absence below is not just an early look.
  expect(await screen.findByText(/You are still signed in/)).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: HEADING })).not.toBeInTheDocument();
  expect(mockFetchFacts).not.toHaveBeenCalled();
});
