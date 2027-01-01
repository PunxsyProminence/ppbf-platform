/**
 * @jest-environment jsdom
 */

// DISCIPLINES AND COACH DOCTRINE IN BOTH LOOKS, through the pages themselves (issue #3131): one server, two drawings, the
// same words, controls, notices and requests, in the same order, behind the same gate.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import CoachDoctrinePage from '@/app/coach/doctrine/page';
import { LOOK_KEY } from '@/components/look/looks';

import CoachDisciplinesPage from './page';

const mockGate: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGate.push(allowedRoles); return children; },
}));

type Answer = object[] | 'fails' | 'lost' | 'waiting' | 'odd';
interface Server { disciplines?: Answer; roster?: Answer; history?: Answer; levels?: object[]; doctrine?: Answer; write?: 'saved' | 'refused' | 'gone' | 'lost' | 'waiting' }

const style = (discipline: string, display_name: string, more: object = {}) => ({
  discipline, display_name, lane: 'non_contact', exposure_model: 'none', governing_body: null, age_policy_source: null,
  youth_permitted: true, adult_permitted: true, mixed_age_permitted: false, evidence_note: '', active: true, ...more,
});
const STYLES = [
  style('boxing', 'Boxing', { lane: 'striking', exposure_model: 'head_impact', governing_body: 'A rule book', age_policy_source: 'Its own rules, section 2', evidence_note: 'Coaching craft. No study was found.' }),
  style('mixed', 'Mixed', { youth_permitted: false, mixed_age_permitted: true, exposure_model: 'mixed_contact' }),
];
const round = (segment_number: number, more: object = {}) => ({
  exposure_id: `r-${segment_number}`, segment_number, round_type: 'technique_only', duration_sec: 180, coach_observed_intensity: 'light', neck_exposure: 'none',
  joint_exposure: 'none', impact_to_head: 'none', athlete_presentation: 'normal', stopped_early: false, stop_reason: null, coach_note: '', ...more,
});
const ROUNDS = [
  round(1),
  round(2, { neck_exposure: 'choke_completed', coach_note: 'Let go on the tap.' }),
  round(3, { joint_exposure: 'unclear' }),
  round(4, { impact_to_head: 'repeated' }),
  round(5, { stopped_early: true, stop_reason: 'Coach stopped it.' }),
  round(6, { stopped_early: true }),
  round(7, { athlete_presentation: 'unsteady' }),
];
const LEVELS = [{ participation_id: 'p-1', discipline: 'grappling', participation_level: 'technique_only' }];
const rule = (entry_id: string, title: string, area: string | null, more: object = {}) => ({
  entry_id, title, body: `${title}.\nEvery round.`, area, active: true, created_at: '2026-12-01T15:00:00Z', created_by_name: 'Coach A', updated_at: null, updated_by_name: null, ...more,
});
const RULES = [
  rule('e-1', 'Hands up', 'boxing', { updated_at: '2026-12-02T15:00:00Z', updated_by_name: 'Gym office' }),
  rule('e-2', 'Bow in', 'conduct'),
  rule('e-3', 'Old words', 'nutrition'),
  rule('e-4', 'No home yet', null),
  rule('e-5', 'Not now', 'boxing', { active: false }),
];

