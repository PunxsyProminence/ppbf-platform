/**
 * @jest-environment jsdom
 */

// PAYMENT ACCOUNTS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, links
// and notices. No link is followed: Stripe is never opened here.

import type { ReactNode } from 'react';
import { act, cleanup, render } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import PaymentsSettingsPage from './page';

let outcome = '';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(outcome ? { connect: outcome } : {}),
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

const account = (lane: string, status: string) => ({ lane, status, stripe_account_id: `acct_made_up_${lane}`, connected_at: '2026-12-01', revoked_at: null });
type Server = { accounts: object[] | 'fails' | 'waiting'; steps?: string[] };
let asked: string[] = [];

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(url);
    if (server.accounts === 'waiting') return new Promise(() => {});
    return Promise.resolve({ ok: server.accounts !== 'fails', json: async () => (url.includes('setup-status') ? { ready: false, enabled: false, remainingSteps: server.steps ?? [] } : { items: server.accounts }) });
  }) as unknown as typeof fetch;
  const { container } = render(<PaymentsSettingsPage />);
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
  return container;
}
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  return {
    words,
    links: [...box.querySelectorAll('a, button')].map((one) => `${one.textContent} ${one.getAttribute('href')}`),
    marks: [...box.querySelectorAll('.badge, .alert, [role]')].map((one) => `${one.className} ${one.getAttribute('role')} ${one.textContent}`),
    asked: [...asked],
  };
}

beforeEach(() => { window.localStorage.clear(); outcome = ''; });
afterEach(cleanup);

it.each([
  ['nothing connected', { accounts: [] }, '', 'SPAN not connected'],
  ['one lane connected, one revoked, and steps left', { accounts: [account('giving', 'connected'), account('program', 'disconnected')], steps: ['Sign-off by the owner'] }, '', 'LI Sign-off by the owner'],
  ['settings on their way', { accounts: 'waiting' }, '', 'SPAN Loading payment settings...'],
  ['settings that could not be read', { accounts: 'fails' }, '', 'DIV Payment settings could not be read'],
  ['a connection that worked', { accounts: [account('giving', 'connected')] }, 'ok', 'P Stripe account connected.'],
  ['a connection that was declined', { accounts: [] }, 'denied', 'P Not connected'],
] as [string, Server, string, string][])('says and offers what the old look does with %s', async (_what, server, came, says) => {
  outcome = came;
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    seen.push(told(box));
  }
  expect(seen[0].words.shift()).toBe('P Revenue');
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words).toContain(says);
});

it('draws no sum of money', async () => {
  const box = await open('new', { accounts: [account('giving', 'connected'), account('program', 'connected')], steps: ['One step'] });
  expect(box.textContent).not.toMatch(/[$€£]\s?\d|total|balance|takings/i);
});
