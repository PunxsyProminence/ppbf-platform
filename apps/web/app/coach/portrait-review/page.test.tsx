/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CoachPortraitReviewPage from './page';

const mockGateRoles: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: string[] }) => {
    mockGateRoles.push(allowedRoles);
    return children;
  },
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 500) {
  return { ok, status, json: async () => body } as Response;
}

const FIRST_UPLOAD = '2026-12-03 15:04:05.123456+00';
const REPLACEMENT_UPLOAD = '2026-12-03 16:00:00.000001+00';

// The roster as a coach receives it: one athlete with a portrait waiting, one
// whose portrait is released (nothing to decide), one with no account.
function roster(firstUpload = FIRST_UPLOAD) {
  return {
    ok: true,
    items: [
      { athlete_id: 'ath-1', account_id: 'acct-1', full_name: 'Sample Athlete One', portrait_pending_since: firstUpload, photo_available: false },
      { athlete_id: 'ath-2', account_id: 'acct-2', full_name: 'Sample Athlete Two', photo_available: true },
      { athlete_id: 'ath-3', account_id: null, full_name: 'Sample Athlete Three', photo_available: false },
    ],
  };
}

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let decisionAnswer: Response = jsonResponse({ ok: true, review_state: 'released' });
let rosterAnswers: unknown[] = [];

function installFetch() {
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('/api/pilot/profile/roster')) {
      const body = rosterAnswers.length > 1 ? rosterAnswers.shift() : rosterAnswers[0];
      return jsonResponse(body);
    }
    if (url.includes('/api/pilot/profile/photo/review')) return decisionAnswer;
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
}

const originalFetch = global.fetch;

beforeEach(() => {
  mockGateRoles.length = 0;
  decisionAnswer = jsonResponse({ ok: true, review_state: 'released' });
  rosterAnswers = [roster()];
  installFetch();
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

function rowFor(fullName: string): HTMLElement {
  const row = screen.getByText(fullName).closest('tr');
  if (!row) throw new Error(`no row for ${fullName}`);
  return row as HTMLElement;
}

const altFor = (fullName: string) => `Portrait submitted for ${fullName}, awaiting review`;

async function showPortrait(fullName: string): Promise<HTMLElement> {
  fireEvent.click(within(rowFor(fullName)).getByRole('button', { name: 'Show portrait' }));
  return screen.findByAltText(altFor(fullName));
}

function decisionCalls(): Call[] {
  return calls.filter((call) => call.url.includes('/api/pilot/profile/photo/review'));
}

test('the page is for coaches only: the gate names coach and nobody else', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');

  expect(mockGateRoles.length).toBeGreaterThan(0);
  for (const roles of mockGateRoles) expect(roles).toEqual(['coach']);
});

test('lists only the athletes whose portrait is waiting, read from the whole-gym roster', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');

  expect(calls[0].url).toContain('/api/pilot/profile/roster?scope=organization');
  expect(screen.queryByText('Sample Athlete Two')).not.toBeInTheDocument();
  expect(screen.queryByText('Sample Athlete Three')).not.toBeInTheDocument();
});

test('nothing waiting reads as nothing waiting; a failed load never does', async () => {
  rosterAnswers = [{ ok: true, items: [] }];
  installFetch();
  const { unmount } = render(<CoachPortraitReviewPage />);
  await screen.findByText('Nothing waiting');
  unmount();

  global.fetch = jest.fn(async () => jsonResponse({ error: 'Database unavailable' }, false)) as unknown as typeof fetch;
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Database unavailable');
  expect(screen.getByText('The list could not be loaded')).toBeInTheDocument();
  expect(screen.queryByText('Nothing waiting')).not.toBeInTheDocument();
});

test('no face is fetched until the coach asks, and it comes from the review-only route', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');
  expect(screen.queryByAltText(altFor('Sample Athlete One'))).not.toBeInTheDocument();

  const image = await showPortrait('Sample Athlete One');

  expect(image.getAttribute('src')).toContain('/api/pilot/admin/portrait-review/photo/acct-1');
  expect(image.getAttribute('src')).not.toContain('/api/pilot/profile/photo/');
});

test('Release stays locked until the portrait has painted, and says why', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');
  const release = within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Release' });
  expect(release).toBeDisabled();
  expect(within(rowFor('Sample Athlete One')).getByText('Not viewed')).toBeInTheDocument();

  const image = await showPortrait('Sample Athlete One');
  // Asked for, not yet painted: still locked.
  expect(release).toBeDisabled();

  fireEvent.load(image);
  await waitFor(() => expect(release).toBeEnabled());
  expect(within(rowFor('Sample Athlete One')).queryByText('Not viewed')).not.toBeInTheDocument();
});

test('an image that fails to load never unlocks Release', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');

  const image = await showPortrait('Sample Athlete One');
  fireEvent.error(image);

  await screen.findByText('Portrait unavailable');
  expect(within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Release' })).toBeDisabled();
});

test('a photo that loaded once and then fails locks Release again, as the page says', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');
  const release = within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Release' });
  fireEvent.load(await showPortrait('Sample Athlete One'));
  await waitFor(() => expect(release).toBeEnabled());

  // Hidden, decided elsewhere, opened again before the list reloads.
  fireEvent.click(within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Hide portrait' }));
  fireEvent.error(await showPortrait('Sample Athlete One'));

  await screen.findByText('Portrait unavailable');
  expect(release).toBeDisabled();
});

