/**
 * @jest-environment jsdom
 */

/*
 * The test-day screen under the real shell and RoleSessionGate (TESTDAY-GATE-1). page.test.tsx
 * stands the shell in; here a session notice really hides the page, which stops its effects and
 * keeps its state (React Activity). Only fetch and the router are stood in for.
 */

import '@testing-library/jest-dom';
import { createHash } from 'node:crypto';
import { TextEncoder as NodeTextEncoder } from 'node:util';

import { act, fireEvent, render, screen } from '@testing-library/react';

import TestDayPage from './page';
import { resetSessionChangedForTests } from '@/src/lib/sessionChanged';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => '/coach/test-day',
}));

const COACH = { authenticated: true, role: 'coach', auth_provider: 'microsoft', account_id: 'acct-one', organization_id: 'gym-one' };
const originalFetch = global.fetch;
globalThis.TextEncoder ??= NodeTextEncoder as unknown as typeof TextEncoder;
// jsdom has no crypto.subtle; the hash is Node's own.
Object.defineProperty(globalThis.crypto, 'subtle', {
  configurable: true,
  value: { digest: async (_name: string, data: Uint8Array) => new Uint8Array(createHash('sha256').update(Buffer.from(data)).digest()).buffer },
});

const respond = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as Response;

// While `holding`, each sign-in question waits here, in the order asked.
let holding = false;
let held: Array<() => void> = [];
let saves: string[] = [];

beforeEach(() => {
  holding = false;
  held = [];
  saves = [];
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) {
      if (!holding) return respond(COACH);
      return new Promise<Response>((resolve) => { held.push(() => resolve(respond(COACH))); });
    }
    if (url.includes('/api/pilot/scheduler')) return respond({ ok: true, classes: [], registrations: [], coaching_requests: [], attendance: [] });
    if (url.includes('/api/pilot/coach/test-day')) {
      const body = String(init?.body);
      if (body.includes('accessible_athletes')) return respond({ ok: true, athletes: [{ athlete_id: 'ath-1', full_name: 'Ana Boxer' }], max_rows: 100 });
      saves.push(body);
      return respond({ ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] }, 201);
    }
    return respond({}, 404);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  resetSessionChangedForTests();
  global.fetch = originalFetch;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const height = () => screen.getByLabelText('Ana Boxer: Height (cm)');
const answer = (index: number) => act(async () => { held[index](); });

test('a session notice while a save checks the sign-in leaves the form usable, the numbers typed and nothing sent', async () => {
  await act(async () => {
    render(<TestDayPage />);
  });
  fireEvent.change(height(), { target: { value: '151.4' } });
  holding = true;
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save test day' }));
  });
  expect(held).toHaveLength(1); // the press's own check

  // Another tab says the session changed: the gate hides the page and asks, and so does the form.
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue: 'changed other-tab:1' }));
  });
  expect(held).toHaveLength(3);
  expect(height()).not.toBeVisible();

  // The press's check is answered (by the newest one) with the page still hidden.
  await answer(0);
  await answer(2);
  expect(height()).not.toBeVisible();

  holding = false;
  await answer(1); // the gate's: the same coach, so the page comes back
  expect(height()).toBeVisible();
  expect(height()).toBeEnabled();
  expect(height()).toHaveValue('151.4');
  expect(screen.getByRole('button', { name: 'Save test day' })).toBeEnabled();
  expect(saves).toHaveLength(0);
  // Nothing was sent, so nothing is held as a save that may have happened.
  expect(window.sessionStorage).toHaveLength(0);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save test day' }));
  });
  expect(saves).toHaveLength(1);
});
