/**
 * @jest-environment jsdom
 */

// THE CHALKBOARD IN BOTH LOOKS, through the page itself: four boards, one server, two drawings, the same words, controls
// and requests. The board is components/Chalkboard.tsx, and is the same markup on this page as on the dashboards.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { toldBy } from '@/src/testing/bothLooks';

import ChalkboardPage from './page';

let gate: string[] | null = null;
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gate = allowedRoles; return children; },
}));
let mockProvider = 'microsoft';
jest.mock('@/components/usePilotSession', () => ({ usePilotSession: () => ({ role: 'coach', authProvider: mockProvider, loading: false }) }));

const line = (placement: string) => ({
  announcement_id: placement, message: 'Hands home. Every rep.', author_name: 'Coach M.', author_role: 'coach', created_at: '2026-01-05T12:00:00.000Z', placement, kind: 'motivation', active: true, starts_at: null, ends_at: null,
});
interface Server { read?: 'written' | 'blank' | 'fails' | 'waiting'; post?: 'saved' | 'refused' | 'waiting'; provider?: string; quotes?: object[] }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockProvider = server.provider ?? 'microsoft';
  asked = [];
  gate = null;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url.includes('/quotes')) return answer({ ok: true, quotes: server.quotes ?? [] });
    if (url.endsWith('/post')) return server.post === 'waiting' ? new Promise(() => {}) : server.post === 'refused' ? answer({ error: 'That cannot go up.' }, 403) : answer({ ok: true });
    if (server.read === 'waiting') return new Promise(() => {});
    if (server.read === 'fails') return answer({}, 500);
    const { placement } = JSON.parse(String(init?.body)) as { placement: string };
    return answer({ ok: true, announcements: server.read === 'blank' || placement === 'coach_workspace' ? [] : [line(placement)] });
  }) as unknown as typeof fetch;
  const { container } = render(<ChalkboardPage />);
  await settle();
  return container;
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    const boards = [...box.querySelectorAll('section.chalkboard')].map((one) => `${one.getAttribute('data-state')} ${one.innerHTML}`);
    expect(boards).toHaveLength(4);
    seen.push({ ...toldBy(box), boards, asked: [...asked], gate });
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toEqual(['coach', 'admin', 'platform_owner', 'board']);
  return seen[1];
}
const write = async () => {
  fireEvent.click(screen.getAllByRole('button', { name: 'Rub it out and write' })[1]);
  fireEvent.change(screen.getByPlaceholderText('One line. Your words.'), { target: { value: 'Ring is closed Friday.' } });
  fireEvent.change(screen.getByPlaceholderText('Your name'), { target: { value: 'Coach M.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Put it up' }));
  await settle();
};

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['boards with a line and one without', {}, 'Hands home. Every rep.'],
    ['blank boards', { read: 'blank' }, 'Nothing on the board.'],
    ['boards on their way', { read: 'waiting' }, 'Loading...'],
    ['boards that could not be read', { read: 'fails' }, 'Can\'t read the board right now.'],
    ['a reader on the gym PIN', { provider: 'pin' }, 'Writing on the board needs your Microsoft sign-in, not the gym PIN.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.includes('/announcements/get')).map((one) => (JSON.parse(one.slice(one.indexOf('{'))) as { placement: string }).placement)).toEqual(['everywhere', 'athlete_workspace', 'coach_workspace', 'parent_hub']);
  });

  it('never leaves a saying to pass for the line of a board that could not be read', async () => {
    const seen = await bothWays({ read: 'fails', quotes: [{ quote_text: 'Work before talk.', line: 'Work before talk.', said_by: 'Demo Coach' }] });
    expect(seen.boards.every((one) => one.startsWith('unreadable ') && one.includes('Can\'t read the board right now.'))).toBe(true);
  });

  it.each([
    ['put up', 'saved', 'Hands home. Every rep.', 5],
    ['refused, with what was typed still there', 'refused', 'That cannot go up.', 4],
    ['on its way', 'waiting', 'Writing...', 4],
  ] as const)('with a line that is %s', async (_what, post, says, reads) => {
    const seen = await bothWays({ post }, write);
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.includes('/post'))).toEqual(['POST /api/pilot/announcements/post {"message":"Ring is closed Friday.","author_name":"Coach M.","kind":"motivation","placement":"athlete_workspace"}']);
    expect(seen.asked.filter((one) => one.includes('/get'))).toHaveLength(reads);
    if (post === 'refused') expect(seen.offers.some((one) => one.includes('Ring is closed Friday.'))).toBe(true);
  });
});