test('Release sends exactly the account and "release" to the decision route', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');
  fireEvent.load(await showPortrait('Sample Athlete One'));
  const release = within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Release' });
  await waitFor(() => expect(release).toBeEnabled());

  fireEvent.click(release);

  await screen.findByText('Portrait released.');
  expect(decisionCalls()).toHaveLength(1);
  expect(decisionCalls()[0].init?.method).toBe('POST');
  expect(JSON.parse(String(decisionCalls()[0].init?.body))).toEqual({ account_id: 'acct-1', decision: 'release' });
});

test('Block needs no look and sends exactly the account and "block"', async () => {
  decisionAnswer = jsonResponse({ ok: true, review_state: 'blocked' });
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');

  fireEvent.click(within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Block' }));

  await screen.findByText('Portrait blocked.');
  expect(JSON.parse(String(decisionCalls()[0].init?.body))).toEqual({ account_id: 'acct-1', decision: 'block' });
});

test("a refusal is shown in the route's own words", async () => {
  decisionAnswer = jsonResponse({ error: 'Forbidden: release requires viewing the current photo first' }, false, 403);
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');
  fireEvent.load(await showPortrait('Sample Athlete One'));
  const release = within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Release' });
  await waitFor(() => expect(release).toBeEnabled());

  fireEvent.click(release);

  await screen.findByText('Forbidden: release requires viewing the current photo first');
  expect(screen.queryByText('Portrait released.')).not.toBeInTheDocument();
});

test('a replaced photograph locks Release again: the look is keyed on the photograph, not the athlete', async () => {
  decisionAnswer = jsonResponse(
    { ok: false, error: 'This portrait changed before your decision was recorded. Reload and look at it again.' },
    false,
    409,
  );
  // First list: the original photo. After the refused decision the list is
  // read again and the athlete has uploaded a replacement.
  rosterAnswers = [roster(FIRST_UPLOAD), roster(REPLACEMENT_UPLOAD)];
  installFetch();
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');
  fireEvent.load(await showPortrait('Sample Athlete One'));
  const release = () => within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Release' });
  await waitFor(() => expect(release()).toBeEnabled());

  fireEvent.click(release());

  await screen.findByText('This portrait changed before your decision was recorded. Reload and look at it again.');
  await waitFor(() => expect(release()).toBeDisabled());
  // The replacement is not opened for the coach: opening it records a look,
  // so it waits for "Show portrait" like any other face.
  expect(screen.queryByAltText(altFor('Sample Athlete One'))).not.toBeInTheDocument();
  expect(within(rowFor('Sample Athlete One')).getByText('Not viewed')).toBeInTheDocument();

  // Asked for, it is a new request for the image, not the old one reused.
  const image = await showPortrait('Sample Athlete One');
  expect(image.getAttribute('src')).toContain(encodeURIComponent(REPLACEMENT_UPLOAD));
  expect(release()).toBeDisabled();
  fireEvent.load(image);
  await waitFor(() => expect(release()).toBeEnabled());
});

test('an older list answer arriving last does not bring back a decided row', async () => {
  const twoWaiting = {
    ok: true,
    items: [
      { athlete_id: 'ath-1', account_id: 'acct-1', full_name: 'Sample Athlete One', portrait_pending_since: FIRST_UPLOAD },
      { athlete_id: 'ath-4', account_id: 'acct-4', full_name: 'Sample Athlete Four', portrait_pending_since: FIRST_UPLOAD },
    ],
  };
  const held: { release?: () => void } = {};
  let rosterReads = 0;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('/api/pilot/profile/roster')) {
      rosterReads += 1;
      // The read after the first block is slow and stale; the read after the
      // second block is current and answers first.
      if (rosterReads === 2) {
        await new Promise<void>((resolve) => { held.release = resolve; });
        return jsonResponse(twoWaiting);
      }
      return jsonResponse(rosterReads === 1 ? twoWaiting : { ok: true, items: [] });
    }
    if (url.includes('/api/pilot/profile/photo/review')) return jsonResponse({ ok: true, review_state: 'blocked' });
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;

  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete Four');
  fireEvent.click(within(rowFor('Sample Athlete One')).getByRole('button', { name: 'Block' }));
  await waitFor(() => expect(rosterReads).toBe(2));
  fireEvent.click(within(rowFor('Sample Athlete Four')).getByRole('button', { name: 'Block' }));
  await screen.findByText('Nothing waiting');

  await act(async () => {
    held.release?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(screen.getByText('Nothing waiting')).toBeInTheDocument();
  expect(screen.queryByText('Sample Athlete One')).not.toBeInTheDocument();
});

test('every control meets the gym-floor tap floor: height and text size, buttons and the way home', async () => {
  render(<CoachPortraitReviewPage />);
  await screen.findByText('Sample Athlete One');
  await showPortrait('Sample Athlete One');

  const controls = [...screen.getAllByRole('button'), ...screen.getAllByRole('link')];
  expect(screen.getAllByRole('link').length).toBeGreaterThan(0);
  for (const control of controls) {
    expect(control.className).toContain('min-h-[var(--tap)]');
    expect(control.className).toContain('text-[length:var(--t-md)]');
  }
});
