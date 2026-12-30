/**
 * @jest-environment jsdom
 */

// TRANSFER CHECK IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, counts,
// controls, notices and requests, in the same order. The new one lays each measure on a light box as a card with two
// windows, practice and live, so the old look's one line of counts is drawn in two parts there.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import TransferCheckPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const ROSTER = [{ athlete_id: 'a1', full_name: 'Ace Example' }, { athlete_id: 'a2', full_name: LONG }];
const measure = (metric_kind: string, state: string, controlled_makes: number, controlled_misses: number, live_makes: number, live_misses: number) => ({ metric_kind, state, controlled_makes, controlled_misses, live_makes, live_misses });
const READOUT = [
  measure('reps', 'not_transferring', 8, 1, 1, 5),
  measure('time_seconds', 'untested_live', 5, 1, 0, 0),
  measure('rounds', 'transferring', 6, 0, 4, 1),
  measure('load_kg', 'insufficient_evidence', 3, 7, 0, 5),
];
const side = (attempted_at: string, achieved: number) => ({ attempted_at, achieved, target: 10, outcome: 'met' });
const SESSION = {
  days: 60, too_small_groups: 2, read_full: true,
  comparisons: [{
    grouped_by: 'gym_day', gym_day: '2026-11-13', metric_kind: 'reps', direction: 'at_least', attempt_count: 7, disputed_count: 1, partly_done_count: 1, first: [side('2026-11-13T22:00:00Z', 10)], last: [side('2026-11-13T23:00:00Z', 8)],
    first_average: 10, last_average: 8, difference: -2, reading: 'not_as_good', first_tally: { met: 3, targeted: 3 }, last_tally: { met: 1, targeted: 3 }, targets_differ: true,
  }],
};
type How = 'fails' | 'lost' | 'waiting' | 'refused' | 'odd';
interface Server { roster?: object[] | How; again?: object[]; readout?: object[] | How; session?: object | How }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  let rosters = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const roster = url.includes('/athletes/list');
    if (roster) rosters += 1;
    const how = roster ? (rosters > 1 && server.again) || server.roster || ROSTER : url.includes('/session-start-end') ? server.session ?? SESSION : server.readout ?? READOUT;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'Forbidden' }, 403);
    if (how === 'odd') return answer({});
    return answer(Array.isArray(how) ? { items: how } : how as object);
  }) as unknown as typeof fetch;
  const { container } = render(<TransferCheckPage />);
  await settle();
  return container;
}
const pick = async (id: string) => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: id } }); await settle(); };

