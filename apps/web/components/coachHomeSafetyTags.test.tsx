/**
 * @jest-environment jsdom
 */

// Holds and restrictions on the coach's home, through the page itself and in both looks: who carries the tag, what
// the strip says in every state, and that an old or a failed answer never looks like nobody on a hold. The rules are
// the class screen's own (useSafetyTags.ts); what they do there is sessionSafetyTags.test.tsx's.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';

import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';
import { resetSaveQueueForTests } from '@/src/lib/saveQueue';
import CoachWorkspace from './CoachWorkspace';
import { LOOK_KEY } from './look/looks';
import { TAGS_WAIT_MS } from './useSafetyTags';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const NOW = Date.parse('2027-01-04T22:18:00Z');
const at = (ms = 0) => formatGymTimeOfDay(NOW + ms)!;
const person = (athlete_id: string, full_name: string) => ({ athlete_id, full_name });
const ROSTER = [person('a1', 'Ada Sample'), person('a2', 'Ben Sample'), person('a3', 'Cy Sample')];
const EVERYONE = ['a1', 'a2', 'a3', 'new'];

type Tags = { held: unknown; restricted: unknown; covered: unknown } | 'refused' | 'hangs' | Promise<unknown>;
const tags = (held: unknown = [], restricted: unknown = [], covered: unknown = EVERYONE) => ({ held, restricted, covered });
const server = { tags: tags() as Tags, floor: [] as typeof ROSTER, sent: [] as string[] };
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  window.localStorage.clear();
  resetSaveQueueForTests();
  createPersistentRoleSession('coach');
  Object.assign(server, { tags: tags(), floor: [ROSTER[0]], sent: [] });
  global.fetch = jest.fn(async (input: unknown) => {
    const url = String(input);
    server.sent.push(url);
    if (url.endsWith('/coach/safety-tags')) {
      if (server.tags === 'hangs') return new Promise<Response>(() => {});
      if (server.tags instanceof Promise) return answer(await server.tags);
      return server.tags === 'refused' ? answer({ error: 'x' }, 500) : answer(server.tags);
    }
    if (url.endsWith('/auth/session')) return answer({ authenticated: true, account_id: 'me' });
    if (url.includes('/athletes/list')) return answer({ items: ROSTER });
    if (url.includes('/coach/attendance-today')) return answer({ ok: true, covered: EVERYONE, marks: [] });
    if (url.endsWith('/session-scripts/runs')) return answer({ run: null });
    if (url.includes('/scheduler')) return answer({ classes: [], registrations: [], attendance: [] });
    if (url.includes('/on-the-floor/classes')) return answer({ ok: true, read_at: '2027-01-04T22:18:00Z', classes: [], rounds: [] });
    if (url.endsWith('/on-the-floor')) return answer({ ok: true, day: '2027-01-04', athletes: server.floor });
    if (url.includes('/escalations')) return answer({ escalations: [] });
    return answer({ items: [], queue: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); jest.useRealTimers(); });

const settle = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const strip = () => screen.getByRole('group', { name: 'Who must not spar or have contact' });
const names = () => [...document.querySelectorAll('.cb-tag, .tag')].map((one) => one.getAttribute('aria-label'));
/** What the eye gets: every face of a tag, as the old look's card has one for Here and one for not here. */
const faces = (name: string) => [...document.querySelectorAll('.cb-tag, .tag')].filter((one) => one.getAttribute('aria-label')?.startsWith(name)).flatMap((one) => {
  const sides = [...one.querySelectorAll('.cb-tag__front, .cb-tag__back')];
  return (sides.length ? sides : [one]).map((side) => side.textContent);
});
const tagReads = () => server.sent.filter((one) => one.endsWith('/coach/safety-tags')).length;

const CHECKING = 'Checking training holds and medical restrictions…';
const SEE = ' See Athlete safety.';
const checked = (ms = 0) => `Training holds and medical restrictions checked at ${at(ms)} for everyone on the gym's roster.${SEE}`;

describe.each(['old', 'new'] as const)('the coach home in the %s look', (look) => {
  async function open() {
    if (look === 'old') window.localStorage.setItem(LOOK_KEY, 'old');
    const view = render(<CoachWorkspace />);
    await settle(50);
    expect(document.querySelector('.slate') !== null).toBe(look === 'new');
    return view;
  }
  /** Whatever it says, the link stays: an injury with no hold has no tag. */
  function says(text: string, failed = false) {
    expect(strip()).toHaveTextContent(text);
    expect(strip().textContent?.trim()).toBe(text);
    expect(within(strip()).getByRole('link', { name: 'See Athlete safety' })).toHaveAttribute('href', '/coach/athlete-safety');
    expect(within(strip()).queryByRole('alert') !== null).toBe(failed);
    expect(strip()).not.toHaveTextContent(/not on this board yet|signed up|marked here/);
  }

  it('everyone it draws has the tag: here, not here, and here but not on the roster', async () => {
    server.floor = [ROSTER[0], person('new', 'Nia New')];
    server.tags = tags(['a1', 'a2'], ['a1', 'new']);
    await open();
    expect(names()).toEqual([
      'Ada Sample, Here, No sparring, Training hold, your call', 'Nia New, Here, No sparring',
      'Ben Sample, No mark yet, Training hold, your call', 'Cy Sample, No mark yet',
    ]);
    // The same words on the tag itself, on whichever face is showing.
    expect(faces('Ada Sample')).toHaveLength(look === 'old' ? 2 : 1);
    for (const face of faces('Ada Sample')) expect(face).toMatch(/▲\u00a0No sparring.*‖\u00a0Training hold, your call/);
    for (const face of faces('Nia New')) expect(face).toContain('▲\u00a0No sparring');
    for (const face of faces('Ben Sample')) expect(face).toContain('‖\u00a0Training hold, your call');
    for (const face of faces('Cy Sample')) expect(face).not.toMatch(/sparring|hold/i);
    says(checked());
  });

  it('a hold with no open notice, as after an acknowledge, keeps its tag; once lifted it goes at the next read', async () => {
    server.tags = tags(['a1']);
    await open();
    expect(names()[0]).toBe('Ada Sample, Here, Training hold, your call');
    server.tags = tags();
    await settle(30_000);
    expect(names()[0]).toBe('Ada Sample, Here');
    says(checked(30_000));
  });

  it('while nothing is read yet it says "Checking"; an answer that never comes is a failure after ten seconds', async () => {
    server.tags = 'hangs';
    await open();
    says(CHECKING + SEE);
    expect(names()[0]).toBe('Ada Sample, Here');
    await settle(TAGS_WAIT_MS);
    says(`Holds and medical restrictions could not be checked just now. That does not mean nobody is on one. Check before contact.${SEE}`, true);
    expect(names()).toEqual(['Ada Sample, Here', 'Ben Sample, No mark yet', 'Cy Sample, No mark yet'].map((one) => `${one}, Holds and restrictions not read`));
  });

  it.each([
    ['the holds', tags('unreadable', ['a2']), 'Holds', ['Ada Sample, Here, Holds not read', 'Ben Sample, No mark yet, No sparring, Holds not read']],
    ['the restrictions', tags(['a2'], 'unreadable'), 'Medical restrictions', ['Ada Sample, Here, Restrictions not read', 'Ben Sample, No mark yet, Training hold, your call, Restrictions not read']],
  ])('%s alone could not be read: said, and the other list still shows', async (_which, body, what, labels) => {
    server.tags = body;
    await open();
    says(`${what} could not be checked just now. That does not mean nobody is on one. Check before contact.${SEE}`, true);
    expect(names().slice(0, 2)).toEqual(labels);
  });

  it('a later failure keeps the last tags with their time, and the next good read clears it', async () => {
    server.tags = tags(['a1']);
    await open();
    server.tags = 'refused';
    await settle(120_000);
    says(`Holds and medical restrictions could not be checked just now. That does not mean nobody is on one. The tags here are from ${at()}.${SEE}`, true);
    expect(names()[0]).toMatch(/^Ada Sample, Here, Training hold, your call/);
    server.tags = tags();
    await settle(30_000);
    says(checked(150_000));
  });

  it('back in view it reads at once', async () => {
    await open();
    await settle(5_000);
    const before = tagReads();
    act(() => { window.dispatchEvent(new Event('focus')); });
    await settle();
    expect(tagReads()).toBe(before + 1);
  });

  it('after a night asleep, last night\'s time never stands while the new read is out', async () => {
    await open();
    const shown = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await settle(30_000);
    says(checked());
    jest.setSystemTime(NOW + 12 * 3_600_000);
    server.tags = 'hangs';
    shown.mockRestore();
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    says(CHECKING + SEE);
    await settle(TAGS_WAIT_MS);
    expect(strip()).toHaveTextContent('Holds and medical restrictions could not be checked just now.');
    for (const label of names()) expect(label).toContain('Holds and restrictions not read');
  });

  it("an answer asked for before the tablet slept and landing after it is not today's", async () => {
    await open();
    let lands: (body: unknown) => void = () => {};
    server.tags = new Promise((resolve) => { lands = resolve; });
    await settle(30_000);
    jest.setSystemTime(NOW + 12 * 3_600_000);
    await act(async () => { lands(tags()); await jest.advanceTimersByTimeAsync(0); });
    expect(strip()).toHaveTextContent('Holds and medical restrictions could not be checked just now.');
    expect(strip()).toHaveTextContent(`The tags here are from ${at()}.`);
    for (const label of names()) expect(label).toContain('Holds and restrictions not read');
  });

  it('a read on time keeps the line as it is: no "Checking" every thirty seconds', async () => {
    await open();
    server.tags = 'hangs';
    await settle(30_500);
    says(checked());
  });

  it('someone new on the floor: "Checking" until they are read, and they are never drawn as clear', async () => {
    server.tags = tags([], [], ['a1', 'a2', 'a3']);
    await open();
    await settle(119_000);
    server.floor = [ROSTER[0], person('new', 'Nia New')];
    server.tags = 'hangs';
    await settle(1_500);
    says(CHECKING + SEE);
    expect(names()).toContain('Nia New, Here, Holds and restrictions not read');
    server.tags = tags(['new']);
    await settle(30_000);
    expect(names()).toContain('Nia New, Here, Training hold, your call');
  });

  // The server answers for the gym's live athletes; this page still draws whoever was on the roster when it opened.
  it('someone taken off the roster since the page opened is shown as not read, never as clear', async () => {
    server.tags = tags(['a2']);
    await open();
    server.tags = tags([], [], ['a1', 'a3']);
    await settle(30_000);
    expect(names()).toEqual(['Ada Sample, Here', 'Ben Sample, No mark yet, Holds and restrictions not read', 'Cy Sample, No mark yet']);
  });

  it('a sign-out takes every tag off at once', async () => {
    server.tags = tags(['a1'], ['a2']);
    await open();
    server.tags = 'hangs';
    act(() => { clearRoleSession(); });
    await settle();
    expect(names().join()).not.toMatch(/Training hold|No sparring/);
    says(CHECKING + SEE);
  });

  it('whatever the answer carries besides ids is not on the page', async () => {
    server.tags = { ...tags(['a1']), reason_category: 'Concussion', note: 'left wrist', expires_at: '2027-02-03' } as Tags;
    const { container } = await open();
    for (const why of ['Concussion', 'left wrist', '2027-02-03']) expect(container.innerHTML).not.toContain(why);
  });
});
