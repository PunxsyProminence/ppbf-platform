/**
 * @jest-environment jsdom
 */

// COHORTS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. The new one draws a door for each room and a rung for each level.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachCohortsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LEVELS = ['Exploring', 'Adapting'].map((display_name, i) => ({ level_key: display_name.toLowerCase(), ordinal: i + 1, display_name, observable_test: `Test for level ${i + 1}.`, typical_scale: 'A' }));
const cohort = (cohort_id: string, cohort_name: string, more: object = {}) => ({
  cohort_id, cohort_name, discipline: 'boxing', min_level_ordinal: null, max_level_ordinal: 2, required_domains: '', tenure_bands: '', min_age_regulatory: null, max_age_regulatory: null,
  regulatory_basis: '', contact_permitted: 'none', requires_coach_approval: true, notes: '', active_flag: true, ...more,
});
const COHORTS = [
  cohort('coh-open', 'Open Floor', { notes: 'Entry room.' }),
  cohort('coh-spar', 'Pressure Group', { min_level_ordinal: 4, max_level_ordinal: 6, required_domains: 'defense,ring_craft', min_age_regulatory: 15, max_age_regulatory: 40, regulatory_basis: 'USA Boxing Rulebook 2026 s.3.1', contact_permitted: 'controlled_sparring' }),
  cohort('coh-any', 'Any Room', { max_level_ordinal: null }),
];
const fit = (cohort_id: string, cohort_name: string, more: object = {}) => ({ cohort_id, cohort_name, eligible: true, unmet: [], requires_coach_approval: true, contact_permitted: 'none', regulatory_basis: '', ...more });
const signoff = { signed_off_at: '2026-08-02T18:00:00.000Z', signed_off_by_name: 'Coach M.' };
const FITS = [
  fit('coh-open', 'Open Floor'),
  fit('coh-spar', 'Pressure Group', { eligible: false, unmet: ['No assessed level in composure.', 'Needs 40 logged hours.'] }),
  fit('coh-any', 'Any Room', { signoff }),
  fit('coh-old', 'Old Room', { signoff: { ...signoff, signed_off_by_name: null }, eligible: false, unmet: ['Level is too low.'] }),
];
const report = (more: object = {}) => ({
  athlete_id: 'ath-1', tenure: { sessions_logged: 40, hours_logged: '52.5', tenure_band: 'insufficient_history' }, age_years: 17,
  competence: [{ competence_id: 'c-1', domain: 'ring_craft', display_name: 'Adapting', ordinal: 2 }], fits: FITS, ...more,
});

type How = number | 'lost' | 'waiting';
interface Server { rules?: object | How; report?: object | How; people?: How; write?: object | How }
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
    const how = init?.method !== 'GET' ? server.write ?? { result: { changed: true }, report: report() }
      : url.includes('/athletes/list') ? server.people ?? { items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] }
        : url.includes('athlete_id=') ? server.report ?? { report: report() } : server.rules ?? { levels: LEVELS, cohorts: COHORTS };
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(typeof how === 'number' ? { ok: false, status: how, json: async () => ({}) } : { ok: true, status: 200, json: async () => how });
  }) as unknown as typeof fetch;
  const { container } = render(<CoachCohortsPage />);
  await settle();
  return container;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const lookUp = async () => { type('Athlete id', 'ath-1'); await press('Look up'); };

