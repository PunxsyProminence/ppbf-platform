/**
 * @jest-environment jsdom
 */

// /PRINT IN BOTH LOOKS, through the page itself: one server, two drawings. The room round the sheets changes; the sheets
// are the paper, and are the same markup to the letter, and nothing of the room's own sheet of styles reaches a printer.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { roomOf } from '@/components/look/roomOf';
import { toldBy } from '@/src/testing/bothLooks';

import PrintPage from './page';

let gate: string[] | null = null;
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gate = allowedRoles; return children; },
}));

const CARD = {
  accountId: 'a', displayName: 'Marcus Ruiz', initials: 'MR', ringName: 'The Engine', corner: 'red', cornerLabel: 'Red corner', program: 'p', programLabel: 'Youth Mentorship Program',
  coachName: 'Demo Coach', coachAccountId: 'c', coachPhotoAvailable: false, coachInitials: 'DC', timeAtGym: '2 years', photoAvailable: false, portraitPath: '', coachPortraitPath: '',
};
const AWARDS = [
  { milestone_key: 'craft.wraps_own_hands', awarded_by_role: 'self', awarded_at: '2026-05-02T10:00:00.000Z' },
  { milestone_key: 'community.helped_someone_new', awarded_by_role: 'coach', awarded_at: '2026-06-02T10:00:00.000Z' },
];
interface Server { card?: number | 'waiting'; awards?: typeof AWARDS | 'fails'; role?: string; athlete?: string | null }
let asked: string[] = [];
const print = jest.fn();
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  gate = null;
  window.print = print;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method} ${url}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url.includes('/auth/session')) return answer({ role: server.role ?? 'athlete', athlete_id: server.athlete === undefined ? 'ath-1' : server.athlete });
    if (url.includes('/profile/card')) return server.card === 'waiting' ? new Promise(() => {}) : answer({ ok: true, card: CARD }, server.card ?? 200);
    return server.awards === 'fails' ? answer({}, 500) : answer({ ok: true, items: server.awards ?? AWARDS, completed_sessions: 0 });
  }) as unknown as typeof fetch;
  const { container } = render(<PrintPage />);
  await settle();
  return container;
}
const sheets = (box: HTMLElement) => [...box.querySelectorAll('.print-stack > article')].map((one) => one.outerHTML);

async function bothWays(server: Server, then: () => void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main')?.getAttribute('data-look')).toBe(look === 'new' ? 'new' : null);
    then();
    await settle();
    seen.push({ ...toldBy(box), paper: sheets(box), asked: [...asked], gate });
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toEqual(['athlete', 'parent', 'coach', 'admin', 'platform_owner', 'staff']);
  return seen[1];
}

beforeEach(() => { window.localStorage.clear(); print.mockClear(); });
afterEach(cleanup);

describe('says, offers, asks for and lays out what the old look does', () => {
  it('with a card and a certificate, and another one picked', async () => {
    const seen = await bothWays({}, () => fireEvent.change(screen.getByLabelText('Which one'), { target: { value: 'craft.wraps_own_hands' } }));
    expect(seen.paper).toHaveLength(2);
    expect(seen.paper[1]).toContain('Wraps their own hands properly');
    expect(seen.asked).toEqual(['POST /api/pilot/auth/session', 'GET /api/pilot/profile/card?athlete_id=ath-1', 'GET /api/pilot/achievements/milestones?athlete_id=ath-1']);
  });

  it.each([
    ['nothing marked yet', { awards: [] }, 2, 'No certificate to print'],
    ['a certificate that could not be read', { awards: 'fails' }, 2, 'The certificate could not be loaded'],
    ['somebody whose card is not theirs to print', { card: 404 }, 0, 'There is nothing here to print for that person. If you were expecting a card, you may not be the one who can print it — ask a coach.'],
    ['a read that failed', { card: 500 }, 0, 'That did not load, so nothing has been printed. Reload and try again.'],
    ['the details on their way', { card: 'waiting' }, 0, 'Getting the details...'],
    ['a member of staff, who has no certificate half', { role: 'coach', athlete: null }, 2, 'No certificate to print'],
  ] as [string, Server, number, string][])('with %s', async (_what, server, count, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.paper).toHaveLength(count);
    expect(seen.offers.some((one) => one.includes('Print these') && one.endsWith(count === 0 ? 'true' : 'false'))).toBe(true);
  });

  it('writes the picked certificate over its list, in full, and the new one when it changes', async () => {
    const box = await open('new', {});
    const list = screen.getByLabelText('Which one') as HTMLSelectElement;
    const written = () => box.querySelector('label')?.getAttribute('data-chosen');
    expect(written()).toBe('Helped a newer kid settle in');
    fireEvent.change(list, { target: { value: 'craft.wraps_own_hands' } });
    expect(written()).toBe('Wraps their own hands properly');
    expect(written()).toBe(list.selectedOptions[0].textContent);
    expect((await open('old', {})).querySelector('label')?.hasAttribute('data-chosen')).toBe(false);
  });

  it('prints once for one press, in either look', async () => {
    await bothWays({}, () => fireEvent.click(screen.getByRole('button', { name: 'Print these' })));
    expect(print).toHaveBeenCalledTimes(2);
  });
});

describe('what comes out of the printer', () => {
  it('is untouched: every rule of the press is for a screen, and what stands round the sheets is screen-only as it was', async () => {
    const css = readFileSync(path.join(__dirname, '../../components/ProofPress.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const outside: string[] = [];
    let depth = 0;
    let from = 0;
    [...css].forEach((character, i) => {
      if (character === '{') { if (depth === 0) outside.push(css.slice(from, i).trim()); depth += 1; }
      if (character === '}') { depth -= 1; if (depth === 0) from = i + 1; }
    });
    expect(outside.length).toBeGreaterThan(0);
    for (const one of outside) expect(one).toMatch(/^@media screen\b/);

    const box = await open('new', {});
    const main = box.querySelector('main');
    expect(main?.className).toMatch(/^print-room on-canvas min-h-screen /);
    const round = [...(main?.children ?? [])].filter((one) => !one.classList.contains('print-stack'));
    expect(round.length).toBeGreaterThan(0);
    for (const one of round) expect(one.classList.contains('screen-only')).toBe(true);
    // The room has a wall and the new bars, so it is not one of the pages that draw themselves to the edge.
    expect(roomOf('/print')).toBe('files');
  });
});
