/**
 * @jest-environment jsdom
 */

// PROGRAM MEMBERSHIPS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices and requests, in the same order.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import MembershipsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const row = (membership_id: string, athlete_id: string, athlete_name: string, status: string, scholarship_percent: number) => ({
  membership_id, athlete_id, athlete_name, program_name: 'Youth Boxing', status, started_on: '2026-09-01', ended_on: status === 'ended' ? '2026-12-01' : null, scholarship_percent, scholarship_note: '',
});
const ROWS = [row('m1', 'a1', 'Ace Example', 'active', 100), row('m2', 'a2', LONG, 'lapsed', 0), row('m3', 'a1', 'Ace Example', 'ended', 50)];
const PROGRAMS = [{ program_id: 'p1', program_name: 'Youth Boxing', status: 'active', active_member_count: 1 }, { program_id: 'p2', program_name: 'Old Team', status: 'archived', active_member_count: 0 }];
type Read = object[] | 'fails' | 'waiting';
interface Server { rows?: Read; programs?: Read; athletes?: Read; support?: Read; write?: 'refused' | 'lost' | 'saved' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      if (server.write === 'waiting') return new Promise(() => {});
      if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (server.write === 'saved') return answer({ item: { ...ROWS[0], ...JSON.parse(String(init.body)) } });
      return answer({ error: 'That cannot be done.' }, 409);
    }
    const read = url.includes('/programs') ? server.programs ?? PROGRAMS
      : url.includes('/memberships') ? server.rows ?? ROWS
        : url.includes('family-support') ? server.support ?? [{ record_id: 'r1', support_kind: 'Bus fare', provided_on: '2026-12-02', recorded_by_name: 'The office' }]
          : server.athletes ?? [{ athlete_id: 'a1', full_name: 'Ace Example' }, { athlete_id: 'a2', full_name: LONG }];
    if (read === 'waiting') return new Promise(() => {});
    return read === 'fails' ? answer({}, 500) : answer({ items: read });
  }) as unknown as typeof fetch;
  const { container } = render(<MembershipsPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const enroll = async () => {
  await press('Enroll athlete');
  type('Athlete', 'a2'); type('Program', 'Youth Boxing'); type('Start date', '2026-12-01');
  await press('Save membership');
};

/** Every word with the kind of part it stands in, every control and every notice. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const named = [...box.querySelectorAll('[title], [aria-labelledby], [aria-describedby]')].map((one) => ['title', 'aria-labelledby', 'aria-describedby'].map((what) => one.getAttribute(what)).join('|'));
  const notices = [...box.querySelectorAll('.alert, .empty, [role="alert"], [role="status"]')].map((one) => `${one.className} ${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, named, notices, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[0].words.shift()).toBe('P Revenue');
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['members, programs and a long name', {}, `TD ${LONG}`],
    ['everything on its way', { rows: 'waiting', programs: 'waiting', athletes: 'waiting' }, 'SPAN Loading memberships…'],
    ['nothing that could be read', { rows: 'fails', programs: 'fails', athletes: 'fails' }, "DIV Couldn't load memberships."],
    ['a new gym, programs first', { rows: [], programs: [], athletes: [] }, 'DIV No programs on record'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it('with the form open, and a new program being named', async () => {
    const seen = await bothWays({}, async () => { await press('Enroll athlete'); await press('New program'); });
    expect(seen.offers.join()).toContain('INPUT||New program name');
  });

  it.each([
    ['refused', 'Not saved'],
    ['lost', 'Not saved'],
    ['saved', 'Saved'],
  ] as const)('with an enrolment that is %s', async (write, says) => {
    const seen = await bothWays({ write }, enroll);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
    if (write !== 'saved') expect(seen.notices.join()).toContain(says);
  });

  it('with an enrolment nobody is sure of, and Check again', async () => {
    const seen = await bothWays({ write: 'lost', rows: 'fails' }, async () => { await enroll(); await press('Check again', 0); });
    expect(seen.notices.join()).toContain('Not sure it was saved, and the list could not be read.');
  });

  it('with a program change that is refused', async () => {
    const seen = await bothWays({ write: 'refused' }, () => press('Archive'));
    expect(seen.notices).toContain('alert alert--warning alert ▲FailedThat cannot be done.');
  });

  it('with a row change on its way: pressed twice, sent once', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => { await press('Mark lapsed'); await press('Mark lapsed'); });
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(1);
  });

  it.each(['refused', 'lost', 'saved'] as const)('with a row change that is %s', async (write) => {
    const seen = await bothWays({ write }, () => press('Mark lapsed'));
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(1);
  });

  it.each([
    ['a record', {}, 'TD Bus fare'],
    ['none', { support: [] }, 'P No support recorded for this athlete.'],
    ['a list that could not be read', { support: 'fails' }, 'DIV Support could not be read'],
  ] as [string, Server, string][])('with the support an athlete was given: %s', async (_what, server, says) => {
    expect((await bothWays(server, () => press('Support provided to Ace Example'))).words).toContain(says);
  });
});
