/**
 * @jest-environment jsdom
 */

// THE WALL OF CARDS AND RED STRING, /knowledge-graph and /rabbit-holes, in both looks and through the pages themselves
// (issue #3131): one server, two drawings, the same words, controls, notices and requests. A string is drawn only where
// the page says two things belong together, so where the strings are is held here too.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import RabbitHolesPage from '@/app/rabbit-holes/page';
import { LOOK_KEY } from '@/components/look/looks';

import KnowledgeGraphPage from './page';

const mockGates: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { mockGates.push(allowedRoles); return children; },
}));
let mockRole = 'coach';
jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: () => ({ role: mockRole, organizationId: 'org-1', authProvider: 'microsoft', accountId: 'coach-1', mustChangePin: false, loading: false }),
}));

const node = (type: string, title: string, review_state: string, entity_id: string | null) => ({ type, title, source_event_name: title, entity_type: 'athlete', entity_id, review_state, created_at: '2026-08-01T12:00:00.000Z' });
const ITEMS = [
  node('Observation', 'SHADOW_NOTE', 'pending_review', 'a-1'), node('Observation', 'AUDIT_NOTE', 'unknown', null), node('Observation', 'INTAKE_NOTE', 'rejected', 'a-2'),
  node('Finding', 'Hands drop late', 'approved', 'a-3'), node('Validated Lesson', 'Breathe out on the punch', 'promoted', 'a-4'),
];
const standing = (athlete_id: string, policy_kind: string, more: object) => ({ athlete_id, behaviour_key: 'right_hand_drops', policy_kind, tier: null, counted: false, reasons: [], ...more });
const LADDER = { truncated: true, items: [
  standing('a-1', 'pattern_formation', { tier: 'established', counted: true }), standing('a-1', 'athlete_lesson', { reasons: ['LESSON_BAR_HELD'] }),
  standing('a-2', 'pattern_formation', { tier: 'emerging', reasons: ['TIER_NOT_ESTABLISHED'] }),
] };
const lesson = (rabbit_hole_id: string, more: object = {}) => ({
  rabbit_hole_id, anchor_type: 'gap_type', anchor_key: 'technique', audience: 'all', title: `Lesson ${rabbit_hole_id}`, concept: 'Legs first.', homework: 'Thirty slow crosses.', author_display_name: 'Coach Demo', author_account_id: 'coach-1', citation: null,
  status: 'published', created_at: '2026-08-01T12:00:00.000Z', updated_at: '2026-08-01T12:00:00.000Z', ...more,
});
const LESSONS = [lesson('mine'), lesson('down', { status: 'retired', homework: null }), lesson('theirs', { author_account_id: 'coach-2', anchor_type: 'readiness_band', anchor_key: 'low' })];

