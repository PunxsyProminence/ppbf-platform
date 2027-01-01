/**
 * @jest-environment jsdom
 */

// THE FILM LIBRARY IN BOTH LOOKS, through its two pages (issue #3131): one server, two drawings, the same words,
// controls, tags and requests, in the same order. It is film of children, so what is held, waiting, taken back or kept
// private says so in the same words, and no tin looks as if it could be opened or played.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import VideoLibraryPage from './library/page';
import CoachVideoPublicationsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
let mockSession: { accountId: string | null; loading: boolean };
jest.mock('@/components/usePilotSession', () => ({ usePilotSession: () => mockSession }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude, round three of three';
const pub = (id: string, status: string, checks: string, more: object = {}) => ({
  publication_id: id, video_session_id: `v-${id}`, athlete_id: 'a1', submitted_by_account_id: 'coach-1', publication_type: 'research_library',
  title: `Film ${id}`, description: `About ${id}.`, status, compliance_check_status: checks, created_at: '2026-12-01T00:00:00.000Z', ...more,
});
const PUBS = [
  pub('mine', 'draft', 'pending'), pub('theirs', 'draft', 'pending', { submitted_by_account_id: 'coach-2' }), pub('waiting', 'pending_review', 'pending'),
  pub('ready', 'approved', 'passed', { title: LONG }), pub('ready-theirs', 'approved', 'passed', { submitted_by_account_id: 'coach-2' }),
  pub('withdrawn', 'approved', 'passed', { consent_withdrawn: true }), pub('kept', 'approved', 'passed', { publication_type: 'private_archive' }),
  pub('hand', 'pending_review', 'manual_review'), pub('failed', 'rejected', 'failed'), pub('old', 'archived', 'passed'), pub('back', 'retracted', 'passed'),
  pub('out', 'published', 'passed'), pub('kept-out', 'published', 'passed', { publication_type: 'private_archive' }),
];
const clip = (id: string, more: object = {}) => ({ video_session_id: id, title: `Clip ${id}`, athlete_id: 'a1', status: 'ready', created_at: '2026-11-01T00:00:00.000Z', ...more });
const CLIPS = [clip('one'), clip('held', { status: 'quarantined' }), clip('nobody', { athlete_id: null })];
const shelf = (n: number, more: object = {}) => ({ library_id: `l${n}`, publication_id: `p${n}`, video_session_id: `v${n}`, title: `Shelf ${n}`, description: `About ${n}.`, tags: ['jab'], view_count: 37, published_at: '2026-10-01T15:00:00.000Z', ...more });

type Read = object[] | 'fails' | 'lost' | 'waiting';
type Write = 'saved' | 'refused' | 'lost' | 'waiting';
interface Server { pubs?: Read; again?: Read; clips?: Read; more?: boolean; older?: Read; write?: Write; shelf?: (url: URL) => Read }
let asked: string[] = [];
let broughtUp: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server, Page: () => ReactNode = CoachVideoPublicationsPage) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  broughtUp = [];
  let wrote = false;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    // The app's bar asks who is signed in; that is not the page's.
    if (url.endsWith('/auth/session')) return Promise.resolve({ ok: false, status: 401, json: async () => ({}) });
    asked.push(`${init?.method ?? 'GET'} ${url} ${init?.credentials} ${JSON.stringify(init?.headers)} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read, more = {}) => {
      if (what === 'waiting') return new Promise(() => {});
      if (what === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return what === 'fails' ? answer({}, 500) : answer({ items: what, ...more });
    };
    if (init?.method === 'POST') {
      wrote = true;
      const how = server.write ?? 'saved';
      return how === 'saved' ? answer({ ok: true }) : how === 'refused' ? answer({ error: 'The gym cannot send this one out.' }, 409) : read(how);
    }
    if (url.includes('/publications/library')) return read((server.shelf ?? (() => [shelf(1)]))(new URL(url, 'http://gym')));
    if (url.includes('/publications/create')) return read((wrote && server.again) || server.pubs || PUBS);
    if (url.includes('before_at=')) return read(server.older ?? [clip('older')], { has_more: false });
    if (url.includes('/video/list')) return read(server.clips ?? CLIPS, { has_more: server.more ?? false });
    return answer({}, 500);
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = (name: string, nth = 0) => async () => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const newOne = press('+ New Publication');
const fill = async () => {
  const [video, type] = [...document.querySelectorAll('select')];
  fireEvent.change(video, { target: { value: 'one' } });
  fireEvent.change(screen.getByPlaceholderText('Publication title...'), { target: { value: 'Slips' } });
  fireEvent.change(screen.getByPlaceholderText('Publication description...'), { target: { value: 'Head off the line.' } });
  fireEvent.change(type, { target: { value: 'public_coaching' } });
  fireEvent.change(screen.getByPlaceholderText('technique, footwork, defense'), { target: { value: 'slips, , head' } });
};

/** Every word with the kind of part it stands in, every control, every tag, the gate and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, option')].map((one) => [
    one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.getAttribute('aria-disabled'),
  ].join('|'));
  const tags = [...box.querySelectorAll('.badge')].map((one) => `${one.className} ${one.textContent}`);
  return { words, offers, tags, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
/** The page taken through the same steps in both looks, and compared after each. */
async function bothWays(server: Server, steps: (() => Promise<void>)[] = [], Page?: () => ReactNode) {
  const run = async (look: 'old' | 'new') => {
    const box = await open(look, server, Page);
    expect(box.querySelector('.room') !== null).toBe(true); // the shell's own, in both
    expect(box.querySelector('.top') !== null).toBe(look === 'new');
    const seen = [told(box)];
    for (const step of steps) { await step(); seen.push(told(box)); }
    return seen;
  };
  const old = await run('old');
  expect(await run('new')).toEqual(old);
  return old.at(-1) as ReturnType<typeof told>;
}

beforeEach(() => {
  window.localStorage.clear();
  mockSession = { accountId: 'coach-1', loading: false };
  Element.prototype.scrollIntoView = function sight(this: Element) { broughtUp.push(this.textContent ?? ''); };
});
afterEach(() => { cleanup(); delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView; });

describe('the lending counter says, offers and asks for what the old page does', () => {
  it('with a clip in every state it can be in', async () => {
    const seen = await bothWays({});
    expect(seen.gate).toBe('coach');
    expect(seen.tags).toHaveLength(26);
    expect(seen.words).toEqual(expect.arrayContaining([
      `P ${LONG}`, "P This athlete's media consent has been withdrawn, so this cannot be published.", 'P Waiting on an organization admin to record a compliance check.',
      'P Another coach submitted this one, so only they or an organization admin can publish it.', 'P A Private Archive. It stays off the research library, so there is nothing to publish.',
      "P Retracted from distribution: the athlete's media consent was withdrawn or narrowed to photos only, or an organization admin retracted it. An admin can reopen it for a fresh review; that review and the publish check consent again.",
    ]));
    // One draft of this coach's to submit, and one cleared clip of this coach's to publish: nothing else can be sent on.
    expect(seen.offers.filter((one) => /Submit|Publish/.test(one))).toEqual(['BUTTON|Submit for review||||' + '|false|', 'BUTTON|Publish||||' + '|false|']);
    expect(seen.asked).toHaveLength(2);
  });

  it('before it is known who is signed in: nobody is offered anything', async () => {
    mockSession = { accountId: null, loading: true };
    const seen = await bothWays({});
    expect(seen.words).toContain('P A draft.');
    expect(seen.offers.filter((one) => /Submit|Publish\|/.test(one))).toEqual([]);
  });

  it.each<[string, Server, string]>([
    ['nothing published yet', { pubs: [] }, 'P No publications yet.'],
    ['a list that failed', { pubs: 'fails' }, 'H2 unavailable'],
    ['no answer at all', { pubs: 'lost', clips: 'lost' }, 'P Failed to fetch'],
  ])('with %s', async (_what, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it.each<[string, Server, string]>([
    ['clips to pick from', {}, 'OPTION Clip one'],
    ['no clip to pick', { clips: [] }, 'P No videos linked to an athlete yet. Upload footage with an athlete on it from Video Analysis.'],
    ['a clip list that failed', { clips: 'fails' }, 'P The video list could not be read, so this cannot say whether any footage is ready to publish.'],
    ['none ready among the newest', { clips: [clip('held', { status: 'quarantined' })], more: true }, 'P None of the newest 1 videos is ready with an athlete on it. Show older to look further back.'],
  ])('with a new one begun, and %s', async (_what, server, says) => {
    const seen = await bothWays(server, [newOne]);
    expect(seen.words.some((one) => one.startsWith(says))).toBe(true);
    expect(seen.offers.join()).not.toMatch(/Clip held|Clip nobody/);
  });

  it.each<[string, Read, string]>([['older clips', [clip('older')], 'OPTION Clip older'], ['older clips that failed', 'fails', 'P Could not load older videos.'], ['older clips on their way', 'waiting', 'BUTTON Loading…']])('with %s', async (_what, older, says) => {
    expect((await bothWays({ more: true, older }, [newOne, press('Show older')])).words).toContain(says);
  });

  it.each<[Write, string]>([['saved', 'BUTTON + New Publication'], ['refused', 'P The gym cannot send this one out.'], ['lost', 'P Failed to fetch'], ['waiting', 'BUTTON Create Publication']])('with a new one that is %s', async (write, says) => {
    const seen = await bothWays({ write }, [newOne, fill, press('Create Publication')]);
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual([
      'POST /api/pilot/publications/create include {"Content-Type":"application/json"} {"video_session_id":"one","athlete_id":"a1","publication_type":"public_coaching","title":"Slips","description":"Head off the line.","tags":["slips"," head"]}',
    ]);
  });

  it('with a new one that says nothing: it is not sent', async () => {
    const seen = await bothWays({}, [newOne, press('Create Publication')]);
    expect(seen.words).toContain('P Please select video and enter title');
    expect(seen.asked.some((one) => one.startsWith('POST'))).toBe(false);
  });

  it.each<[string, Write, Read | undefined, string]>([
    ['Submit for review', 'saved', [pub('mine', 'pending_review', 'pending')], 'P Waiting on an organization admin to record a compliance check.'],
    ['Submit for review', 'refused', undefined, 'P The gym cannot send this one out.'],
    ['Submit for review', 'lost', 'lost', 'H2 unavailable'],
    ['Submit for review', 'waiting', undefined, 'BUTTON Submitting...'],
    ['Publish', 'saved', [pub('ready', 'published', 'passed')], 'P Published to the research library.'],
    ['Publish', 'saved', 'fails', 'H2 unavailable'],
    ['Publish', 'refused', [pub('ready', 'approved', 'passed', { consent_withdrawn: true })], "P This athlete's media consent has been withdrawn, so this cannot be published."],
    ['Publish', 'lost', undefined, 'P Failed to fetch'],
    ['Publish', 'waiting', undefined, 'BUTTON Publishing...'],
  ])('with %s that is %s', async (button, write, again, says) => {
    const seen = await bothWays({ write, again }, [press(button)]);
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual([
      button === 'Publish'
        ? 'POST /api/pilot/publications/publish include {"Content-Type":"application/json"} {"publication_id":"ready","video_session_id":"v-ready"}'
        : 'POST /api/pilot/publications/submit include {"Content-Type":"application/json"} {"publication_id":"mine"}',
    ]);
  });
});

describe('the shelves say, offer and ask for what the old page does', () => {
  const both = (server: Server, steps?: (() => Promise<void>)[]) => bothWays(server, steps, VideoLibraryPage);
  const pick = (tag: string) => async () => { fireEvent.change(screen.getByLabelText('Tag'), { target: { value: tag } }); await settle(); };
  const many = Array.from({ length: 21 }, (_, i) => shelf(i));

  it.each<[string, Server, string]>([
    ['clips on them', { shelf: () => [shelf(1, { title: LONG }), shelf(2, { description: null, tags: null })] }, `H2 ${LONG}`],
    ['none yet', { shelf: () => [] }, 'P No published clips yet.'],
    ['a read that failed', { shelf: () => 'fails' }, 'P The library could not be loaded. Reload and try again.'],
    ['a read with no answer', { shelf: () => 'lost' }, 'P The library could not be loaded. Reload and try again.'],
    ['the read still out', { shelf: () => 'waiting' }, 'P Loading…'],
  ])('with %s', async (_what, server, says) => {
    const seen = await both(server);
    expect(seen.gate).toBe('coach,admin,athlete');
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/publications/library?limit=21&offset=0 include undefined ']);
    expect(seen.words.join()).not.toMatch(/37|view/);
  });

  it('with the next page, the one before, and the end of them', async () => {
    const seen = await both({ shelf: (url) => (url.searchParams.get('offset') === '0' ? many : []) }, [press('Next'), press('Previous'), press('Next')]);
    expect(seen.words).toContain('P No more clips.');
    expect(seen.asked).toHaveLength(4);
  });

  it('with one tag asked for, and none under it', async () => {
    const seen = await both({ shelf: (url) => (url.searchParams.get('tags') ? [] : [shelf(1)]) }, [pick('jab')]);
    expect(seen.words).toContain('P No published clips with this tag.');
    expect(seen.asked.at(-1)).toContain('limit=21&offset=0&tags=jab');
  });
});

describe('the tins', () => {
  const tins = () => [...document.querySelectorAll('.tin')];

  it('are all strapped but the one that is on the library\'s shelf', async () => {
    await open('new', {});
    expect(tins()).toHaveLength(PUBS.length);
    expect(tins().filter((tin) => !tin.classList.contains('strapped')).map((tin) => tin.querySelector('.title')?.textContent)).toEqual(['Film out']);
  });

  it('are strapped again when a re-read says the film was taken back', async () => {
    await open('new', { pubs: [pub('out', 'published', 'passed'), pub('mine', 'draft', 'pending')], again: [pub('out', 'retracted', 'passed')] });
    expect(tins().map((tin) => tin.classList.contains('strapped'))).toEqual([false, true]);
    await press('Submit for review')();
    expect(tins().map((tin) => tin.classList.contains('strapped'))).toEqual([true]);
    expect(tins()[0].textContent).toContain('Retracted from distribution');
  });

  it.each([['counter', CoachVideoPublicationsPage], ['shelves', VideoLibraryPage]])('show no picture and nothing to play: %s', async (_what, Page) => {
    const box = await open('new', {}, Page);
    expect(box.querySelectorAll('.label').length).toBeGreaterThan(0);
    expect(box.querySelector('video, img, picture, canvas, iframe, [href*="v1"], [style*="url"]')).toBeNull();
    for (const drawn of box.querySelectorAll('svg')) expect([drawn.getAttribute('aria-hidden'), drawn.textContent]).toEqual(['true', '']);
  });
});

describe('what the new counter adds to the old page', () => {
  it('says Loading while a list is still out, never that there is nothing', async () => {
    const box = await open('new', { pubs: 'waiting', clips: 'waiting' });
    await newOne();
    expect(box.textContent).not.toMatch(/No publications yet|No videos linked|Publications \(/);
    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Publications' })).toBeTruthy();
  });

  it('brings each refusal into sight, the same one twice too, and says it out loud', async () => {
    await open('new', { write: 'refused' });
    expect(broughtUp).toEqual([]);
    await press('Publish')();
    await press('Publish')();
    expect(broughtUp).toEqual(['The gym cannot send this one out.', 'The gym cannot send this one out.']);
    expect(screen.getByRole('alert').textContent).toBe('The gym cannot send this one out.');
  });

  it('ties each label to its field', async () => {
    await open('new', {});
    await newOne();
    expect(['Select Video', 'Title', 'Description', 'Publication Type', 'Tags (comma-separated)'].map((label) => screen.getByLabelText(label).tagName)).toEqual(['SELECT', 'INPUT', 'TEXTAREA', 'SELECT', 'INPUT']);
  });

  it('brings a field the keyboard comes back to clear of the bar, and moves nothing under a finger', async () => {
    await open('new', {});
    await newOne();
    const words = screen.getByLabelText('Description');
    fireEvent.focus(words);
    fireEvent.click(words);
    fireEvent.keyUp(words, { key: 'a' });
    expect(broughtUp).toHaveLength(0);
    fireEvent.keyUp(words, { key: 'Tab' });
    expect(broughtUp).toHaveLength(1);
  });

  it('leaves none of itself on a device that keeps the old look', async () => {
    const box = await open('old', {});
    await newOne();
    expect(box.querySelector('.top, .counter, .tin, .card, .side, .slip, .handstamp, [data-paper], label[for]')).toBeNull();
    expect(box.querySelectorAll('.mat-leather').length).toBeGreaterThan(PUBS.length);
  });

  it('keeps the keyboard clear of the bars at both ends, and draws nothing that sticks', () => {
    const sheet = readFileSync(path.join(__dirname, 'FilmLibrary.module.css'), 'utf8');
    expect(sheet).toContain('.room :is(a, button, input, select, textarea, .refused) { scroll-margin-block: min(280px, 60vh) min(130px, 20vh); }');
    expect(sheet).not.toMatch(/position: (?:sticky|fixed)/);
  });
});
