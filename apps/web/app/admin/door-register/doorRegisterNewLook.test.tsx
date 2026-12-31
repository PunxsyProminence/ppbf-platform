/**
 * @jest-environment jsdom
 */

// THE DOOR REGISTER IN BOTH LOOKS, through the page itself (issue #3131): the same words, doors, links and one request
// for every role it can be read for. The new one binds the tabs and the page in one book, shut until a role is picked.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession, getRoleSessionSnapshot } from '@/components/roleSession';
import type { ClubRole } from '@/components/roleRoutes';
import { resetRoomNamesForTests } from '@/src/client/roomNames';

import DoorRegisterPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const SUBJECTS = ['Athlete', 'Parent', 'Coach', 'Staff', 'Volunteer', 'Admin', 'Board', 'Platform Owner', 'Nobody signed in'];
type Names = 'its own' | 'fails' | 'lost' | 'waiting';
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', reader: ClubRole | null, names: Names) {
  cleanup();
  clearRoleSession();
  resetRoomNamesForTests();
  if (reader) createPersistentRoleSession(reader);
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${JSON.stringify(init)}`);
    if (names === 'waiting') return new Promise(() => {});
    if (names === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ ok: names !== 'fails', status: names === 'fails' ? 500 : 200, json: async () => ({ ok: true, names: { 'room:office': { name: 'The Cage', is_default: false } } }) });
  }) as unknown as typeof fetch;
  const { container } = render(<DoorRegisterPage />);
  await settle();
  return container;
}
const pull = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };

/** Every word with the kind of part it stands in, every link and button, every row as a screen reader has it, and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button')].map((one) => [one.tagName, one.textContent, ...['href', 'aria-pressed', 'title', 'aria-label', 'target'].map((name) => one.getAttribute(name))].join('|'));
  const rows = screen.queryAllByRole('row').map((row) => [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map((cell) => cell.textContent));
  const table = screen.queryByRole('table', { name: /^Doors open to/ }) !== null;
  return { words, offers, rows, table, group: screen.getByRole('group', { name: 'Read the register for' }).children.length, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(reader: ClubRole | null, names: Names, subject?: string) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, reader, names);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    const before = getRoleSessionSnapshot();
    if (subject) await pull(subject);
    expect(getRoleSessionSnapshot()).toBe(before);
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('admin,platform_owner');
  // With nobody signed in there is no gym to read the names of, and nothing is asked at all.
  expect(seen[1].asked).toEqual(reader ? ['GET /api/pilot/room-names {"credentials":"include","cache":"no-store"}'] : []);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); clearRoleSession(); resetRoomNamesForTests(); });

describe('says and opens what the old look does', () => {
  it.each(SUBJECTS)('read for %s', async (subject) => {
    const seen = await bothWays('admin', 'its own', subject);
    expect(seen.table).toBe(true);
    expect(seen.rows[0]).toEqual(['Room', 'Door', 'Path', 'Opens for you']);
    expect(seen.rows.length).toBeGreaterThan(1);
    expect(seen.offers).toContain(`BUTTON|${subject}||true|||`);
  });

  it.each(['its own', 'fails', 'lost', 'waiting'] as const)('shut, and open on the coach, with the gym\'s room names: %s', async (names) => {
    const shut = await bothWays('admin', names);
    expect(shut.words).toContain('DIV No role picked yet');
    expect(shut.rows).toEqual([]);
    const seen = await bothWays('admin', names, 'Coach');
    expect(seen.words.includes('TD The Cage')).toBe(names === 'its own');
  });

  it('for a reader who holds only some of the doors, and for one nobody has said the role of', async () => {
    const some = await bothWays('platform_owner', 'its own', 'Coach');
    expect(new Set(some.rows.slice(1).map((row) => row[3]))).toEqual(new Set(['Yes — with your own access', 'No — not a door you hold']));
    await bothWays(null, 'its own', 'Admin');
  });

  it('from the button on the cover', async () => {
    expect((await bothWays('admin', 'its own', 'Start with Coach')).offers).toContain('BUTTON|Coach||true|||');
  });
});

describe('the book', () => {
  it('is shut until a tab is pulled, and then open', async () => {
    const box = await open('new', 'admin', 'its own');
    expect(box.querySelector('.book')?.className).toBe('book shut');
    await pull('Parent');
    expect(box.querySelector('.book')?.className).toBe('book open');
  });

  it('draws a door open where its words say yes and there is a link, and shut where they say no', async () => {
    const box = await open('new', 'platform_owner', 'its own');
    await pull('Coach');
    const doors = [...box.querySelectorAll('tbody tr')].map((row) => [row.querySelector('.ajar') !== null, row.querySelector('.barred') !== null, row.lastElementChild?.textContent?.startsWith('Yes'), row.querySelector('a') !== null]);
    expect(new Set(doors.map((one) => one.join()))).toEqual(new Set(['true,false,true,true', 'false,true,false,false']));
  });
});
