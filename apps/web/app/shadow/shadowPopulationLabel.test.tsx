/**
 * @jest-environment jsdom
 */

/*
 * U2 (OD-2026-12-20-004 D24, label only): under each source SHADOW cites, the page says who the study was
 * done on and whether a reviewer confirmed it fits this gym's athletes, and shows a source sent without
 * the labels with no line at all. It describes; it does not restrict.
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import ShadowChatPage from './page';
import { listOwnedShadowSessions } from '@/client/shadowSessions';

const router = { replace: jest.fn(), push: jest.fn() };
const searchParams = { get: () => null };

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
  readRoleSession: () => ({ role: 'coach', expiresAt: 8.64e15 }),
  clearRoleSession: jest.fn(),
}));

jest.mock('@/client/shadowSessions', () => {
  const actual = jest.requireActual('@/client/shadowSessions');
  return { ...actual, listOwnedShadowSessions: jest.fn(), loadOwnedShadowSessionMessages: jest.fn() };
});

const mockListSessions = listOwnedShadowSessions as jest.MockedFunction<typeof listOwnedShadowSessions>;
const originalFetch = global.fetch;

function mockServer() {
  global.fetch = jest.fn(async (url: string) => {
    const target = String(url);
    if (target.includes('/api/pilot/auth/session')) {
      return { ok: true, json: async () => ({ authenticated: true, role: 'coach' }) };
    }
    if (target.includes('/api/pilot/shadow/capabilities')) {
      return {
        ok: true,
        json: async () => ({ success: true, capabilities: { allowedSessionTypes: ['quick_round'], mode: 'scoped' } }),
      };
    }
    if (target.includes('/api/pilot/shadow/chat')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          state: 'ok',
          response: 'Pivot off the lead foot [E:ev-teen] and keep your guard [E:ev-old].',
          evidenceTier: 'EMERGING',
          messageId: 'msg-1',
          citations: [
            { evidenceId: 'ev-teen', token: '[E:ev-teen]', sourceTitle: 'Teen Footwork Study', documentName: 'Paper', studyPopulation: 'adolescents', populationApplicability: 'applies_with_limits' },
            { evidenceId: 'ev-old', token: '[E:ev-old]', sourceTitle: 'Older Saved Source', documentName: 'Chapter 1' },
          ],
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListSessions.mockResolvedValue([]);
  Element.prototype.scrollIntoView = jest.fn();
});

afterEach(() => {
  global.fetch = originalFetch;
});

test('each source says who its study was about and whether it was confirmed; a source sent without the labels shows no line', async () => {
  mockServer();
  await act(async () => {
    render(<ShadowChatPage />);
  });
  fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'How do I pivot as a southpaw?' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ask SHADOW' }));
  });

  const teen = (await screen.findByText(/Teen Footwork Study/)).closest('li') as HTMLElement;
  expect(within(teen).getByText('The study was done on adolescents.')).toBeTruthy();
  expect(within(teen).getByText('A reviewer confirmed it fits our athletes, with limits.')).toBeTruthy();

  // A source sent with neither label (an older server, or a background job) shows no line, not a false "not reviewed".
  const old = screen.getByText(/Older Saved Source/).closest('li') as HTMLElement;
  expect(within(old).queryByText(/The study was done|Who the study was done on|fits our athletes/)).toBeNull();
});
