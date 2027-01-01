/**
 * @jest-environment jsdom
 */

// THE SCHEDULE IN BOTH LOOKS, through the page itself (issue #3131). The new look is a drawing: the same reads, the
// same words, the same presses. So the page is drawn both ways from one server, and whatever the old one says or
// offers the new one must too. What the new one says of its own (the date over a class, the tags) is listed here.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import SchedulerPage from './page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

type Look = 'old' | 'new';
type Role = 'athlete' | 'parent' | 'coach' | 'organization_admin';
const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const NOW = Date.parse('2026-12-28T17:00:00Z'); // Monday noon at the gym

const klass = (class_id: string, title: string, start_at: string, over: object = {}) => ({
  class_id, title, start_at, end_at: new Date(Date.parse(start_at) + 3_600_000).toISOString(), location: 'Main floor', capacity: 16, registered_count: 4, status: 'open', ...over,
});
// 9 PM on Monday the 28th at the gym is already the 29th in UTC.
const CLASSES = [
  klass('noon', 'Noon pads', '2026-12-28T18:00:00Z'),
  klass('late', 'Late bag work', '2026-12-29T02:00:00Z'),
  klass('wed', 'Youth boxing', '2026-12-30T23:00:00Z', { status: 'full', registered_count: 16 }),
  klass('off', 'Called off', '2026-12-31T23:00:00Z', { status: 'cancelled' }),
  klass('gone', 'Last week', '2026-12-22T23:00:00Z'),
];
const KIDS = [{ athlete_id: 'a1', full_name: 'Ace Example' }, { athlete_id: 'a2', full_name: LONG }];
const booked = (id: string, class_id: string, athlete_id: string, status = 'registered') => ({
  registration_id: id, class_id, athlete_id, requested_by_role: 'parent', parent_reviewed: false, status, can_cancel: true, created_at: '2026-12-20T12:00:00Z',
});
const FULL = {
  classes: CLASSES,
  registrations: [booked('r1', 'noon', 'a1'), booked('r2', 'wed', 'a1', 'waitlisted'), booked('r3', 'off', 'a1'), booked('r6', 'gone', 'a1')],
  coaching_requests: [{ request_id: 'q1', athlete_id: 'a1', preferred_at: '2027-01-04T21:00:00Z', goals: 'Footwork', status: 'pending', can_withdraw: true, created_at: '2026-12-27T12:00:00Z' }],
  attendance: [{ attendance_id: 't1', class_id: 'gone', athlete_id: 'a1', status: 'present', method: 'override', checked_in_at: '2026-12-22T23:00:00Z' }],
};
type Server = { schedule: object | 'fails' | 'waiting'; press?: object | 'lost' };
let role: Role = 'parent';
let server: Server = { schedule: FULL };
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });

async function open(look: Look, answers: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  server = answers;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${path} ${String(init?.body ?? '')}`);
    const answer = (body: object, ok = true) => Promise.resolve({ ok, status: ok ? 200 : 409, json: async () => body });
    if (path.includes('/auth/session')) return answer({ authenticated: true, role, account_id: 'me', athlete_id: role === 'athlete' ? 'a1' : null });
    if (path.includes('/athletes/list')) return answer({ items: role === 'athlete' ? KIDS.slice(0, 1) : KIDS });
    if (path.includes('/admin/staff')) return answer({ ok: true, members: [{ account_id: 'c1', login_email: 'jane.doe@gym.example', role: 'coach', active_flag: true, membership_active: true }] });
    if (init?.method === 'POST' && server.press === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (init?.method === 'POST') return answer((server.press as object) ?? { ok: true }, (server.press as { ok?: boolean } | undefined)?.ok !== false);
    if (server.schedule === 'waiting') return new Promise(() => {});
    if (server.schedule === 'fails') return answer({ ok: false, error: 'down' }, false);
    const read = server.schedule as typeof FULL;
    const staff = role === 'coach' || role === 'organization_admin';
    return answer({ ok: true, role, ...read, classes: read.classes.map((one) => (staff ? { ...one, coach_account_id: 'c1', plan_name: 'Plan A', can_cancel: one.status !== 'cancelled' } : one)) });
  }) as unknown as typeof fetch;
  const { container } = render(<SchedulerPage />);
  await settle();
  return container;
}

const clean = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();
/** Everything the page says, and everything it offers, in the order it is read. Times are compared apart: see below. */
function told(box: HTMLElement) {
  const copy = box.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.date, .tags').forEach((one) => one.remove());
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) { const text = clean(walker.currentNode.textContent); if (text) words.push(text.replace(/^\w+ \d+, \d{4} at (?=\d+:\d\d [AP]M$)/, '')); }
  const offers = [...box.querySelectorAll('a, button, input, select, option, textarea')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? (one as HTMLInputElement).labels?.[0]?.textContent ?? clean(one.textContent), one.getAttribute('href'), one.id,
    (one as HTMLInputElement).disabled, (one as HTMLInputElement).value, one.getAttribute('placeholder'),
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')}: ${clean(one.textContent)}`);
  return { words, offers, notices, asked: [...asked] };
}
async function bothWays(answers: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, answers);
    expect(box.querySelector('.board') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  // The old page prints its name twice over, as a small line and as the title.
  expect(seen[0].words.slice(0, 2)).toEqual(['Schedule', 'Schedule']);
  seen[0].words.shift();
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const row = (title: string) => screen.getAllByText(title).map((one) => one.closest('[data-class-row]')).find(Boolean) as HTMLElement;
const tags = (title: string) => [...row(title).querySelectorAll('.tags:not(.out) > .badge')].map((one) => one.lastChild?.textContent);

beforeEach(() => {
  role = 'parent';
  window.localStorage.clear();
  window.sessionStorage.clear();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  // One key for both drawings of the page.
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => 'one-request-key' } });
});
afterEach(() => { cleanup(); jest.restoreAllMocks(); });

