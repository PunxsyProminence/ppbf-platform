/**
 * @jest-environment jsdom
 */

// THE DRILL CABINET, driven through the page itself. What the opened drill, the
// forms and the gym's drills do is page.test.tsx's: both looks draw the same
// ones. This is what only the cabinet does, and that it sends nothing else.

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { drawerName, drawersInOrder } from './DrillCabinet';
import CoachDrillLibraryPage from './page';
import { LIFECYCLE_LABELS } from '@/src/lib/drillPresentation';
import { fullForm } from '@/src/testing/fullDrillForm';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));
jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: () => ({ loading: false, role: 'coach', organizationId: 'org-1', authProvider: null, accountId: 'a', mustChangePin: false }),
}));

const drill = (id: string, name: string, category: string, more: object = {}) => ({
  drill_id: id, name, category, discipline: 'boxing', difficulty: 'beginner', purpose: `What ${name} is for.`,
  standard_setup: 'On the floor.', equipment_needed: 'none', contact_level: 'none', requires_coach_authorization: false, ...more,
});
const LIBRARY = [
  drill('f-1', 'Pivot out', 'footwork', { difficulty: 'intermediate' }),
  drill('f-2', 'Circle left', 'footwork'),
  drill('d-1', 'Catch and pivot', 'defense', { contact_level: 'light_technical', requires_coach_authorization: true }),
  drill('w-1', 'Skip rope', 'warmup'),
  drill('x-1', 'Towel pull', 'grip_work'),
];
const MANY = Array.from({ length: 60 }, (_, n) => drill(`t-${n}`, `Jab ${String(n).padStart(2, '0')}`, 'technical'));

const answer = (body: unknown, ok = true, status = ok ? 200 : 500) => ({ ok, status, json: async () => body }) as Response;

