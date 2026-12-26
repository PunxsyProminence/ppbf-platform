/**
 * @jest-environment jsdom
 */

/*
 * The test-day screen under the real shell and RoleSessionGate (TESTDAY-GATE-1). page.test.tsx
 * stands the shell in; here a session notice really hides the page, which stops its effects and
 * keeps its state (React Activity). Only fetch and the router are stood in for.
 *
 * Also TESTDAY-ROSTER-REREAD-1: the roster is read again when the page is shown again, and a read
 * that fails then keeps the roster and the typed numbers on screen -- unless the server refused it
 * because the signed-in account changed, when no roster is shown.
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
// The account a sign-in question names; null is a question that gets no usable answer.
let account: string | null = COACH.account_id;
// What the next roster reads answer, in order; with none left, the roster.
let rosterReplies: Array<Response | Promise<Response>> = [];
let saveReplies: Array<Response | Promise<Response>> = [];
const roster = () => respond({ ok: true, athletes: [{ athlete_id: 'ath-1', full_name: 'Ana Boxer' }], max_rows: 100 });

beforeEach(() => {
  holding = false;
  held = [];
  saves = [];
  account = COACH.account_id;
  rosterReplies = [];
  saveReplies = [];
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) {
      if (!holding) return account ? respond({ ...COACH, account_id: account }) : respond({}, 500);
      return new Promise<Response>((resolve) => { held.push(() => resolve(respond(COACH))); });
    }
    if (url.includes('/api/pilot/scheduler')) return respond({ ok: true, classes: [], registrations: [], coaching_requests: [], attendance: [] });
    if (url.includes('/api/pilot/coach/test-day')) {
      const body = String(init?.body);
      if (body.includes('accessible_athletes')) return rosterReplies.shift() ?? roster();
      saves.push(body);
      return saveReplies.shift() ?? respond({ ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] }, 201);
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

let notices = 0;
/** Another tab says the session changed: the page is hidden, then shown to the same coach. */
async function hideAndShow() {
  holding = true;
  held = [];
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.sessionChangedAt', newValue: `changed other-tab:${++notices}` }));
  });
  expect(screen.getByText('Checking access')).toBeInTheDocument();
  holding = false;
  await act(async () => {
    held.splice(0).forEach((release) => release());
  });
  expect(screen.queryByText('Checking access')).toBeNull();
}

/** A roster read that is answered when the test says. */
function heldRead() {
  let release: (response: Response) => void = () => {};
  rosterReplies.push(new Promise<Response>((resolve) => { release = resolve; }));
  return (response: Response) => act(async () => { release(response); });
}

const KEPT = 'Could not re-check the roster; your numbers are kept.';
const saveButton = () => screen.getByRole('button', { name: 'Save test day' });

async function renderTyped() {
  await act(async () => {
    render(<TestDayPage />);
  });
  fireEvent.change(height(), { target: { value: '151.4' } });
}

test.each([
  ['the roster read fails', () => respond({}, 500), COACH.account_id],
  ['the sign-in cannot be checked', roster, null],
])('shown again and %s: the typed numbers stay on screen, so Save sends nothing unseen', async (_why, reply, accountThen) => {
  await renderTyped();
  const answerRead = heldRead();
  await hideAndShow();
  account = accountThen;
  await answerRead(reply());

  expect(screen.getByText(KEPT)).toBeVisible();
  expect(screen.queryByText('Not loaded')).toBeNull();
  expect(height()).toBeVisible();
  expect(height()).toHaveValue('151.4');

  account = COACH.account_id;
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(saves).toHaveLength(1);
  expect(JSON.parse(saves[0]).rows).toEqual([{ athlete_id: 'ath-1', height_cm: 151.4 }]);
});

test('a good read after a failed re-read takes the line away', async () => {
  await renderTyped();
  rosterReplies.push(respond({}, 500));
  await hideAndShow();
  expect(screen.getByText(KEPT)).toBeVisible();

  await hideAndShow();
  expect(screen.queryByText(KEPT)).toBeNull();
  expect(height()).toHaveValue('151.4');
});

