/**
 * @jest-environment jsdom
 */

// A failed catalogue read must not print "(0, 0 on sale)" in the heading:
// that count is a claim about a list nobody read.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import GearPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

afterEach(() => {
  jest.restoreAllMocks();
});

test('a failed catalogue read shows the error and no zero count', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<GearPage />);
  });

  expect(await screen.findByText('The catalogue could not be loaded.')).toBeTruthy();
  expect(screen.queryByText(/The catalogue \(0, 0 on sale\)/)).toBeNull();
});

// Lane BT, BOA-16: the page admits the gym admin only, so it wears no board-seat eyebrow.
test('the page title stands without a "Treasurer" eyebrow', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<GearPage />);
  });

  expect(screen.getByRole('heading', { level: 1, name: 'Equipment and margin' })).toBeTruthy();
  expect(screen.queryByText('Treasurer')).toBeNull();
});

// ---------------------------------------------------------------------------
// ADMINFORMS-1a
// ---------------------------------------------------------------------------

const STORED = {
  product_id: 'gloves-12oz',
  name: 'Training gloves',
  brand: 'Everlast',
  description: 'Twelve ounce, velcro.',
  category: 'gloves',
  vendor_id: 'everlast',
  wholesale_cost_cents: 2000,
  retail_price_cents: 4050,
  listed_publicly: true,
  availability: 'order_only',
  checkout_url: 'https://checkout.example.test/gloves',
  margin_cents: 2050,
  margin_percent: 50.6,
  version: '2026-12-14 02:35:11.123456+00',
};

type Handler = (url: string, init?: RequestInit) => Partial<Response> & { json: () => Promise<unknown> } | Promise<never>;

function reply(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body };
}

function mockServer(opts: { items?: unknown[]; vendors?: 'fail' | unknown[]; post?: Handler }) {
  const posts: Array<Record<string, unknown>> = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('gear-vendors')) {
      return (opts.vendors === 'fail' ? reply(500, {}) : reply(200, { vendors: opts.vendors ?? [{ vendor_id: 'everlast', vendor_name: 'Everlast', active: true }] })) as Response;
    }
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return (await opts.post!(url, init)) as Response;
    }
    return reply(200, { items: opts.items ?? [STORED] }) as Response;
  }) as unknown as typeof fetch;
  return posts;
}

async function openPage() {
  await act(async () => {
    render(<GearPage />);
  });
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('ADMINFORMS-1a: Edit fills the form with everything stored', () => {
  it('fills availability, description, checkout link, supplier, listing and dollars; the id cannot be changed', async () => {
    mockServer({});
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Training gloves' }));

    expect(field('Product id').value).toBe('gloves-12oz');
    expect(field('Product id').readOnly).toBe(true);
    expect(field('Availability').value).toBe('order_only');
    expect(field('Description').value).toBe('Twelve ounce, velcro.');
    expect(field('Checkout link').value).toBe('https://checkout.example.test/gloves');
    expect(field('Bought from').value).toBe('everlast');
    expect(field('Sell this on the public shop').checked).toBe(true);
    expect(field('What we pay').value).toBe('20.00');
    expect(field('What we charge').value).toBe('40.50');
    expect(screen.getByRole('heading', { name: 'Edit item' })).toBeTruthy();
  });

  it('the list shows availability, checkout link and description that were never shown', async () => {
    mockServer({});
    await openPage();
    expect(await screen.findByText(/^To order/, { selector: 'p' })).toBeTruthy();
    expect(screen.getByText(/Checkout link: https:\/\/checkout\.example\.test\/gloves/)).toBeTruthy();
    expect(screen.getByText('Twelve ounce, velcro.')).toBeTruthy();
  });

  it('keeps the stored supplier in the picker when the supplier list failed to load, and saves it', async () => {
    const posts = mockServer({ vendors: 'fail', post: () => reply(200, { ok: true }) });
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Training gloves' }));

    expect(field('Bought from').value).toBe('everlast');
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ mode: 'update', vendor_id: 'everlast', expected_version: STORED.version });
  });
});