describe('says, offers and asks for what the old look does', () => {
  const EMPTY = { classes: [], registrations: [], coaching_requests: [], attendance: [] };
  describe.each(['athlete', 'parent', 'coach', 'organization_admin'] as const)('to %s', (who) => {
    beforeEach(() => { role = who; });

    it.each([
      ['a full schedule', FULL, 'Noon pads'],
      ['nothing scheduled', EMPTY, 'No classes from December 14, 2026 on.'],
      ['only classes that are over', { ...EMPTY, classes: CLASSES.slice(3) }, 'No upcoming classes.'],
      ['a schedule that could not be read', 'fails', 'The schedule could not be loaded just now.'],
      ['a schedule still being read', 'waiting', 'Loading scheduler…'],
    ] as const)('with %s', async (_what, schedule, says) => {
      expect((await bothWays({ schedule })).words).toContain(says);
    });

    it('when a press is refused, with why and what lifts it', async () => {
      const refused = { ok: false, error: 'Under a training hold.', athlete_explanation: 'Resting a wrist.', lift_condition: 'The doctor says so.' };
      const seen = await bothWays({ schedule: FULL, press: refused }, () => press(/^Register/));
      expect(seen.notices.join()).toMatch(/^alert: .*Why: Resting a wrist\..*To lift it: The doctor says so\./);
      expect(seen.asked.filter((one) => one.startsWith('POST') && one.includes('register_class'))).toHaveLength(1);
    });

    it('when a coaching request is sent', async () => {
      const seen = await bothWays({ schedule: FULL }, async () => {
        fireEvent.change(screen.getByLabelText('Preferred coaching time'), { target: { value: '2027-01-05T16:00' } });
        fireEvent.change(screen.getByPlaceholderText('Goals and focus areas'), { target: { value: 'Jab' } });
        await press('Submit Request');
      });
      expect(seen.asked.some((one) => one.includes('request_coaching') && one.includes('Jab'))).toBe(true);
    });
  });

  it.each(['coach', 'organization_admin'] as const)('to %s, through each step of cancelling, editing and covering a class', async (who) => {
    role = who;
    const armed = await bothWays({ schedule: FULL }, () => press('Cancel Class'));
    expect(armed.notices).toContainEqual(expect.stringMatching(/^status: Cancel Noon pads, December 28, 2026 at 1:00 PM\?/));
    expect(armed.asked.some((one) => one.includes('cancel_class'))).toBe(false);
    const done = await bothWays({ schedule: FULL }, async () => { await press('Cancel Class'); await press('Press again to cancel'); });
    expect(done.asked.filter((one) => one.includes('cancel_class'))).toHaveLength(1);
    expect((await bothWays({ schedule: FULL }, () => press(/^Edit class/))).offers.join()).toContain('edit-class-start-at');
    expect((await bothWays({ schedule: FULL }, () => press('Cover Class', 1))).asked.join()).toContain('"class_id":"late"');
  });

  it('to the office, restoring a class and answering a request', async () => {
    role = 'organization_admin';
    expect((await bothWays({ schedule: FULL }, () => press('Restore class'))).notices.join()).toContain('Restore Called off, December 31, 2026 at 6:00 PM?');
    expect((await bothWays({ schedule: FULL }, () => press('Approve & Assign'))).notices.join()).toContain('Choose the coach to assign first.');
  });

  it('to a family, cancelling a booking, marking it reviewed and saying who is here', async () => {
    expect((await bothWays({ schedule: FULL }, async () => { await press('Cancel registration'); await press('Press again to cancel'); })).asked.join()).toContain('cancel_registration');
    expect((await bothWays({ schedule: FULL }, () => press('Mark Parent Reviewed'))).asked.join()).toContain('parent_review_registration');
    const held = {
      ok: true, restriction_note: 'unreadable',
      hold_warning: { scope: 'contact_only', reason_category: 'other', athlete_explanation: 'Resting a wrist.', lift_condition_text: 'The doctor says so.' },
    };
    const here = await bothWays({ schedule: FULL, press: held }, () => press('Ace Example is here'));
    expect(here.asked.join()).toContain('attendance_checkin');
    expect(here.notices.join()).toMatch(/Training Hold on CONTACT WORK.*The check-in was NOT blocked\.Resting a wrist\.To lift it: The doctor says so\..*UNKNOWN/);
  });
});