let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', page: 'disciplines' | 'doctrine', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  mockGate.length = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (how: Answer, say: (rows: object[]) => object) => {
      if (how === 'waiting') return new Promise(() => {});
      if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (how === 'fails') return answer({}, 500);
      return answer(how === 'odd' ? {} : say(how));
    };
    if ((init?.method ?? 'GET') !== 'GET') {
      if (server.write === 'waiting') return new Promise(() => {});
      if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (server.write === 'refused') return answer({ error: 'That cannot be done.' }, 403);
      return server.write === 'gone' ? answer({ error: 'Not found' }, 404) : answer({ item: RULES[0] });
    }
    if (url.includes('/coach/doctrine')) return read(server.doctrine ?? RULES, (items) => ({ items: url.includes('include_retired') ? items : items.filter((one) => (one as { active: boolean }).active) }));
    if (url.includes('/athletes/list')) return read(server.roster ?? [{ athlete_id: 'ath-1', full_name: 'Ace Demo' }], (items) => ({ items }));
    if (url.includes('athlete_id=')) return read(server.history ?? ROUNDS, (exposure) => ({ exposure, participation: server.levels ?? LEVELS }));
    return read(server.disciplines ?? STYLES, (disciplines) => ({ disciplines }));
  }) as unknown as typeof fetch;
  const { container } = render(page === 'doctrine' ? <CoachDoctrinePage /> : <CoachDisciplinesPage />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const lookUp = async () => { type('Athlete id', 'ath-1'); await press('Look up'); };
const showRetired = async () => { fireEvent.click(screen.getByLabelText('Show retired entries')); await settle(); };

/** Every word with the kind of part it stands in, every control, every notice, every list, what was asked for, and of whom. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, option')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), one.getAttribute('list'),
    (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).required, one.getAttribute('maxlength'), (one as HTMLInputElement).checked,
  ].join('|'));
  const notices = [...box.querySelectorAll('.plaque, .alert, .empty, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const lists = [...box.querySelectorAll('article, section, ul')].map((one) => `${one.tagName} ${one.children.length}`);
  return { words, offers, notices, lists, asked: [...asked], gate: [...mockGate[0]] };
}
async function bothWays(page: 'disciplines' | 'doctrine', server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, page, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toEqual(['coach', 'admin']);
  expect(seen[1].words.length).toBeGreaterThan(8);
  expect(seen[1].offers.length).toBeGreaterThan(2);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); jest.restoreAllMocks(); });

describe('Disciplines says, offers and asks for what the old look does', () => {
  it.each([
    ['the styles on the wall', {}, 'P Coaching craft. No study was found.'],
    ['no style yet', { disciplines: [] }, 'P No disciplines defined yet.'],
    ['the styles on their way', { disciplines: 'waiting' }, 'P Loading...'],
    ['styles that failed', { disciplines: 'fails' }, 'P The disciplines could not be loaded.'],
    ['styles that never came', { disciplines: 'lost' }, 'P Failed to fetch'],
    ['a roster that failed', { roster: 'fails' }, 'P Your roster could not be loaded.'],
    ['a roster nobody can read', { roster: 'odd' }, 'P Your roster could not be loaded.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays('disciplines', server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/multidiscipline ', 'GET /api/pilot/athletes/list ']);
    expect(seen.words.includes('P No disciplines defined yet.')).toBe(Array.isArray(server.disciplines));
  });

  it.each([
    ['rounds on record', {}, 'P Let go on the tap.'],
    ['none on record', { history: [], levels: [] }, 'P No grappling exposure recorded for this athlete.'],
    ['a look-up on its way', { history: 'waiting' }, 'BUTTON Looking up...'],
    ['a look-up that failed', { history: 'fails' }, 'P That athlete could not be looked up.'],
    ['a look-up that never came', { history: 'lost' }, 'P Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays('disciplines', server, lookUp);
    expect(seen.words).toContain(says);
    expect(seen.asked.at(-1)).toBe('GET /api/pilot/multidiscipline?athlete_id=ath-1 ');
  });

  it('with a roster asked for again, and an id written over', async () => {
    expect((await bothWays('disciplines', { roster: 'fails' }, () => press('Retry'))).asked).toHaveLength(3);
    const seen = await bothWays('disciplines', {}, async () => { await lookUp(); type('Athlete id', 'ath-2'); });
    expect(seen.words).not.toContain('P Let go on the tap.');
  });

  it('marks each round a coach should not pass over, and no other', async () => {
    const box = await open('new', 'disciplines', {});
    await lookUp();
    expect([...box.querySelectorAll('.round')].map((one) => one.classList.contains('look'))).toEqual([false, true, true, true, true, true, true]);
  });
});

describe('Coach Doctrine says, offers and asks for what the old look does', () => {
  it.each([
    ['rules on the wall', {}, 'P Hands up.\nEvery round.'],
    ['none in use', { doctrine: [] }, 'DIV No entries in use'],
    ['the rules on their way', { doctrine: 'waiting' }, 'SPAN Loading the doctrine...'],
    ['rules that failed', { doctrine: 'fails' }, 'P Unable to load the doctrine. Entries may exist that are not shown here.'],
    ['rules that never came', { doctrine: 'lost' }, 'P Failed to fetch Entries may exist that are not shown here.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays('doctrine', server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/coach/doctrine ']);
    expect(seen.words.includes('DIV No entries in use')).toBe(Array.isArray(server.doctrine));
  });

  it('with the retired ones shown, and none ever written', async () => {
    const seen = await bothWays('doctrine', {}, showRetired);
    expect(seen.words).toContain('P  (retired)');
    expect(seen.offers.filter((one) => one.startsWith('BUTTON||Retire '))).toHaveLength(4);
    expect(seen.asked.at(-1)).toBe('GET /api/pilot/coach/doctrine?include_retired=true ');
    expect((await bothWays('doctrine', { doctrine: [] }, showRetired)).words).toContain('DIV No entries yet');
  });

  it.each([
    ['saved', 'status Entry added.'],
    ['refused', 'alert ▲FailedThat cannot be done.'],
    ['lost', 'alert ▲FailedFailed to fetch'],
    ['waiting', null],
  ] as const)('with a new entry that is %s', async (write, says) => {
    const seen = await bothWays('doctrine', { write }, async () => { type('Title', 'Breathe out'); type('Text', 'Every punch.'); type('Area', 'conditioning'); await press('Add entry'); });
    expect(seen.notices).toEqual(says ? [says] : []);
    expect(seen.asked[1]).toBe('POST /api/pilot/coach/doctrine {"title":"Breathe out","body":"Every punch.","area":"conditioning"}');
    expect(seen.offers.filter((one) => /^BUTTON\|\|Retire .*\|true\|/.test(one))).toHaveLength(write === 'waiting' ? 4 : 0);
  });

  it('with an entry being changed: saved, let go, its own old area kept, and retired by somebody else meanwhile', async () => {
    const changing = await bothWays('doctrine', {}, () => press('Edit "Old words"'));
    expect(changing.words).toEqual(expect.arrayContaining(['H2 Change this entry', 'OPTION  (no longer on the list)', 'BUTTON Cancel']));
    expect((await bothWays('doctrine', {}, async () => { await press('Edit "Hands up"'); await press('Save changes'); })).notices).toEqual(['status Entry changed.']);
    expect((await bothWays('doctrine', {}, async () => { await press('Edit "Hands up"'); await press('Cancel'); })).words).toContain('H2 Add an entry');
    expect((await bothWays('doctrine', { write: 'gone' }, async () => { await press('Edit "Hands up"'); await press('Save changes'); })).notices)
      .toEqual(['alert ▲FailedThat entry was retired elsewhere. Your text is kept in the form.']);
  });

  it('with an entry retired: asks first, both ways', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    expect((await bothWays('doctrine', {}, () => press('Retire "Bow in"'))).asked).toHaveLength(1);
    confirm.mockReturnValue(true);
    expect((await bothWays('doctrine', {}, () => press('Retire "Bow in"'))).notices).toEqual(['status Entry retired.']);
  });

  it('brings what a press came to into sight, and draws a retired entry as one', async () => {
    const box = await open('new', 'doctrine', {});
    const brought: string[] = [];
    Element.prototype.scrollIntoView = function into() { brought.push(this.textContent ?? ''); };
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    await press('Retire "No home yet"');
    expect(brought).toEqual(['Entry retired.']);
    await showRetired();
    expect([...box.querySelectorAll('.line')].map((one) => one.classList.contains('retired'))).toEqual([false, true, false, false, false]);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});
