/**
 * @jest-environment jsdom
 */

// THE GEAR DESK IN BOTH LOOKS, through its two pages (issue #3131): one server, two drawings, the same words, controls,
// notices and requests. The new one stands the items on shelves by what they lack, and says what a form still needs:
// those words are the only ones it adds, and they are held here too.

import type { ComponentType, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import GearPage from './page';
import VendorsPage from './vendors/page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

const item = (product_id: string, name: string, more: object = {}) => ({
  product_id, name, brand: 'Everlast', description: 'Twelve ounce, velcro.', category: 'gloves', vendor_id: 'everlast', wholesale_cost_cents: 2000, retail_price_cents: 4050,
  listed_publicly: true, availability: 'in_stock', checkout_url: 'https://checkout.example.test/gloves', margin_cents: 2050, margin_percent: 50.6, version: `v-${product_id}`, ...more,
});
const ITEMS = [
  item('bag', 'Heavy bag', { listed_publicly: false, checkout_url: '', retail_price_cents: 0, margin_cents: -2000, margin_percent: null, vendor_id: null, brand: '', description: '' }),
  item('gloves', 'Training gloves'),
  item('wraps', 'Hand wraps', { checkout_url: '', availability: 'order_only' }),
  item('free', 'Mouthguard', { retail_price_cents: 0, checkout_url: 'https://buy.stripe.com/abc' }),
  item('store', 'Their whole store', { retail_price_cents: 0, checkout_url: 'https://www.shop.example.test/' }),
  item('gone', 'Headguard with a very long name that goes on and on', { availability: 'unavailable', vendor_id: 'nobody-knows' }),
];
const vendor = (vendor_id: string, vendor_name: string, more: object = {}) => ({
  vendor_id, vendor_name, account_number: 'AC-1', discount_tier: 'Tier 2', net_terms_days: 30, portal_url: 'https://portal.example.test', rep_name: 'Rep Example', rep_email: '', rep_phone: '555-0100',
  notes: 'Orders on Monday.', active: true, product_count: 1, version: `v-${vendor_id}`, ...more,
});
const VENDORS = [vendor('everlast', 'Everlast'), vendor('old', 'Old Supplier', { active: false, account_number: '', discount_tier: '', net_terms_days: null, portal_url: '', rep_name: '', rep_phone: '', notes: '', product_count: 4 })];

type Read = object[] | 'fails' | 'waiting';
/** What each read of a list answers, in turn: the last one goes on answering. */
interface Server { items?: Read[]; vendors?: Read[]; write?: 'refused' | 'taken' | 'broken' | 'lost' | 'saved' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(Page: ComponentType, look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  const left = { items: [...(server.items ?? [ITEMS])], vendors: [...(server.vendors ?? [VENDORS])] };
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const waits = new Promise(() => {});
    if (init?.method === 'POST') {
      if (server.write === 'waiting') return waits;
      if (server.write === 'lost') return Promise.reject(new TypeError('network'));
      return server.write === 'saved' ? answer({ ok: true }) : answer({ error: 'The server says no.' }, { refused: 400, taken: 409, broken: 503 }[server.write ?? 'refused']);
    }
    const what = url.includes('gear-vendors') ? 'vendors' : 'items';
    const read = left[what].length > 1 ? left[what].shift() : left[what][0];
    if (read === 'waiting') return waits;
    return read === 'fails' ? answer({}, 500) : answer({ [what]: read });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const say = (one: Element) => {
  const words: string[] = [];
  const walker = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('[aria-hidden="true"]')) words.push(walker.currentNode.textContent ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
};
/** The words the new look adds: the count of each shelf, its name, what a form still needs, and what an item lacks that the old look did not flag. */
const ADDED = '.tally, .needs, .beam, .quiet';
/** What a page says and offers, without the added words. The records stand in another order on the shelves, so they are told by themselves, in order of their words. */
function told(box: HTMLElement) {
  const page = box.cloneNode(true) as HTMLElement;
  page.querySelectorAll(ADDED).forEach((one) => one.remove());
  page.querySelectorAll('.badge').forEach((one) => { if (say(one) === 'No price') one.remove(); });
  const offers = (from: Element) => [...from.querySelectorAll('a, button, input, select, textarea, option')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? say(one),
    ...['href', 'target', 'rel', 'type', 'placeholder', 'min', 'max', 'step', 'list', 'aria-describedby', 'disabled', 'readonly', 'value'].map((what) => one.getAttribute(what)),
  ].join('|'));
  const records = [...page.querySelectorAll('li')].map((one) => { one.remove(); return `${say(one)} / ${offers(one).join(' ')}`; }).sort();
  // What stands in a field is not in its copy.
  const typed = [...box.querySelectorAll('fieldset :is(input, select, textarea)')].map((one) => [one.getAttribute('aria-label'), (one as HTMLInputElement).value, (one as HTMLInputElement).checked, one.matches(':disabled')].join('|'));
  return { words: say(page), offers: offers(page), records, typed, asked: [...asked] };
}
async function bothWays(Page: ComponentType, server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(Page, look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const addItem = async () => {
  type('Product id', ' mitts '); type('Name', 'Focus mitts'); type('Brand', 'Everlast'); type('Bought from', 'everlast'); type('What we pay', '12.99'); type('What we charge', '20');
  type('Category', 'Start here'); type('Availability', 'order_only'); type('Description', 'A pair.'); type('Checkout link', 'https://buy.stripe.com/x');
  fireEvent.click(screen.getByLabelText('Sell this on the public shop'));
  await press('Save item');
};
const addVendor = async () => {
  type('Supplier id', 'sting'); type('Supplier name', 'Sting'); type('Our account number', '9'); type('Discount tier', 'T'); type('Net terms in days', '0'); type('Ordering portal', 'https://p.example.test');
  type('Rep name', 'R'); type('Rep email', 'rep@example.test'); type('Rep phone', '1'); type('Notes', 'N');
  fireEvent.click(screen.getByLabelText('We still buy from this supplier'));
  await press('Save supplier');
};
const stored = item('mitts', 'Focus mitts', { description: 'A pair.', category: 'Start here', wholesale_cost_cents: 1299, retail_price_cents: 2000, availability: 'order_only', checkout_url: 'https://buy.stripe.com/x' });
const storedVendor = vendor('sting', 'Sting', { account_number: '9', discount_tier: 'T', net_terms_days: 0, portal_url: 'https://p.example.test', rep_name: 'R', rep_email: 'rep@example.test', rep_phone: '1', notes: 'N', active: false });

describe('equipment: says, offers and asks for what the old look does', () => {
  it.each([
    ['a full stockroom', {}, 'The catalogue (6, 5 on sale)'],
    ['an empty one', { items: [[]], vendors: [[]] }, 'Nothing in the catalogue yet.'],
    ['a list on its way', { items: ['waiting'] }, 'The catalogue'],
    ['a list that could not be read', { items: ['fails'] }, 'The catalogue could not be loaded.'],
    ['suppliers that could not be read', { vendors: ['fails'] }, 'Not recorded'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(GearPage, server)).words).toContain(says);
  });

  it.each([
    ['refused', { write: 'refused' }, 'The server says no.'],
    ['on a taken id', { write: 'taken' }, 'Open that item'],
    ['sent and waiting', { write: 'waiting' }, 'Saving…'],
    ['saved', { write: 'saved' }, 'Saved.'],
    ['lost, and not in the list', { write: 'lost' }, 'The catalogue does not show this item.'],
    ['lost, and stored as sent', { write: 'broken', items: [ITEMS, [stored]] }, 'now shows this item with the values you sent.'],
    ['lost, and stored otherwise', { write: 'broken', items: [ITEMS, [{ ...stored, brand: 'Sting' }]] }, 'shows this item with other values than you sent.'],
    ['lost, and nobody can check', { write: 'lost', items: [ITEMS, 'fails'] }, 'the catalogue could not be read again to check.'],
  ] as [string, Server, string][])('with an item that is %s', async (_what, server, says) => {
    const seen = await bothWays(GearPage, server, addItem);
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
  });

  it('with an item opened, one started new, and an id already there', async () => {
    const opened = await bothWays(GearPage, { write: 'saved' }, async () => { await press('Edit Heavy bag'); await press('Save item'); });
    expect(opened.asked.join()).toContain('"mode":"update","expected_version":"v-bag"');
    expect((await bothWays(GearPage, {}, () => press('Edit Training gloves'))).words).toContain('Start a new item');
    expect((await bothWays(GearPage, {}, async () => { await press('Edit Training gloves'); await press('Start a new item'); })).words).toContain('Add an item');
    const taken = await bothWays(GearPage, {}, async () => { type('Product id', 'gloves'); type('Name', 'x'); await press('Save item'); });
    expect(taken.words).toContain('That id is already in use. Open that item');
    expect(taken.asked.join()).not.toContain('POST');
    await bothWays(GearPage, {}, async () => { type('Product id', 'gloves'); type('Name', 'x'); await press('Save item'); await press('Open that item'); });
  });
});

describe('suppliers: says, offers and asks for what the old look does', () => {
  it.each([
    ['suppliers', {}, 'Suppliers (2, 1 current)'],
    ['none', { vendors: [[]] }, 'No suppliers recorded yet.'],
    ['a list on its way', { vendors: ['waiting'] }, 'Suppliers'],
    ['a list that could not be read', { vendors: ['fails'] }, 'The supplier list could not be loaded.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(VendorsPage, server)).words).toContain(says);
  });

  it.each([
    ['refused', { write: 'refused' }, 'The server says no.'],
    ['on a taken id', { write: 'taken' }, 'Open that supplier'],
    ['sent and waiting', { write: 'waiting' }, 'Saving…'],
    ['saved', { write: 'saved' }, 'Saved.'],
    ['lost, and not in the list', { write: 'lost' }, 'The list does not show this supplier.'],
    ['lost, and stored as sent', { write: 'broken', vendors: [VENDORS, [storedVendor]] }, 'now shows this supplier with the values you sent.'],
    ['lost, and stored otherwise', { write: 'broken', vendors: [VENDORS, [{ ...storedVendor, notes: 'M' }]] }, 'shows this supplier with other values than you sent.'],
    ['lost, and nobody can check', { write: 'lost', vendors: [VENDORS, 'fails'] }, 'the supplier list could not be read again to check.'],
  ] as [string, Server, string][])('with a supplier that is %s', async (_what, server, says) => {
    const seen = await bothWays(VendorsPage, server, addVendor);
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
  });

  it('with a supplier opened, one started new, an id already there, and terms that are not days', async () => {
    expect((await bothWays(VendorsPage, { write: 'saved' }, async () => { await press('Edit Old Supplier'); await press('Save supplier'); })).asked.join()).toContain('"net_terms_days":null');
    expect((await bothWays(VendorsPage, {}, () => press('Edit Everlast'))).words).toContain('Start a new supplier');
    await bothWays(VendorsPage, {}, async () => { await press('Edit Everlast'); await press('Start a new supplier'); });
    expect((await bothWays(VendorsPage, {}, async () => { type('Supplier id', 'old'); type('Supplier name', 'x'); await press('Save supplier'); })).words).toContain('That id is already in use. Open that supplier');
    expect((await bothWays(VendorsPage, {}, async () => { await press('Edit Everlast'); type('Net terms in days', '1.5'); await press('Save supplier'); })).words).toContain('Net terms must be a whole number of days.');
  });
});

describe('what the new look adds', () => {
  const shelves = (box: HTMLElement) => [...box.querySelectorAll('.rack > section')].map((one) => [one.querySelector('h3')?.textContent, ...[...one.querySelectorAll('.carton .name')].map(say)]);

  it('stands each item on one shelf, what needs somebody first, and counts them at the top', async () => {
    const box = await open(GearPage, 'new', {});
    expect(shelves(box)).toEqual([
      ['On sale, something missing (2)', 'Hand wraps', 'Mouthguard'],
      ['On sale, ready to buy (2)', 'Training gloves', 'Their whole store'],
      ['On sale, not available (1)', 'Headguard with a very long name that goes on and on'],
      ['Club use, not in the shop (1)', 'Heavy bag'],
    ]);
    const tally = within(screen.getByRole('list', { name: 'What is on each shelf' }));
    expect(tally.getAllByRole('link').map((one) => [say(one), document.querySelector(one.getAttribute('href')!)?.tagName])).toEqual([
      ['2 On sale, something missing', 'H3'], ['2 On sale, ready to buy', 'H3'], ['1 On sale, not available', 'H3'], ['1 Club use, not in the shop', 'H3'],
    ]);
  });

  it('flags what an item lacks: loudly on sale, quietly in club use, and never a price on a whole store', async () => {
    const box = await open(GearPage, 'new', {});
    const tags = Object.fromEntries([...box.querySelectorAll('.carton')].map((one) => [say(one.querySelector('.name')!), [...one.querySelectorAll('.badge')].slice(2).map((tag) => `${say(tag)}${tag.matches('.quiet') ? ' (quiet)' : ''}`)]));
    expect(tags).toMatchObject({ 'Hand wraps': ['No checkout link'], Mouthguard: ['No price'], 'Their whole store': [], 'Training gloves': [], 'Heavy bag': ['No checkout link (quiet)', 'No price (quiet)'] });
  });

  it.each([['waiting'], ['fails'], [[]]] as Read[][])('counts nothing, and draws no shelf, of a list that is %j', async (read) => {
    const box = await open(GearPage, 'new', { items: [read] });
    expect(box.querySelector('.tally, .beam, .carton')).toBeNull();
    expect(box.querySelector('.rack') !== null).toBe(Array.isArray(read));
  });

  it('says what the form still needs as it is filled in', async () => {
    const needs = () => [...document.querySelectorAll('.needs li')].filter((one) => !one.matches('.there')).map(say);
    await open(GearPage, 'new', {});
    expect(needs()).toEqual(['Product id : still needed', 'Name : still needed', 'What we charge : still needed', 'Checkout link : still needed', 'Sell this on the public shop : still needed']);
    type('Product id', 'x'); type('Name', 'X'); type('Checkout link', 'https://www.shop.example.test');
    expect(needs()).toEqual(['Sell this on the public shop : still needed']);
    type('Checkout link', 'https://buy.stripe.com/x'); type('Availability', 'unavailable');
    expect(needs()).toEqual(['What we charge : still needed', 'Availability : still needed', 'Sell this on the public shop : still needed']);
    await open(VendorsPage, 'new', {});
    type('Supplier name', 'X');
    expect(needs()).toEqual(['Supplier id : still needed']);
  });

  it('brings the form to whoever pressed Edit, far below it', async () => {
    await open(GearPage, 'new', {});
    await press('Edit Heavy bag');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Edit item' }));
    await open(VendorsPage, 'new', {});
    await press('Edit Everlast');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Edit supplier' }));
  });
});
