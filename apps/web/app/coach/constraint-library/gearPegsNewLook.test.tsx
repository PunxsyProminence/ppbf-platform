/**
 * @jest-environment jsdom
 */

// THE CONSTRAINT LIBRARY AND THE REGRESSION LIBRARY IN BOTH LOOKS, through the pages themselves (issue #3131): one
// server, two drawings, the same words, links, controls, notices and requests, in the same order, behind the same gate.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import RegressionLibraryPage from '@/app/coach/regression-library/page';
import { LOOK_KEY } from '@/components/look/looks';

import ConstraintLibraryPage from './page';

const mockGate: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGate.push(allowedRoles); return children; },
}));

type Answer = object | 'fails' | 'lost' | 'waiting';
interface Server { constraints?: Answer; drills?: Answer; detail?: Answer; write?: 'saved' | 'refused' | 'exists' | 'lost' | 'waiting' }

const usedIn = (drill_id: string, drill_name: string, more: object = {}) => ({
  drill_id, drill_name, discipline: 'boxing', category: 'defense', scale_level: 'A', authoring_state: 'authored', lifecycle: 'operational', draft: false, labelled: true, ...more,
});
const CONSTRAINTS = {
  entries: [
    { text: 'Hands  high\nall round', also_written: ['hands  high\nall round', 'HANDS  high\nall round'], uses: [usedIn('d 1', 'Slip line'), usedIn('d2', 'Catch and pass', { scale_level: 'C', authoring_state: 'scaffold_needs_coach_review', labelled: false, draft: null })] },
    { text: 'Lead hand only', also_written: [], uses: [usedIn('d3', 'Parry ladder', { scale_level: 'B', lifecycle: null, draft: true })] },
  ],
  levels_without_constraint: 4,
};
const DRILLS = { drills: [{ drill_id: 'hook 1', name: 'Lead hook on pads', difficulty: 'intermediate' }, { drill_id: 'jab', name: 'Jab line', difficulty: 'beginner' }, ...Array.from({ length: 27 }, (_, i) => ({ drill_id: `rope-${i}`, name: `Rope ${i}`, difficulty: 'beginner' }))] };
const level = (scale_level: string, demand_description: string, more: object = {}) => ({
  scale_level, demand_description, constraint_applied: '', contact_level: 'none', coach_watch_point: '', authoring_state: 'authored', draft: false, ...more,
});
const LINK = { link_id: 'l-1', drill_id: 'jab', name: 'Jab line', difficulty: 'beginner', lifecycle: 'available', version: 2, recorded_version: 1, recorded_by_role: 'coach', recorded_at: '2026-12-01T15:00:00Z', note: 'Same feet.' };
const DETAIL = {
  drill: { drill_id: 'hook 1', name: 'Lead hook on pads', discipline: 'boxing', category: 'offense', difficulty: 'intermediate', difficulty_draft: true, labelled: true, skill_id: 'SK-1', lifecycle: 'operational', current_version: true },
  as_designed: level('B', 'Hook at pace', { coach_watch_point: 'The back heel' }),
  easier: level('A', 'Slow hook', { constraint_applied: 'Pads held still', authoring_state: 'scaffold_needs_coach_review' }),
  earlier_bands: { status: 'listed', bands: [{ band: 'beginner', drills: [{ drill_id: 'wall', name: 'Hook by the wall', discipline: 'boxing', category: 'offense', difficulty: 'beginner', lifecycle: 'available', difficulty_draft: null, labelled: false }] }] },
  family: { status: 'families', family_id: 'F-4', family_name: 'Hooks', prerequisites: [{ family_id: 'F-1', name: 'Stance' }] },
  easier_links: [LINK],
};
const BARE = {
  ...DETAIL, drill: { ...DETAIL.drill, current_version: false, labelled: null, lifecycle: null }, as_designed: null, easier: null, easier_links: null,
  earlier_bands: { status: 'no_skill' }, family: { status: 'no_skill' },
};

