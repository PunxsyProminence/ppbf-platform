/**
 * @jest-environment jsdom
 */

// THE SUGGESTION BOX IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, marks, notices and requests, in the same order, for the same people. page.test.tsx holds what the page
// promises and runs on the new look; here is that the new look says and does no more and no less than the old one.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import FeedbackTriagePage from './page';

let mockLetsIn: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, ...gate }: { children: ReactNode }) => { mockLetsIn.push(gate); return children; },
}));

type Slip = Record<string, unknown>;
const slip = (submission_id: string, body: string | null, more: Slip = {}): Slip => ({
  submission_id, organization_id: 'org-1', submitted_by_role: 'athlete', submitter_name: 'Maya Alvarez', kind: 'bug', body, route: 'product', triage_status: 'new', triage_note: null, created_at: '2026-08-01T12:00:00.000Z', ...more,
});
const HURT = 'someone at the gym keeps hurting me and im scared to come back';
const urgent = (id: string, body: string | null, more: Slip = {}) => slip(id, body, { route: 'safeguarding', kind: 'other', ...more });
const OPEN = [
  urgent('hurt', HURT),
  urgent('again', 'i do not want to be here', { triage_status: 'triaged', triage_note: 'Added Aug 1, 2026 by Maya:\nCalled.\n\nAdded Aug 2, 2026 by Maya:\nMet.' }),
  slip('bug', 'the page loses my place', { submitted_by_role: 'coach', submitter_name: null }),
  slip('idea', 'line one\n\nline two', { kind: 'idea', triage_status: 'planned' }),
];
const CLOSED = [slip('beeps', 'it beeps twice', { triage_status: 'done', triage_note: 'fixed' }), urgent('old', 'a closed one', { triage_status: 'declined' })];
const queue = (items: Slip[] = OPEN, closed: Slip[] = CLOSED, closed_more = false) => ({ scope: 'organization', items, closed, closed_more });
const ACROSS = { scope: 'platform', items: [
  urgent('there', null, { submitter_name: undefined, organization_name: 'Demo Gym' }),
  urgent('nowhere', '', { submitter_name: undefined }),
  slip('far', 'an idea', { submitter_name: undefined, organization_name: 'Demo Gym' }),
] };