function gym({ library = LIBRARY as object[] | null, readable = Infinity, refuse = '' } = {}) {
  let adopted = false;
  let reads = 0;
  const lifecycle = () => ({
    'f-1': adopted ? { state: 'operational', operational_drill_id: 'gym-1' } : { state: 'available', operational_drill_id: null },
    'f-2': { state: 'retired', operational_drill_id: 'gym-2' },
  } as Record<string, object>);
  const server = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/pilot/drills/promote' && init?.method === 'POST') {
      if (refuse) return answer({ error: refuse }, false, 409);
      adopted = true;
      return answer({ ok: true, drill: { drill_id: 'gym-1' } });
    }
    if (url.startsWith('/api/pilot/drill-library?drill_id=')) {
      const row = LIBRARY.find((one) => one.drill_id === url.split('=')[1]);
      const detail = {
        ...row, version: 1, active: true, superseded_at: null, organization_id: 'org-1', lineage_id: row?.drill_id,
        execution: 'Step.\n\nPivot.', what_good_looks_like: 'Feet under you', content_class: 'COACHING CRAFT', grounding_claim_ids: [],
        secondary_skills: [],
        scale_levels: ['A', 'B', 'C'].map((scale_level) => ({
          scale_id: scale_level, scale_level, is_starting_point: scale_level === 'B', demand_description: 'As called.', constraint_applied: '',
          contact_level: 'none', coach_watch_point: 'Feet under you?', authoring_state: 'authored',
        })),
        stop_rules: [{ stop_rule_id: 's', ordinal: 1, condition_text: 'Stop when the feet cross.', scope: 'drill_specific', rule_kind: 'technique_degradation' }], cues: [{ cue_id: 'c', cue_text: 'Turn the heel', ordinal: 1 }],
      };
      return answer({ drill: detail, lifecycle: lifecycle()[row?.drill_id ?? ''] ?? null, floor_tested: null });
    }
    if (url === '/api/pilot/drill-library') return library && (reads += 1) <= readable ? answer({ drills: library, lifecycle: lifecycle() }) : answer({}, false);
    if (url === '/api/pilot/drills' && init?.method === 'PATCH') return answer({ error: 'This drill has no cue. Add a cue first.' }, false, 409);
    if (url === '/api/pilot/drills') return answer({ items: [] });
    if (url.startsWith('/api/pilot/drills/proposals?')) return answer({ ok: true, organization_id: 'org-1', items: [] });
    return answer({}, false);
  });
  global.fetch = server as unknown as typeof fetch;
  return server;
}
const asked = (server: jest.Mock) => server.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)} ${init?.body ?? ''}`.trim());

async function openTheRoom(look: 'old' | 'new' = 'new') {
  window.localStorage.setItem('ppbf.look', look);
  render(<CoachDrillLibraryPage />);
  await waitFor(() => expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument());
}
const drawer = (name: RegExp) => within(screen.getByRole('group', { name: 'Drawers' })).getByRole('button', { name });
const table = () => screen.getByRole('region', { name: 'On the table' });
const cardNames = () => within(table()).queryAllByRole('listitem').map((item) => within(item).getByRole('button').querySelector('b')?.textContent);
const status = () => within(table()).getByRole('status');
const search = () => screen.getByRole('searchbox', { name: 'Find a drill by name' }) as HTMLInputElement;

beforeEach(() => { window.localStorage.clear(); window.history.replaceState(null, '', '/coach/drills'); });

it('is what a coach sees, and the old page is what they see once they have gone back to it', async () => {
  gym();
  window.localStorage.clear();
  const page = render(<CoachDrillLibraryPage />);
  expect(await screen.findByRole('heading', { level: 1, name: 'Drill cabinet' })).toBeInTheDocument();
  page.unmount();
  window.localStorage.setItem('ppbf.look', 'old');
  render(<CoachDrillLibraryPage />);
  expect(await screen.findByRole('button', { name: 'View drill: Pivot out' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: 'Drill Library' })).toBeInTheDocument();
  expect(document.querySelector('[data-look="new"]')).toBeNull();
});

it('files every category as a drawer with its count, a category it never met included, and lays out nothing yet', async () => {
  gym();
  await openTheRoom();
  const drawers = within(screen.getByRole('group', { name: 'Drawers' })).getAllByRole('button').map((one) => one.textContent);
  expect(drawers).toEqual(['Warm-up1 card', 'Footwork2 cards', 'Defense1 card', 'Grip work1 card']);
  expect(cardNames()).toEqual([]);
});

it('pulls a drawer: its cards by name, the drawer marked, the reader taken to them; again shuts it', async () => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  expect(cardNames()).toEqual(['Circle left', 'Pivot out']);
  expect(drawer(/Footwork/)).toHaveAttribute('aria-pressed', 'true');
  expect(status()).toHaveTextContent('Footwork: 2 cards of 5');
  expect(screen.getByRole('heading', { level: 2, name: 'Footwork' })).toHaveFocus();
  fireEvent.click(drawer(/Footwork/));
  expect(cardNames()).toEqual([]);
});

it('searches every drawer by name, and the counts on the drawers follow', async () => {
  gym();
  await openTheRoom();
  fireEvent.change(search(), { target: { value: 'PIVOT' } });
  expect(cardNames()).toEqual(['Catch and pivot', 'Pivot out']);
  expect(drawer(/Warm-up/)).toHaveTextContent('0 cards');
  fireEvent.click(drawer(/Warm-up/));
  expect(within(table()).getByText('No card in here matches that.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear it all' }));
  expect(search()).toHaveValue('');
  expect(search()).toHaveFocus();
  expect(drawer(/Warm-up/)).toHaveAttribute('aria-pressed', 'false');
});

it('narrows by the other filters too, and does not offer Category twice', async () => {
  gym();
  await openTheRoom();
  const cabinet = within(screen.getByRole('group', { name: 'The cabinet' }));
  expect(cabinet.queryByLabelText('Category')).not.toBeInTheDocument();
  for (const label of ['Discipline', 'Contact', 'Coach authorization', 'In this gym']) expect(cabinet.getByLabelText(label)).toBeInTheDocument();
  expect(cabinet.getByText('Narrow it down')).toBeInTheDocument();
  fireEvent.change(cabinet.getByLabelText('Difficulty'), { target: { value: 'intermediate' } });
  expect(cardNames()).toEqual(['Pivot out']);
  // Folded away, it still says something is on.
  expect(cabinet.getByText('Narrow it down (1 on)')).toBeInTheDocument();
});

it('says on the card what the old card said before it is opened: contact, authorization in words, and a status only when there is one', async () => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Defense/));
  const [card] = within(table()).getAllByRole('listitem');
  expect(card).toHaveTextContent('Light technical contact');
  expect(card).toHaveTextContent('▲ Coach authorization required');
  expect(card).not.toHaveTextContent('Not adopted');
  fireEvent.click(drawer(/Footwork/));
  const [circle, pivot] = within(table()).getAllByRole('listitem');
  expect(circle).toHaveTextContent('Retired in this gym');
  expect(pivot).not.toHaveTextContent(/in this gym|Not adopted|Coach authorization/);
});

it('lays a big drawer out a handful at a time, and says how many are left', async () => {
  gym({ library: MANY });
  await openTheRoom();
  fireEvent.click(drawer(/Technical/));
  expect(cardNames()).toHaveLength(24);
  fireEvent.click(screen.getByRole('button', { name: 'Lay out more (36 left)' }));
  expect(screen.getByRole('button', { name: 'Jab 24' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Lay out more (12 left)' }));
  expect(screen.getByRole('button', { name: 'Jab 48' })).toHaveFocus();
  expect(cardNames()).toHaveLength(60);
  expect(screen.queryByRole('button', { name: /Lay out more/ })).not.toBeInTheDocument();
});

it('opens a card where the cards were, and Back returns to it', async () => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  expect(await screen.findByRole('article', { name: 'Pivot out' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Circle left' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Pivot out' })).toHaveFocus());
});

it.each([
  ['pulling a drawer', () => fireEvent.click(drawer(/Defense/)), ['Catch and pivot']],
  ['its own drawer', () => fireEvent.click(drawer(/Footwork/)), ['Circle left', 'Pivot out']],
  ['searching', () => fireEvent.change(search(), { target: { value: 'circle' } }), ['Circle left']],
  ['a filter', () => fireEvent.change(document.getElementById('reference-filter-difficulty')!, { target: { value: 'beginner' } }), ['Circle left']],
])('puts an open card back when the cabinet is used: %s', async (_how, use, left) => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  await screen.findByRole('article', { name: 'Pivot out' });
  use();
  expect(screen.queryByRole('article', { name: 'Pivot out' })).not.toBeInTheDocument();
  expect(cardNames()).toEqual(left);
});

it('shuts the whole cabinet while a drill is being edited, so nothing typed can be dropped', async () => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  fireEvent.click(within(fullForm(await screen.findByRole('article', { name: 'Pivot out' }))).getByRole('button', { name: /^Edit/ }));
  expect(search()).toBeDisabled();
  expect(drawer(/Defense/)).toBeDisabled();
  expect(document.getElementById('reference-filter-difficulty')).toBeDisabled();
});

it('shuts it while a typed cue would be lost, too', async () => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Circle left' }));
  fireEvent.click(within(fullForm(await screen.findByRole('article', { name: 'Circle left' }))).getByRole('button', { name: /^Restore/ }));
  const cue = await screen.findByLabelText(/cue/i, { selector: '#restore-cues-f-2' });
  expect(search()).toBeEnabled();
  fireEvent.change(cue, { target: { value: 'Lead foot first' } });
  expect(search()).toBeDisabled();
});

it('says on the short card that the gym retired the drill, and ends the review on leaving', async () => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Circle left' }));
  const short = await screen.findByRole('article', { name: 'Circle left' });
  expect(within(short).getAllByText(LIFECYCLE_LABELS.retired)).toHaveLength(1);
  const full = fullForm(short);
  expect(within(full).getAllByText(LIFECYCLE_LABELS.retired)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  const next = await screen.findByRole('article', { name: 'Pivot out' });
  expect(within(next).queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
});

it('opens the next drill short after the cabinet itself puts one back', async () => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  const full = fullForm(await screen.findByRole('article', { name: 'Pivot out' }));
  expect(within(full).getByRole('button', { name: /^Back to the short card/ })).toBeVisible();
  // No Back: the drawer is used while the drill lies open.
  fireEvent.click(drawer(/Footwork/));
  if (!screen.queryByRole('button', { name: 'Circle left' })) fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Circle left' }));
  const next = await screen.findByRole('article', { name: 'Circle left' });
  expect(within(next).getByRole('button', { name: /^Full details and review/ })).toBeVisible();
});

it('keeps a refused promotion in sight when the coach goes back to the short card', async () => {
  gym({ refuse: 'DRILL_NAME_TAKEN' });
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  const card = fullForm(await screen.findByRole('article', { name: 'Pivot out' }));
  fireEvent.click(within(card).getByRole('button', { name: /^Promote/ }));
  await within(table()).findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: /^Back to the short card/ }));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
});

it('brings the reader to the opened card, and says there what Promote does', async () => {
  gym();
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function scrollIntoView() { scrolled.push(this.getAttribute('aria-label') ?? ''); };
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  await screen.findByRole('article', { name: 'Pivot out' });
  expect(scrolled).toContain('On the table');
  expect(within(table()).getByText(/^Promote is under Full details and review\. Promoting a drill adopts this exact version/)).toBeVisible();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

it.each([
  ['a refusal', 'DRILL_NAME_TAKEN', () => within(table()).findByRole('alert')],
  ['a notice', '', () => within(table()).findByText(/^Promoted/)],
])('shows what came of a promotion on the table: %s', async (_what, refuse, find) => {
  gym({ refuse });
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  const card = fullForm(await screen.findByRole('article', { name: 'Pivot out' }));
  const broughtIn: Element[] = [];
  Element.prototype.scrollIntoView = function scrollIntoView() { broughtIn.push(this); };
  fireEvent.click(within(card).getByRole('button', { name: /^Promote/ }));
  const words = await find();
  // On the card, after the button that made it, once, and brought into view.
  expect(card).toContainElement(words);
  const button = within(card).getAllByRole('button', { name: /^(Promote|Retire)/ })[0];
  expect(button.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(table().textContent!.split(words.textContent!)).toHaveLength(2);
  await waitFor(() => expect(broughtIn.some((one) => one.contains(words))).toBe(true));
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

it.each([
  ['under the header', { top: 40, bottom: 100 }, -152],
  ['under the phone\'s bar', { top: 560, bottom: 640 }, 52],
  ['in the clear', { top: 300, bottom: 360 }, null],
  ['in the clear, on the room\'s own sticky wall', { top: 300, bottom: 360 }, null, { top: 0, height: 660 }],
])('moves what the keyboard lands on clear of the app\'s bars: %s', async (_where, at, moved, foot: object = { top: 600, height: 60 }) => {
  gym();
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  const card = screen.getByRole('button', { name: 'Pivot out' });
  const bar = (style: string, box: object) => {
    const element = document.createElement('div');
    element.style.cssText = style;
    element.getBoundingClientRect = () => box as DOMRect;
    document.body.append(element);
    return element;
  };
  const header = bar('position: sticky', { bottom: 180, height: 180 });
  const jobs = bar('position: fixed', foot);
  window.innerHeight = 660;
  document.elementFromPoint = (_x: number, y: number) => (y < 330 ? header : jobs);
  const scroll = jest.spyOn(window, 'scrollBy').mockImplementation(() => {});
  card.getBoundingClientRect = () => at as DOMRect;
  card.matches = () => true;
  card.focus();
  await new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(done)); });
  expect(scroll.mock.calls).toEqual(moved === null ? [] : [[0, moved]]);
  // A mouse press never moves the button out from under itself.
  card.blur();
  scroll.mockClear();
  card.matches = () => false;
  card.focus();
  await new Promise((done) => { window.requestAnimationFrame(() => window.requestAnimationFrame(done)); });
  expect(scroll).not.toHaveBeenCalled();
  scroll.mockRestore();
  header.remove();
  jobs.remove();
  delete (document as Partial<Document>).elementFromPoint;
});

it('sends the server exactly what the old look sends, to browse, open and promote', async () => {
  const sent: string[][] = [];
  for (const look of ['old', 'new'] as const) {
    const server = gym();
    await openTheRoom(look);
    if (look === 'new') fireEvent.click(drawer(/Footwork/));
    fireEvent.click(screen.getByRole('button', { name: look === 'new' ? 'Pivot out' : 'View drill: Pivot out' }));
    fireEvent.click(within(fullForm(await screen.findByRole('article', { name: 'Pivot out' }))).getByRole('button', { name: /^Promote/ }));
    await screen.findByRole('button', { name: /^Retire/ });
    sent.push(asked(server).sort());
    document.body.innerHTML = '';
  }
  expect(sent[1]).toContain('POST /api/pilot/drills/promote {"reference_drill_id":"f-1"}');
  expect(sent[1]).toEqual(sent[0]);
});

it('says when the library could not be read, with no drawers and no counts made up', async () => {
  gym({ library: null });
  await openTheRoom();
  expect(within(table()).getByText('▲')).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Drawers' })).not.toBeInTheDocument();
  expect(screen.queryByText(/\d+ cards?/)).not.toBeInTheDocument();
});

it('puts focus on the page heading when Back has no cabinet to go to', async () => {
  gym({ readable: 1 });
  await openTheRoom();
  fireEvent.click(drawer(/Footwork/));
  fireEvent.click(screen.getByRole('button', { name: 'Pivot out' }));
  fireEvent.click(within(fullForm(await screen.findByRole('article', { name: 'Pivot out' }))).getByRole('button', { name: /^Promote/ }));
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Drawers' })).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Back to the reference library' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Back to the reference library' }));
  await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Drill cabinet' })).toHaveFocus());
  // A library nobody could read is not a library with nothing in it.
  expect(status()).toBeEmptyDOMElement();
});

it('keeps everything else on the page: writing a card, the gym\'s drills, what to score, and the way home', async () => {
  gym();
  await openTheRoom();
  expect(screen.getByText('Write a new card').closest('details')).toContainElement(screen.getByRole('button', { name: 'Add drill', hidden: true }));
  expect(screen.getByRole('heading', { name: 'Operational drills' })).toBeInTheDocument();
  expect(await screen.findByRole('region', { name: 'What to score' })).toHaveTextContent('The KPI lists could not be loaded.');
  expect(screen.getByRole('link', { name: /^Back to/ })).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/old look|old page/i);
});

it('names and orders drawers without losing one', () => {
  expect(drawerName('head_movement')).toBe('Head movement');
  expect(drawerName('  ')).toBe('Not filed');
  expect(drawersInOrder(['zebra', 'rest', 'warmup', 'ankle', 'rest'])).toEqual(['warmup', 'rest', 'ankle', 'zebra']);
});
