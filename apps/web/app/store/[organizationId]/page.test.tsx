/**
 * @jest-environment jsdom
 */

/* FAM-21 (app scrub, lane U1). A product with no checkout link said "Ask at
   the gym" on a 44px bordered plate beside real Buy buttons: text drawn as a
   control that does nothing when tapped. It is a plain line of text now. */

import { Suspense, act } from 'react';
import { cleanup, render, screen } from '@testing-library/react';

import GymStorePage from './page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: React.ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  window.localStorage.clear();
});

const product = (overrides: Record<string, unknown>) => ({
  product_id: 'p1',
  name: 'Hand wraps',
  brand: '',
  description: '',
  category: 'Wraps',
  retail_price_cents: 1200,
  availability: 'in_stock',
  checkout_url: '',
  ...overrides,
});

async function renderStore(products: unknown[]) {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ products }) })) as unknown as typeof fetch;
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <GymStorePage params={Promise.resolve({ organizationId: 'gym-1' })} />
      </Suspense>,
    );
  });
}

test('a product with no checkout reads as a line of text, not a button-shaped plate', async () => {
  await renderStore([product({})]);

  const line = await screen.findByText('Not sold online. Ask at the gym.');
  expect(line.tagName).toBe('P');
  expect(line.className).not.toMatch(/min-h-|border|inline-flex|uppercase/);
  expect(screen.queryByText('Ask at the gym')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

test('a product with a checkout still offers Buy', async () => {
  await renderStore([product({ product_id: 'p2', checkout_url: 'https://checkout.example/x' })]);

  expect((await screen.findByRole('link', { name: /^Buy at checkout\.example ?: Hand wraps$/ })).getAttribute('href')).toBe('https://checkout.example/x');
  expect(screen.queryByText('Not sold online. Ask at the gym.')).toBeNull();
});

test('an item with a checkout that is unavailable just now does not say it is not sold online', async () => {
  await renderStore([product({ product_id: 'p3', availability: 'unavailable', checkout_url: 'https://checkout.example/y' })]);

  expect(await screen.findByText('Ask at the gym.')).toBeTruthy();
  expect(screen.getByText('Not available just now')).toBeTruthy();
  expect(screen.queryByText(/Not sold online/)).toBeNull();
  expect(screen.queryByRole('link', { name: /^Buy/ })).toBeNull();
});

/* FAM-22 (app scrub; lane AS-9, AS9-7): the page is not blank while the read
   is out, and its heading names the gym from the public list of shops (AS-9
   Q12 = A, no server change). */
describe('the gym is named, and the page is not blank while loading', () => {
  function installFetch(list: { ok: boolean; stores?: unknown[] }, products: unknown[] = []) {
    const calls: Array<{ url: string; credentials: unknown }> = [];
    global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, credentials: init?.credentials });
      if (url.includes('organization_id=')) return { ok: true, json: async () => ({ products }) };
      return { ok: list.ok, json: async () => ({ stores: list.stores ?? [] }) };
    }) as unknown as typeof fetch;
    return calls;
  }

  async function renderGym() {
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <GymStorePage params={Promise.resolve({ organizationId: 'gym-1' })} />
        </Suspense>,
      );
    });
  }

  test('the heading names the gym from the list of shops', async () => {
    const calls = installFetch({ ok: true, stores: [
      { organization_id: 'gym-2', organization_name: 'Other Gym', listed_product_count: 1 },
      { organization_id: 'gym-1', organization_name: 'Test Gym', listed_product_count: 1 },
    ] });
    await renderGym();

    expect((await screen.findByRole('heading', { level: 1 })).textContent?.trim()).toBe('Test Gym Gear Store');
    // The list read is the public one: no gym id in it, and no cookie sent.
    const listReads = calls.filter((call) => !call.url.includes('organization_id='));
    expect(listReads.map((call) => call.url)).toEqual(['/api/public/store']);
    expect(calls.every((call) => call.credentials === 'omit')).toBe(true);
  });

  test('a list read that failed names no gym, even if its body lists this one', async () => {
    installFetch({ ok: false, stores: [{ organization_id: 'gym-1', organization_name: 'Test Gym' }] });
    await renderGym();
    expect(screen.getByRole('heading', { level: 1 }).textContent?.trim()).toBe('Gear Store');
  });

  test('a list without this gym names no gym, and never another gym', async () => {
    installFetch({ ok: true, stores: [{ organization_id: 'gym-2', organization_name: 'Other Gym' }] });
    await renderGym();
    expect(screen.getByRole('heading', { level: 1 }).textContent?.trim()).toBe('Gear Store');
    cleanup();
  });

  test('a loading line shows until the products answer, and then goes', async () => {
    let answer: (value: unknown) => void = () => {};
    global.fetch = jest.fn((input: unknown) => {
      if (String(input).includes('organization_id=')) {
        return new Promise((resolve) => { answer = resolve; });
      }
      return Promise.resolve({ ok: false, json: async () => ({}) });
    }) as unknown as typeof fetch;
    await renderGym();

    expect(screen.getByRole('status').textContent).toBe("Loading this gym's shop...");
    expect(screen.queryByText('Nothing is on sale from this gym just now.')).toBeNull();

    await act(async () => {
      answer({ ok: true, json: async () => ({ products: [] }) });
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Nothing is on sale from this gym just now.')).toBeTruthy();
  });
});

test('the store is laid out by what a person came for, the newcomer\'s shelf first, with the company on each item', async () => {
  await renderStore([
    product({ product_id: 'a', name: 'Gloves', brand: 'Ridge', category: 'Gloves' }),
    product({ product_id: 'b', name: 'First kit', category: 'Start here' }),
    product({ product_id: 'c', name: 'Bag gloves', brand: 'Loom', category: 'gloves' }),
  ]);
  const shelves = await screen.findAllByRole('region');
  expect(shelves.map((shelf) => [shelf.querySelector('h2')?.textContent, ...[...shelf.querySelectorAll('h3')].map((one) => one.textContent)])).toEqual([
    ['Start here', 'First kit'], ['Gloves', 'Gloves', 'Bag gloves'],
  ]);
  expect(screen.getByText('Ridge')).toBeTruthy();
});

test('a link to a whole store shows no price or stock of ours, opens on its own, and says so when it is shut', async () => {
  // The old drawing, which folds with a class of its own; the new one's is read in storeNewLook.test.tsx.
  window.localStorage.setItem('ppbf.look', 'old');
  const store = { name: 'Our team shop', brand: 'Loom', retail_price_cents: 0, checkout_url: `https://${'long'.repeat(9)}.loom.example/ppbf` };
  await renderStore([product({ product_id: 'a', ...store }), product({ product_id: 'b', ...store, name: 'Shut shop', availability: 'unavailable' })]);
  const [open, shut] = (await screen.findAllByRole('listitem')).map((one) => one);
  expect(open.textContent).toContain('Prices are in their store');
  expect(open.textContent).not.toMatch(/\$0\.00|In stock/);
  const link = open.querySelector('a') as HTMLAnchorElement;
  expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
  // A long address folds inside its card instead of pushing the page sideways.
  expect(link.className).toContain('[overflow-wrap:anywhere]');
  expect(shut.querySelector('a')).toBeNull();
  expect(shut.textContent).toContain('Not available just now');
  expect(screen.getByText(/You pay on the seller's own checkout page/)).toBeTruthy();
});
