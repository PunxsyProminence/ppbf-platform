/**
 * @jest-environment jsdom
 */

/**
 * SIGN-IN IN THE NEW LOOK (SignInRoom.tsx). How sign-in works is held by
 * SignInPanel.test.tsx, which runs in this look and in the old one
 * (SignInPanel.oldLook.test.tsx). Here is what the new drawing adds: the pad of
 * keys, a lock that gives nothing away, and the same page in both looks.
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from './look/looks';
import SignInPanel from './SignInPanel';

let authError: string | null = null;
const searchParams = { get: (key: string) => (key === 'error' ? authError : null) };
const router = { replace: jest.fn(), push: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => router, useSearchParams: () => searchParams }));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, onClick, className }: { readonly children: ReactNode; readonly href: string; readonly onClick?: (event: unknown) => void; readonly className?: string }) => (
    <a href={href} onClick={onClick} className={className}>{children}</a>
  ),
}));
jest.mock('@/components/AnnouncementBanner', () => ({ __esModule: true, default: () => <div data-testid="announcements" /> }));

const originalFetch = global.fetch;
let sent: { url: string; body: string }[] = [];
let loginAnswer: { status: number; body: unknown } = { status: 401, body: { error: 'Invalid account ID or PIN' } };

beforeEach(() => {
  authError = null;
  sent = [];
  loginAnswer = { status: 401, body: { error: 'Invalid account ID or PIN' } };
  window.localStorage.setItem(LOOK_KEY, 'try');
  global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
    sent.push({ url: String(url), body: String(init?.body ?? '') });
    const login = String(url).endsWith('/auth/login');
    return { ok: !login, status: login ? loginAnswer.status : 200, json: async () => (login ? loginAnswer.body : { authenticated: false }) } as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
  window.localStorage.clear();
});

async function open(look: 'old' | 'try' = 'try') {
  window.localStorage.setItem(LOOK_KEY, look);
  const page = render(<SignInPanel />);
  await act(async () => {});
  return page;
}
const pinForm = () => screen.getByRole('form', { name: 'Account ID & PIN' });
const pad = () => screen.getByRole('group', { name: 'Number keys' });
const pinBox = () => document.querySelector<HTMLInputElement>('#login-pin')!;
const lock = () => document.querySelector('.lock')!;
const press = (keys: string) => [...keys].forEach((key) => fireEvent.click(within(pad()).getByRole('button', { name: key })));
const logins = () => sent.filter(({ url }) => url.endsWith('/auth/login'));

describe('the pad of keys', () => {
  test('types into the PIN box, takes one back, clears, and stops at six', async () => {
    await open();
    press('407');
    expect(pinBox().value).toBe('407');
    fireEvent.click(screen.getByRole('button', { name: 'Take back one number' }));
    expect(pinBox().value).toBe('40');
    press('1234567');
    expect(pinBox().value).toBe('401234');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all the numbers' }));
    expect(pinBox().value).toBe('');
  });

  test('two keys pressed before the page has drawn the first are both in', async () => {
    await open();
    act(() => press('91'));
    expect(pinBox().value).toBe('91');
  });

  test('typing in the box still works, by the same rule, and goes on from the keys', async () => {
    await open();
    press('40');
    fireEvent.change(pinBox(), { target: { value: '40a7-12345' } });
    expect(pinBox().value).toBe('407123');
  });

  test('every key is a button that sends nothing, has a name, and is in the way of the Tab key', async () => {
    await open();
    const keys = within(pad()).getAllByRole('button');
    expect(keys.map((key) => key.getAttribute('aria-label') ?? key.textContent)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear all the numbers', '0', 'Take back one number']);
    keys.forEach((key) => {
      expect(key.getAttribute('type')).toBe('button');
      expect(key.tabIndex).toBe(0);
    });
  });

  test('nothing is sent at the sixth number, only by Sign In, and then what was pressed', async () => {
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Account ID' }), { target: { value: ' account-001 ' } });
    press('407123');
    await act(async () => {});
    expect(logins()).toEqual([]);
    await act(async () => {
      // False: the page is not sent away by the browser's own submit.
      expect(fireEvent.submit(pinForm())).toBe(false);
    });
    expect(logins().map(({ body }) => JSON.parse(body))).toEqual([{ account_id: 'account-001', pin: '407123' }]);
    expect(pinForm().textContent).toContain('Invalid account ID or PIN');
  });
});

describe('the lock gives nothing away', () => {
  test.each([1, 2, 3, 4, 5, 6])('two different PINs of %i digits draw the same lock and the same keys', async (length) => {
    const drawn: string[] = [];
    for (const pin of ['000000', '918273']) {
      const page = await open();
      press(pin.slice(0, length));
      expect(document.querySelectorAll('.lit')).toHaveLength(length);
      drawn.push(lock().outerHTML + pad().outerHTML);
      page.unmount();
    }
    expect(drawn[0]).toBe(drawn[1]);
  });

  test('the dial moves with each digit, and by six it is not back where it began', async () => {
    await open();
    const turned = () => document.querySelector<SVGGElement>('.dial')!.style.transform;
    const at = [turned()];
    [...'111111'].forEach((key) => { press(key); at.push(turned()); });
    expect(new Set(at).size).toBe(7);
    expect(at).not.toContain('rotate(360deg)');
  });

  test('no digit is announced, and a screen reader is not read the lock', async () => {
    await open();
    press('918273');
    expect(lock().getAttribute('aria-hidden')).toBe('true');
    expect(pinForm().querySelector('[aria-live], [role="status"], [role="alert"], [aria-pressed="true"]')).toBeNull();
    expect(pinBox().type).toBe('password');
    expect(pinForm().textContent).not.toContain('918273');
  });
});

/* The same page in both looks: its words, and every control with what it is called and what it can take. */
function pageOf(container: HTMLElement) {
  const copy = container.cloneNode(true) as HTMLElement;
  // What the new look adds or draws as furniture: the keys, and the "Or" between two ways in.
  copy.querySelectorAll('[aria-label="Number keys"], [aria-hidden="true"]').forEach((one) => one.remove());
  return {
    words: [...copy.querySelectorAll('h1, h2, p, label, button, a, [role]')].filter((one) => !one.querySelector('h1, h2, p, label, button, a')).map((one) => one.textContent?.trim()).filter(Boolean),
    controls: [...copy.querySelectorAll('input, button, a, form')].map((one) => ['id', 'type', 'autocomplete', 'inputmode', 'maxlength', 'placeholder', 'aria-label', 'aria-pressed', 'aria-labelledby', 'disabled', 'href', 'data-surface'].map((name) => one.getAttribute(name)).join('|')),
    alerts: [...copy.querySelectorAll('[role="alert"], [role="status"]')].map((one) => one.textContent),
  };
}