let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', page: 'constraints' | 'easier', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  mockGate.length = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (how: Answer) => {
      if (how === 'waiting') return new Promise(() => {});
      if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return how === 'fails' ? answer({}, 500) : answer(how as object);
    };
    if (url.includes('/easier-links')) {
      if (server.write === 'waiting' || server.write === 'lost') return read(server.write);
      if (server.write === 'refused') return answer({}, 500);
      return server.write === 'exists' ? answer({ error: 'x', code: 'LINK_EXISTS' }, 409) : answer({});
    }
    if (url.includes('/coach/constraint-library')) return read(server.constraints ?? CONSTRAINTS);
    return read(url.includes('/coach/regression-library') ? server.detail ?? DETAIL : server.drills ?? DRILLS);
  }) as unknown as typeof fetch;
  const { container } = render(page === 'easier' ? <RegressionLibraryPage /> : <ConstraintLibraryPage />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const openHook = async () => { type('Find a drill', 'hook'); await press('Lead hook on pads · intermediate'); };

/** Every word with the kind of part it stands in, every control, every notice, every list, what was asked for, and of whom. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, option')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'),
    (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).required, one.getAttribute('maxlength'),
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .alert, .empty, .working, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const lists = [...box.querySelectorAll('ul, section')].map((one) => `${one.tagName} ${one.children.length}`);
  const floor = [...box.querySelectorAll('[data-surface="kiosk"]')].length;
  return { words, offers, notices, lists, floor, asked: [...asked], gate: [...mockGate[0]] };
}
async function bothWays(page: 'constraints' | 'easier', server: Server, then: () => unknown = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, page, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toEqual(['coach', 'admin']);
  expect(seen[1].floor).toBe(1);
  expect(seen[1].words.length).toBeGreaterThan(4);
  expect(seen[1].offers.length).toBeGreaterThan(1);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

describe('the Constraint Library says, offers and asks for what the old look does', () => {
  it.each([
    ['constraints on the pegs', {}, 'P 4 drill levels have no constraint written.'],
    ['none written yet', { constraints: { entries: [], levels_without_constraint: 1 } }, 'P Constraints written into drill scale levels appear here; none is written yet.'],
    ['the constraints on their way', { constraints: 'waiting' }, 'SPAN Loading constraints...'],
    ['constraints that failed', { constraints: 'fails' }, 'P Unable to load the constraint library.'],
    ['constraints that never came', { constraints: 'lost' }, 'P Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays('constraints', server);
    expect(seen.words).toContain(says);
    expect(seen.words.includes('DIV No constraints found')).toBe(typeof server.constraints === 'object');
    expect(seen.asked).toEqual(['GET /api/pilot/coach/constraint-library ']);
  });

  it('with how sure each one is, in the same words', async () => {
    const seen = await bothWays('constraints', {});
    expect(seen.words).toEqual(expect.arrayContaining(['LI  · draft, not floor-validated', 'SPAN draft status not checked']));
    expect(seen.notices).toHaveLength(1);
    expect(seen.offers.filter((one) => one.startsWith('A||'))).toHaveLength(4);
  });

  it('with a search that finds one, and one that finds none', async () => {
    expect((await bothWays('constraints', {}, () => type('Search', 'parry'))).words).not.toContain('A Slip line');
    expect((await bothWays('constraints', {}, () => type('Search', 'zebra'))).words).toContain('P Nothing matches this search.');
  });

  it('keeps every space, line and capital of a constraint as it was written', async () => {
    const box = await open('new', 'constraints', {});
    const says = box.querySelector('h2');
    expect(says?.textContent).toBe('“Hands  high\nall round”');
    expect(says?.className).toContain('asWritten');
    expect(says?.closest('[data-own]')).not.toBeNull();
  });
});

describe('the Regression Library says, offers and asks for what the old look does', () => {
  it.each([
    ['nothing looked for yet', {}, 'A Open the Drill Library'],
    ['the drills on their way', { drills: 'waiting' }, 'A Open the Drill Library'],
    ['drills that failed', { drills: 'fails' }, 'P Unable to load the drill library.'],
    ['drills that never came', { drills: 'lost' }, 'P Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays('easier', server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/drill-library ']);
  });

  it('with a search: found, too many to show, none', async () => {
    expect((await bothWays('easier', {}, () => type('Find a drill', 'line'))).offers.filter((one) => one.startsWith('BUTTON'))).toHaveLength(1);
    expect((await bothWays('easier', {}, () => type('Find a drill', 'rope'))).words).toContain('LI  matches; type more of the name.');
    expect((await bothWays('easier', {}, () => type('Find a drill', 'zebra'))).words).toContain('P No drill name matches this search.');
  });

  it.each([
    ['a drill opened', {}, 'P Hook at pace'],
    ['a drill with nothing recorded', { detail: BARE }, 'P No easier level is recorded for this drill.'],
    ['a drill on its way', { detail: 'waiting' }, 'P Loading...'],
    ['a drill that failed', { detail: 'fails' }, 'P Unable to load what the library records for this drill.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays('easier', server, openHook);
    expect(seen.words).toContain(says);
    expect(seen.asked.at(-1)).toBe('GET /api/pilot/coach/regression-library?drill_id=hook%201 ');
  });

  it('with a drill named in the address', async () => {
    window.history.replaceState(null, '', '/coach/regression-library?drill_id=hook%201');
    expect((await bothWays('easier', {})).words).toContain('P Slow hook');
  });

  it.each([
    ['saved', null],
    ['exists', 'alert That drill is already recorded as an easier option for this one.'],
    ['refused', 'alert That did not save.'],
    ['lost', 'alert Failed to fetch'],
    ['waiting', null],
  ] as const)('with an easier option recorded: %s', async (write, says) => {
    const seen = await bothWays('easier', { write }, async () => { await openHook(); type('Drill', 'rope-1'); type('Note (optional)', 'Slower.'); await press('Record as an easier option'); });
    expect(seen.asked).toContain('POST /api/pilot/coach/regression-library/easier-links {"drill_id":"hook 1","easier_drill_id":"rope-1","note":"Slower."}');
    expect(seen.notices.filter((one) => one.startsWith('alert'))).toEqual(says ? [says] : []);
  });

  it('with an easier option taken away, and one opened', async () => {
    const seen = await bothWays('easier', {}, async () => { await openHook(); await press('Remove this link'); await press('Jab line'); });
    expect(seen.asked.slice(2)).toEqual(['DELETE /api/pilot/coach/regression-library/easier-links?link_id=l-1 ', 'GET /api/pilot/coach/regression-library?drill_id=hook%201 ', 'GET /api/pilot/coach/regression-library?drill_id=jab ']);
  });

  it('brings a refusal into sight, wherever on the card it was pressed for', async () => {
    const brought: string[] = [];
    Element.prototype.scrollIntoView = function into() { brought.push(this.textContent ?? ''); };
    await open('new', 'easier', { write: 'refused' });
    await openHook();
    await press('Remove this link');
    expect(brought).toEqual(['That did not save.']);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('hangs the level as designed under the big ball and the easier one under the small, and nothing else under either', async () => {
    const box = await open('new', 'easier', {});
    await openHook();
    const under = (ball: string) => [...box.querySelectorAll(`.${ball} > h2`)].map((one) => one.textContent);
    expect(under('heavy')).toEqual(['As designed: Standard (B)']);
    expect(under('light')).toEqual(['One step easier, inside this drill: Easier (A)']);
  });

  it('hangs no ball over a level that is not recorded', async () => {
    const box = await open('new', 'easier', { detail: BARE });
    await openHook();
    expect(screen.getByText('No Standard level is recorded for this drill.')).toBeTruthy();
    expect(screen.getByText('No easier level is recorded for this drill.')).toBeTruthy();
    expect(box.querySelectorAll('.heavy, .light')).toHaveLength(0);
  });
});