describe('ADMINFORMS-1a: a new item on a taken id', () => {
  it('is not sent: says the id is in use and offers to open that item', async () => {
    const posts = mockServer({ post: () => reply(200, { ok: true }) });
    await openPage();
    await screen.findByRole('button', { name: 'Edit Training gloves' });
    fireEvent.change(field('Product id'), { target: { value: 'gloves-12oz' } });
    fireEvent.change(field('Name'), { target: { value: 'Something else' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));

    expect(await screen.findByText('That id is already in use.')).toBeTruthy();
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Open that item' }));
    await waitFor(() => expect(field('Name').value).toBe('Training gloves'));
  });

  it('the server refusing it (409) shows its words and the same way to open it', async () => {
    mockServer({ items: [], post: () => reply(409, { error: 'That id is already in use. Open that item to change it.' }) });
    await openPage();
    fireEvent.change(field('Product id'), { target: { value: 'gloves-12oz' } });
    fireEvent.change(field('Name'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));
    expect(await screen.findByText(/already in use\. Open that item/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open that item' })).toBeTruthy();
  });
});

describe('ADMINFORMS-1a: refusals and lost replies', () => {
  async function editAndSave(post: Handler, items: unknown[] = [STORED]) {
    const posts = mockServer({ items, post });
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Training gloves' }));
    fireEvent.change(field('What we charge'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));
    return posts;
  }

  it('a 409 on a changed item shows the server words and a way to open it again', async () => {
    await editAndSave(() => reply(409, { error: 'This item changed after you opened it, possibly by your own last save. Open it again to see what is stored.' }));
    expect(await screen.findByText(/possibly by your own last save/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open it again' }));
    await waitFor(() => expect(field('What we charge').value).toBe('40.50'));
  });

  it('a 5xx says it is not known, reads again, and compares with what the server stores', async () => {
    // The server trims text and turns an empty category into "general": a
    // stored row that differs from the typed text only in those ways still matches.
    const post: Handler = () => reply(500, {});
    mockServer({ items: [{ ...STORED, retail_price_cents: 4500, category: 'general' }], post });
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Training gloves' }));
    fireEvent.change(field('Category'), { target: { value: '   ' } });
    fireEvent.change(field('What we charge'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));

    expect(await screen.findByText(/not known whether this saved\. The catalogue now shows this item with the values you sent/)).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
    expect(screen.queryByText('That could not be saved.')).toBeNull();
  });

  it('a dropped connection with other values in the record says so', async () => {
    await editAndSave(() => Promise.reject(new TypeError('network')) as never);
    expect(await screen.findByText(/not known whether this saved\. The catalogue shows this item with other values/)).toBeTruthy();
  });

  it('a lost reply and a failed re-read says it cannot check, and never "saved"', async () => {
    let gets = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('gear-vendors')) return reply(200, { vendors: [] }) as Response;
      if (init?.method === 'POST') return reply(503, {}) as Response;
      gets += 1;
      return (gets === 1 ? reply(200, { items: [STORED] }) : reply(500, {})) as Response;
    }) as unknown as typeof fetch;
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Training gloves' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));
    expect(await screen.findByText(/could not be read again to check/)).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it('after a lost reply the form still holds the old version, so a second press is refused and worded for both cases', async () => {
    let posts = 0;
    mockServer({
      post: () => {
        posts += 1;
        return posts === 1
          ? reply(500, {})
          : reply(409, { error: 'This item changed after you opened it, possibly by your own last save. Open it again to see what is stored.' });
      },
    });
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Training gloves' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));
    await screen.findByText(/not known whether this saved/);
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));
    expect(await screen.findByText(/possibly by your own last save/)).toBeTruthy();
  });
});

describe('ADMINFORMS-1c: the fields are closed while a save runs', () => {
  it.each([
    ['a refusal', () => reply(409, { error: 'That id is already in use. Open that item to change it.' })],
    ['a lost reply', () => reply(500, {})],
  ])('closed while it waits; open again after %s, with what was typed still there', async (_label, answer) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockServer({ items: [], post: (async () => { await gate; return answer(); }) as never });
    await openPage();
    fireEvent.change(field('Product id'), { target: { value: 'new-item' } });
    fireEvent.change(field('Name'), { target: { value: 'New item' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save item' }));

    await waitFor(() => expect(field('Name').matches(':disabled')).toBe(true));
    expect(field('Description').matches(':disabled')).toBe(true);
    expect(field('Product id').matches(':disabled')).toBe(true);

    await act(async () => { release(); });
    await waitFor(() => expect(field('Name').matches(':disabled')).toBe(false));
    expect(field('Name').value).toBe('New item');
    expect(field('Product id').value).toBe('new-item');
  });
});


test('a new item starts with no category, so the store\'s shelves are offered, and says how to list a whole store', async () => {
  mockServer({});
  await openPage();
  // A browser offers only the suggestions that match what is typed already.
  expect(field('Category').value).toBe('');
  const offered = document.getElementById(field('Category').getAttribute('list') ?? '');
  expect([...(offered?.querySelectorAll('option') ?? [])].map((one) => one.value)[0]).toBe('Start here');
  expect(document.getElementById(field('What we charge').getAttribute('aria-describedby') ?? '')?.textContent).toContain('leave this at 0');
});