describe('the same page in both looks, in the same order', () => {
  test.each([
    ['at rest', null, async () => {}],
    ['a Microsoft account that was sent back', 'privileged_auth_required', async () => {}],
    ['an error nobody named', 'something-else', async () => {}],
    ['a PIN refused', null, async () => {
      fireEvent.change(document.querySelector('#login-account-id')!, { target: { value: 'an-account-with-a-very-long-name-that-goes-on-and-on-001' } });
      fireEvent.change(pinBox(), { target: { value: '123456' } });
      await act(async () => { fireEvent.submit(pinForm()); });
    }],
    ['too many tries', null, async () => {
      loginAnswer = { status: 429, body: {} };
      fireEvent.change(document.querySelector('#login-account-id')!, { target: { value: 'account-001' } });
      fireEvent.change(pinBox(), { target: { value: '123456' } });
      await act(async () => { fireEvent.submit(pinForm()); });
    }],
    ['no email given', null, async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Email Me A Link Instead' })); }); }],
    ['the PIN shown', null, async () => { fireEvent.click(screen.getByRole('button', { name: 'Show PIN' })); }],
  ])('%s', async (_state, error, act_) => {
    const seen = [];
    for (const look of ['old', 'try'] as const) {
      authError = error;
      const page = await open(look);
      await act_();
      expect(Boolean(document.querySelector('.lockers'))).toBe(look === 'try');
      seen.push({ ...pageOf(page.container), asked: sent.map(({ url, body }) => url + body) });
      sent = [];
      page.unmount();
    }
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[0].words.length).toBeGreaterThan(20);
  });

  test('Email Link comes first, then the PIN, then Microsoft', async () => {
    await open();
    expect(screen.getAllByRole('heading').map((one) => one.textContent)).toEqual(['Sign In', 'Email Link', 'Account ID & PIN', 'Microsoft Sign In', 'Need Help?', 'Gym Notice']);
  });

  test('the popover keeps the drawing it has, with its way to close', async () => {
    const onClose = jest.fn();
    render(<SignInPanel embedded onClose={onClose} />);
    await act(async () => {});
    expect(document.querySelector('.lockers')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close sign in' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
