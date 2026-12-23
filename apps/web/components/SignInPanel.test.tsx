/**
 * @jest-environment jsdom
 */

/**
 * THE FRONT DOOR HAD NO TEST.
 *
 * SignInPanel is the single component behind both /login and the /public
 * sign-in popover -- every person who uses this platform passes through it --
 * and nothing in the repository rendered it. This file exists because the
 * board treatment below touched it, and restyling an untested sign-in flow is
 * how a gym finds out on a Monday that nobody can get in.
 *
 * The board treatment these were written alongside has been reverted -- it
 * rendered dark-on-dark and unreadable. These tests were the valuable half of
 * that work and none of them depended on it: they describe what the door must
 * DO, not what it looks like, so they outlive any number of restyles. Deleting
 * them along with the styling would have put the front door back to having no
 * test at all, which is how it got into this state.
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { clearRoleSession, createPersistentRoleSession, getRoleSessionSnapshot } from './roleSession';
import SignInPanel from './SignInPanel';

/* The `?error=` a refusal redirect arrives with. A plain mutable value rather
   than a jest mock: `jest.clearAllMocks()` below clears calls but not a queued
   return value, so a mocked `get` would leak the previous test's refusal into
   the next one. This is reset in beforeEach with everything else. */
let authErrorParam: string | null = null;
const searchParams = { get: (key: string) => (key === 'error' ? authErrorParam : null) };
const router = { replace: jest.fn(), push: jest.fn() };

jest.mock('next/navigation', () => ({
  useRouter: () => router,
  useSearchParams: () => searchParams,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  // onClick passes through, as next/link's does, so a link that waits
  // (SIGNOUT-3, "/activate") can be tested.
  default: ({ children, href, onClick }: { readonly children: ReactNode; readonly href: string; readonly onClick?: (event: unknown) => void }) => (
    <a href={href} onClick={onClick}>{children}</a>
  ),
}));

/* The Microsoft door leaves the page (window.location.assign), which jsdom
   cannot do; this records the moment it would (SIGNOUT-3). */
const mockStartMicrosoft = jest.fn();
jest.mock('@/src/client/loginPageHelpers', () => ({
  createMicrosoftSignInHandler: () => () => mockStartMicrosoft(),
}));

/* Reaches the network on mount and is not what this file is about. */
jest.mock('@/components/AnnouncementBanner', () => ({
  __esModule: true,
  default: () => <div data-testid="announcements" />,
}));

const originalFetch = global.fetch;

beforeEach(() => {
  authErrorParam = null;
  jest.clearAllMocks();
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

async function renderPanel(props: { embedded?: boolean } = {}) {
  const result = render(<SignInPanel {...props} />);
  // The panel checks for an existing session on mount.
  await act(async () => {});
  return result;
}

/**
 * THE PICKER IS GONE (approved layout AF-01 / AF-M02, 2026-08-22).
 *
 * Five of these tests used to click a method tab before asserting anything,
 * because only one method was rendered at a time and a default had to be
 * chosen. All three now stand open on the page together, so the contract they
 * describe gets STRONGER rather than weaker: every way in is not merely
 * reachable, it is present without anybody having to find the tab first.
 * That is the same promise the file was written to keep -- what the door must
 * DO -- restated for a door with three openings instead of one with a switch.
 */
describe('every way in still works', () => {
  test('offers all three sign-in methods at once, with no picker to find', async () => {
    await renderPanel();

    expect(screen.getByRole('button', { name: /continue with microsoft/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^email me a link instead$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeTruthy();
  });

  test('a way to enter a PIN is on the page from the start', async () => {
    const { container } = await renderPanel();

    // By its id: the parent password box is an input[type="password"] too,
    // and would satisfy a looser selector with the PIN field gone.
    expect(container.querySelector('#login-pin')).toBeTruthy();
  });

  test('a way to enter an email is on the page from the start', async () => {
    const { container } = await renderPanel();

    expect(container.querySelector('input[type="email"]')).toBeTruthy();
  });

  /* A PIN typed wrong on a shared tablet costs a rate-limit lockout, so the
     field can be read back. aria-pressed is the whole accessible answer to
     "is it showing"; the glyph sits on top of it, not instead of it. */
  test('the PIN can be revealed and hidden again', async () => {
    const { container } = await renderPanel();

    const reveal = screen.getByRole('button', { name: /show pin/i });
    expect(reveal.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('#login-pin')?.getAttribute('type')).toBe('password');

    await act(async () => {
      fireEvent.click(reveal);
    });

    expect(container.querySelector('#login-pin')?.getAttribute('type')).toBe('text');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /hide pin/i }));
    });

    expect(container.querySelector('#login-pin')?.getAttribute('type')).toBe('password');
  });

  test('a first-time member can still reach activation', async () => {
    const { container } = await renderPanel();

    expect(container.querySelector('a[href="/activate"]')).toBeTruthy();
  });

  /* One name for one link (lane AS-8, scrub ATH-15, Q14 A on #2020; OD-2026-10-17-001
     ruling 1): /athlete/sign-in calls its /activate link "Set up your sign-in", so this
     panel does too. */
  test('the activation link has the athlete sign-in page\'s name', async () => {
    const { container } = await renderPanel();

    const link = screen.getByRole('link', { name: 'Set up your sign-in' });
    expect(link.getAttribute('href')).toBe('/activate');
    expect(container.textContent ?? '').not.toContain('Set up your account');
  });

  /* ATH-15, Jason 2026-11-23 Q5 "A" (lane SIGNIN-FIX #2143): one athlete PIN
     form, here. The link to a second "simple" PIN page is gone (that address
     now redirects to this form), and the form is a gym-floor surface, so the
     kiosk floor lifts its labels to 19.1px and its controls to 55px. */
  test('there is one athlete PIN form: no link to a second one, and it is a gym-floor surface', async () => {
    const { container } = await renderPanel();

    expect(container.querySelector('a[href="/athlete/sign-in"]')).toBeNull();
    expect(screen.queryByText(/Simple Athlete PIN Sign-In/i)).toBeNull();
    const pinForm = screen.getByRole('form', { name: 'Account ID & PIN' });
    expect(pinForm.getAttribute('data-surface')).toBe('kiosk');
    expect(pinForm.querySelector('#signin-pin-heading')).toBeTruthy();
    // Only the PIN form: the parents' and staff's ways keep the desk sizes.
    expect(container.querySelectorAll('[data-surface="kiosk"]')).toHaveLength(1);
  });

  test('someone who has forgotten a PIN is sent to the gym office', async () => {
    const { container } = await renderPanel();

    expect((container.textContent ?? '').replace(/\s+/g, ' ')).toContain(
      'If you do not have an Account ID or PIN, or if you have forgotten your PIN, ask the gym office.',
    );
  });

  /* OW25-46 A (Jason: the gym office). Creating an account, issuing an
     activation code and resetting a PIN are organization admin only
     (athlete-accounts, activation-codes and accounts/pin-reset routes), so the
     help names the office, never a coach. */
  test('sign-in help sends people to the gym office, not a coach', async () => {
    const { container } = await renderPanel();
    const text = (container.textContent ?? '').replace(/\s+/g, ' ');

    expect(text).toContain('Enter your Account ID and PIN. Ask the gym office if you do not have one.');
    expect(text).toContain(
      'If you do not have an Account ID or PIN, or if you have forgotten your PIN, ask the gym office. '
      + 'The office can create a new account or reset your PIN.',
    );
    expect(text).not.toMatch(/ask your coach|coach or admin|admin or coach/i);
  });

  /* The approved mobile board carried "Your PIN is local and never leaves
     your device". The PIN is POSTed to /api/pilot/auth/login, so that line is
     false, and a false security claim on a door used by children is the one
     thing a decoration pass must never ship. This test is what keeps it out. */
  test('claims nothing false about where the PIN goes', async () => {
    const { container } = await renderPanel();

    expect(container.textContent).not.toMatch(/never leaves your device/i);
  });

  /* This assertion used to read `toMatch(/access logged/i)` -- it pinned the
     claim rather than checking it, and the claim was false. Nothing on any of
     the three doors records a refused attempt: PIN 401s before
     auditLoginEvent, magic-link consume 401s before its write, requesting a
     link deliberately writes nothing, and auditEventTypes.ts has no failure
     type to record one with. The panel may therefore promise a record of
     successes and nothing wider. Both directions are asserted, because the
     defect this replaces was a true-sounding line nobody re-derived. */
  test('promises only the sign-in record the system actually keeps', async () => {
    const { container } = await renderPanel();

    expect(container.textContent).toMatch(/successful sign-ins are recorded/i);
    expect(container.textContent).not.toMatch(/access logged/i);
    expect(container.textContent).not.toMatch(/every attempt/i);
  });
});