describe('the calendar', () => {
  const dayOf = (title: string) => row(title).closest('.day') as HTMLElement;

  it('hangs one page a day, by the gym\'s clock, with its classes listed under the date', async () => {
    await open('new', { schedule: FULL });
    expect(screen.getAllByRole('heading', { level: 3 }).map((one) => clean(one.textContent)).slice(0, 2))
      .toEqual(['Monday, December 28, 2026Mon28Dec 2026', 'Wednesday, December 30, 2026Wed30Dec 2026']);
    expect(dayOf('Late bag work')).toBe(dayOf('Noon pads'));
    expect(within(dayOf('Noon pads')).getAllByRole('listitem').map((one) => clean(one.querySelector('.name')!.textContent))).toEqual(['Noon pads', 'Late bag work']);
    expect(clean(row('Late bag work').textContent)).toContain('9:00 PM - 10:00 PM | Main floor');
    expect(screen.getAllByRole('heading', { level: 4 }).map((one) => clean(one.querySelector('.sr-only')!.textContent))).toEqual(expect.arrayContaining(['Thursday, December 31, 2026', 'Tuesday, December 22, 2026']));
  });

  it('stamps an athlete\'s own classes, and a full one by its status, and never one that is over or cancelled', async () => {
    role = 'athlete';
    await open('new', { schedule: { ...FULL, classes: [...CLASSES, klass('packed', 'Packed', '2027-01-02T23:00:00Z', { registered_count: 16 }), klass('own', 'Private session', '2027-01-03T23:00:00Z', { status: 'full', coaching_request_id: 'q9' })],
      registrations: [...FULL.registrations, booked('r7', 'own', 'a1')] } });
    expect(tags('Noon pads')).toEqual(["You're in"]);
    expect(tags('Late bag work')).toEqual([]);
    expect(tags('Youth boxing')).toEqual(['On the waitlist', 'Full']);
    expect(tags('Packed')).toEqual([]);
    expect(tags('Called off')).toEqual([]);
    expect(tags('Last week')).toEqual([]);
    expect(tags('Private session')).toEqual(["You're in"]);
  });

  it('names each child to a parent, and nobody to staff', async () => {
    const schedule = { ...FULL, registrations: [...FULL.registrations, booked('r4', 'noon', 'a2'), booked('r5', 'late', 'a2', 'cancelled')] };
    await open('new', { schedule });
    expect(tags('Noon pads')).toEqual(['Ace Example is in', `${LONG} is in`]);
    expect(tags('Late bag work')).toEqual([]);
    expect(tags('Youth boxing')).toEqual(['Ace Example is on the waitlist', 'Full']);
    for (const who of ['coach', 'organization_admin'] as const) {
      role = who;
      await open('new', { schedule });
      expect(tags('Noon pads')).toEqual([]);
      expect(tags('Youth boxing')).toEqual(['Full']);
    }
  });

  it('takes the stamps down while the schedule is read again, and when that read fails', async () => {
    await open('new', { schedule: FULL });
    expect(tags('Noon pads')).toHaveLength(1);
    server.schedule = 'waiting';
    await press('Mark Parent Reviewed');
    expect(tags('Noon pads')).toEqual([]);
    expect(readFileSync(path.join(__dirname, 'ScheduleRoom.module.css'), 'utf8')).toMatch(/^\.out \{ visibility: hidden; \}$/m);

    // An answer that never came back, and then a read that fails: the page keeps its lists and says they may be old.
    await open('new', { schedule: FULL, press: 'lost' });
    server.schedule = 'fails';
    await press('Mark Parent Reviewed');
    expect(screen.getByText('The schedule could not be read again, so these records may be out of date.')).toBeTruthy();
    expect(row('Noon pads')).toBeTruthy();
    expect(tags('Noon pads')).toEqual([]);
  });

  it('gives a class whose start cannot be read a page with no date', async () => {
    await open('new', { schedule: { ...FULL, classes: [klass('noon', 'Noon pads', '2026-12-28T18:00:00Z'), { ...CLASSES[1], start_at: 'soon' }] } });
    expect(dayOf('Late bag work').querySelector('.date')).toBeNull();
    expect(dayOf('Noon pads').querySelector('.date')).not.toBeNull();
  });
});
