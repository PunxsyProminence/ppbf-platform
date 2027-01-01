/**
 * @jest-environment jsdom
 */

// Holds and restrictions on the class screen before anyone taps (OPEN-1): who carries the tag, that the next
// refresh shows one after an athlete's or a parent's own check-in, what is said when it could not be checked,
// and that nothing says why and nothing is blocked. The list's other behaviour is sessionRunPresence.test.tsx's.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import CoachClassPage from '@/app/coach/class/page';
import { createPersistentRoleSession } from '@/components/roleSession';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';
import { prepareSaveQueue, RESEND_MS, resetSaveQueueForTests } from '@/src/lib/saveQueue';
import { LOOK_KEY } from './look/looks';
import SessionRunPresence from './SessionRunPresence';
import { TAGS_WAIT_MS } from './useSafetyTags';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useSearchParams: () => new URLSearchParams() }));
jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const NOW = Date.parse('2027-01-04T22:18:00Z');
const at = (ms = 0) => formatGymTimeOfDay(NOW + ms)!;
const ADA = { athlete_id: 'a1', full_name: 'Ada Sample' };
const BEN = { athlete_id: 'a2', full_name: 'Ben Sample' };
const CY = { athlete_id: 'a3', full_name: 'Cy Sample' };
const RUN = { organization_id: 'o', run_id: 'r1', script_id: null, script_version: null, activity_id: null, delivered_by_account_id: 'me', delivered_on: '2027-01-04', athletes_present: null, blocks_completed: null, reset_protocol_used: false, deviation_note: '', what_worked: '', what_did_not: '', created_at: '2027-01-04T22:00:00Z', run_state: 'in_progress', started_at: '2027-01-04T22:00:00Z', ended_at: null, current_block_id: null, paused_at: null, paused_seconds: 0, show_on_wall: false, class_id: 'class-1', class_cancelled: false, class_title: 'Youth boxing', elapsed_seconds: 1080, is_paused: false };

type Tags = { held: unknown; restricted: unknown } | 'refused' | 'hangs' | 'offline' | Promise<Response>;
const server = {
  tags: { held: [], restricted: [] } as Tags,
  /** athlete id to how they were marked Present on the class register. */
  register: {} as Record<string, string>,
  present: [] as typeof ADA[],
  gym: [ADA, BEN, CY],
  sent: [] as string[],
  /** The next taps whose answer is lost: the mark landed, or the send never arrived. */
  lost: [] as Array<'answer' | 'send'>,
  /** Whether the page learns who is signed in, which is what lets a tap be kept and sent again. */
  known: false,
};
const answer = (body: unknown, status = 200) => {
  const response = { ok: status < 400, status, json: async () => body, clone: () => response };
  return response as unknown as Response;
};

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  window.localStorage.clear();
  resetSaveQueueForTests();
  createPersistentRoleSession('coach');
  Object.assign(server, { tags: { held: [], restricted: [] }, register: {}, present: [], gym: [ADA, BEN, CY], sent: [], lost: [], known: false });
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    server.sent.push(`${method} ${url}`);
    if (url.endsWith('/auth/session')) return answer(server.known ? { authenticated: true, account_id: 'me' } : {});
    if (url.endsWith('/safety-tags')) {
      if (server.tags instanceof Promise) return server.tags;
      if (server.tags === 'offline') throw new TypeError('Failed to fetch');
      if (server.tags === 'hangs') return new Promise<Response>(() => {});
      return server.tags === 'refused' ? answer({ error: 'x' }, 500) : answer(server.tags);
    }
    if (url.endsWith('/athletes') && method === 'POST') {
      const { athlete_id } = JSON.parse(String(init?.body)) as { athlete_id: string };
      const lost = server.lost.shift();
      if (lost === 'send') throw new TypeError('Failed to fetch');
      server.present = [...server.present, server.gym.find((one) => one.athlete_id === athlete_id)!];
      if (lost === 'answer') throw new TypeError('Failed to fetch');
      return answer({ outcome: 'marked', hold_warning: null, restriction_note: null });
    }
    if (url.endsWith('/athletes')) return answer({ present: server.present.map((one) => ({ ...one, marked_at: '2027-01-04T22:05:00Z' })), gym: server.gym });
    if (url.includes('/api/pilot/scheduler')) {
      return answer({ ok: true, classes: [{ class_id: 'class-1' }], attendance: Object.entries(server.register).map(([athlete_id, method_]) => ({ attendance_id: `at-${athlete_id}`, class_id: 'class-1', athlete_id, status: 'present', method: method_ })) });
    }
    if (/\/runs($|\?(?!finish))/.test(url)) return answer(url.includes('classes=') ? { classes: [] } : { run: RUN });
    if (url.endsWith('/timer')) return answer({ timer: null, revision: '1' });
    if (url.includes('/pain-reports')) return answer({ ok: true, windowDays: 7, truncated: false, count: 0, painReports: [] });
    return url.includes('/gym-tvs') ? answer({ tvs: [] }) : answer({ items: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); jest.useRealTimers(); });

