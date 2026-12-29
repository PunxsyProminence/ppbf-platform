/**
 * @jest-environment jsdom
 */

// THE GEAR STORE IN BOTH LOOKS, through the two pages themselves (issue #3131). The new look is a drawing: the same
// reads, words, order and links. So each page is drawn both ways from one server and compared.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Suspense, act, type ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { LOOK_KEY } from '@/components/look/looks';

import GymStorePage from './[organizationId]/page';
import StoreIndexPage from './page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude Youth Boxing';
const ware = (product_id: string, over: object = {}) => ({
  product_id, name: `Thing ${product_id}`, brand: '', description: '', category: 'Gloves', retail_price_cents: 4500, availability: 'in_stock', checkout_url: 'https://buy.stripe.com/x', ...over,
});
const WARES = [
  ware('a', { brand: 'Ridge', description: 'Twelve ounces.' }),
  ware('b', { checkout_url: '' }),
  ware('c', { availability: 'unavailable' }),
  ware('d', { availability: 'order_only', name: LONG, checkout_url: `https://${'long'.repeat(9)}.example/x` }),
  ware('e', { category: 'Start here' }),
  ware('f', { category: '', retail_price_cents: 0, checkout_url: 'https://www.loom.example/shop', brand: 'Loom' }),
  ware('g', { category: 'gloves', retail_price_cents: 0, checkout_url: 'https://buy.stripe.com/free' }),
];
const STORES = [
  { organization_id: 'gym-1', organization_name: 'Test Gym', listed_product_count: 1 },
  { organization_id: 'gym 2/x', organization_name: LONG, listed_product_count: 12 },
];

type Server = 'full' | 'empty' | 'fails' | 'fails without words' | 'cut off' | 'waiting';
type Room = 'list' | 'gym';
const originalFetch = global.fetch;
let asked: string[] = [];

async function open(room: Room, look: 'old' | 'everybody', server: Server) {
  cleanup();
  window.localStorage.clear();
  if (look === 'old') window.localStorage.setItem(LOOK_KEY, 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method} ${String(input)} ${init?.credentials}`);
    if (server === 'waiting') return new Promise(() => {});
    if (server === 'cut off') return Promise.reject(new TypeError('Failed to fetch'));
    if (server.startsWith('fails')) return Promise.resolve({ ok: false, json: async () => (server === 'fails' ? { error: 'The till is shut.', products: WARES, stores: STORES } : {}) });
    const full = server === 'full';
    return Promise.resolve({ ok: true, json: async () => (String(input).includes('organization_id=') ? { products: full ? WARES : [] } : { stores: full ? STORES : [] }) });
  }) as unknown as typeof fetch;
  await act(async () => {
    render(room === 'list' ? <StoreIndexPage /> : <Suspense fallback={null}><GymStorePage params={Promise.resolve({ organizationId: 'gym-1' })} /></Suspense>);
  });
  return document.body;
}
/** Everything a page says and offers, in order: each run of words, what it is, and where each link goes. */
const said = (page: HTMLElement) => {
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) words.push(walker.currentNode.textContent ?? '');
  return words.join('|').replace(/\s+/g, ' ').trim();
};
const offered = (page: HTMLElement) => [...page.querySelectorAll('a, button, input, h1, h2, h3, li, [role], [aria-label]')].map((one) => [
  one.tagName, one.getAttribute('href'), one.getAttribute('target'), one.getAttribute('rel'), one.getAttribute('role'), one.getAttribute('aria-label'), one.textContent,
]);

afterEach(() => { global.fetch = originalFetch; act(() => clearRoleSession()); window.localStorage.clear(); });

describe.each<Room>(['list', 'gym'])('the %s page', (room) => {
  it('wears the new look for everybody, and the old one on a device that keeps it', async () => {
    expect((await open(room, 'everybody', 'full')).querySelector('[data-own]')).not.toBeNull();
    expect((await open(room, 'old', 'full')).querySelector('[data-own]')).toBeNull();
  });

  it.each<Server>(['full', 'empty', 'fails', 'fails without words', 'cut off', 'waiting'])('says, offers and asks for the same: %s', async (server) => {
    const old = await open(room, 'old', server);
    // The list's small "Shop" over its title "Gear Store" is the one thing the new board leaves off.
    const before = [said(old).replace('|Shop|Gear Store|', '|Gear Store|'), offered(old), asked];
    expect((before[0] as string).length).toBeGreaterThan(20);
    const rebuilt = await open(room, 'everybody', server);
    expect([said(rebuilt), offered(rebuilt), asked]).toEqual(before);
  });

  it('never lets a store that could not be read, or is still being read, look like an empty one', async () => {
    const page = await open(room, 'everybody', 'fails');
    expect(page.textContent).toContain('The till is shut.');
    expect(page.textContent).not.toMatch(/Nothing is on sale|Thing a|Test Gym/);
    expect((await open(room, 'everybody', 'waiting')).textContent).not.toContain('Nothing is on sale');
    expect((await open(room, 'everybody', 'empty')).textContent).toContain('Nothing is on sale');
  });
});

it('opens each thing on its own seller\'s page, in a tab that cannot reach back', async () => {
  await open('gym', 'everybody', 'full');
  const links = screen.getAllByRole('link').filter((one) => /^(Buy|Shop)/.test(one.textContent ?? ''));
  const sold = WARES.filter((one) => one.checkout_url && one.availability !== 'unavailable');
  expect(links.map((one) => one.getAttribute('href')).sort()).toEqual(sold.map((one) => one.checkout_url).sort());
  for (const one of links) expect([one.getAttribute('target'), one.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
});

it('sends a signed-in reader of the list home, as the old page does', async () => {
  createPersistentRoleSession('coach');
  const old = offered(await open('list', 'old', 'full'));
  expect(offered(await open('list', 'everybody', 'full'))).toEqual(old);
  expect(screen.queryByRole('link', { name: 'Back to the front page' })).toBeNull();
});

it('folds a long name or address instead of pushing the page sideways', () => {
  const sheet = readFileSync(path.join(__dirname, 'StoreRoom.module.css'), 'utf8');
  for (const part of ['.shop p', '.shop h1', '.case h3', '.case > h2', '.gym > span:first-child', '.buy']) {
    expect(sheet.slice(sheet.indexOf(`\n${part} {`)).split('}')[0]).toContain('overflow-wrap: anywhere');
  }
});

it('cuts no corner off a link, so the ring round the one the keyboard is on shows whole', () => {
  const sheet = readFileSync(path.join(__dirname, 'StoreRoom.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const onLinks = [...sheet.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(([, on]) => /(?:\.buy|\.gym|\ba)(?:\.\w+|:[\w-]+)*\s*(?:,|$)/.test(on.trim()));
  expect(onLinks.length).toBeGreaterThan(3);
  for (const [, , says] of onLinks) expect(says).not.toMatch(/clip-path:(?! none)|overflow:|outline|mask/);
});
