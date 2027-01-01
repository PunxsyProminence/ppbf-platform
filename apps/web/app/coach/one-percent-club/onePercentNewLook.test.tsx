/**
 * @jest-environment jsdom
 */

// THE 1% CLUB IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. The new one is a ballot box, a ballot for each open name, and a board of plates.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import OnePercentClubPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const nomination = (n: number, athlete_name: string | undefined, more: object = {}) => ({
  nomination_id: `nom-${n}`, athlete_id: `ath-${n}`, athlete_name, source: 'coach_nomination', nominated_by_display_name: 'Coach A', nominator_note: '', milestone_key: null, status: 'open',
  withdrawal_reason: null, expires_at: '2026-09-15T16:00:00Z', decided_at: null, created_at: '2026-08-16T00:00:00Z', ...more,
});
const CLUB = {
  items: [
    nomination(1, 'Jordan P.', { source: 'milestone_surfaced', milestone_key: 'consistency.233' }),
    nomination(2, undefined, { source: 'self_peer_nomination', nominator_note: 'Nominating myself' }),
    nomination(3, 'Casey S.', { status: 'withdrawn', withdrawal_reason: 'Asked to wait.' }),
    nomination(4, 'Robin T.', { status: 'expired' }),
    nomination(5, 'Alex T.', { status: 'confirmed' }),
  ],
  members: [nomination(5, 'Alex T.', { status: 'confirmed', decided_at: '2026-07-10T16:00:00Z' })],
};
type How = number | 'lost' | 'waiting';
interface Server { club?: object | How; people?: How; write?: object | How }
let server: Server = {};
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', first: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  server = { ...first };
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const how = init?.method === 'POST' ? server.write ?? { tally: { yes_count: 2, eligible_count: 5, majority_reached: false } }
      : url.includes('/athletes/list') ? server.people ?? { items: [{ athlete_id: 'ath-9', full_name: 'Sam R.' }] } : server.club ?? CLUB;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(typeof how === 'number' ? { ok: false, status: how, json: async () => ({}) } : { ok: true, status: 200, json: async () => how });
  }) as unknown as typeof fetch;
  const { container } = render(<OnePercentClubPage />);
  await settle();
  return container;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };

/** Every word with the kind of part it stands in, every control as it stands, every notice, and every row of the three lists. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('aria-label'), one.getAttribute('href'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, .working, [data-testid]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('data-testid')} ${one.textContent}`);
  const rows = [...box.querySelectorAll('section')].map((part) => `${part.querySelector('h2')?.textContent}: ${[...part.querySelectorAll('li')].map((one) => one.textContent).join(' / ')}`);
  return { words, offers, notices, rows, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(first: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, first);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('coach,admin');
  return seen[1];
}
const sent = (seen: { asked: string[] }) => seen.asked.filter((one) => one.startsWith('POST')).map((one) => JSON.parse(one.slice(one.indexOf('{'))) as object);

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['names open, voted in and closed', {}, 'SPAN Surfaced by a milestone'],
    ['nobody open and nobody in', { club: { items: [], members: [] } }, 'P No confirmed members yet.'],
    ['the club on its way', { club: 'waiting' }, 'SPAN Loading the 1% Club...'],
    ['a club that failed', { club: 500 }, 'P The nominations could not be read, so this page cannot say whether any are open. Reload to try again.'],
    ['a club that never came', { club: 'lost' }, 'P The members could not be read, so this page cannot say who is in the club. Reload to try again.'],
    ['a roster that failed', { people: 500 }, 'H2 Open nominations'],
  ] as [string, Server, string][])('with %s', async (_what, first, says) => {
    expect((await bothWays(first)).words).toContain(says);
  });

  it('never "no nominations" or "no members" while they are on their way or could not be read', async () => {
    for (const club of ['waiting', 500, 'lost'] as const) expect((await bothWays({ club })).words.join()).not.toMatch(/No open nominations|No confirmed members/);
  });

  it('with each name under its own heading, and nothing on a member\'s plate to press', async () => {
    const seen = await bothWays({});
    expect(seen.rows).toEqual([
      'Nominate: ',
      expect.stringMatching(/^Open nominations: Jordan P\.▣Surfaced by a milestone.+Vote yesVote noWithdraw \/ ath-2▣Self \/ peer nomination.+Nominating myselfVote yesVote noWithdraw$/),
      expect.stringMatching(/^1% Club members: ✓MemberAlex T\.confirmed .+2026$/),
      'Closed nominations: ▲withdrawnCasey S.Asked to wait. / ▲expiredRobin T.',
    ]);
  });

  it.each([
    [undefined, 'status null ✓RecordedVote recorded: 2 yes of 5 eligible.'],
    [{ tally: { majority_reached: true } }, 'status null ✓RecordedThat vote confirmed a majority -- this nomination is now a 1% Club member.'],
    [409, 'alert null ▲FailedUnable to record the vote. (409)'],
    ['lost', 'alert null ▲FailedFailed to fetch'],
  ] as const)('with a vote (%s)', async (write, says) => {
    const seen = await bothWays({ write }, () => press('Vote no', 1));
    expect(seen.notices).toContain(says);
    expect(sent(seen)).toEqual([{ action: 'vote', nomination_id: 'nom-2', vote: 'no' }]);
  });

  it('with a vote on its way: everything that writes is held', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => { await press('Vote yes'); await press('Vote yes', 1); });
    expect(sent(seen)).toHaveLength(1);
    expect(seen.offers.filter((one) => one.startsWith('BUTTON')).every((one) => one.endsWith('|true'))).toBe(true);
  });

  it('with a name put forward, and with none picked', async () => {
    const seen = await bothWays({}, async () => {
      await press('File nomination');
      expect(screen.getByRole('alert').textContent).toContain('Pick an athlete to nominate.');
      type('Athlete', 'ath-9'); type('Why (optional)', 'Never misses.'); type('Milestone this is about, if any (optional)', 'consistency.100');
      await press('File nomination');
    });
    expect(sent(seen)).toEqual([{ action: 'nominate', athlete_id: 'ath-9', note: 'Never misses.', milestone_key: 'consistency.100' }]);
    expect(seen.notices).toContain('status null ✓RecordedNomination filed. It stays open for a vote for 30 days.');
  });

  it('with a name withdrawn, and with no reason given', async () => {
    const seen = await bothWays({}, async () => {
      await press('Withdraw');
      expect(screen.getByRole('alert').textContent).toContain('A withdrawal needs a reason -- it stays on the record with it.');
      type('Reason to withdraw the nomination for Jordan P.', 'Moved away.');
      await press('Withdraw');
    });
    expect(sent(seen)).toEqual([{ action: 'withdraw', nomination_id: 'nom-1', reason: 'Moved away.' }]);
  });
});

it('lays out a ballot for each open name, a plate for each member, and a slip on the spike for each closed one', async () => {
  const box = await open('new', {});
  expect(['.ballot', '.plate', '.slip'].map((part) => [...box.querySelectorAll(`${part} .who`)].map((one) => one.textContent))).toEqual([['Jordan P.', 'ath-2'], ['Alex T.'], ['Casey S.', 'Robin T.']]);
});