const settle = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const list = (classId: string | null = 'class-1') => <SessionRunPresence runId="r1" tied={classId !== null} classId={classId} />;
async function show(classId: string | null = 'class-1') {
  const view = render(list(classId));
  await settle();
  return view;
}
const row = (name: string) => screen.getAllByRole('listitem').find((one) => one.querySelector('.font-semibold')?.textContent === name)!;
const tag = (name: string, words = 'Training hold, your call') => within(row(name)).queryByRole('group', { name: `${words}: ${name}.` });
const tagReads = () => server.sent.filter((one) => one.endsWith('/safety-tags')).length;

const CHECKED = `Training holds and medical restrictions checked at ${at()} for everyone signed up, checked in or marked here.`;
const NOT_CHECKED = /could not be checked/;

describe('the tag is there before anyone taps', () => {
  test('signed up, checked in by themselves or a parent, or marked here: each carries it, and nobody else does', async () => {
    server.present = [CY];
    server.register = { a2: 'self' };
    server.tags = { held: ['a1', 'a2', 'a3'], restricted: [] };
    server.gym = [ADA, BEN, CY, { athlete_id: 'a4', full_name: 'Dee Sample' }];
    await show();
    for (const name of ['Ada Sample', 'Ben Sample', 'Cy Sample']) expect(tag(name)).toBeInTheDocument();
    expect(within(row('Dee Sample')).queryByRole('group')).toBeNull();
    expect(row('Ben Sample')).toHaveTextContent('Present on the class register, via self check-in. Not marked here yet.');
    expect(screen.getByText(CHECKED)).toBeInTheDocument();
    expect(screen.queryByText(/not read/)).toBeNull();
    // Read, never written: no tap was needed.
    expect(server.sent.filter((one) => !one.startsWith('GET'))).toEqual([]);
  });

  test('a medical restriction is "No sparring"; both show side by side', async () => {
    server.tags = { held: ['a1'], restricted: ['a1', 'a2'] };
    await show();
    expect(tag('Ada Sample')).toBeInTheDocument();
    expect(tag('Ada Sample', 'No sparring')).toBeInTheDocument();
    expect(tag('Ben Sample', 'No sparring')).toBeInTheDocument();
    expect(tag('Ben Sample')).toBeNull();
  });

  test('it blocks nothing: the button works, and its description is the tag', async () => {
    server.tags = { held: ['a1'], restricted: ['a1'] };
    await show();
    const button = screen.getByRole('button', { name: 'Mark here Ada Sample' });
    expect(button).toBeEnabled();
    expect(button).toHaveAccessibleDescription('▲ No sparring Ada Sample ‖ Training hold, your call Ada Sample');
    const before = tagReads();
    fireEvent.click(button);
    await settle();
    expect(server.sent).toContain('POST /api/pilot/session-scripts/runs/r1/athletes');
    expect(within(row('Ada Sample')).getByRole('button', { pressed: true })).toBeEnabled();
    expect(tag('Ada Sample')).toBeInTheDocument();
    // Someone joined the list, so it is read again.
    expect(tagReads()).toBe(before + 1);
  });

  // The server names a walk-in only once they are in the session or on its register, so the tags read
  // before that say nothing about them.
  describe('a held walk-in who joins the list has the tag in the same refresh, not 30 seconds later', () => {
    const joined = () => server.present.some((one) => one === CY) || 'a3' in server.register;
    beforeEach(() => {
      Object.defineProperty(server, 'tags', { configurable: true, get: () => ({ held: joined() ? ['a3'] : [], restricted: [] }), set: () => undefined });
    });
    afterEach(() => { Object.defineProperty(server, 'tags', { configurable: true, writable: true, value: { held: [], restricted: [] } }); });

    test('marked at the desk, then "Read the class register again"', async () => {
      await show();
      expect(tag('Cy Sample')).toBeNull();
      server.register = { a3: 'walk_in' };
      fireEvent.click(screen.getByRole('button', { name: 'Read the class register again' }));
      await settle();
      expect(row('Cy Sample')).toHaveTextContent('Present on the class register, via walk-in. Not marked here yet.');
      expect(tag('Cy Sample')).toBeInTheDocument();
    });

    test("marked at the desk, then the register's own 30-second read, even when its answer comes after the tags'", async () => {
      await show();
      // The tags are read first and do not name them; the mark lands before the register is read.
      const answerWith = global.fetch;
      global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
        if (!String(input).includes('/api/pilot/scheduler')) return answerWith(input as string, init);
        await new Promise((resolve) => { setTimeout(resolve, 500); });
        server.register = { a3: 'walk_in' };
        return answerWith(input as string, init);
      }) as unknown as typeof fetch;
      await settle(30_000);
      expect(tag('Cy Sample')).toBeNull();
      await settle(500);
      expect(row('Cy Sample')).toHaveTextContent('via walk-in');
      expect(tag('Cy Sample')).toBeInTheDocument();
    });

    test('a tap whose answer was lost, though the mark landed', async () => {
      await show(null);
      server.lost = ['answer'];
      fireEvent.click(screen.getByRole('button', { name: 'Mark here Cy Sample' }));
      await settle();
      expect(screen.getByText(/It is not known whether Cy Sample was marked; the list has been read again\./)).toBeInTheDocument();
      expect(tag('Cy Sample')).toBeInTheDocument();
    });

    test('a kept tap, once it is saved', async () => {
      server.known = true;
      prepareSaveQueue();
      await show(null);
      server.lost = ['send'];
      fireEvent.click(screen.getByRole('button', { name: 'Mark here Cy Sample' }));
      await settle();
      expect(row('Cy Sample')).toHaveTextContent('Marked here: not saved yet.');
      expect(tag('Cy Sample')).toBeNull();
      await settle(RESEND_MS);
      expect(row('Cy Sample')).not.toHaveTextContent('not saved yet');
      expect(tag('Cy Sample')).toBeInTheDocument();
    });

    test('nobody joined: the register read again asks for no tags', async () => {
      server.register = { a3: 'walk_in' };
      await show();
      const before = tagReads();
      fireEvent.click(screen.getByRole('button', { name: 'Read the class register again' }));
      await settle();
      expect(tagReads()).toBe(before);
    });
  });

  test.each([['self', 'self check-in'], ['parent', 'parent']])('a check-in by %s while the screen is open shows its tag on the next refresh', async (method, via) => {
    await show();
    expect(tag('Ben Sample')).toBeNull();
    server.register = { a2: method };
    server.tags = { held: ['a2'], restricted: [] };
    await settle(30_000);
    expect(row('Ben Sample')).toHaveTextContent(`Present on the class register, via ${via}. Not marked here yet.`);
    expect(tag('Ben Sample')).toBeInTheDocument();
  });

  test('a hold that ends takes its tag away on the next refresh', async () => {
    server.tags = { held: ['a1'], restricted: [] };
    await show();
    server.tags = { held: [], restricted: [] };
    await settle(30_000);
    expect(tag('Ada Sample')).toBeNull();
  });

  test('a large gym opens short, and someone signed up with a tag is on it', async () => {
    server.gym = Array.from({ length: 40 }, (_, i) => ({ athlete_id: `a${i}`, full_name: `Sample Athlete ${i}` }));
    server.tags = { held: ['a7'], restricted: ['a9'] };
    await show();
    expect(screen.getAllByRole('button', { name: /^Mark here / })).toHaveLength(2);
    expect(tag('Sample Athlete 7')).toBeInTheDocument();
    expect(tag('Sample Athlete 9', 'No sparring')).toBeInTheDocument();
  });

  test('a session tied to a class while it runs is checked again at once; untied, the line says whom it covers', async () => {
    const view = await show(null);
    expect(screen.getByText(/checked at .* for everyone marked here\.$/)).toBeInTheDocument();
    const before = tagReads();
    view.rerender(list('class-1'));
    await settle();
    expect(tagReads()).toBe(before + 1);
    expect(screen.getByText(CHECKED)).toBeInTheDocument();
  });

  test.each(['before', 'after'])('another class: "Checking" until its own answer is in, and an answer for the old class landing %s it is dropped', async (order) => {
    server.tags = { held: ['a1'], restricted: [] };
    const view = await show('class-1');
    expect(tag('Ada Sample')).toBeInTheDocument();
    // The next read for class-1 is on its way when the class changes; class-2's answer is slow too.
    const waiting: Array<(response: Response) => void> = [];
    const slow = () => new Promise<Response>((resolve) => { waiting.push(resolve); });
    server.tags = slow();
    await settle(30_000);
    server.tags = slow();
    view.rerender(list('class-2'));
    await settle();
    const checking = () => screen.queryByText('Checking training holds and medical restrictions…');
    expect(checking()).toBeInTheDocument();
    expect(screen.queryByText(/checked at/)).toBeNull();
    expect(tag('Ada Sample')).toBeNull();
    const old = async () => { waiting[0](answer({ held: ['a1'], restricted: ['a1'] })); await settle(); };
    if (order === 'before') {
      await old();
      expect(checking()).toBeInTheDocument();
      expect(tag('Ada Sample', 'No sparring')).toBeNull();
    }
    waiting[1](answer({ held: ['a2'], restricted: [] }));
    await settle();
    if (order === 'after') await old();
    expect(checking()).toBeNull();
    expect(tag('Ada Sample')).toBeNull();
    expect(tag('Ben Sample')).toBeInTheDocument();
  });

  test('while the read for someone who just joined is out, the line says "Checking" and known tags stay; if it fails, the alert speaks', async () => {
    const checking = () => screen.queryByText('Checking training holds and medical restrictions…');
    const reread = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Read the class register again' }));
      await settle();
    };
    server.tags = { held: ['a1'], restricted: [] };
    await show();
    // The ordinary re-read, with nobody new, leaves the time of the last one up.
    const before = tagReads();
    server.tags = 'hangs';
    await settle(30_000);
    expect(tagReads()).toBeGreaterThan(before);
    expect(screen.getByText(CHECKED)).toBeInTheDocument();
    let land!: (response: Response) => void;
    server.tags = new Promise<Response>((resolve) => { land = resolve; });
    server.register = { a3: 'walk_in' };
    await reread();
    expect(row('Cy Sample')).toHaveTextContent('via walk-in');
    expect(checking()).toBeInTheDocument();
    expect(screen.queryByText(/checked at/)).toBeNull();
    expect(tag('Ada Sample')).toBeInTheDocument();
    land(answer({ held: ['a1', 'a3'], restricted: [] }));
    await settle();
    expect(checking()).toBeNull();
    expect(screen.getByText(CHECKED)).toBeInTheDocument();
    expect(tag('Cy Sample')).toBeInTheDocument();

    server.tags = 'refused';
    server.register = { a3: 'walk_in', a2: 'self' };
    await reread();
    expect(checking()).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_CHECKED);
    // Someone else joins while the alert is up: it stays up until a read answers.
    server.tags = 'hangs';
    server.register = { ...server.register, a1: 'parent' };
    await reread();
    expect(checking()).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_CHECKED);
  });

  test('another class and back again before its answer: "Checking" until this class is read again, its known tags staying', async () => {
    const checking = () => screen.queryByText('Checking training holds and medical restrictions…');
    server.tags = { held: ['a1'], restricted: [] };
    const view = await show('class-1');
    server.tags = 'hangs';
    view.rerender(list('class-2'));
    await settle();
    expect(tag('Ada Sample')).toBeNull();
    let land!: (response: Response) => void;
    server.tags = new Promise<Response>((resolve) => { land = resolve; });
    view.rerender(list('class-1'));
    await settle();
    expect(checking()).toBeInTheDocument();
    expect(screen.queryByText(/checked at/)).toBeNull();
    expect(tag('Ada Sample')).toBeInTheDocument();
    land(answer({ held: [], restricted: [] }));
    await settle();
    expect(screen.getByText(CHECKED)).toBeInTheDocument();
    expect(tag('Ada Sample')).toBeNull();
  });

  test('another class whose first read fails: none of the old class\'s tags or time, and "Check before contact"', async () => {
    server.tags = { held: ['a1'], restricted: [] };
    const view = await show('class-1');
    server.tags = 'refused';
    view.rerender(list('class-2'));
    await settle();
    expect(screen.getByText(/^Holds and medical restrictions could not be checked just now\./)).toHaveTextContent(/Check before contact\.$/);
    expect(tag('Ada Sample')).toBeNull();
  });
});