type Answer = object | 'refused' | 'fails' | 'lost' | 'waiting';
/** What each read says, one after another; the last one again after that. And what a save says. */
interface Server { reads?: Answer[]; save?: Answer }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', { reads = [queue()], save = 'saved' as unknown as Answer }: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  mockLetsIn = [];
  let read = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method} ${url} ${String(init?.credentials)} ${String(init?.body)}`);
    const how = url.endsWith('/list') ? reads[Math.min(read++, reads.length - 1)] : save;
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    if (typeof how === 'object') return answer(how);
    const sent = JSON.parse(String(init?.body)) as { triage_status: string; triage_note: string };
    return answer({ updated: true, submission: { triage_status: sent.triage_status, triage_note: sent.triage_note ? `Added Aug 3, 2026 by Maya:\n${sent.triage_note}` : null } });
  }) as unknown as typeof fetch;
  const { container } = render(<FeedbackTriagePage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const choose = (id: string, status: string) => fireEvent.change(screen.getByLabelText(`Status for submission ${id}`), { target: { value: status } });
const type = (id: string, words: string) => fireEvent.change(screen.getByLabelText(`Add a note for submission ${id}`), { target: { value: words } });

/** Every word with the part it stands in, every control with all a screen reader is told of it, every mark and notice, and what was asked. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const says = (one: Element) => [...one.attributes].filter(({ name }) => !['class', 'style'].includes(name)).map(({ name, value }) => `${name}=${value}`).sort().join(' ');
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, option')].map((one) => `${one.tagName} ${says(one)} ${(one as HTMLInputElement).value} ${one.textContent}`);
  const marks = [...box.querySelectorAll('.badge, .alert, [role]')].map((one) => `${one.className.replace(/ mt-\S+/, '').match(/badge[\w -]*|alert[\w -]*/)?.[0] ?? ''} ${one.getAttribute('role')} ${one.textContent}`);
  const slips = [...box.querySelectorAll('article')].map((one) => one.textContent);
  return { words, offers, marks, slips, asked: [...asked], letsIn: mockLetsIn.at(-1), focused: document.activeElement?.id };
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
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['slips to read', {}, 'H2 2 submissions need a person today'],
    ['one that needs a person', { reads: [queue([OPEN[0]], [])] }, 'H2 1 submission needs a person today'],
    ['none that needs a person', { reads: [queue(OPEN.slice(2), [])] }, 'H2 Bugs, frustrations and ideas'],
    ['only closed ones', { reads: [queue([])] }, 'P No open reports.'],
    ['nothing sent yet', { reads: [queue([], [])] }, 'P Nobody has sent anything yet.'],
    ['a list that failed', { reads: ['fails'] }, 'P Unable to load submissions.'],
    ['a list that was refused', { reads: ['refused'] }, 'P That cannot be done.'],
    ['a list that never came', { reads: ['lost'] }, 'P Unable to load submissions.'],
    ['an answer without its lists', { reads: [{ scope: 'organization' }] }, 'P Unable to load submissions.'],
    ['every gym, for the platform owner', { reads: [ACROSS] }, 'SPAN Demo Gym'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['POST /api/pilot/feedback/list include {"queue":true,"limit":100}']);
    // The same people, and nobody else, whatever it is drawn on.
    expect(seen.letsIn).toEqual({ allowedRoles: ['admin', 'platform_owner'] });
    if (server.reads?.some((one) => typeof one === 'string')) expect(seen.words.join()).not.toMatch(/Nobody has sent|No open reports/);
  });

  // The one place the new look says more than the old, which says nothing at all here: a shut box says something by itself.
  it('with the list on its way: the same, and that it is loading', async () => {
    const [old, tin] = [told(await open('old', { reads: ['waiting'] })), told(await open('new', { reads: ['waiting'] }))];
    expect(old.words).toContain('H1 Feedback Triage');
    expect(tin.words.filter((one) => one !== 'P Loading…')).toEqual(old.words);
    expect(tin.words).toHaveLength(old.words.length + 1);
    expect(tin.marks).toEqual([...old.marks, ' status Loading…']);
    expect({ ...tin, words: [], marks: [] }).toEqual({ ...old, words: [], marks: [] });
    expect(tin.asked).toEqual(['POST /api/pilot/feedback/list include {"queue":true,"limit":100}']);
    expect(tin.letsIn).toEqual({ allowedRoles: ['admin', 'platform_owner'] });
    expect(tin.words.join()).not.toMatch(/Nobody has sent|No open reports/);
  });

  it('with "Show closed" pressed, and more of them than it shows', async () => {
    const seen = await bothWays({ reads: [queue(OPEN, CLOSED, true)] }, () => press('Show closed'));
    expect(seen.slips).toHaveLength(6);
    expect(seen.words).toContain('BUTTON Hide closed');
    expect(seen.words.join()).toContain('Older closed reports are not shown here.');
  });

  it.each([
    ['saved', 'saved', 'Marked done.'],
    ['saved with no row in the answer', {}, 'Marked done.'],
    ['refused', 'refused', 'That cannot be done.'],
    ['for one no longer there', { updated: false }, 'That submission is no longer in this gym’s queue, so nothing was changed.'],
    ['lost', 'lost', 'Not known whether this was saved. The list was read again: this report reads new. Your note is kept.'],
    ['a failure of the server', 'fails', 'Not known whether this was saved. The list was read again: this report reads new. Your note is kept.'],
  ] as [string, Answer, string][])('with a slip marked done that is %s', async (_how, save, says) => {
    const seen = await bothWays({ save }, async () => { choose('hurt', 'done'); type('hurt', 'Called home.'); await press('Save Triage'); });
    expect(seen.marks).toContain(` status ${says}`);
    expect(seen.asked.filter((one) => one.includes('/triage'))).toEqual(['POST /api/pilot/feedback/triage include {"submission_id":"hurt","triage_status":"done","triage_note":"Called home."}']);
  });

  it('with a save on its way: pressed twice, sent once', async () => {
    const seen = await bothWays({ save: 'waiting' }, async () => { await press('Save Triage'); await press('Saving…'); });
    expect(seen.asked.filter((one) => one.includes('/triage'))).toHaveLength(1);
  });

  // A save whose answer is lost reads the list again; what that second read says is what these are about.
  const again = async () => { choose('bug', 'planned'); type('bug', 'Kept words.'); await press('Save Triage', 1); };
  it('with a slip somebody else moved: it asks which, and saves nothing until told', async () => {
    const moved = queue([{ ...OPEN[0], triage_status: 'planned' }, ...OPEN.slice(1)]);
    const seen = await bothWays({ reads: [queue(), moved], save: 'lost' }, async () => { choose('hurt', 'triaged'); await again(); await press('Save Triage'); });
    expect(seen.focused).toBe('moved-hurt');
    expect(seen.marks.join()).toContain(' alert This report was marked planned while you were here. You chose triaged.');
    expect(seen.asked.filter((one) => one.includes('/triage'))).toHaveLength(1);
  });

  it('with a note typed on a slip that is no longer in the list, put away', async () => {
    const gone = { reads: [queue(), queue([OPEN[0]], [])], save: 'lost' as const };
    expect((await bothWays(gone, again)).marks.join()).toContain('alert alert--warning status ▲No longer in the list');
    expect((await bothWays(gone, async () => { await again(); await press('Put away'); })).words.join()).not.toContain('No longer in the list');
  });

  it('with a list that cannot be read a second time: the last one stays, and says so', async () => {
    const seen = await bothWays({ reads: [queue(), 'fails'], save: 'lost' }, again);
    expect(seen.slips).toHaveLength(4);
    expect(seen.words.join()).toContain('so this count is from the last list that could be read.');
  });
});

describe('the box and its slips', () => {
  const lid = (box: HTMLElement) => box.querySelector('header')?.getAttribute('data-lid');
  const first = (box: HTMLElement) => [...box.querySelectorAll('article')].map((one) => one.className.split(' ').slice(1).join(' '));

  const css = readFileSync(path.join(__dirname, 'SuggestionBox.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\("[^"]*"\)/g, '');

  it('is shut until a list has come out of it, and locked only when none could be read', async () => {
    expect(lid(await open('new', { reads: ['waiting'] }))).toBe('waiting');
    expect(screen.getByText('Loading…')).toBeTruthy();
    // No lock while there is no answer: a lock is how a refusal looks.
    expect(css).toMatch(/\.box\[data-lid='waiting'\]::after \{ content: none; \}/);
    expect(css).toMatch(/\.box:is\(\[data-lid='shut'\], \[data-lid='waiting'\]\)::before \{\s*background:/);
    for (const how of ['fails', 'lost', 'refused'] as const) {
      expect(lid(await open('new', { reads: [how] }))).toBe('shut');
      expect(screen.queryByText('Loading…')).toBeNull();
    }
    expect(lid(await open('new', {}))).toBe('up');
    expect(lid(await open('new', { reads: [queue([], [])] }))).toBe('up');
  });

  it('says in words, on its front, that it could not be read', async () => {
    const box = await open('new', { reads: ['fails'] });
    expect(within(box.querySelector('header')!).getByRole('alert').textContent).toContain('Unable to load submissions.');
  });

  it('frames the ones a person must read, before all the rest, and puts nothing open on the spike', async () => {
    const box = await open('new', {});
    expect(first(box)).toEqual(['person worked', 'person worked', 'plain worked', 'plain worked']);
    await press('Show closed');
    expect(first(box).slice(4)).toEqual(['plain worked spiked', 'person worked spiked']);
    choose('old', 'new');
    await press('Save Triage', 5);
    expect(first(box)[5]).toBe('person worked');
    expect(within(box.querySelectorAll('article')[5] as HTMLElement).getByText(/a person must read this/)).toBeTruthy();
  });

  it('gives the platform owner slips with no work ticket', async () => {
    expect(first(await open('new', { reads: [ACROSS] }))).toEqual(['person', 'person', 'plain']);
  });

  it('hides nothing by its stylesheet: no slip is shut away, cut off or laid over another', () => {
    expect(css).not.toMatch(/display:\s*none|visibility:|opacity:|overflow:|max-height:|line-clamp|text-overflow|position:\s*(?:fixed|sticky)|(?<![-\w])margin[\w-]*:[^;]*-\d{3}/);
  });

  it('spends little on a phone before what a child wrote, so the words start no lower than they did in the old look', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 620px)'));
    /** The top and the bottom of a padding, or one length, in pixels. */
    const px = (rule: string, what: string, sides = 1) => {
      const [top, side = top, bottom = top] = phone.match(new RegExp(`\\n {4}${rule} \\{[^}]*?(?<![-\\w])${what}: ([^;]+);`))![1].split(' ').map(parseFloat);
      return sides === 2 ? top + bottom : sides === 0 ? side : top;
    };
    const air = px('\\.room', 'padding') + px('\\.box', '--up') + px('\\.box', 'padding', 2) + 2 * px('\\.room', 'gap')
      + px('\\.today', 'padding', 2) + px('\\.flag', 'padding', 2) + 2 * px('\\.slip', 'row-gap');
    // Measured at 320 to 620 wide: with 92 the words start at or above where the old look has them; with 144 they were 111 below.
    expect(air).toBeLessThanOrEqual(92);
    // The room's word stands on the lid, not on a line of its own.
    expect(phone).toMatch(/\.box\.box > p:first-child \{ position: absolute;/);
  });
});