/**
 * THE PARENT PASSWORD (OD-2026-10-01-002 section 3 item 4): a password box
 * under the email box, and two buttons, "Sign In" and "Email Me A Link
 * Instead". The emailed link is still there for everyone it was there for.
 */
describe('email, with a password or with a link', () => {
  type Reply = { status: number; body?: unknown };

  /** Answers by path; anything unlisted is the mount-time session check finding nobody. */
  function answer(replies: Record<string, Reply>) {
    const calls: Array<{ path: string; body: unknown }> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const reply = replies[path] ?? { status: 401, body: {} };
      return {
        ok: reply.status >= 200 && reply.status < 300,
        status: reply.status,
        json: async () => reply.body ?? {},
      };
    }) as unknown as typeof fetch;
    return calls;
  }

  const LOGIN = '/api/pilot/auth/password/login';
  const LINK = '/api/pilot/auth/magic-link/request';

  function type(container: HTMLElement, selector: string, value: string) {
    fireEvent.change(container.querySelector(selector)!, { target: { value } });
  }

  const passwordButton = () => screen.getByRole('button', { name: /sign in with password/i }) as HTMLButtonElement;
  const linkButton = () => screen.getByRole('button', { name: /email me a link instead/i }) as HTMLButtonElement;

  test('the password box sits under the email box, and both buttons carry the owner’s words', async () => {
    const { container } = await renderPanel();

    const email = container.querySelector('#magic-link-email')!;
    const password = container.querySelector('#magic-link-password')!;
    expect(password.getAttribute('type')).toBe('password');
    expect(email.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(passwordButton().textContent).toBe('Sign In');
    expect(linkButton().textContent).toBe('Email Me A Link Instead');
  });

  test('no longer says there is no password to remember', async () => {
    const { container } = await renderPanel();

    expect(container.textContent).not.toMatch(/no password to remember/i);
  });

  test('Sign In waits for both an email and a password; the link button does not', async () => {
    const { container } = await renderPanel();

    expect(passwordButton().disabled).toBe(true);
    expect(linkButton().disabled).toBe(false);

    await act(async () => { type(container, '#magic-link-email', 'parent@example.com'); });
    expect(passwordButton().disabled).toBe(true);

    await act(async () => { type(container, '#magic-link-password', 'three small boats'); });
    expect(passwordButton().disabled).toBe(false);
  });

  test('Sign In posts the email and the password exactly as typed, and no link is asked for', async () => {
    const { container } = await renderPanel();
    const calls = answer({ [LOGIN]: { status: 200, body: { ok: true, role: 'parent' } } });

    await act(async () => {
      type(container, '#magic-link-email', '  parent@example.com ');
      type(container, '#magic-link-password', '  three small boats ');
    });
    await act(async () => { fireEvent.click(passwordButton()); });

    // The email is trimmed. The password is not: a space is part of it.
    expect(calls.find((call) => call.path === LOGIN)?.body)
      .toEqual({ email: 'parent@example.com', password: '  three small boats ' });
    expect(calls.some((call) => call.path === LINK)).toBe(false);
    // And the server is asked who that is, rather than the reply being trusted.
    expect(calls[calls.length - 1].path).toBe('/api/pilot/auth/session');
  });

  test('a refusal says one thing whatever the reason, in brass, and points at the link', async () => {
    const { container } = await renderPanel();
    answer({ [LOGIN]: { status: 401, body: { error: 'Invalid credentials' } } });

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'not the password');
    });
    await act(async () => { fireEvent.click(passwordButton()); });

    expect(container.querySelector('[data-refusal-stamp]')?.getAttribute('data-refusal-stamp')).toBe('cannot_be_done');
    expect(container.textContent).toContain('Email or password not recognised. Try again, or use Email Me A Link Instead');
    expect(container.innerHTML).not.toMatch(/--locked/);
    expect(router.replace).not.toHaveBeenCalled();
  });

  test('being made to wait is a wait, not a refusal', async () => {
    const { container } = await renderPanel();
    answer({ [LOGIN]: { status: 429, body: { error: 'Too many sign-in attempts. Please wait a few minutes.' } } });

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'three small boats');
    });
    await act(async () => { fireEvent.click(passwordButton()); });

    expect(container.querySelector('[data-refusal-stamp]')?.getAttribute('data-refusal-stamp')).toBe('wait');
  });

  test('both buttons are off while a sign-in is in flight, so it cannot be sent twice', async () => {
    const { container } = await renderPanel();
    let finish!: (value: unknown) => void;
    const calls: string[] = [];
    global.fetch = jest.fn((input: RequestInfo | URL) => {
      calls.push(new URL(String(input), 'http://localhost').pathname);
      return new Promise((resolve) => { finish = resolve; });
    }) as unknown as typeof fetch;

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'three small boats');
    });
    // Held by reference: while a request is out, each button's name changes.
    const signIn = passwordButton();
    const link = linkButton();
    await act(async () => { fireEvent.click(signIn); });

    expect(signIn.disabled).toBe(true);
    expect(link.disabled).toBe(true);
    // And a screen reader is told so: the label does not hide the busy text.
    expect(screen.getByRole('button', { name: 'Signing In…' })).toBe(signIn);
    await act(async () => { fireEvent.click(signIn); });
    await act(async () => {
      fireEvent.keyDown(container.querySelector('#magic-link-password')!, { key: 'Enter' });
    });
    expect(calls).toEqual([LOGIN]);

    await act(async () => { finish({ ok: false, status: 401, json: async () => ({}) }); });
    expect(signIn.disabled).toBe(false);
  });

  test('Email Me A Link Instead still asks for the link, and sends no password', async () => {
    const { container } = await renderPanel();
    const calls = answer({ [LINK]: { status: 202, body: { ok: true } } });

    await act(async () => {
      type(container, '#magic-link-email', 'coach@example.com');
      type(container, '#magic-link-password', 'typed and then thought better of');
    });
    await act(async () => { fireEvent.click(linkButton()); });

    expect(calls.find((call) => call.path === LINK)?.body).toEqual({ email: 'coach@example.com' });
    expect(calls.some((call) => call.path === LOGIN)).toBe(false);
    expect(container.textContent).toMatch(/a sign-in link is on its way/i);
  });

  test('a correct sign-in lands on the dashboard the server names for that session', async () => {
    const { container } = await renderPanel();
    answer({
      [LOGIN]: { status: 200, body: { ok: true, role: 'parent' } },
      '/api/pilot/auth/session': {
        status: 200,
        body: { authenticated: true, account_id: 'parent@example.com', role: 'parent', organization_id: 'org-1', auth_provider: 'microsoft' },
      },
    });

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'three small boats');
    });
    await act(async () => { fireEvent.click(passwordButton()); });

    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith('/parent/dashboard');
    expect(container.querySelector('[data-refusal-stamp]')).toBeNull();
  });

  /* The password was accepted and the session check after it never answers.
     Each request hangs until its own signal aborts it, as a real fetch does;
     one given no signal hangs for good. */
  test.each([
    ['the sign-in request', LOGIN],
    ['the session check after a correct sign-in', '/api/pilot/auth/session'],
  ])('%s never answering gives the buttons back after ten seconds', async (_label, hangingPath) => {
    const { container } = await renderPanel();
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path !== hangingPath) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, role: 'parent' }) });
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
        });
      });
    }) as unknown as typeof fetch;

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'three small boats');
    });
    const signIn = passwordButton();
    const link = linkButton();

    jest.useFakeTimers();
    try {
      await act(async () => { fireEvent.click(signIn); });
      expect(signIn.disabled).toBe(true);
      expect(link.disabled).toBe(true);

      await act(async () => { jest.advanceTimersByTime(9_000); });
      expect(signIn.disabled).toBe(true);

      await act(async () => { jest.advanceTimersByTime(1_500); });
    } finally {
      jest.useRealTimers();
    }

    expect(signIn.disabled).toBe(false);
    expect(link.disabled).toBe(false);
    expect(container.textContent).toContain('Could not reach the gym right now');
    expect(router.replace).not.toHaveBeenCalled();
  });

  test.each([500, 503])('a %i is the gym not answering, not a password that was not recognised', async (status) => {
    const { container } = await renderPanel();
    answer({ [LOGIN]: { status, body: { error: 'Internal server error' } } });

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'three small boats');
    });
    await act(async () => { fireEvent.click(passwordButton()); });

    expect(container.textContent).toContain('Could not reach the gym right now');
    expect(container.textContent).not.toMatch(/not recognised/i);
  });

  /**
   * ONLY A 202 IS "SENT". The route answers 202 for every address, with or
   * without an account; anything else is the gym not answering (a rate-limit
   * store it could not reach, a proxy page, a deploy mid-restart). The panel
   * used to show every one of those as "on its way" -- a link that never
   * existed, to a parent who then waited for it.
   */
  describe('the Email Link door says "sent" only for the answer that means sent', () => {
    // The sentence the password door already uses for the gym not answering.
    // It claims nothing about sending: a gateway's 502 can arrive after the
    // server sent the link, so "not sent" would sometimes be false.
    const NOT_SENT = /Could not reach the gym right now/i;
    const ON_ITS_WAY = /a sign-in link is on its way/i;

    async function askForLink(container: HTMLElement) {
      await act(async () => { type(container, '#magic-link-email', 'parent@example.com'); });
      await act(async () => { fireEvent.click(linkButton()); });
    }

    test('202: on its way, and no refusal', async () => {
      const { container } = await renderPanel();
      answer({ [LINK]: { status: 202, body: { ok: true } } });

      await askForLink(container);

      expect(container.textContent).toMatch(ON_ITS_WAY);
      expect(container.textContent).not.toMatch(NOT_SENT);
      expect(container.querySelector('[data-refusal-stamp]')).toBeNull();
    });

    test.each([200, 204, 404, 500, 502, 503])(
      'a %i is not "sent": the gym-not-answering sentence, as a refusal and not a wait',
      async (status) => {
        const { container } = await renderPanel();
        answer({ [LINK]: { status, body: { ok: true } } });

        await askForLink(container);

        expect(container.textContent).not.toMatch(ON_ITS_WAY);
        expect(container.textContent).toMatch(NOT_SENT);
        expect(container.querySelector('[data-refusal-stamp]')?.getAttribute('data-refusal-stamp')).toBe('cannot_be_done');
      },
    );

    test('the request never leaving the browser is not "sent" either', async () => {
      const { container } = await renderPanel();
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        if (new URL(String(input), 'http://localhost').pathname === LINK) throw new TypeError('Failed to fetch');
        return { ok: false, status: 401, json: async () => ({}) };
      }) as unknown as typeof fetch;

      await askForLink(container);

      expect(container.textContent).not.toMatch(ON_ITS_WAY);
      expect(container.textContent).toMatch(NOT_SENT);
    });

    test('a 429 is still a wait, and a 400 still names the address', async () => {
      const { container } = await renderPanel();
      answer({ [LINK]: { status: 429, body: {} } });
      await askForLink(container);
      expect(container.querySelector('[data-refusal-stamp]')?.getAttribute('data-refusal-stamp')).toBe('wait');
      expect(container.textContent).not.toMatch(ON_ITS_WAY);

      answer({ [LINK]: { status: 400, body: {} } });
      await act(async () => { fireEvent.click(linkButton()); });
      expect(container.textContent).toContain('That does not look like an email address');
      expect(container.textContent).not.toMatch(ON_ITS_WAY);
    });

    test('a later request that fails takes down the "on its way" from an earlier one that succeeded', async () => {
      const { container } = await renderPanel();
      answer({ [LINK]: { status: 202, body: { ok: true } } });
      await askForLink(container);
      expect(container.textContent).toMatch(ON_ITS_WAY);

      answer({ [LINK]: { status: 503, body: {} } });
      await act(async () => { fireEvent.click(linkButton()); });

      expect(container.textContent).not.toMatch(ON_ITS_WAY);
      expect(container.textContent).toMatch(NOT_SENT);
    });

    test('the sentence does not depend on the typed address', async () => {
      // The same status gets the same sentence whatever was typed: the panel
      // has no other input to go by, and must not echo the address into it.
      const seen = new Set<string>();
      for (const email of ['known@example.com', 'nobody-at-all@example.com']) {
        const { container, unmount } = await renderPanel();
        answer({ [LINK]: { status: 500, body: { error: 'Internal server error' } } });
        await act(async () => { type(container, '#magic-link-email', email); });
        await act(async () => { fireEvent.click(linkButton()); });
        seen.add(container.querySelector('[data-refusal-stamp]')!.textContent ?? '');
        unmount();
      }
      expect(seen.size).toBe(1);
    });
  });

  test('a password attempt takes down the "link is on its way" notice from before it', async () => {
    const { container } = await renderPanel();
    answer({ [LINK]: { status: 202, body: { ok: true } }, [LOGIN]: { status: 401, body: {} } });

    await act(async () => { type(container, '#magic-link-email', 'parent@example.com'); });
    await act(async () => { fireEvent.click(linkButton()); });
    expect(container.textContent).toMatch(/a sign-in link is on its way/i);

    await act(async () => { type(container, '#magic-link-password', 'not the password'); });
    await act(async () => { fireEvent.click(passwordButton()); });

    expect(container.textContent).not.toMatch(/a sign-in link is on its way/i);
  });

  test('while a link is being sent, Sign In is off and Enter in the password box does nothing', async () => {
    const { container } = await renderPanel();
    let finish!: (value: unknown) => void;
    const calls: string[] = [];
    global.fetch = jest.fn((input: RequestInfo | URL) => {
      calls.push(new URL(String(input), 'http://localhost').pathname);
      return new Promise((resolve) => { finish = resolve; });
    }) as unknown as typeof fetch;

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'three small boats');
    });
    const signIn = passwordButton();
    const link = linkButton();
    await act(async () => { fireEvent.click(link); });

    expect(signIn.disabled).toBe(true);
    expect(link.disabled).toBe(true);
    await act(async () => {
      fireEvent.keyDown(container.querySelector('#magic-link-password')!, { key: 'Enter' });
    });
    await act(async () => { fireEvent.submit(container.querySelector('#magic-link-password')!.closest('form')!); });
    expect(calls).toEqual([LINK]);

    await act(async () => { finish({ ok: true, status: 202, json: async () => ({}) }); });
  });

  /* A shared tablet's browser can fill a saved password into the box. A coach
     who types their email and presses Enter there asked for a link. */
  test('Enter in the EMAIL box asks for the link even with something in the password box', async () => {
    const { container } = await renderPanel();
    const calls = answer({ [LINK]: { status: 202, body: { ok: true } } });

    await act(async () => {
      type(container, '#magic-link-password', 'filled in by the browser');
      type(container, '#magic-link-email', 'coach@example.com');
    });
    await act(async () => {
      fireEvent.keyDown(container.querySelector('#magic-link-email')!, { key: 'Enter' });
    });

    expect(calls.map((call) => call.path)).toEqual([LINK]);
  });

  test('a submit that arrives without the key goes by whether a password is there', async () => {
    const { container } = await renderPanel();
    const calls = answer({ [LINK]: { status: 202, body: { ok: true } }, [LOGIN]: { status: 401, body: {} } });
    const form = container.querySelector('#magic-link-email')!.closest('form')!;

    await act(async () => { type(container, '#magic-link-email', 'parent@example.com'); });
    await act(async () => { fireEvent.submit(form); });
    expect(calls.map((call) => call.path)).toEqual([LINK]);

    await act(async () => { type(container, '#magic-link-password', 'three small boats'); });
    await act(async () => { fireEvent.submit(form); });
    expect(calls.map((call) => call.path)).toEqual([LINK, LOGIN]);
  });

  test('Enter with no password asks for the link, as it did before the password box existed', async () => {
    const { container } = await renderPanel();
    const calls = answer({ [LINK]: { status: 202, body: { ok: true } } });

    await act(async () => { type(container, '#magic-link-email', 'coach@example.com'); });
    await act(async () => {
      fireEvent.keyDown(container.querySelector('#magic-link-email')!, { key: 'Enter' });
    });

    expect(calls.map((call) => call.path)).toEqual([LINK]);
  });

  test('Enter with a password typed signs in', async () => {
    const { container } = await renderPanel();
    const calls = answer({ [LOGIN]: { status: 401, body: {} } });

    await act(async () => {
      type(container, '#magic-link-email', 'parent@example.com');
      type(container, '#magic-link-password', 'three small boats');
    });
    await act(async () => {
      fireEvent.keyDown(container.querySelector('#magic-link-password')!, { key: 'Enter' });
    });

    expect(calls.map((call) => call.path)).toEqual([LOGIN]);
  });
});

