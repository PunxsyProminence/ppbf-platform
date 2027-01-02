/**
 * @jest-environment jsdom
 */

// SHADOW IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. And what only the new one has: the shadow under an answer, and the box to
// write in on the stool.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { resolveHandoff } from '@/server/pilot/shadowHandoff';
import { validateShadowRequestInEveryForm } from '@/server/pilot/shadowRequestForms';
import { PAIN_REPORT_HREF } from '@/src/shared/painReportLink';

import ShadowChatPage from './page';

const mockRouter = { replace: jest.fn(), push: jest.fn() };
const mockEntry = new URLSearchParams('context=Gym%20floor');
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, useSearchParams: () => mockEntry }));
// The server's own check of a message comes in below; the database it can ask is not part of it.
jest.mock('pg', () => ({ Pool: jest.fn(), types: { setTypeParser: jest.fn() } }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children, ...rest }: { children: ReactNode; href: string }) => <a {...rest}>{children}</a> }));

const AT = '2026-12-28T12:00:00.000Z';
const CHATS = [['c1', 'Where my jab goes', 'quick_round'], ['c2', 'Rope work', 'heavy_bag']].map(([conversationId, title, sessionType]) => ({ conversationId, title, athleteId: null, sessionType, createdAt: AT, updatedAt: AT }));
const said = (messageId: string, content: string, more: object = {}) => ({ messageId, role: 'assistant', content, responseState: 'ok', evidenceTier: null, handoff: null, createdAt: AT, citations: [], ...more });
const TALK = [
  { ...said('q', 'Where does my jab go after I throw it?'), role: 'user', responseState: null },
  said('proven', 'Back to your cheek.\n\n- The same line.\n- **No loop.**', { evidenceTier: 'PROVEN', evidenceSourceGraded: true, evidenceAlsoCites: ['EMERGING'], citations: [{ evidenceId: 'e', token: 'E1', sourceTitle: 'Footwork Manual', documentName: 'Chapter 2', excerpt: 'It returns on its own line.', studyPopulation: 'adults' }] }),
  said('emerging', 'Three rounds of rope.', { evidenceTier: 'EMERGING', evidenceSourceGraded: true }),
  said('experimental', 'Some say so.', { evidenceTier: 'EXPERIMENTAL', evidenceSourceGraded: false }),
  said('needed', 'Nobody has looked.', { evidenceTier: 'RESEARCH_NEEDED', evidenceSourceGraded: false }),
  said('ungraded', 'An older answer.'),
  said('withheld', 'That one is not for SHADOW.', { responseState: 'filtered', evidenceTier: 'PROVEN', handoff: 'Talk to your coach now.' }),
];
interface Server { role?: string; mode?: string; types?: string[]; list?: 'none' | 'fails' | 'waiting'; open?: 'fails' | object[]; chat?: object | 'lost' | 'waiting' | number; request?: object | null | 'fails'; facts?: 'fails' | 'waiting' | object[]; capabilities?: 'waiting'; rating?: 'kept' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const never = new Promise(() => {});
    if (url.includes('/auth/session')) return answer({ authenticated: true, role: server.role ?? 'coach' });
    if (url.includes('/shadow/capabilities')) return server.capabilities ? never : answer({ capabilities: { mode: server.mode ?? 'scoped', allowedSessionTypes: server.types ?? ['quick_round', 'heavy_bag'] } });
    if (url.includes('/shadow/sessions/')) return server.open === 'fails' ? answer({}, 500) : init?.method === 'GET' || !init?.method ? answer({ success: true, messages: server.open ?? TALK }) : answer({ success: true });
    if (url.includes('/shadow/sessions')) return server.list === 'waiting' ? never : server.list === 'fails' ? answer({}, 500) : answer({ success: true, conversations: server.list ? [] : CHATS });
    if (url.includes('/shadow/chat')) {
      if (server.chat === 'waiting') return never;
      if (server.chat === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (typeof server.chat === 'number') return answer({ error: 'That cannot be answered.' }, server.chat);
      return answer({ success: true, state: 'ok', response: 'Keep it short.', messageId: 'm9', conversationId: 'c1', tier: 'quick_round', profileTier: 'gold', modelUsed: 'scout-1', evidenceTier: 'EXPERIMENTAL', evidenceSourceGraded: false, citations: [], ...server.chat }, (server.chat as { status?: number } | undefined)?.status);
    }
    if (url.includes('/shadow/models')) return answer({ success: true, models: { a: { displayName: 'Scout one', available: true, tier: 'quick' }, b: { displayName: 'Heavy two', available: false, tier: 'heavy' } } });
    if (url.includes('/shadow/feedback')) return answer({ ok: true }, server.rating === 'kept' ? 200 : 500);
    if (url.includes('/shadow/research-requirements')) return answer({ ok: true, items: [], next_cursor: null });
    if (url.includes('/shadow/data')) return server.request === 'fails' ? answer({}, 500) : answer({ ok: true, request: server.request ?? null });
    if (url.includes('/shadow/memory')) return server.facts === 'waiting' ? never : server.facts === 'fails' ? answer({ error: 'x' }, 500) : answer({ success: true, facts: server.facts ?? [] });
    return answer({ ok: true });
  }) as unknown as typeof fetch;
  const { container } = render(<ShadowChatPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const ask = async () => { fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'And if he ducks?' } }); await press('Ask SHADOW'); };

