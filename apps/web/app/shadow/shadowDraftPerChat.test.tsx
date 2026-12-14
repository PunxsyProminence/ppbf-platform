/**
 * @jest-environment jsdom
 */

/*
 * ONELINE-1 (3): a question typed in one chat stays with that chat. Opening another saved chat shows
 * that chat's own words (or an empty box); going back brings the first chat's words back; a failed
 * open changes nothing.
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

const sessionRow = (id: string, title: string) => ({
  conversationId: id,
  title,
  athleteId: null,
  sessionType: 'quick_round',
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
});

const box = () => screen.getByLabelText('Your question') as HTMLTextAreaElement;
const openChat = async (title: RegExp) => {
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: title })); });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'coach';
  mockServer();
  Element.prototype.scrollIntoView = jest.fn();
  mockListSessions.mockResolvedValue([sessionRow('conv-1', 'Footwork talk'), sessionRow('conv-2', 'Guard talk')] as never);
  mockLoadMessages.mockResolvedValue([] as never);
});

afterEach(() => {
  global.fetch = originalFetch;
});

async function start() {
  await act(async () => { render(<ShadowChatPage />); });
  await openChat(/Footwork talk/);
}

test('words typed in one chat are not left in the box when another chat is opened, and come back with the first', async () => {
  await start();
  fireEvent.change(box(), { target: { value: 'How do I fix my pivot?' } });
  await openChat(/Guard talk/);
  expect(box().value).toBe('');
  fireEvent.change(box(), { target: { value: 'Is my guard too low?' } });
  await openChat(/Footwork talk/);
  expect(box().value).toBe('How do I fix my pivot?');
  await openChat(/Guard talk/);
  expect(box().value).toBe('Is my guard too low?');
});

test('a failed open changes nothing: the words stay in the box', async () => {
  await start();
  fireEvent.change(box(), { target: { value: 'Half a thought' } });
  mockLoadMessages.mockRejectedValueOnce(new ShadowSessionsRequestError(500, 'boom'));
  await openChat(/Guard talk/);
  expect(box().value).toBe('Half a thought');
  // The open that worked next carries the words with the chat they were typed in.
  await openChat(/Guard talk/);
  expect(box().value).toBe('');
});

test('opening the chat that is already open leaves the words alone', async () => {
  await start();
  fireEvent.change(box(), { target: { value: 'Still typing' } });
  await openChat(/Footwork talk/);
  expect(box().value).toBe('Still typing');
});

test('New chat keeps the words for the chat they were typed in', async () => {
  await start();
  fireEvent.change(box(), { target: { value: 'Before I started over' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /new chat/i })); });
  expect(box().value).toBe('');
  await openChat(/Footwork talk/);
  expect(box().value).toBe('Before I started over');
});
