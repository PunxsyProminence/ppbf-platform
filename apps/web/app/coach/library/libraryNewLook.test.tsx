/**
 * @jest-environment jsdom
 */

// THE LIBRARY IN BOTH LOOKS, through the page itself (issue #3131): every manual the gym's seed file holds is opened in
// each look, and has to say the same words in the same order, in the same kind of parts.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import LibraryPage from './page';

jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

/** The rows of a comma-separated file whose cells may hold commas, quotes and line ends. */
function rowsOf(text: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    rows[rows.length - 1].push(quoted === undefined ? plain : quoted.replace(/""/g, '"'));
    if (end === '') break;
    if (end !== ',') rows.push([]);
  }
  const [head, ...rest] = rows;
  return rest.filter((row) => row.length === head.length).map((row) => Object.fromEntries(head.map((name, i) => [name, row[i]])));
}
interface Track { track_id: string; name: string; age_band: string; part_heading: unknown; chapter_heading: unknown; details: Record<string, unknown> }
const MANUALS: Track[] = rowsOf(readFileSync(path.join(__dirname, '../../../seed-data/training-tracks/seed_training_tracks.csv'), 'utf8'))
  .map((row) => ({ row, details: JSON.parse(row.details) as Record<string, unknown> }))
  .filter(({ details }) => Array.isArray(details.groups))
  .map(({ row, details }) => ({ track_id: row.track_id, name: row.name, age_band: row.age_band, part_heading: details.part_heading, chapter_heading: details.chapter_heading, details }));

type Server = { tracks: Track[] | 'fails' | 'waiting'; one?: 'fails' | 'waiting' };
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(url);
    const id = /\?track=(.*)$/.exec(url)?.[1];
    const how = id ? server.one : server.tracks;
    if (how === 'waiting') return new Promise(() => {});
    const track = MANUALS.find((one) => one.track_id === id);
    return Promise.resolve({ ok: how !== 'fails', json: async () => (id ? { track } : { tracks: server.tracks }) });
  }) as unknown as typeof fetch;
  const { container } = render(<LibraryPage />);
  await settle();
  return container;
}
const press = async (name: string) => {
  fireEvent.click(within(screen.getByRole('heading', { level: 3, name }).closest('article') as HTMLElement).getByRole('button'));
  await settle();
};
/** Every word with the kind of part it stands in, and every control. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, summary')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), (one as HTMLButtonElement).disabled].join('|'));
  return { words, offers, alerts: [...box.querySelectorAll('[role="alert"]')].map((one) => one.textContent), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.room > header') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[0].words.shift()).toBe('P Coach Workspace');
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it('reads the seed file whole', () => {
  expect(MANUALS.length).toBeGreaterThan(50);
  const all = JSON.stringify(MANUALS);
  for (const kind of ['"table"', '"checkbox"', 'beside_lines', 'owner_passages', 'owner_rules', 'backbone_differences']) expect(all).toContain(kind);
});

it.each(MANUALS.map((one) => [one.name, one] as const))('says every word of %s', async (name, manual) => {
  const seen = await bothWays({ tracks: [manual] }, () => press(name));
  expect(seen.words).toContain(`H2 ${name}`);
  expect(seen.asked).toHaveLength(2);
  // A wide table moves in a box of its own, so the page does not.
  for (const table of document.querySelectorAll('table')) expect(table.parentElement).toHaveProperty('className', expect.stringContaining('overflow-x-auto'));
});

it.each([
  ['the list on its way', { tracks: 'waiting' }, false, 'P Loading...'],
  ['a list that could not be read', { tracks: 'fails' }, false, 'P This is a failure to load, not an empty library.'],
  ['an empty library', { tracks: [] }, false, 'P No library tracks are loaded in this environment yet.'],
  ['a manual on its way', { tracks: MANUALS, one: 'waiting' }, true, 'P Loading the track...'],
  ['a manual that could not be read', { tracks: MANUALS, one: 'fails' }, true, 'P This track could not be loaded.'],
] as [string, Server, boolean, string][])('says what the old look says with %s', async (_what, server, opened, says) => {
  expect((await bothWays(server, async () => { if (opened) await press(MANUALS[0].name); })).words).toContain(says);
});

it('puts on a cover only what the track itself says', async () => {
  const box = await open('new', { tracks: MANUALS });
  const covers = [...box.querySelectorAll('.cover')];
  expect(covers.map((one) => one.textContent)).toEqual(MANUALS.map((one) => `${one.name}${[one.part_heading, one.chapter_heading].filter(Boolean).join(' · ')}${one.age_band}Open`));
});