/** Every word with the kind of part it stands in, every control and how it stands, every notice and tag, in the order of the page. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent.replace(/\d\d:\d\d:\d\d/, 'then')}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, summary, [tabindex]')].map((one) => [
    one.tagName, one.getAttribute('role'), one.getAttribute('aria-label') ?? one.textContent?.replace(/\d\d:\d\d:\d\d/g, 'then'), one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'), one.getAttribute('aria-pressed'),
    (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).maxLength, one.getAttribute('aria-describedby')?.replace(/m-[\da-f-]{36}/, '').replace(/\W/g, ''),
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .stamp, [role="alert"], [role="status"], [role="log"], [aria-live], [title], section')].map((one) => `${one.tagName} ${one.getAttribute('role')} ${one.getAttribute('aria-live')} ${one.getAttribute('aria-label')} ${one.getAttribute('title')} ${(one.textContent ?? '').length}`);
  return { words, offers, notices, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => { window.localStorage.clear(); Element.prototype.scrollIntoView = jest.fn(); });
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['a coach', {}, 'P COACH'],
    ['an athlete', { role: 'athlete' }, 'P What would you like to ask?'],
    ['a parent with quick answers only', { role: 'parent', types: ['quick_round'] }, 'P Your past chats.'],
    ['the office', { role: 'admin', mode: 'master' }, 'H1 ARCHITECT'],
    ['the platform', { role: 'platform_owner', mode: 'omega' }, 'H1 OMEGA'],
    ['no saved chats', { list: 'none' }, 'P No saved sessions yet.'],
    ['saved chats on their way', { list: 'waiting' }, 'P Loading saved sessions...'],
    ['saved chats that failed', { list: 'fails' }, 'P Saved sessions could not be loaded.'],
    ['a role the chat refuses', { role: 'board' }, 'P You are still signed in — return to your dashboard or sign out.'],
    ['the room still opening', { capabilities: 'waiting' }, 'H1 Opening SHADOW'],
    ['remembered facts that failed', { facts: 'fails' }, 'P SHADOW\'s remembered facts could not be read.'],
    ['remembered facts on their way', { facts: 'waiting' }, 'P Checking SHADOW\'s remembered facts…'],
  ] as [string, Server, string][])('to %s', async (_who, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it('with a saved chat opened again: every grade, source, refusal and hand-over', async () => {
    const seen = await bothWays({}, () => press(/^Where my jab goes/));
    for (const line of ['Strongest source', 'Emerging', 'It returns on its own line.', 'Not answered', 'Talk to someone about this', 'Talk to your coach now.', 'Did this help?']) expect(seen.words.some((one) => one.includes(line))).toBe(true);
    expect(seen.asked.filter((one) => one.includes('/sessions/c1'))).toHaveLength(1);
  });
  it('with a saved chat that would not open', async () => {
    expect((await bothWays({ open: 'fails' }, () => press(/^Where my jab goes/))).words.join()).toContain('Your current chat was left unchanged.');
  });

  it.each([
    ['answered', {}, 'P Keep it short.'],
    ['answered with no evidence behind it', { evidenceNotice: 'NO_VERIFIED_EVIDENCE', evidenceTier: 'RESEARCH_NEEDED' }, 'P Not filed as research yet.'],
    ['answered with the lookup down', { evidenceNotice: 'EVIDENCE_RETRIEVAL_UNAVAILABLE' }, 'P Evidence lookup temporarily unavailable -- graded without it.'],
    ['withheld', { state: 'filtered', handoff: 'Tell a coach.' }, 'SPAN Not answered'],
    ['degraded', { state: 'degraded' }, 'SPAN SHADOW could not answer'],
    ['refused', 403, 'P That cannot be answered.'],
    ['lost', 'lost', 'P SHADOW could not be reached. No answer was shown.'],
    ['on its way', 'waiting', 'P Working on your '],
  ] as [string, Server['chat'], string][])('with a question that is %s', async (_how, chat, says) => {
    const seen = await bothWays({ chat }, ask);
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.includes('/shadow/chat'))).toHaveLength(1);
  });

  it('with a rating that was not saved, and one with a reason', async () => {
    const seen = await bothWays({}, async () => { await ask(); await press('Yes'); await press('Not yet'); await press('Unclear'); });
    expect(seen.words.join()).toContain('SHADOW could not record that feedback.');
    expect(seen.offers.some((one) => one.startsWith('BUTTON||Unclear') && one.includes('|true|'))).toBe(true);
  });
  it('with a full session chosen, and a chat being renamed and another deleted', async () => {
    const seen = await bothWays({}, async () => { await press('Full session'); await press('Rename'); await press('Delete'); });
    expect(seen.words).toContain('LABEL Finish in background');
    expect(seen.words).toContain('BUTTON Confirm delete');
  });
  it.each([
    ['waiting', { requestId: 'r', status: 'pending', requestedAt: AT }, 'asking again would not make it'],
    ['declined', { requestId: 'r', status: 'denied', requestedAt: AT }, 'Your last request was reviewed and declined.'],
    ['done', { requestId: 'r', status: 'completed', requestedAt: AT }, 'which is kept for two years.'],
  ])('with a request to clear their history that is %s', async (_how, request, says) => {
    expect((await bothWays({ request })).words.join()).toContain(says);
  });
  it('with a request that could not be checked: nothing is offered and nothing claimed', async () => {
    expect((await bothWays({ request: 'fails' })).words.join()).not.toMatch(/history to be cleared|You have asked/);
  });
  it('with a person asking for their history to be cleared: the same words, and nothing sent until they send it', async () => {
    const seen = await bothWays({}, () => press('Ask for my history to be cleared'));
    expect(seen.words.join()).toContain('It is a request, not a deletion');
    expect(seen.asked.filter((one) => one.startsWith('POST') && one.includes('/shadow/data'))).toHaveLength(0);
  });
});

describe('the corner', () => {
  const card = (text: string) => screen.getByText(text).closest('[data-paper].card, .card')?.className ?? 'no card';

  it('lets an answer throw a shadow only as deep as the grade it names in words', async () => {
    await open('new', {});
    await press(/^Where my jab goes/);
    expect(card('Back to your cheek.')).toContain('proven');
    expect(card('Three rounds of rope.')).toContain('emerging');
    expect(card('Some say so.')).toContain('experimental');
    expect(card('Nobody has looked.')).toContain('flat');
    // No grade in words, no shadow: an older answer, and one that was withheld whatever the server graded it.
    expect(card('An older answer.')).toContain('flat');
    expect(card('That one is not for SHADOW.')).toBe('card flat');
    expect(screen.getByText('Proven:').closest('li')?.className).toContain('proven');
  });

  it('keeps the box and its button on the stool, and after the talk for a keyboard', async () => {
    const box = await open('new', {});
    const stool = box.querySelector('.stool');
    expect(stool?.contains(screen.getByLabelText('Your question'))).toBe(true);
    expect(stool?.contains(screen.getByRole('button', { name: 'Ask SHADOW' }))).toBe(true);
    expect(stool!.compareDocumentPosition(screen.getByRole('log')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('brings what is said into sight, and stays where the reader is when an answer is only rated', async () => {
    await open('new', { chat: {} });
    await ask();
    const moved = Element.prototype.scrollIntoView as jest.Mock;
    expect((moved.mock.contexts.at(-1) as HTMLElement).textContent).toContain('Keep it short.');
    const before = moved.mock.calls.length;
    await press('Yes');
    expect(moved.mock.calls).toHaveLength(before);
  });

  it('has nothing of its own in the old look', async () => {
    const box = await open('old', {});
    expect(box.querySelector('.stool, .card, .tape, .canvas, .towel, [data-paper]')).toBeNull();
    expect(screen.getByRole('log').className).toContain('max-h-[550px]');
  });
});

// Nobody may have to look for the words that send them to a person. jsdom has no sizes, so what is held here is what the
// page goes to and that the box to write in lets go; how much of it is in sight was measured in a browser.
describe('an answer that hands somebody over to a person, or that was not given', () => {
  const URGENT = 'Stop now and tell somebody.';
  const HAND = 'Bring this to your coach directly.';
  const LONG = `${'A long answer. '.repeat(90)}\n\nThe end of it.`;
  let tall = { row: 0, part: 0 };
  let sizes: jest.SpyInstance;
  beforeEach(() => {
    sizes = jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function size(this: HTMLElement) {
      return this.classList.contains('said') ? tall.row : this.classList.contains('turned') ? tall.part : 0;
    });
  });
  afterEach(() => { sizes.mockRestore(); document.documentElement.removeAttribute('data-bar-away'); document.querySelector('header[data-session-bar]')?.remove(); });
  const went = () => {
    const moved = Element.prototype.scrollIntoView as jest.Mock;
    const to = moved.mock.contexts.at(-1) as HTMLElement;
    return { part: to.className.includes('turned'), says: to.textContent ?? '', block: (moved.mock.calls.at(-1) as [ScrollIntoViewOptions])[0].block, times: moved.mock.calls.length };
  };
  const stool = () => screen.getByLabelText('Your question').closest('.stool')?.className;

  const live = (chat: object): [Server, () => Promise<void>] => [{ chat }, ask];
  const reopened = (more: object): [Server, () => Promise<void>] => [{ open: [TALK[0], TALK[2], TALK[0], said('last', LONG, more)] }, () => press(/^Where my jab goes/)];
  it.each([
    ['live, under a long answer', ...live({ response: LONG, handoff: HAND }), HAND],
    ['live, when it was only not answered', ...live({ state: 'filtered', response: LONG }), 'Not answered'],
    ['live, when SHADOW could not answer', ...live({ state: 'degraded', response: LONG }), 'SHADOW could not answer'],
    ['reopened, under a long answer', ...reopened({ handoff: HAND }), HAND],
    ['reopened, when it was only not answered', ...reopened({ responseState: 'filtered' }), 'Not answered'],
  ])('%s: the page goes to that part of a card that does not fit, and the box lets go', async (_how, server, then, says) => {
    tall = { row: 2000, part: 200 };
    await open('new', server);
    await then();
    expect(went()).toMatchObject({ part: true, block: 'end' });
    expect(went().says).toContain(says);
    expect(went().says).not.toContain('A long answer.');
    expect(stool()).toBe('stool letGo');
  });

  /** The words of the card that was gone to, in the order they stand in and a screen reader gets them. */
  const inOrder = (...words: string[]) => {
    const at = words.map((one) => went().says.indexOf(one));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  };

  it.each([
    ['live', ...live({ state: 'filtered', response: LONG, handoff: HAND })],
    ['reopened', ...reopened({ responseState: 'filtered', handoff: HAND })],
    ['the line for an emergency', ...live({ state: 'filtered', response: `Potential emergency: ${LONG}`, handoff: HAND })],
  ])('%s, with no answer given: the page goes to the top of the card, where that part now stands, and the box lets go', async (how, server, then) => {
    tall = { row: 2000, part: 200 };
    await open('new', server);
    await then();
    expect(went()).toMatchObject({ part: false, block: 'start' });
    expect(went().says).toContain(HAND);
    if (how === 'the line for an emergency') inOrder('Potential emergency', 'Not answered', 'Talk to someone about this', HAND);
    else inOrder('Talk to someone about this', HAND, 'A long answer.', 'Not answered');
    expect(stool()).toBe('stool letGo');
    // And it is brought back there when the app's bar comes or goes.
    const { times } = went();
    document.documentElement.setAttribute('data-bar-away', '');
    await settle();
    expect(went()).toMatchObject({ part: false, block: 'start', times: times + 1 });
  });

  it.each(['old', 'new'] as const)('in the %s look is gone to again when the same chat is opened a second time', async (look) => {
    await open(look, { open: [TALK[0], said('last', URGENT, { responseState: 'filtered', handoff: HAND })] });
    await press(/^Where my jab goes/);
    expect(went().says).toContain(HAND);
    await press(/^New chat/);
    expect(screen.queryByText(HAND)).toBeNull();
    const { times } = went();
    await press(/^Where my jab goes/);
    expect(went().times).toBeGreaterThan(times);
    expect(went().says).toContain(HAND);
  });

  it('is shown whole when it fits, and from its first line when even that part does not', async () => {
    tall = { row: 300, part: 200 };
    await open('new', { chat: { state: 'filtered', response: URGENT, handoff: HAND } });
    await ask();
    expect(went()).toMatchObject({ part: false, block: 'nearest' });
    expect(went().says).toContain(URGENT);
    await open('new', { chat: { response: LONG, handoff: HAND } });
    tall = { row: 2000, part: 1500 };
    await ask();
    expect(went()).toMatchObject({ part: true, block: 'start' });
  });

  it('in the old look too, goes to the card and not past it when no answer was given', async () => {
    // The app's bar stays over the top of this look: the card stops clear of it, however tall it is.
    const bar = document.body.appendChild(document.createElement('header'));
    bar.setAttribute('data-session-bar', '');
    Object.defineProperty(bar, 'offsetHeight', { value: 256 });
    await open('old', { chat: { state: 'filtered', response: URGENT, handoff: HAND } });
    await ask();
    expect(went().block).toBe('start');
    expect(((Element.prototype.scrollIntoView as jest.Mock).mock.contexts.at(-1) as HTMLElement).style.scrollMarginTop).toBe('270px');
    inOrder('Talk to someone about this', HAND, URGENT);
    // Under an answer, or with nobody to go to, it goes to the end of the talk as before.
    for (const chat of [{ response: URGENT, handoff: HAND }, { state: 'filtered', response: URGENT }]) {
      await open('old', { chat });
      await ask();
      expect(went()).toMatchObject({ says: '', block: undefined });
    }
  });

  it.each(['old', 'new'] as const)('in the %s look stays where the reader is when they say whether it helped', async (look) => {
    await open(look, { rating: 'kept', chat: { state: 'filtered', response: URGENT, handoff: HAND } });
    await ask();
    const { times } = went();
    await press('Yes');
    expect(screen.getByText('Feedback recorded.')).toBeTruthy();
    expect(went().times).toBe(times);
  });

  it('is kept in sight while the bar over the page comes and goes, until the reader moves', async () => {
    tall = { row: 2000, part: 200 };
    await open('new', { chat: { response: LONG, handoff: HAND } });
    await ask();
    const { times } = went();
    document.documentElement.setAttribute('data-bar-away', '');
    await settle();
    expect(went()).toMatchObject({ part: true, block: 'end', times: times + 1 });
    fireEvent.wheel(window);
    document.documentElement.removeAttribute('data-bar-away');
    await settle();
    expect(went().times).toBe(times + 1);
  });

  it('gives the box back with the next question, and an answer to it is read from its first line', async () => {
    tall = { row: 2000, part: 200 };
    const server: Server = { chat: { response: LONG, handoff: HAND } };
    const box = await open('new', server);
    await ask();
    expect(stool()).toBe('stool letGo');
    server.chat = { response: LONG, messageId: 'm10' };
    await ask();
    expect(went()).toMatchObject({ part: false, block: 'start' });
    expect(stool()).toBe('stool');
    expect(box.querySelectorAll('.turned')).toHaveLength(1);
  });

  it('has a sheet that lets the box go: then, while somebody says what was wrong, and over a phone\'s keyboard', () => {
    const sheet = readFileSync(path.join(__dirname, 'RingCorner.module.css'), 'utf8');
    expect(sheet).toContain('.stool.letGo, .canvas:has(.talk form) .stool { position: relative; bottom: auto; }');
    expect(sheet).toContain('@media (max-height: 560px) and (max-width: 639px) { .stool { position: relative; bottom: auto; } }');
    expect(sheet).toMatch(/\.turned \{ scroll-margin-block: calc\(var\(--bar-now, var\(--bar\)\) \+ 14px\)/);
  });
  it('opens that form in the talk, where the sheet looks for it', async () => {
    const box = await open('new', {});
    await ask();
    expect(box.querySelector('.canvas:has(.talk form) .stool')).toBeNull();
    await press('Not yet');
    expect(box.querySelector('.canvas:has(.talk form) .stool')).not.toBeNull();
  });
});