describe('the popover is the same door in a smaller room', () => {

  test('offers a way out that the standalone page does not need', async () => {
    await renderPanel({ embedded: true });

    expect(screen.getByRole('button', { name: /close sign in/i })).toBeTruthy();
  });

  test('the standalone page offers the public page instead of a close button', async () => {
    const { container } = await renderPanel();

    expect(screen.queryByRole('button', { name: /close sign in/i })).toBeNull();
    // /public is a permanent redirect to / (lane U2, A-13): link the front page itself.
    expect(container.querySelector('a[href="/"]')).toBeTruthy();
  });
});

/**
 * THE REFUSAL AT THE DOOR IS NOT A MEDICAL ONE.
 *
 * A failed Microsoft sign-in comes back as a full-page redirect carrying
 * `?error=`, and this panel used to meet it with a red `--locked` banner --
 * the one treatment the owner's locked art policy of 2026-08-19 reserves for
 * MEDICALLY_NOT_ALLOWED alone, so that an unscoped coach and a same-day
 * medical hold never wear the same colour of "no" (RefusalStamp's header
 * carries the rule). The PIN and magic-link doors on this same panel were
 * already brass; only this one was still red.
 *
 * These tests pin both halves: that each refusal gets the mark that describes
 * it, and that the red does not come back. The colour assertion has been
 * watched to fail — the old panel was reinstated and it went red on
 * `--locked` and on the missing stamp — so it is a guard rather than a
 * hypothesis.
 */