type Read = object | 'fails' | 'lost' | 'waiting';
interface Server { role?: string; map?: Read; here?: Read; all?: Read; write?: 'saved' | 'refused' | 'lost' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(page: 'map' | 'holes', look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockRole = server.role ?? 'coach';
  asked = [];
  mockGates.length = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const sent = JSON.parse(String(init?.body ?? '{}')) as { anchor_type?: string; rabbit_hole_id?: string; status?: string };
    const read = url.endsWith('/knowledge-projection') ? server.map ?? { items: ITEMS, ladder: LADDER }
      : url.endsWith('/get') ? (sent.anchor_type ? server.here ?? { rabbit_holes: LESSONS.slice(0, 2) } : server.all ?? { rabbit_holes: LESSONS })
        : server.write ?? 'saved';
    if (read === 'waiting') return new Promise(() => {});
    if (read === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (read === 'fails') return answer({}, 500);
    if (read === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    if (read === 'saved') return answer({ rabbit_hole: { ...LESSONS.find((one) => one.rabbit_hole_id === sent.rabbit_hole_id), status: sent.status } });
    return answer(read as object);
  }) as unknown as typeof fetch;
  const { container } = render(page === 'map' ? <KnowledgeGraphPage /> : <RabbitHolesPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const write = () => {
  fireEvent.change(screen.getByLabelText('Title of the lesson'), { target: { value: 'Where it comes from' } });
  fireEvent.change(screen.getByLabelText('Concept'), { target: { value: 'The floor.' } });
  fireEvent.change(screen.getByLabelText('Your name, as readers will see it'), { target: { value: 'Coach Demo' } });
};

/** Every word with the kind of part it stands in, every control, every notice and every named group. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), (one as HTMLInputElement).value].join('|'));
  const notices = [...box.querySelectorAll('.badge, .plaque, .working, [role="alert"], [role="status"], [aria-busy], [role="group"]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('aria-label')} ${one.textContent}`);
  return { words, offers, notices, asked: [...asked], gates: [...mockGates] };
}
type Told = ReturnType<typeof told>;
/** What the new page leaves unsaid while a read is owed: the old one called the list empty before anybody had looked. */
const TOO_EARLY = /Nothing is published against this term yet\.|No rabbit holes have been written for this gym yet\./;
async function bothWays(page: 'map' | 'holes', server: Server, then: () => Promise<void> | void = () => {}, same: (one: Told) => unknown = (one) => one) {
  const seen: Told[] = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(page, look, server);
    expect(box.querySelectorAll('.board')).toHaveLength(look === 'new' ? 1 : 0);
    await then();
    seen.push(told(box));
  }
  expect(seen[1].words.length).toBeGreaterThan(20);
  expect(same(seen[1])).toEqual(same(seen[0]));
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('the concept relationship map says and asks for what the old look does', () => {
  it.each([
    ['cards in every stream and state', {}, 'P Lessons are not counted yet, because the rule for judging them is not in place.', 'NODES SHOWN: 7'],
    ['no ladder sent', { map: { items: ITEMS } }, 'P No items.', 'NODES SHOWN: 5'],
    ['nothing at all', { map: { items: [] } }, 'P No SHADOW knowledge projection data exists for this organization yet.', 'NODES SHOWN: 0'],
    ['the read on its way', { map: 'waiting' }, 'SPAN Loading knowledge projection...', 'NODES SHOWN: --'],
    ['a read that failed', { map: 'fails' }, 'P Not available.', 'NODES SHOWN: --'],
    ['a read that never came', { map: 'lost' }, 'P Failed to fetch', 'NODES SHOWN: --'],
  ] as [string, Server, string, string][])('with %s', async (_what, server, says, count) => {
    const seen = await bothWays('map', server);
    expect(seen.words).toContain(says);
    expect(seen.notices).toContain(`null null ${count}`);
    expect(seen.asked.filter((one) => one.includes('knowledge-projection'))).toEqual(['POST /api/pilot/shadow/knowledge-projection {"limit":120}']);
    // The page has no gate of its own, in either look: the server decides what is sent.
    expect(seen.gates).toEqual([]);
  });

  it('strings together what is of one behaviour of one athlete, and nothing else', async () => {
    const box = await open('map', 'new', {});
    const strung = [...box.querySelectorAll('.strung')];
    expect(strung.map((one) => [...one.querySelectorAll('.tied')].map((card) => card.textContent?.split(/(?=Level|Lessons are)/)[0]))).toEqual([
      ['right hand drops', '✓Pattern: Counted', '◌Lesson: Not counted', 'athlete / a-1'],
      ['right hand drops', '◌Pattern: Not counted', 'athlete / a-2'],
    ]);
    // The cards of the four streams hang alone.
    expect(box.querySelectorAll('.card')).toHaveLength(5);
    expect(box.querySelectorAll('.card .tied, .card.strung, .stream.strung, .board.strung')).toHaveLength(0);
  });

  it.each([['waiting', true], ['fails', true], [{ items: [] }, false], [{ items: ITEMS }, false]] as const)('hangs the dust sheet over a board nobody has read (%j: %s)', async (map, covered) => {
    const box = await open('map', 'new', { map });
    expect(box.querySelector('.board')?.classList.contains('covered')).toBe(covered);
  });
});

const READS = ['POST /api/pilot/rabbit-holes/get {"view":"authoring","anchor_type":"gap_type","anchor_key":"technique"}', 'POST /api/pilot/rabbit-holes/get {"view":"authoring","limit":100}'];
describe('the rabbit holes say, offer and ask for what the old look does', () => {
  it.each([
    ['lessons up, down and somebody else\'s', {}, 'P Homework: ', 2],
    ['the same to an administrator', { role: 'organization_admin' }, 'P Homework: ', 3],
    ['nothing written', { here: { rabbit_holes: [] }, all: { rabbit_holes: [] } }, 'P No rabbit holes have been written for this gym yet.', 0],
    ['both reads failed', { here: 'fails', all: 'fails' }, 'P Unable to load rabbit holes. Nothing below is the full list.', 0],
    ['reads that never came', { here: 'lost', all: 'lost' }, 'P Failed to fetch', 0],
  ] as [string, Server, string, number][])('with %s', async (_what, server, says, buttons) => {
    const seen = await bothWays('holes', server);
    expect(seen.words).toContain(says);
    expect(seen.offers.filter((one) => /^BUTTON\|(Retire|Restore)/.test(one))).toHaveLength(buttons);
    expect(seen.asked).toEqual(READS);
    expect(seen.gates.length).toBeGreaterThan(0);
    for (const gate of seen.gates) expect(gate).toEqual(['coach', 'admin']);
  });

  it('while the lists are on their way, but calls neither of them empty', async () => {
    // The old page has no loading line to compare with, so the new one's are left out here and counted below.
    const seen = await bothWays('holes', { here: 'waiting', all: 'waiting' }, undefined, (one) => ({ ...one, words: one.words.filter((word) => !TOO_EARLY.test(word) && word !== 'SPAN Loading...'), notices: one.notices.filter((notice) => !notice.endsWith(' Loading...')) }));
    expect(seen.words.some((word) => TOO_EARLY.test(word))).toBe(false);
    // Each dust sheet says in words that its list is on its way.
    expect([...document.querySelectorAll('.covered')].map((one) => one.querySelector('[aria-busy="true"] > .working')?.textContent)).toEqual(['Loading...', 'Loading...']);
  });

  it.each([['read', {}], ['failed', { here: 'fails', all: 'fails' }]] as [string, Server][])('with no loading line left once the lists have %s', async (_how, server) => {
    expect((await open('holes', 'new', server)).textContent).not.toContain('Loading...');
  });

  it.each([['saved', 'Published. It is on every surface that shows this anchor.'], ['refused', 'That cannot be done.'], ['lost', 'Failed to fetch']] as const)('with a new lesson that is %s', async (how, says) => {
    const seen = await bothWays('holes', { write: how }, async () => { write(); await press('Publish'); });
    expect(seen.notices).toContain(`status null ${says}`);
    expect(seen.asked.filter((one) => one.includes('/post'))).toEqual(['POST /api/pilot/rabbit-holes/post {"anchor_type":"gap_type","anchor_key":"technique","audience":"all","title":"Where it comes from","concept":"The floor.","homework":null,"author_display_name":"Coach Demo"}']);
  });

  it('with a new lesson on its way: sent once, and what was sent stays as it was', async () => {
    const seen = await bothWays('holes', { write: 'waiting' }, async () => { write(); await press('Publish'); await press('Publishing...'); });
    expect(seen.asked.filter((one) => one.includes('/post'))).toHaveLength(1);
    expect((screen.getByLabelText('Concept') as HTMLTextAreaElement).readOnly).toBe(true);
    expect((screen.getByLabelText('Term') as HTMLSelectElement).disabled).toBe(true);
  });

  it.each([
    ['Retire', 'saved', 'mine', 'Retired. It no longer renders anywhere, and nothing was deleted.'],
    ['Restore', 'saved', 'down', 'Published again.'],
    ['Retire', 'refused', 'mine', 'That cannot be done.'],
    ['Retire', 'lost', 'mine', 'Failed to fetch'],
  ] as const)('with %s that is %s, and says so on that lesson', async (button, how, which, says) => {
    // The same words; the new page says them where the button was pressed and not up by Publish.
    const seen = await bothWays('holes', { write: how }, () => press(button), (one) => ({ ...one, words: [...one.words].sort(), notices: [...one.notices].sort() }));
    expect(seen.notices).toContain(`status null ${says}`);
    expect(screen.getByRole('status').closest('article')?.textContent).toContain(`Lesson ${which}`);
  });
});

describe('the red string of a lesson', () => {
  const strings = (box: HTMLElement) => [...box.querySelectorAll('.lesson')].map((one) => (one.classList.contains('cut') ? 'cut' : 'whole'));

  it('is whole while the lesson is up, cut when it is retired, and cut when a press retires it', async () => {
    const box = await open('holes', 'new', {});
    expect(strings(box)).toEqual(['whole', 'cut', 'whole']);
    expect([...box.querySelectorAll('.lesson .term')].map((one) => one.textContent)).toEqual(['Progression gap type: Technique', 'Progression gap type: Technique', expect.stringContaining('Readiness band')]);
    await press('Retire');
    expect(strings(box)).toEqual(['cut', 'cut', 'whole']);
    // It was the one lesson published against the term, so nothing is strung to that either.
    expect(box.querySelector('.already')?.classList.contains('strung')).toBe(false);
  });

  it('is not cut by a Retire that was refused', async () => {
    const box = await open('holes', 'new', { write: 'refused' });
    await press('Retire');
    expect(strings(box)).toEqual(['whole', 'cut', 'whole']);
  });

  it('joins no lesson to a term just picked until that term was read', async () => {
    const box = await open('holes', 'new', {});
    const already = box.querySelector('.already') as HTMLElement;
    expect(already.className).toBe('already strung ');
    const answers = global.fetch;
    global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
    fireEvent.change(screen.getByLabelText('Kind of term'), { target: { value: 'severity' } });
    await settle();
    expect(already.classList.contains('strung')).toBe(false);
    expect(already.classList.contains('covered')).toBe(true);
    expect(already.textContent).not.toMatch(/Lesson mine|Nothing is published/);
    global.fetch = answers;
  });
});
