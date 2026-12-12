/**
 * @jest-environment jsdom
 */

/**
 * Remove photo (HALFSAVE-1, 14C-F9): the removal names the photo on screen, by
 * the version profile/me gave, so a newer photo uploaded at the same moment is
 * not the one removed. A 409 says so and reads the settings again. A removal
 * whose file deletion did not finish keeps the Remove button, so the member can
 * try it again.
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ProfileSettings from './ProfileSettings';

jest.mock('next/navigation', () => ({
  usePathname: () => '/profile',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('./roleSession', () => ({ clearRoleSession: jest.fn() }));
jest.mock('./FightCard', () => ({ __esModule: true, default: () => null }));

const VERSION = '2026-12-12 04:00:00.123456+00';
const SETTINGS = {
  nickname: null,
  nickname_locked: false,
  corner: 'red',
  program: 'fitness',
  has_photo: true,
  photo_review_state: 'pending_review',
  photo_version: VERSION,
  photo_removal_unfinished: false,
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 300, status, json: async () => body } as Response;
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

async function show(settings: Record<string, unknown>, onDelete: () => Response): Promise<jest.Mock> {
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/pilot/profile/photo') && init?.method === 'DELETE') return onDelete();
    if (String(url).includes('/api/pilot/profile/me')) return jsonResponse({ settings, card: null });
    return jsonResponse({}, 404);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<ProfileSettings />);
  await screen.findByText('Your portrait');
  return fetchMock;
}

const deletes = (fetchMock: jest.Mock) =>
  fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE') as Array<[string, RequestInit]>;

test('Remove names the photo on screen by its version', async () => {
  const fetchMock = await show(SETTINGS, () => jsonResponse({ ok: true }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
  });

  await waitFor(() => expect(deletes(fetchMock)).toHaveLength(1));
  const [, init] = deletes(fetchMock)[0];
  expect(JSON.parse(String(init.body))).toEqual({ photo_version: VERSION });
  expect(await screen.findByText('Removed.')).toBeInTheDocument();
});

test('a newer photo replaced it: the 409 is said, and the settings are read again', async () => {
  const fetchMock = await show(SETTINGS, () => jsonResponse(
    { ok: false, error: 'That photo is no longer the one on file. Look again before removing.' }, 409,
  ));
  const readsBefore = fetchMock.mock.calls.filter(([url]) => String(url).includes('/profile/me')).length;
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
  });

  expect(await screen.findByText('That photo is no longer the one on file. Look again before removing.')).toBeInTheDocument();
  expect(screen.queryByText('Removed.')).toBeNull();
  await waitFor(() => expect(
    fetchMock.mock.calls.filter(([url]) => String(url).includes('/profile/me')).length,
  ).toBeGreaterThan(readsBefore));
});

test('a removal whose file deletion did not finish keeps Remove, naming the same photo', async () => {
  const fetchMock = await show(
    { ...SETTINGS, has_photo: false, photo_review_state: 'removed', photo_removal_unfinished: true },
    () => jsonResponse({ ok: true }),
  );
  expect(screen.getByRole('button', { name: 'Add a photo' })).toBeInTheDocument();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
  });
  await waitFor(() => expect(deletes(fetchMock)).toHaveLength(1));
  expect(JSON.parse(String(deletes(fetchMock)[0][1].body))).toEqual({ photo_version: VERSION });
});

test('no photo and nothing unfinished: no Remove', async () => {
  await show({ ...SETTINGS, has_photo: false, photo_version: null }, () => jsonResponse({ ok: true }));
  expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
});

test('two taps on Remove send one removal', async () => {
  let answer: (response: Response) => void = () => {};
  const fetchMock = await show(SETTINGS, () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
  });
  expect(deletes(fetchMock)).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Remove photo' })).toBeDisabled();
  await act(async () => { answer(jsonResponse({ ok: true })); });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove photo' })).not.toBeDisabled());
});