/** Every word with the kind of part it stands in, every control as it stands, every notice, and each room with all it says. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, option')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), one.getAttribute('maxlength'), one.getAttribute('list'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.plaque, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const rooms = [...box.querySelectorAll('h4')].map((one) => one.closest('li')?.textContent);
  return { words, offers, notices, rooms, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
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
const wrote = (seen: { asked: string[] }) => seen.asked.filter((one) => !one.startsWith('GET'));

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['the rooms and the ladder', {}, 'H3 Pressure Group'],
    ['the rules on their way', { rules: 'waiting' }, 'P Loading...'],
    ['rules that failed', { rules: 500 }, 'P This is a failure to load, not an empty set of rooms.'],
    ['rules that never came', { rules: 'lost' }, 'P Failed to fetch'],
    ['no rooms', { rules: { levels: [], cohorts: [] } }, 'P No cohorts defined yet.'],
    ['a roster that failed', { people: 500 }, 'H3 Open Floor'],
  ] as [string, Server, string][])('with %s', async (_what, first, says) => {
    expect((await bothWays(first)).words).toContain(says);
  });

  it('never "No cohorts defined yet." while the rules are on their way or failed', async () => {
    for (const rules of ['waiting', 500, 'lost'] as const) expect((await bothWays({ rules })).words.join()).not.toContain('No cohorts');
  });

  it('with an athlete looked up: each room, fits or not yet, and every reason why not', async () => {
    const seen = await bothWays({}, lookUp);
    expect(seen.rooms).toEqual([
      'Open FloorFitsStill needs a coach to sign off before this room.Sign off for this room',
      'Pressure GroupNot yetNo assessed level in composure.Needs 40 logged hours.',
      expect.stringMatching(/^Any RoomFitsSigned off by Coach M\. on .+\.Withdraw sign-off$/),
      expect.stringMatching(/^Old RoomNot yetLevel is too low\.Signed off on .+, but the rules above no longer pass\.Withdraw sign-off$/),
    ]);
  });

  it.each([
    ['nothing logged and nothing assessed', { report: { report: report({ tenure: null, competence: [] }) } }, 'P No assessed competence levels yet.'],
    ['nobody by that id', { report: 404 }, 'P No athlete with that id in this gym.'],
    ['a look-up that failed', { report: 500 }, 'P That athlete could not be looked up.'],
    ['a look-up that never came', { report: 'lost' }, 'P Failed to fetch'],
    ['a look-up on its way', { report: 'waiting' }, 'BUTTON Looking up...'],
  ] as [string, Server, string][])('with %s', async (_what, first, says) => {
    expect((await bothWays(first, lookUp)).words).toContain(says);
  });

  it.each([
    ['saved', undefined, 'status Saved. The rooms below are updated.'],
    ['the level it was', { result: { changed: false }, report: report() }, 'status No change: that is already the level.'],
    ['refused', 403, 'alert You can only set levels for athletes in your gym.'],
    ['failed', 500, 'alert That level could not be saved.'],
  ] as const)('with a level that is %s', async (_what, write, says) => {
    const seen = await bothWays({ write }, async () => {
      await lookUp();
      type('Area', 'defense'); type('Level', 'adapting'); type('What you saw (optional)', 'Kept the guard home.');
      await press('Save level');
    });
    expect(seen.notices).toContain(says);
    expect(wrote(seen)).toEqual(['POST /api/pilot/competence-cohorts {"athlete_id":"ath-1","domain":"defense","level_key":"adapting","evidence_note":"Kept the guard home."}']);
  });

  it.each([
    ['Sign off for this room', undefined, 'status Signed off.', 'POST', 'coh-open'],
    ['Sign off for this room', 409, 'alert The rules for this room no longer pass, so it was not signed off.', 'POST', 'coh-open'],
    ['Sign off for this room', 'lost', 'alert That sign-off could not be saved.', 'POST', 'coh-open'],
  ] as const)('with "%s" (%s)', async (button, write, says, method, cohort_id) => {
    const seen = await bothWays({ write }, async () => { await lookUp(); await press(button); });
    expect(seen.notices).toContain(says);
    expect(wrote(seen)).toEqual([`${method} /api/pilot/competence-cohorts/signoffs {"athlete_id":"ath-1","cohort_id":"${cohort_id}"}`]);
  });

  it.each([
    [undefined, 'status Sign-off withdrawn.'],
    [{ result: { changed: false } }, 'status There was no sign-off to withdraw.'],
    [403, 'alert You can only withdraw sign-offs for athletes in your gym.'],
  ] as const)('with a sign-off withdrawn (%s)', async (write, says) => {
    const seen = await bothWays({ write }, async () => { await lookUp(); fireEvent.click(screen.getAllByRole('button', { name: 'Withdraw sign-off' })[0]); await settle(); });
    expect(seen.notices).toContain(says);
    expect(wrote(seen)).toEqual(['PATCH /api/pilot/competence-cohorts/signoffs {"athlete_id":"ath-1","cohort_id":"coh-any"}']);
  });

  it('with a sign-off on its way: nothing else can be looked up, saved or signed', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => { await lookUp(); await press('Sign off for this room'); });
    expect(seen.words).toContain('BUTTON Signing off…');
    expect(seen.offers.filter((one) => one.startsWith('BUTTON')).every((one) => one.endsWith('|true'))).toBe(true);
  });
});

it('draws a door for each room, a rung for each level, and a pass that says in words whether the room fits', async () => {
  const box = await open('new', {});
  await lookUp();
  expect([...box.querySelectorAll('.door h3')].map((one) => one.textContent)).toEqual(COHORTS.map((one) => one.cohort_name));
  expect([...box.querySelectorAll('.rung h3')].map((one) => one.textContent)).toEqual(['Exploring', 'Adapting']);
  expect([...box.querySelectorAll('.pass')].map((one) => [one.classList.contains('fits'), one.querySelector('.mark')?.textContent])).toEqual([[true, 'Fits'], [false, 'Not yet'], [true, 'Fits'], [false, 'Not yet']]);
});