describe('a check that failed never looks like nobody on a hold', () => {
  test.each<[string, Tags]>([['a refusal', 'refused'], ['no connection', 'offline'], ['an answer with neither list', { held: undefined, restricted: null }]])(
    '%s on the first read: it says so, and everyone here says it was not read', async (_what, tags) => {
      server.tags = tags;
      server.present = [CY];
      server.register = { a2: 'parent' };
      await show();
      expect(screen.getByRole('alert')).toHaveTextContent('Holds and medical restrictions could not be checked just now. That does not mean nobody is on one. Check before contact.');
      for (const name of ['Cy Sample', 'Ben Sample']) expect(row(name)).toHaveTextContent('Holds and restrictions not read');
      expect(screen.getByRole('button', { name: 'Mark here Ben Sample' })).toHaveAccessibleDescription('Holds and restrictions not read');
      expect(screen.queryByText(/checked at/)).toBeNull();
    });

  test('the holds alone: "Holds could not be checked", and the restriction read beside it still shows', async () => {
    server.tags = { held: 'unreadable', restricted: ['a2'] };
    server.register = { a2: 'self' };
    await show();
    expect(screen.getByRole('alert')).toHaveTextContent(/^Holds could not be checked just now\./);
    expect(tag('Ben Sample', 'No sparring')).toBeInTheDocument();
    expect(row('Ben Sample')).toHaveTextContent('Holds not read');
  });

  test('the restrictions alone are said the same way', async () => {
    server.tags = { held: ['a2'], restricted: 'unreadable' };
    server.register = { a2: 'self' };
    await show();
    expect(screen.getByRole('alert')).toHaveTextContent(/^Medical restrictions could not be checked just now\./);
    expect(tag('Ben Sample')).toBeInTheDocument();
    expect(row('Ben Sample')).toHaveTextContent('Restrictions not read');
  });

  test('a later failure keeps the last tags and says how old they are; the next good read clears it', async () => {
    server.tags = { held: ['a1'], restricted: [] };
    await show();
    server.tags = 'refused';
    await settle(120_000);
    expect(screen.getByRole('alert')).toHaveTextContent(`The tags here are from ${at()}.`);
    expect(tag('Ada Sample')).toBeInTheDocument();
    server.tags = { held: [], restricted: [] };
    await settle(30_000);
    expect(screen.queryByText(NOT_CHECKED)).toBeNull();
    expect(tag('Ada Sample')).toBeNull();
  });

  test('an answer that never comes is a failure, not a wait without end', async () => {
    server.tags = 'hangs';
    await show();
    expect(screen.getByText('Checking training holds and medical restrictions…')).toBeInTheDocument();
    await settle(TAGS_WAIT_MS);
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_CHECKED);
  });
});