/** Every word in its order, every control with what it offers, every notice and tag, every row whole, and every request. */
function told(box: HTMLElement) {
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, option')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('type'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const all = (what: string) => [...box.querySelectorAll(what)].map((one) => `${one.tagName} ${one.getAttribute('role')} ${one.className.match(/badge--\w+/)?.[0]} ${one.textContent}`);
  return { words: box.textContent, offers, notices: all('.badge, .empty, .working, [role="alert"], [role="status"]'), rows: all('main li'), parts: all('h1, h2, header, section, label, p'), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it('with nobody picked: the roster, and nothing else asked for', async () => {
    const seen = await bothWays({});
    expect(seen.offers.filter((one) => one.startsWith('OPTION'))).toEqual(['OPTION||Choose an athlete||||false', 'OPTION||Ace Example|||a1|false', `OPTION||${LONG}|||a2|false`]);
    expect(seen.asked).toEqual(['GET /api/pilot/athletes/list']);
    expect(seen.rows).toHaveLength(0);
  });

  it('with an athlete picked: each measure with its flag, both counts raw, and what the flag means', async () => {
    const seen = await bothWays({}, () => pick('a1'));
    expect(seen.rows.slice(0, 4)).toEqual([
      'LI null undefined ▲not transferringrepspractice: 8 of 9 made · live: 1 of 6 madeStrong in practice, breaking down live — the gain has not transferred yet. Worth designing live exposure for.',
      'LI null undefined ◉untested livetime secondspractice: 5 of 6 made · live: 0 of 0 madeStrong in practice but never attempted in a live context — untested, not failing. Unknown is not clear.',
      'LI null undefined ✓transferringroundspractice: 6 of 6 made · live: 4 of 5 madeHolding up under live conditions.',
      'LI null undefined ▣insufficient evidenceload kgpractice: 3 of 10 made · live: 0 of 5 madeNot enough here yet for the rule to say anything either way: too few targeted attempts on one side, or practice is not yet holding.',
    ]);
    expect(seen.rows[4]).toContain('The last 3 were 2 reps lower.');
    expect(seen.notices.map((one) => one.split(' ')[2])).toEqual(['badge--restricted', 'badge--monitor', 'badge--cleared', 'badge--filed']);
    expect(seen.asked).toEqual(['GET /api/pilot/athletes/list', 'GET /api/pilot/coach/session-start-end?athlete_id=a1&days=60', 'GET /api/pilot/coach/transfer-check?athlete_id=a1']);
  });

  it.each([
    ['a readout on its way', { readout: 'waiting' }, 'Reading attempts...', 'No targeted attempts'],
    ['nothing in the window', { readout: [] }, 'No targeted attempts in the window', 'insufficient evidence'],
    ['a readout that failed', { readout: 'fails' }, 'FailedUnable to load the transfer check.', 'No targeted attempts'],
    ['an athlete the server refuses', { readout: 'refused', session: 'refused' }, 'Not shown for this athlete.', 'No targeted attempts'],
    ['a readout that never came', { readout: 'lost', session: 'lost' }, 'The start and end of sessions could not be loaded. Try again.', 'No targeted attempts'],
    ['too few attempts in one session', { session: { ...SESSION, comparisons: [] } }, 'Not enough attempts in one session yet.', 'could not be loaded'],
  ] as [string, Server, string, string][])('with %s', async (_what, server, says, never) => {
    const seen = await bothWays(server, () => pick('a2'));
    expect(seen.words).toContain(says);
    expect(seen.words).not.toContain(never);
  });

  it.each(['fails', 'lost', 'odd'] as const)('with a roster that could not be read (%s), and Retry', async (how) => {
    const seen = await bothWays({ roster: how, again: ROSTER });
    expect(seen.notices).toEqual(['DIV alert undefined ▲Your roster could not be loaded.Retry']);
    const again = await bothWays({ roster: how, again: ROSTER }, async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); await settle(); });
    expect(again.notices).toHaveLength(0);
    expect(again.asked).toHaveLength(2);
    expect(again.offers.join()).toContain('Ace Example');
  });

  it('with another athlete picked, whose readout is refused: nothing of the first one stays', async () => {
    const seen = await bothWays({}, async () => {
      await pick('a1');
      (global.fetch as jest.Mock).mockImplementation(() => Promise.resolve({ ok: false, status: 403, json: async () => ({}) }));
      await pick('a2');
    });
    expect(seen.rows).toHaveLength(0);
    expect(seen.words).not.toMatch(/practice:|live:|not transferring/);
    expect(seen.notices.join()).toContain('Unable to load the transfer check.');
  });

  it('with nobody picked again: the flags are gone', async () => {
    const seen = await bothWays({}, async () => { await pick('a1'); await pick(''); });
    expect(seen.rows).toHaveLength(0);
  });
});

describe('the light box', () => {
  const glass = (box: HTMLElement) => box.querySelector('[data-lit]')?.getAttribute('data-lit');

  it('is dark with nobody picked, and dark when the readout could not be read: a lit, bare glass would say there is nothing', async () => {
    const box = await open('new', {});
    expect(glass(box)).toBe('false');
    await pick('a1');
    expect(glass(box)).toBe('true');
    const failed = await open('new', { readout: 'fails' });
    await pick('a1');
    expect(glass(failed)).toBe('false');
  });

  it('shows a side nobody has tried as an empty window, and a side with only misses as a full one', async () => {
    const box = await open('new', {});
    await pick('a1');
    const windows = [...box.querySelectorAll('.practice, .live')];
    expect(windows).toHaveLength(8);
    expect(windows.filter((one) => one.classList.contains('untried')).map((one) => one.textContent)).toEqual(['live: 0 of 0 made']);
    // A flag is not a score: no percentage, no bar.
    expect(box.querySelectorAll('main > .room > .box :is(svg, canvas, meter, progress, img, [style])')).toHaveLength(0);
    expect(box.querySelector('main')?.textContent).not.toContain('%');
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