test('a good read after a failed first read shows the form', async () => {
  rosterReplies.push(respond({}, 500));
  await act(async () => {
    render(<TestDayPage />);
  });
  expect(screen.getByText('Not loaded')).toBeVisible();

  await hideAndShow();
  expect(screen.queryByText('Not loaded')).toBeNull();
  expect(screen.queryByText(KEPT)).toBeNull();
  expect(height()).toBeVisible();
  expect(saveButton()).toBeEnabled();
});

test('a first read that fails says Not loaded, with no Save and never "no athletes"', async () => {
  rosterReplies.push(respond({}, 500));
  await act(async () => {
    render(<TestDayPage />);
  });
  expect(screen.getByRole('alert')).toHaveTextContent('The roster could not be loaded. Reload to try again.');
  expect(screen.queryByText(/No athletes/)).toBeNull();
  expect(screen.queryByText(KEPT)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save test day' })).toBeNull();
});

test('a read left behind by hiding the page does not undo the newer one', async () => {
  const answerFirst = heldRead();
  await act(async () => {
    render(<TestDayPage />);
  });
  // The read on show answers; one more read, by the run left behind, would fail.
  rosterReplies.push(roster(), respond({}, 500));
  await hideAndShow();
  expect(height()).toBeVisible();

  await answerFirst(roster());
  expect(screen.queryByText(KEPT)).toBeNull();
  expect(screen.queryByText('Not loaded')).toBeNull();
});

test('another account found by the read after the page is shown again gets a cleared form', async () => {
  await renderTyped();
  const answerRead = heldRead();
  await hideAndShow();
  // Signed in as someone else after the gate answered; only this read's own check can see it.
  account = 'acct-two';
  await answerRead(respond({ code: 'TEST_DAY_SIGN_IN_CHANGED' }, 409));

  expect(screen.getByRole('alert')).toHaveTextContent('has changed, so the form was cleared.');
  expect(height()).toHaveValue('');
  expect(saves).toHaveLength(0);
});

const CHANGED = () => respond({ error: 'The signed-in account changed, so nothing from this press was saved.', code: 'TEST_DAY_SIGN_IN_CHANGED' }, 409);
const cmj = () => screen.getByLabelText('Ana Boxer: CMJ (cm)');
function expectNoRoster() {
  expect(screen.queryByText(/Ana Boxer/)).toBeNull();
  expect(screen.queryByLabelText(/Height/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save test day' })).toBeNull();
  expect(screen.queryByText(KEPT)).toBeNull();
}

test.each([
  ['cannot be checked', null],
  ['still names this coach', COACH.account_id],
])('the re-read is refused as signed-in-changed and the sign-in %s: no roster, no names, no Save', async (_why, accountThen) => {
  await renderTyped();
  // A refusal that names the athlete is on screen too.
  fireEvent.change(cmj(), { target: { value: 'x' } });
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(screen.getByText(/Ana Boxer: CMJ/)).toBeVisible();

  const answerRead = heldRead();
  await hideAndShow();
  account = accountThen;
  await answerRead(CHANGED());
  expectNoRoster();
  expect(screen.getByText('Not loaded')).toBeVisible();
  expect(saves).toHaveLength(0);

  // A later read that fails some other way confirms nothing: still not shown.
  account = COACH.account_id;
  rosterReplies.push(respond({}, 500));
  await hideAndShow();
  expectNoRoster();

  // A good read for this coach brings back what was typed.
  await hideAndShow();
  expect(height()).toHaveValue('151.4');
  expect(cmj()).toHaveValue('x');
  expect(saveButton()).toBeEnabled();
});

test('the roster is hidden as soon as the refusal lands, before the sign-in is answered', async () => {
  await renderTyped();
  const answerRead = heldRead();
  await hideAndShow();
  holding = true;
  held = [];
  await answerRead(CHANGED());
  expect(held).toHaveLength(1);
  expectNoRoster();
});

test.each([
  ['a save', () => respond({ ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] }, 201)],
  ['the other-numbers conflict', () => respond({ error: 'Other numbers.' }, 409)],
])('%s that clears the boxes takes "your numbers are kept" away', async (_why, answerSave) => {
  await renderTyped();
  rosterReplies.push(respond({}, 500));
  await hideAndShow();
  expect(screen.getByText(KEPT)).toBeVisible();

  saveReplies.push(answerSave());
  await act(async () => {
    fireEvent.click(saveButton());
  });
  expect(height()).toHaveValue('');
  expect(screen.queryByText(KEPT)).toBeNull();
});

test('a failed re-read of an empty roster says Not loaded, not "no athletes"', async () => {
  rosterReplies.push(respond({ ok: true, athletes: [], max_rows: 100 }));
  await act(async () => {
    render(<TestDayPage />);
  });
  expect(screen.getByText(/No athletes/)).toBeVisible();

  rosterReplies.push(respond({}, 500));
  await hideAndShow();
  expect(screen.getByText('Not loaded')).toBeVisible();
  expect(screen.queryByText(/No athletes/)).toBeNull();
  expect(screen.queryByText(KEPT)).toBeNull();
});

test('a save already waiting on its sign-in check sends nothing once the re-read is refused', async () => {
  await renderTyped();
  const answerRead = heldRead();
  await hideAndShow();
  holding = true;
  held = [];
  await act(async () => {
    fireEvent.click(saveButton());
  });
  await answerRead(CHANGED());
  expect(held).toHaveLength(2); // the press's check, then the read's

  holding = false;
  await act(async () => {
    held.splice(0).forEach((release) => release()); // both name this coach
  });
  expect(saves).toHaveLength(0);
  expect(window.sessionStorage).toHaveLength(0);
  expectNoRoster();
  // It names no one, so it stays.
  expect(screen.getByText(/nothing was sent/)).toBeVisible();

  await hideAndShow();
  expect(height()).toHaveValue('151.4');
  expect(screen.getByRole('alert')).toHaveTextContent('nothing was sent');
  expect(saveButton()).toBeEnabled();
});

test.each([
  ['cannot be checked', null],
  ['still names this coach', COACH.account_id],
])('a save refused as signed-in-changed and the sign-in %s: no roster, no names, no Save; the save stays held', async (_why, accountThen) => {
  await renderTyped();
  // An earlier press that got no answer is held.
  saveReplies.push(respond({}, 502));
  await act(async () => {
    fireEvent.click(saveButton());
  });

  let answerSave: (response: Response) => void = () => {};
  saveReplies.push(new Promise<Response>((resolve) => { answerSave = resolve; }));
  await act(async () => {
    fireEvent.click(saveButton());
  });
  account = accountThen;
  await act(async () => { answerSave(CHANGED()); });
  expect(screen.queryByLabelText(/Height/)).toBeNull();
  expect(screen.queryByText('Ana Boxer')).toBeNull();
  expect(screen.queryByRole('button', { name: /Save|Saving/ })).toBeNull();
  expect(screen.queryByText(KEPT)).toBeNull();
  expect(screen.getByText('Not loaded')).toBeVisible();
  expect(screen.getByText(/Signed-in account changed/)).toBeVisible();
  expect(saves).toHaveLength(2);

  account = COACH.account_id;
  await hideAndShow();
  expect(height()).toHaveValue('151.4');
  await act(async () => {
    fireEvent.click(saveButton());
  });
  const keys = saves.map((body) => JSON.parse(body).request_key);
  expect(keys).toHaveLength(3);
  expect(new Set(keys).size).toBe(1);
});

async function press() {
  await act(async () => {
    fireEvent.click(saveButton());
  });
}
const SAVED_WITH_EARLIER = () => respond({
  ok: true, written: 1, already_saved: 0, earlier_not_on_form: [{ athlete_id: 'ath-1', measure: 'ppbf-jump-cmj-height' }],
}, 201);

test('a read sent before a save was refused does not bring the roster back; a read sent after it does', async () => {
  await renderTyped();
  const answerOld = heldRead();
  await hideAndShow();
  saveReplies.push(CHANGED());
  await press();
  expectNoRoster();

  const answerNew = heldRead();
  await answerOld(roster());
  expectNoRoster();
  await answerNew(roster());
  expect(height()).toHaveValue('151.4');
  expect(saveButton()).toBeEnabled();
});

test('an older read refused after a newer one failed still hides the roster', async () => {
  await renderTyped();
  const answerOld = heldRead();
  await hideAndShow();
  rosterReplies.push(respond({}, 500));
  await hideAndShow();
  expect(screen.getByText(KEPT)).toBeVisible();

  await answerOld(CHANGED());
  expectNoRoster();
  expect(screen.getByText('Not loaded')).toBeVisible();
});

test('a saved message that named an athlete does not come back after a refused read', async () => {
  await renderTyped();
  saveReplies.push(SAVED_WITH_EARLIER());
  await press();
  expect(screen.getByText(/Ana Boxer: CMJ/)).toBeVisible();

  rosterReplies.push(CHANGED());
  await hideAndShow();
  expectNoRoster();
  await hideAndShow();
  expect(height()).toBeVisible();
  expect(screen.queryByText(/Ana Boxer: CMJ/)).toBeNull();
  expect(screen.queryByText(/Still saved/)).toBeNull();
});

test('a save answered after a refused read says it saved and names no one, then or later', async () => {
  await renderTyped();
  const answerRead = heldRead();
  await hideAndShow();
  let answerSave: (response: Response) => void = () => {};
  saveReplies.push(new Promise<Response>((resolve) => { answerSave = resolve; }));
  await press();
  await answerRead(CHANGED());
  await act(async () => { answerSave(SAVED_WITH_EARLIER()); });
  expectNoRoster();
  expect(screen.getByRole('status')).toHaveTextContent('saved: 1 result.');

  await hideAndShow();
  expect(screen.queryByText(/Ana Boxer: CMJ/)).toBeNull();
});

test('a refused save takes the roster down while the sign-in check after it is still out', async () => {
  await renderTyped();
  let answerSave: (response: Response) => void = () => {};
  saveReplies.push(new Promise<Response>((resolve) => { answerSave = resolve; }));
  await press();
  holding = true;
  held = [];
  await act(async () => { answerSave(CHANGED()); });
  expect(held).toHaveLength(1);
  expect(screen.queryByText('Ana Boxer')).toBeNull();
  expect(screen.queryByRole('button', { name: /Save|Saving/ })).toBeNull();
});

test.each([[403, 401], [401, 403]])(
  'a re-read answered %i with the sign-in unanswered hides the roster; no earlier read restores it (then %i)',
  async (first, second) => {
    const refused = (status: number) => respond({ error: 'Refused.' }, status);
    await renderTyped();
    fireEvent.change(cmj(), { target: { value: 'x' } });
    await press();
    expect(screen.getByText(/Ana Boxer: CMJ/)).toBeVisible();

    const answerOld = heldRead();
    await hideAndShow();
    const answerNewer = heldRead();
    await hideAndShow();
    account = null;
    await answerOld(refused(first));
    expectNoRoster();
    expect(screen.getByText('Not loaded')).toBeVisible();

    // The newer read was sent before that refusal, so the page reads once more.
    account = COACH.account_id;
    const answerThird = heldRead();
    await answerNewer(roster());
    expectNoRoster();

    account = null;
    await answerThird(refused(second));
    expectNoRoster();

    account = COACH.account_id;
    await hideAndShow();
    expect(height()).toHaveValue('151.4');
    expect(screen.queryByText(/Ana Boxer: CMJ/)).toBeNull();
  },
);