describe('a refused sign-in wears the right kind of "no"', () => {
  const REFUSALS = [
    {
      param: 'not-invited',
      kind: 'get_permission',
      label: 'GET PERMISSION',
      sentence: 'This Microsoft account is not invited or not active.',
    },
    {
      param: 'auth-state-expired',
      kind: 'signed_out',
      label: 'SIGNED OUT',
      sentence:
        'Your sign-in session expired or the browser blocked the login cookies. Please try again.',
    },
    {
      param: 'auth-forbidden',
      kind: 'get_permission',
      label: 'GET PERMISSION',
      sentence:
        'This account signed in, but its role has no workspace yet. Ask your organization admin to finish setting it up.',
    },
    {
      param: 'privileged_auth_required',
      kind: 'wrong_door',
      label: 'WRONG DOOR',
      // Q6 "A: Say where" (Jason 2026-11-23): Microsoft is the last way below.
      sentence: 'That area requires a Microsoft sign-in. Please use Continue With Microsoft, the last way below.',
    },
    {
      param: 'unsupported_role',
      kind: 'wrong_door',
      label: 'WRONG DOOR',
      sentence: 'Your account role cannot open that area.',
    },
    {
      /* Not a value the app emits -- the point is that an unrecognised one
         still lands somewhere honest instead of blaming Microsoft. */
      param: 'something-nobody-has-written-yet',
      kind: 'cannot_be_done',
      label: 'CANNOT BE DONE',
      sentence: 'Microsoft sign-in failed. Please try again with Continue With Microsoft, the last way below.',
    },
  ] as const;

  test.each(REFUSALS)(
    '?error=$param is stamped $kind, with its own sentence intact',
    async ({ param, kind, label, sentence }) => {
      authErrorParam = param;
      await renderPanel();

      const refusal = screen.getByRole('alert');
      expect(refusal.querySelector('[data-refusal-stamp]')?.getAttribute('data-refusal-stamp')).toBe(
        kind,
      );
      expect(refusal.textContent).toContain(label);
      // The copy is the copy. RefusalStamp appends it to its own standard
      // sentence, so the words the user reads must still be these exact ones.
      expect(refusal.textContent).toContain(sentence);
    },
  );

  /* THE GUARD. The red panel is what this ticket removed, and a test nobody
     has watched go red is a hypothesis -- this one was watched. `--locked` is
     matched with both dashes on purpose: one of the messages above contains
     the word "blocked", which a bare /locked/ would match forever. */
  test('never wears the red reserved for a medical refusal', async () => {
    authErrorParam = 'not-invited';
    const { container } = await renderPanel();

    const refusal = screen.getByRole('alert');
    expect(refusal.querySelector('[data-refusal-stamp]')).toBeTruthy();
    expect(refusal.querySelector('.stamp--brass')).toBeTruthy();
    expect(refusal.querySelector('.badge--locked')).toBeNull();
    expect(refusal.outerHTML).not.toMatch(/badge--locked/);
    expect(refusal.outerHTML).not.toMatch(/--locked/);
    // Nothing anywhere else on the door reintroduces it either.
    expect(container.innerHTML).not.toMatch(/--locked/);
    expect(container.innerHTML).not.toMatch(/badge--locked/);
  });

  /* The refusal is the reason the user was sent back here, so it is announced
     assertively even though RefusalStamp's six non-medical kinds carry
     role="status" on their own. */
  test('announces the refusal assertively', async () => {
    authErrorParam = 'auth-forbidden';
    await renderPanel();

    expect(screen.getByRole('alert')).toBeTruthy();
  });

  test('says nothing at all when nothing was refused', async () => {
    await renderPanel();

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/sign-in refused/i)).toBeNull();
  });
});

