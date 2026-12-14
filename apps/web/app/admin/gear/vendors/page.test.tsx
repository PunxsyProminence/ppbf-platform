/**
 * @jest-environment jsdom
 */

// A failed supplier read must not print "(0, 0 current)" in the heading:
// that count is a claim about a list nobody read.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import VendorsPage from './page';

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

test('a failed supplier read shows the error and no zero count', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<VendorsPage />);
  });

  expect(await screen.findByText('The supplier list could not be loaded.')).toBeTruthy();
  expect(screen.queryByText(/Suppliers \(0, 0 current\)/)).toBeNull();
});

// Lane BT, BOA-16: the page admits the gym admin only, so it wears no board-seat eyebrow.
test('the page title stands without a "Treasurer" eyebrow', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<VendorsPage />);
  });

  expect(screen.getByRole('heading', { level: 1, name: 'Suppliers and accounts' })).toBeTruthy();
  expect(screen.queryByText('Treasurer')).toBeNull();
});

// ---------------------------------------------------------------------------
// ADMINFORMS-1c
// ---------------------------------------------------------------------------

const STORED = {
  vendor_id: 'everlast',
  vendor_name: 'Everlast',
  account_number: 'EVL-1',
  discount_tier: 'gold',
  net_terms_days: 30,
  portal_url: 'https://portal.example.test',
  rep_name: 'Rep',
  rep_email: 'rep@example.test',
  rep_phone: '814-555-0100',
  notes: 'call first',
  active: true,
  product_count: 2,
  version: '2026-12-14 02:35:11.123456+00',
};

function reply(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body };
}

function mockServer(post: () => ReturnType<typeof reply> | Promise<never>, vendors: unknown[] = [STORED]) {
  const posts: Array<Record<string, unknown>> = [];
  global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return (await post()) as Response;
    }
    return reply(200, { vendors }) as Response;
  }) as unknown as typeof fetch;
  return posts;
}

async function openPage() {
  await act(async () => {
    render(<VendorsPage />);
  });
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('ADMINFORMS-1c: Edit, and no silent overwrite', () => {
  it('Edit fills every stored field; the id cannot be changed; the save is an update with the version', async () => {
    const posts = mockServer(() => reply(200, { ok: true }));
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Everlast' }));
    expect(field('Supplier id').readOnly).toBe(true);
    expect(field('Supplier name').value).toBe('Everlast');
    fireEvent.click(screen.getByRole('button', { name: 'Save supplier' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ mode: 'update', expected_version: STORED.version, vendor_id: 'everlast', net_terms_days: 30 });
  });

  it('a new supplier on a listed id is not sent: it says the id is in use and offers to open it', async () => {
    const posts = mockServer(() => reply(200, { ok: true }));
    await openPage();
    await screen.findByRole('button', { name: 'Edit Everlast' });
    fireEvent.change(field('Supplier id'), { target: { value: 'everlast' } });
    fireEvent.change(field('Supplier name'), { target: { value: 'Other' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(await screen.findByText('That id is already in use.')).toBeTruthy();
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Open that supplier' }));
    await waitFor(() => expect(field('Supplier name').value).toBe('Everlast'));
  });

  it('a 409 on a changed supplier shows the server words and a way to open it again', async () => {
    mockServer(() => reply(409, { error: 'This item changed after you opened it, possibly by your own last save. Open it again to see what is stored.' }));
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Everlast' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(await screen.findByText(/possibly by your own last save/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open it again' })).toBeTruthy();
  });

  it('a 5xx says not known, reads again, and says what the list shows', async () => {
    mockServer(() => reply(500, {}));
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Everlast' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(await screen.findByText(/not known whether this saved\. The list now shows this supplier with the values you sent/)).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it('a dropped connection with other values stored says so, and never "saved"', async () => {
    let reads = 0;
    global.fetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') throw new TypeError('network');
      reads += 1;
      return reply(200, { vendors: [reads === 1 ? STORED : { ...STORED, notes: 'someone else changed this' }] }) as Response;
    }) as unknown as typeof fetch;
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Everlast' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(await screen.findByText(/not known whether this saved\. The list shows this supplier with other values/)).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it('net terms that are not whole days are not sent', async () => {
    const posts = mockServer(() => reply(200, { ok: true }));
    await openPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Everlast' }));
    fireEvent.change(field('Net terms in days'), { target: { value: '1e2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save supplier' }));
    expect(await screen.findByText('Net terms must be a whole number of days.')).toBeTruthy();
    expect(posts).toHaveLength(0);
  });
});

describe('ADMINFORMS-1c: the fields are closed while a save runs', () => {
  it.each([
    ['a refusal', () => reply(400, { error: 'Unsupported net terms.' })],
    ['a lost reply', () => reply(503, {})],
  ])('closed while it waits; open again after %s, with what was typed still there', async (_label, answer) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mockServer((async () => { await gate; return answer(); }) as never, []);
    await openPage();
    fireEvent.change(field('Supplier id'), { target: { value: 'sting' } });
    fireEvent.change(field('Supplier name'), { target: { value: 'Sting' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save supplier' }));

    await waitFor(() => expect(field('Supplier name').matches(':disabled')).toBe(true));
    expect(field('Supplier id').matches(':disabled')).toBe(true);

    await act(async () => { release(); });
    await waitFor(() => expect(field('Supplier name').matches(':disabled')).toBe(false));
    expect(field('Supplier name').value).toBe('Sting');
    expect(field('Supplier id').value).toBe('sting');
  });
});