describe('that, never why, and only for who is signed in', () => {
  const WHY = ['Concussion', 'left wrist', 'medical_reason', '2027-02-03', '2012-05-06'];

  test('whatever the answer carries besides ids is not on the page, in a name or in a title', async () => {
    server.tags = { held: ['a1'], restricted: ['a1'], reason_category: 'medical_reason', note: 'Concussion, left wrist', expires_at: '2027-02-03', dob: '2012-05-06' } as Tags;
    const { container } = await show();
    expect(tag('Ada Sample')).toBeInTheDocument();
    for (const why of WHY) expect(container.innerHTML).not.toContain(why);
    expect(row('Ada Sample').querySelector('[title]')).toBeNull();
  });

  test('a list of anything but ids is a failed read, and none of it is drawn', async () => {
    server.tags = { held: [{ athlete_id: 'a1', reason_category: 'Concussion' }], restricted: [] };
    const { container } = await show();
    expect(screen.getByRole('alert')).toHaveTextContent(/^Holds could not be checked/);
    expect(container.innerHTML).not.toContain('Concussion');
  });

  test('a sign-out or another account takes the tags off this shared screen at once', async () => {
    server.tags = { held: ['a1'], restricted: [] };
    await show();
    server.tags = 'hangs';
    act(() => { resetSaveQueueForTests(); });
    await settle();
    expect(screen.queryByText(/Training hold, your call/)).toBeNull();
    expect(screen.getByText('Checking training holds and medical restrictions…')).toBeInTheDocument();
  });
});

describe.each(['old', 'new'] as const)('the class screen in the %s look', (look) => {
  async function open() {
    window.localStorage.setItem(LOOK_KEY, look);
    const { container } = render(<CoachClassPage />);
    await settle(50);
    expect(container.querySelector('.floor') !== null).toBe(look === 'new');
    return container;
  }

  test('an athlete who checked in by themselves has the tag before any tap, in the class board\'s own drawing', async () => {
    server.register = { a2: 'self' };
    server.tags = { held: ['a2'], restricted: [] };
    const container = await open();
    expect(tag('Ben Sample')).toHaveClass('cb-stag', 'cb-stag--hold');
    // The tag's colours are defined on .cb, so outside one it would have none.
    expect(tag('Ben Sample')!.closest('.cb')).not.toBeNull();
    expect(container.querySelectorAll('.cb-stag')).toHaveLength(1);
  });

  test('a failed check is said there too', async () => {
    server.tags = 'refused';
    await open();
    expect(screen.getAllByRole('alert').map((one) => one.textContent).join()).toMatch(/Holds and medical restrictions could not be checked/);
  });
});
