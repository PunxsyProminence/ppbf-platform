/**
 * @jest-environment jsdom
 */

// THE PATHWAY IN BOTH LOOKS, through the page itself and the panel in each athlete's row (issue #3131): one server, two
// drawings, the same words, controls, notices and requests. What the panel does with an answer is held in
// components/AdultPathwayPanel.test.tsx.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachAdultPathwayPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const ROSTER = [{ athlete_id: 'ath-1', full_name: 'Ana Boxer' }, { athlete_id: 'ath-2', full_name: 'Not Mine' }, { athlete_id: 'ath-3' }];
const STAGES = [
  { stage_key: 'Y1', segment: 'youth', ordinal: 1, name: 'Introduction / Movement & Coordination', ppbf_name: 'AURORA' },
  { stage_key: 'T1', segment: 'trunk', ordinal: 6, name: 'Foundation', ppbf_name: 'RADIX' },
  { stage_key: 'T2', segment: 'trunk', ordinal: 7, name: 'Competitive Amateur', ppbf_name: 'SURGENS' },
  { stage_key: 'FT1', segment: 'recreational', ordinal: 17, name: 'Fitness', ppbf_name: null },
];
const READING = {
  age_basis: 'under_18', stages: STAGES,
  current: { placement_id: 'p', stage_key: 'T1', lane: 'standard', coach_note: 'Moved up.', set_by_name: 'Coach A', set_at: '2026-10-01T15:00:00Z' },
  checkpoints: [{ stage_key: 'foundation', goal_key: 'footwork', confirmed_by_name: 'Coach A', confirmed_at: '2026-10-02T15:00:00Z' }],
  gates: [],
};
type How = 'fails' | 'waiting';
interface Server { roster?: object[] | How; allowed?: How; stages?: object[] | How; reading?: object | How; write?: 'saved' | 'refused' | 'lost' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (how: unknown, body: object) => (how === 'waiting' ? new Promise(() => {}) : how === 'fails' ? answer({}, 500) : answer(body));
    if (url.endsWith('/athletes/list')) return read(server.roster, { items: server.roster ?? ROSTER });
    if (init?.method === 'GET') return url.includes('athlete_id=') ? read(server.reading, server.reading as object ?? READING) : read(server.stages, { stages: server.stages ?? STAGES });
    const sent = JSON.parse(String(init?.body)) as { action: string; athlete_ids: string[] };
    if (sent.action === 'accessible_athletes') return read(server.allowed, { athlete_ids: sent.athlete_ids.filter((id) => id !== 'ath-2') });
    if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (server.write === 'waiting') return new Promise(() => {});
    return server.write === 'refused' ? answer({ error: 'That cannot be done.' }, 409) : answer({ ok: true });
  }) as unknown as typeof fetch;
  const { container } = render(<CoachAdultPathwayPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };

/** Every word with the kind of part it stands in, every control as it stands, and every notice and named part. What a
 *  refused press came to is apart, under `refusal`: the old look says it at the foot of the panel, the new one where the press was. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const refused = box.querySelector('[data-pathway-roster] p[role="alert"]');
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !refused?.contains(walker.currentNode)) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('aria-expanded'), one.getAttribute('href'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const without = (one: Element) => (refused && one.contains(refused) ? (one.textContent ?? '').replace(refused.textContent ?? '', '') : one.textContent);
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"], [aria-label], [aria-labelledby]')].filter((one) => one !== refused).map((one) => `${one.getAttribute('role')} ${one.getAttribute('aria-label')} ${without(one)}`);
  return { words, offers, notices, refusal: refused?.textContent ?? null, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('coach,admin');
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['athletes and stages', {}, 'SPAN Ana Boxer'],
    ['the stages, by group', {}, 'H4 RADIX — Foundation'],
    ['the goals under a stage', {}, 'H5 Checkpoints a coach confirms'],
    ['nobody to open', { roster: [] }, 'P No athletes you can open.'],
    ['the roster on its way', { roster: 'waiting' }, 'P Loading your roster…'],
    ['a roster that failed', { roster: 'fails' }, 'P Your roster could not be loaded. Reload to try again.'],
    ['a roster that failed at the second step', { allowed: 'fails' }, 'P Your roster could not be loaded. Reload to try again.'],
    ['no stages loaded', { stages: [] }, 'P This gym\'s stage list is not loaded yet.'],
    ['the stages on their way', { stages: 'waiting' }, 'P Loading the stages…'],
    ['stages that failed', { stages: 'fails' }, 'P The stage list could not be loaded. Reload to try again.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.words).not.toContain('SPAN Not Mine');
    if (server.roster === 'fails' || server.allowed === 'fails') expect(seen.words).not.toContain('P No athletes you can open.');
  });

  it.each([
    ['read', {}, 'P Now: RADIX — Foundation, Standard lane'],
    ['on its way', { reading: 'waiting' }, 'P Reading…'],
    ['that could not be read', { reading: 'fails' }, 'P This athlete’s pathway could not be read just now.'],
    ['with nobody placed yet', { reading: { ...READING, current: null, checkpoints: [] } }, 'P Not placed on a stage yet.'],
  ] as [string, Server, string][])('with a pathway opened, %s', async (_what, server, says) => {
    const seen = await bothWays(server, () => press('Pathway'));
    expect(seen.words).toContain(says);
    expect(seen.offers).toContain('BUTTON||Hide pathway|true|||false');
    expect(seen.asked.at(-1)).toBe('GET /api/pilot/coach/adult-pathway?athlete_id=ath-1 ');
  });

  it.each(['saved', 'refused', 'lost', 'waiting'] as const)('with a goal ticked that is %s', async (write) => {
    const seen = await bothWays({ write }, async () => { await press('Pathway'); await press('Tick: Stance and guard'); });
    expect(seen.asked.filter((one) => one.includes('"confirm"'))).toEqual(['POST /api/pilot/coach/adult-pathway {"athlete_id":"ath-1","action":"confirm","stage_key":"T1","goal_key":"stance_guard"}']);
    expect(seen.refusal).toBe({ saved: null, waiting: null, refused: 'That cannot be done.', lost: 'The reply was lost, so this may or may not have saved. This is what is saved now.' }[write]);
  });

  it('with a stage that asks for a reason, and closed again', async () => {
    const seen = await bothWays({}, async () => { await press('Pathway'); fireEvent.change(screen.getByLabelText('Set stage'), { target: { value: 'T2' } }); });
    expect(seen.offers.some((one) => one.startsWith('TEXTAREA|adult-pathway-ath-1-reason'))).toBe(true);
    expect((await bothWays({}, async () => { await press('Pathway'); await press('Hide pathway'); })).words).not.toContain('P Now: RADIX — Foundation, Standard lane');
  });
});

describe('the wraps', () => {
  it('are drawn alike for every stage, and for every athlete', async () => {
    const box = await open('new', {});
    expect(new Set([...box.querySelectorAll('[data-pathway-ladder] ol > li')].map((one) => one.className))).toEqual(new Set(['turn']));
    expect(new Set([...box.querySelectorAll('[data-pathway-roster] > li')].map((one) => one.className))).toEqual(new Set(['roll']));
  });

  it('say a refusal under the goal that was pressed, as an alert, and bring it into sight once', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    try {
      await open('new', { write: 'refused' });
      await press('Pathway');
      await press('Tick: Stance and guard');
      const refusal = screen.getByRole('alert');
      expect(seen.mock.contexts).toEqual([refusal]);
      expect(refusal.className).toBe('alert alert--warning');
      expect(refusal.closest('li:not(.roll)')?.querySelector('span')?.textContent).toBe('Stance and guard');
      await press('Untick');
      expect(screen.getByRole('alert').closest('li:not(.roll)')?.querySelector('span')?.textContent).toBe('Footwork');
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('say a refused stage under its own button', async () => {
    await open('new', { write: 'refused' });
    await press('Pathway');
    fireEvent.change(screen.getByLabelText('Lane'), { target: { value: 'non_contact' } });
    await press('Set stage');
    expect(screen.getByRole('alert').previousElementSibling?.textContent).toBe('Set stage');
  });

  it('name what was refused when the goals could not be read again', async () => {
    const server: Server = { write: 'refused' };
    await open('new', server);
    await press('Pathway');
    server.reading = 'fails';
    await press('Tick: Stance and guard');
    expect(screen.getAllByRole('alert').map((one) => one.textContent)).toEqual(['This athlete’s pathway could not be read just now.Check again', 'Stance and guardThat cannot be done.']);
  });
});