// A child who wrote about hurting themselves must meet the person to talk to before the line that says there is no answer.
// Under a real answer the block stays where it was, for everybody (OD-2026-10-10-007).
describe.each(['old', 'new'] as const)('where "Talk to someone about this" stands, in the %s look', (look) => {
  const WORDS = 'No verified evidence is loaded.';
  const HAND = 'Bring this to your coach directly.';
  const ways: [string, (state: string, handoff: string | null) => [Server, () => Promise<void>]][] = [
    ['live', (state, handoff) => [{ chat: { state, response: WORDS, handoff: handoff ?? undefined } }, ask]],
    ['opened again', (state, handoff) => [{ open: [TALK[0], said('last', WORDS, { responseState: state, handoff })] }, () => press(/^Where my jab goes/)]],
  ];
  const cases = ways.flatMap(([way, how]) => ['athlete', 'parent', 'coach', 'admin'].map((role) => [way, role, how] as const));

  it.each(cases)('%s, to %s: above the words when no answer was given, under them when one was, and once', async (way, role, how) => {
    // "Could not answer" comes live only: such a reply is not saved.
    const states = [['filtered', true], ['ok', false], ...(way === 'live' ? [['degraded', true]] : [])] as [string, boolean][];
    for (const [state, first] of states) {
      const [server, then] = how(state, HAND);
      await open(look, { ...server, role });
      screen.getByLabelText('Your question').focus();
      await then();
      const log = screen.getByRole('log');
      expect(screen.getAllByText('Talk to someone about this')).toHaveLength(1);
      const block = screen.getAllByText(HAND);
      expect(block).toHaveLength(1);
      const words = screen.getByText(WORDS);
      expect(Boolean(block[0].compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(first);
      // Read out as part of the talk, in that order, and nobody's place on the page is taken from them.
      expect(log.contains(block[0]) && log.contains(words)).toBe(true);
      expect(document.activeElement).toBe(screen.getByLabelText('Your question'));
    }
  });

  // What chat/route.ts sends with its 400, from the same two functions.
  const refusal = (message: string) => {
    const { topic, error } = validateShadowRequestInEveryForm(message, 'athlete', 'org');
    return { status: 400, success: false, state: 'filtered', response: error, error, handoff: resolveHandoff({ requiresHumanReview: true, topic }) };
  };
  it.each([
    ['I burn myself and it hurts', 'Personal pain', true],
    ['I took too many pills and I have a headache', 'Potential emergency', false],
  ])('refused, "%s": the block comes with it, above the words, but under the line for an emergency, and the page goes to the top of that card', async (message, words, first) => {
    const chat = refusal(message);
    await open(look, { role: 'athlete', chat });
    await ask();
    const [line, block] = [screen.getByText(new RegExp(`^${words}`)), screen.getByText('Talk to someone about this')];
    expect(line.textContent).toBe(chat.response);
    expect(screen.getAllByText(chat.handoff as string)).toHaveLength(1);
    expect(Boolean(block.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(first);
    expect(((Element.prototype.scrollIntoView as jest.Mock).mock.contexts.at(-1) as HTMLElement).textContent).toContain(chat.response);
  });

  it.each(ways)('%s: an answer not given that names nobody has no such block', async (_way, how) => {
    const [server, then] = how('filtered', null);
    await open(look, server);
    await then();
    expect(screen.getByText('Not answered')).toBeTruthy();
    expect(screen.queryByText('Talk to someone about this')).toBeNull();
  });
});

// 8305327945, 8305580218: the pain report, one tap from the answer to an athlete's own pain. Who gets it is the server's to
// say (chat/route.test.ts); the page draws it where the person to talk to is named, and sends nothing.
describe('"Tell my coach"', () => {
  const HAND = 'Bring this to your coach directly.';
  const LINE = 'Opens the pain report. Nothing is sent until you save it.';
  const PAIN = 'Personal pain, injury, and treatment questions require evaluation.';
  const refused = { status: 400, success: false, state: 'filtered', response: PAIN, handoff: HAND, offerPainReport: true };
  const button = () => screen.queryByRole('link', { name: 'Tell my coach' });

  it('says and offers the same in both looks', async () => {
    const seen = await bothWays({ role: 'athlete', chat: refused }, ask);
    expect(seen.words).toEqual(expect.arrayContaining(['A Tell my coach', `P ${LINE}`]));
  });

  describe.each(['old', 'new'] as const)('in the %s look', (look) => {
    it.each([
      ['a refusal', refused],
      ['an answer', { handoff: HAND, offerPainReport: true }],
      ['no answer', { state: 'degraded', response: 'SHADOW could not answer.', handoff: HAND, offerPainReport: true }],
    ])('stands in "Talk to someone about this", under the server\'s sentence, with %s', async (_what, chat) => {
      await open(look, { role: 'athlete', chat });
      await ask();
      const link = button()!;
      const block = screen.getByText('Talk to someone about this').parentElement!;
      expect([...block.querySelectorAll('p, a')].map((one) => one.textContent)).toEqual([HAND, 'Tell my coach', LINE]);
      // A link a keyboard reaches, in the size of the app's own targets, read out with the line under it.
      expect(link.tabIndex).toBe(0);
      expect(link.className).toContain('min-h-[var(--tap)]');
      expect(document.getElementById(link.getAttribute('aria-describedby')!)?.textContent).toBe(LINE);
    });

    it('takes no word of the message along, keeps none, and sends nothing', async () => {
      await open(look, { role: 'athlete', chat: refused });
      const before = { ...window.localStorage };
      await ask();
      const sent = asked.length;
      expect(button()!.getAttribute('href')).toBe(PAIN_REPORT_HREF);
      expect(PAIN_REPORT_HREF).toBe('/athlete/dashboard?tab=my-dashboard&report=pain');
      button()!.addEventListener('click', (event) => event.preventDefault());
      fireEvent.click(button()!);
      await settle();
      expect(asked).toHaveLength(sent);
      expect({ ...window.localStorage }).toEqual(before);
      expect(window.sessionStorage).toHaveLength(0);
    });

    it('is not there when the server did not send it, nor in a saved chat opened again', async () => {
      await open(look, { role: 'athlete', chat: { ...refused, offerPainReport: undefined } });
      await ask();
      expect(screen.getByText(HAND)).toBeTruthy();
      expect(button()).toBeNull();
      await open(look, { role: 'athlete', open: [TALK[0], said('last', PAIN, { responseState: 'filtered', handoff: HAND })] });
      await press(/^Where my jab goes/);
      expect(screen.getByText(HAND)).toBeTruthy();
      expect(button()).toBeNull();
    });
  });
});