/**
 * A PARENT CAN TELL WHICH WAY IN IS THEIRS (app scrub FAM-15, lane SIGNIN-FIX
 * #2143). Jason's rulings, 2026-11-23:
 *   - Q2 "C: Parents first": Email Link, then Account ID & PIN, then Microsoft
 *     (reverses AS-9 plan answer Q10 = B);
 *   - Q3 "A: Sign In": the h1 says what the page is for;
 *   - Q4 (with Q5, "both A"): the password box is labelled
 *     "Password (If You Made One)".
 * The password box under the email box and the two button names are the
 * owner's earlier ruling and do not move (OD-2026-10-01-002 section 3 item 4).
 */
describe('the order, heading and words a parent meets first', () => {
  test('the page is headed Sign In, and the bell stays a decoration', async () => {
    await renderPanel();

    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent?.trim()).toBe('Sign In');
    expect(screen.queryByRole('heading', { name: 'The Bell' })).toBeNull();
    expect(h1.parentElement?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  test('Email Link comes first, then Account ID & PIN, then Microsoft, and the header says so', async () => {
    await renderPanel();

    expect(screen.getByText(/Sign in to continue\. Parents: Email Link, the first way below, is yours\./)).toBeTruthy();
    expect(screen.queryByText(/the second way below/)).toBeNull();
    expect(screen.queryByText(/Any of the three ways below will do/)).toBeNull();
    expect(screen.getByText(/^Once you are signed in, you will land on the right dashboard for your role\./)).toBeTruthy();
    const methods = ['Email Link', 'Account ID & PIN', 'Microsoft Sign In'];
    expect(
      screen.getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent)
        .filter((text): text is string => methods.includes(text ?? '')),
    ).toEqual(methods);
    // The blocks themselves, not only their headings, are in that order.
    const emailLink = screen.getByRole('form', { name: 'Email Link' });
    const pin = screen.getByRole('form', { name: 'Account ID & PIN' });
    const microsoft = screen.getByRole('region', { name: 'Microsoft Sign In' });
    expect(emailLink.compareDocumentPosition(pin) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pin.compareDocumentPosition(microsoft) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('the Microsoft block points a parent back up, and Email Link names parents first', async () => {
    await renderPanel();

    const microsoft = screen.getByRole('region', { name: 'Microsoft Sign In' });
    expect(microsoft.textContent).toContain('Parents: Email Link is above.');
    expect(microsoft.textContent).not.toContain('is below');
    const emailLink = screen.getByRole('form', { name: 'Email Link' });
    expect(emailLink.textContent).toContain('For parents, and for coaches, staff and volunteers.');
  });

  test('the password box keeps its place and buttons, and its label says it is optional', async () => {
    await renderPanel();

    const emailLink = screen.getByRole('form', { name: 'Email Link' });
    const password = screen.getByLabelText('Password (If You Made One)');
    expect(screen.queryByLabelText('Password (Parents)')).toBeNull();
    // Under the email box, inside the Email Link form (OD-2026-10-01-002).
    expect(emailLink.contains(password)).toBe(true);
    const email = screen.getByLabelText('Email Address');
    expect(email.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: /^email me a link instead$/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign In With Password' }).textContent).toBe('Sign In');
  });
});

/* ==========================================================================
   /login?logout=true WAITS FOR THE ANSWER (SIGNOUT-2)
   "Back To Sign In" (app/auth/link/page.tsx) and ?reset=true sign this browser
   out here. This used to clear the cache and fire the request whatever came
   back. It now waits for the answer as the session bar's Logout does
   (src/lib/signOut.ts): a refusal or no answer of its own is said on the panel
   in the session bar's words. The cache is still cleared first, as before:
   this is where the next person signs in (review of #2582). No new control
   (#2582 Q3 A).
   ========================================================================== */

describe('signing out from the sign-in page says when it did not', () => {
  const REFUSED = 'That did not sign you out. You are still signed in here.';
  const UNANSWERED = 'Could not confirm the sign-out. Try again.';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const roleSession = require('@/components/roleSession') as typeof import('@/components/roleSession');
  let clearSpy: jest.SpyInstance;

  beforeEach(() => {
    clearSpy = jest.spyOn(roleSession, 'clearRoleSession');
    window.history.replaceState({}, '', '/login?logout=true');
  });

  afterEach(() => {
    clearSpy.mockRestore();
    window.history.replaceState({}, '', '/');
  });

  function logoutCalls() {
    return (global.fetch as unknown as jest.Mock).mock.calls.filter(([url]) => String(url).includes('/api/pilot/auth/logout'));
  }

  function answerWith(status: number) {
    global.fetch = jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => ({}) })) as unknown as typeof fetch;
  }

  test.each([200, 401])('a %i clears this browser\'s cache and leaves the form with nothing to say', async (status) => {
    answerWith(status);
    await renderPanel();

    expect(logoutCalls()).toHaveLength(1);
    const [, init] = logoutCalls()[0];
    // The helper's request: the cookie, and keepalive.
    expect(init).toMatchObject({ method: 'POST', credentials: 'include', keepalive: true });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(screen.queryByText(UNANSWERED)).toBeNull();
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeTruthy();
  });

  test('a refusal says this device is still signed in, with the mark; the cache is cleared first, as before', async () => {
    answerWith(500);
    await renderPanel();

    const line = screen.getByText(REFUSED).closest('[role="alert"]') as HTMLElement;
    expect(line).toBeTruthy();
    expect(line.textContent).toContain('▲');
    expect(clearSpy).toHaveBeenCalledTimes(1);
    // The form stays, as it always has.
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeTruthy();
  });

  test('no answer at all says only that the sign-out could not be confirmed', async () => {
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await renderPanel();

    const line = screen.getByText(UNANSWERED).closest('[role="alert"]') as HTMLElement;
    expect(line).toBeTruthy();
    expect(line.textContent).not.toMatch(/signed (in|out)/i);
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  test.each([502, 503, 504])('a gateway\'s %i is not taken as the server refusing', async (status) => {
    answerWith(status);
    await renderPanel();

    expect(screen.getByText(UNANSWERED)).toBeTruthy();
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  test('?reset=true takes the same path', async () => {
    window.history.replaceState({}, '', '/login?reset=true');
    answerWith(500);
    await renderPanel();

    expect(logoutCalls()).toHaveLength(1);
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  test('the cache is cleared before the answer, and an answer after the panel has gone changes nothing', async () => {
    let release: (status: number) => void = () => {};
    global.fetch = jest.fn(() => new Promise((resolve) => {
      release = (status: number) => resolve({ ok: status >= 200 && status < 300, status, json: async () => ({}) });
    })) as unknown as typeof fetch;
    const { unmount } = await renderPanel();
    // Before any answer: a late or lost answer cannot leave the last person's
    // cache under the next sign-in.
    expect(clearSpy).toHaveBeenCalledTimes(1);
    unmount();

    await act(async () => { release(500); });
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  test('the sign-out line goes when someone tries to sign in, so it is never read as about them', async () => {
    answerWith(500);
    const { container } = await renderPanel();
    expect(screen.getByText(REFUSED)).toBeTruthy();

    fireEvent.change(container.querySelector('#login-account-id') as HTMLInputElement, { target: { value: 'A1' } });
    fireEvent.change(container.querySelector('#login-pin') as HTMLInputElement, { target: { value: '123456' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
    });
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  test('no new control: the panel offers the same buttons with or without a failed sign-out', async () => {
    const before = (await renderPanel()).container.querySelectorAll('button').length;
    // that first render's request was answered OK; now a refused one
    document.body.innerHTML = '';
    answerWith(500);
    const after = (await renderPanel()).container.querySelectorAll('button').length;
    expect(after).toBe(before);
  });
});

/* ==========================================================================
   SIGNOUT-3: A LATE SIGN-OUT ANSWER NEVER UNDOES A FRESH SIGN-IN
   /login?logout=true sends a sign-out whose answer clears the session cookie
   whenever it arrives (app/api/pilot/auth/logout/route.ts). A sign-in sent
   before that answer had its new cookie wiped by it. Every way to sign in
   from the panel now waits for the answer first (src/lib/signOut.ts,
   signOutsAnswered; no clock, Q1 A), and once a sign-in may have made a
   session the address stops saying ?logout=true, so a reload or Back cannot
   sign the new session out. Another tab is not covered (Q2 A).
   ========================================================================== */

describe('SIGNOUT-3: a sign-in on /login?logout=true waits for the sign-out answer', () => {
  const REFUSED = 'That did not sign you out. You are still signed in here.';
  type Answer = { status: number; body?: unknown } | 'throw';
  let releaseSignOut: (answer: Answer) => void;
  let doorAnswers: Record<string, Answer>;

  function reply(answer: Answer) {
    if (answer === 'throw') return Promise.reject(new TypeError('Failed to fetch'));
    const { status, body = {} } = answer;
    return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
  }

  beforeEach(() => {
    window.history.replaceState({}, '', '/login?logout=true');
    doorAnswers = {
      '/api/pilot/auth/login': { status: 200, body: { role: 'athlete' } },
      '/api/pilot/auth/password/login': { status: 200, body: {} },
      '/api/pilot/auth/magic-link/request': { status: 202, body: {} },
      '/api/pilot/auth/session': { status: 500, body: {} },
    };
    global.fetch = jest.fn((url: string) => {
      const path = new URL(String(url), 'http://localhost').pathname;
      if (path === '/api/pilot/auth/logout') {
        return new Promise((resolve, reject) => {
          releaseSignOut = (answer) => { reply(answer).then(resolve, reject); };
        });
      }
      return reply(doorAnswers[path] ?? { status: 404 });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  function callsTo(path: string) {
    return (global.fetch as unknown as jest.Mock).mock.calls.filter(([url]) => new URL(String(url), 'http://localhost').pathname === path);
  }

  async function answerSignOut(answer: Answer) {
    await act(async () => { releaseSignOut(answer); });
    // the door's own request, then its answer
    await act(async () => {});
    await act(async () => {});
  }

  const doors: ReadonlyArray<readonly [string, string, (c: HTMLElement) => void]> = [
    ['Account ID & PIN', '/api/pilot/auth/login', (c) => {
      fireEvent.change(c.querySelector('#login-account-id') as HTMLInputElement, { target: { value: 'A1' } });
      fireEvent.change(c.querySelector('#login-pin') as HTMLInputElement, { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
    }],
    ['password', '/api/pilot/auth/password/login', (c) => {
      fireEvent.change(c.querySelector('#magic-link-email') as HTMLInputElement, { target: { value: 'parent@example.com' } });
      fireEvent.change(c.querySelector('#magic-link-password') as HTMLInputElement, { target: { value: 'pw' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign In With Password' }));
    }],
    ['email link', '/api/pilot/auth/magic-link/request', (c) => {
      fireEvent.change(c.querySelector('#magic-link-email') as HTMLInputElement, { target: { value: 'parent@example.com' } });
      fireEvent.click(screen.getByRole('button', { name: /^email me a link instead$/i }));
    }],
  ];

  test.each(doors)('the %s door sends nothing until the sign-out has answered, then goes', async (_name, path, press) => {
    const { container } = await renderPanel();
    expect(callsTo('/api/pilot/auth/logout')).toHaveLength(1);

    await act(async () => { press(container); });
    expect(callsTo(path)).toHaveLength(0);

    await answerSignOut({ status: 200 });
    expect(callsTo(path)).toHaveLength(1);
  });

  test.each<[string, Answer]>([
    ['a 401', { status: 401 }],
    ['a refusal (500)', { status: 500 }],
    ['a gateway 503', { status: 503 }],
    ['no answer (the request failed)', 'throw'],
  ])('%s lets the waiting sign-in go too', async (_name, answer) => {
    const { container } = await renderPanel();
    await act(async () => { doors[0][2](container); });
    expect(callsTo('/api/pilot/auth/login')).toHaveLength(0);

    await answerSignOut(answer);
    expect(callsTo('/api/pilot/auth/login')).toHaveLength(1);
  });

  test('the Microsoft door waits, then leaves from an address that no longer signs out', async () => {
    await renderPanel();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /continue with microsoft/i })); });
    expect(mockStartMicrosoft).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?logout=true');

    await answerSignOut({ status: 200 });
    expect(mockStartMicrosoft).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/login');
    expect(window.location.search).toBe('');
  });

  test('"Set up your sign-in" waits, then goes to /activate from an address that no longer signs out', async () => {
    const { container } = await renderPanel();
    const link = container.querySelector('a[href="/activate"]') as HTMLAnchorElement;
    let notPrevented = true;
    await act(async () => { notPrevented = fireEvent.click(link); });
    // The browser's own navigation is held back while the panel waits.
    expect(notPrevented).toBe(false);
    expect(router.push).not.toHaveBeenCalled();

    await answerSignOut({ status: 200 });
    expect(router.push).toHaveBeenCalledWith('/activate');
    expect(window.location.search).toBe('');
  });

  test('a refusal that lands during the wait stays on the panel: the last person is still signed in and nobody has seen it yet', async () => {
    doorAnswers['/api/pilot/auth/login'] = { status: 401, body: { error: 'Invalid account ID or PIN.' } };
    const { container } = await renderPanel();
    await act(async () => { doors[0][2](container); });
    await answerSignOut({ status: 500 });
    expect(screen.getByText(REFUSED)).toBeTruthy();
  });

  test('a PIN sign-in the server accepted drops ?logout=true even after a refused sign-out: the cookie is the new person\'s now', async () => {
    const { container } = await renderPanel();
    await act(async () => { doors[0][2](container); });
    await answerSignOut({ status: 500 });
    expect(window.location.search).toBe('');
  });

  test.each<[string, Answer]>([
    ['refused', { status: 500 }],
    ['not answered', 'throw'],
  ])('when the last sign-out was %s, the link, Microsoft and activate doors keep ?logout=true, so a reload never opens the last person\'s page', async (_name, answer) => {
    const { container } = await renderPanel();
    await answerSignOut(answer);

    await act(async () => { doors[2][2](container); });
    await act(async () => {});
    expect(callsTo('/api/pilot/auth/magic-link/request')).toHaveLength(1);
    expect(window.location.search).toBe('?logout=true');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /continue with microsoft/i })); });
    expect(mockStartMicrosoft).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?logout=true');

    await act(async () => { fireEvent.click(container.querySelector('a[href="/activate"]') as HTMLAnchorElement); });
    expect(router.push).toHaveBeenCalledWith('/activate');
    expect(window.location.search).toBe('?logout=true');
  });

  test('a door whose wait ends after the panel has gone sends and opens nothing', async () => {
    const { container, unmount } = await renderPanel();
    await act(async () => {
      doors[0][2](container);
      doors[1][2](container);
      fireEvent.click(screen.getByRole('button', { name: /continue with microsoft/i }));
      fireEvent.click(container.querySelector('a[href="/activate"]') as HTMLAnchorElement);
    });
    unmount();

    await answerSignOut({ status: 200 });
    expect(callsTo('/api/pilot/auth/login')).toHaveLength(0);
    expect(callsTo('/api/pilot/auth/password/login')).toHaveLength(0);
    expect(mockStartMicrosoft).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  test('an email link asked for just before the panel goes is not sent after it', async () => {
    const { container, unmount } = await renderPanel();
    await act(async () => { doors[2][2](container); });
    unmount();
    await answerSignOut({ status: 200 });
    expect(callsTo('/api/pilot/auth/magic-link/request')).toHaveLength(0);
  });

  test('pressing Microsoft or the activate link again while waiting leaves only once', async () => {
    const { container } = await renderPanel();
    const microsoft = screen.getByRole('button', { name: /continue with microsoft/i });
    const link = container.querySelector('a[href="/activate"]') as HTMLAnchorElement;
    let secondLinkClickNotPrevented = true;
    await act(async () => {
      fireEvent.click(microsoft);
      fireEvent.click(microsoft);
    });
    await answerSignOut({ status: 200 });
    expect(mockStartMicrosoft).toHaveBeenCalledTimes(1);

    window.history.replaceState({}, '', '/login?logout=true');
    await act(async () => {
      fireEvent.click(link);
      secondLinkClickNotPrevented = fireEvent.click(link);
    });
    await act(async () => {});
    // The browser's own navigation stays held back on the second click too.
    expect(secondLinkClickNotPrevented).toBe(false);
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  test('a sign-in the server accepted leaves no ?logout=true behind to sign the new session out on a reload', async () => {
    const { container } = await renderPanel();
    await act(async () => { doors[0][2](container); });
    await answerSignOut({ status: 200 });
    expect(window.location.search).toBe('');
  });

  test('a password sign-in the server accepted does the same', async () => {
    const { container } = await renderPanel();
    await act(async () => { doors[1][2](container); });
    await answerSignOut({ status: 200 });
    expect(window.location.search).toBe('');
  });

  test('a sent email link does the same: it may be opened in another tab', async () => {
    const { container } = await renderPanel();
    await act(async () => { doors[2][2](container); });
    await answerSignOut({ status: 200 });
    expect(window.location.search).toBe('');
  });

  test('?reset=true is dropped the same way, and other parts of the address stay', async () => {
    window.history.replaceState({}, '', '/login?reset=true&next=x#top');
    const { container } = await renderPanel();
    await act(async () => { doors[0][2](container); });
    await answerSignOut({ status: 200 });
    expect(window.location.search).toBe('?next=x');
    expect(window.location.hash).toBe('#top');
  });

  test('until a sign-in may have made a session, the address keeps ?logout=true, so a reload still retries the sign-out', async () => {
    doorAnswers['/api/pilot/auth/login'] = { status: 401, body: { error: 'Invalid account ID or PIN.' } };
    const { container } = await renderPanel();
    await answerSignOut({ status: 500 });
    expect(window.location.search).toBe('?logout=true');

    await act(async () => { doors[0][2](container); });
    await act(async () => {});
    expect(callsTo('/api/pilot/auth/login')).toHaveLength(1);
    expect(window.location.search).toBe('?logout=true');
  });

  test('with no sign-out sent (plain /login), a sign-in goes at once, as before', async () => {
    window.history.replaceState({}, '', '/login');
    const { container } = await renderPanel();
    expect(callsTo('/api/pilot/auth/logout')).toHaveLength(0);
    await act(async () => { doors[0][2](container); });
    expect(callsTo('/api/pilot/auth/login')).toHaveLength(1);
  });
});

// The cookie is someone new's as soon as the sign-in answers: said then, not
// after the check that asks who, which can fail.
describe('a sign-in is announced before anyone is asked who it is', () => {
  const STAMP = 'ppbf.device.gymTabletSignedOutAt';
  const CHECKS = {
    'the check fails': { status: 503, body: {} },
    'the account must change its starting PIN': {
      status: 200,
      body: { authenticated: true, role: 'athlete', auth_provider: 'ppbf_local', pin_auth_permitted: true, must_change_pin: true },
    },
  };

  beforeEach(() => {
    window.localStorage.clear();
    createPersistentRoleSession('coach', undefined, 'Test Person A');
  });
  afterEach(() => {
    act(() => { clearRoleSession(); });
    window.localStorage.clear();
  });

  async function signIn(door: 'pin' | 'password', check: { status: number; body: unknown }) {
    const { container } = await renderPanel();
    // Mounting found nobody and cleared: A is signed in again elsewhere.
    createPersistentRoleSession('coach', undefined, 'Test Person A');
    window.localStorage.clear();
    let stampedWhenAsked: string | null = null;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const isCheck = String(input).endsWith('/api/pilot/auth/session');
      if (isCheck) stampedWhenAsked = window.localStorage.getItem(STAMP);
      const reply = isCheck ? check : { status: 200, body: { ok: true, role: 'athlete' } };
      return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
    }) as unknown as typeof fetch;
    const fill = (selector: string, value: string) => fireEvent.change(container.querySelector(selector)!, { target: { value } });
    await act(async () => {
      if (door === 'pin') {
        fill('#login-account-id', 'test-athlete');
        fill('#login-pin', '482913');
      } else {
        fill('#magic-link-email', 'parent@example.com');
        fill('#magic-link-password', 'three small boats');
      }
    });
    await act(async () => {
      fireEvent.click(door === 'pin'
        ? within(screen.getByRole('form', { name: 'Account ID & PIN' })).getByRole('button', { name: /^sign in$/i })
        : screen.getByRole('button', { name: /sign in with password/i }));
    });
    return stampedWhenAsked;
  }

  test.each([
    ['pin', 'the check fails'],
    ['pin', 'the account must change its starting PIN'],
    ['password', 'the check fails'],
    ['password', 'the account must change its starting PIN'],
  ] as const)('%s sign-in, then %s: other tabs are told and the last name is gone', async (door, how) => {
    const stampedWhenAsked = await signIn(door, CHECKS[how]);

    expect(stampedWhenAsked).not.toBeNull();
    expect(getRoleSessionSnapshot()?.displayName).toBeUndefined();
  });
});
