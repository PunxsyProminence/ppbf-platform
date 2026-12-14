/**
 * @jest-environment jsdom
 */

// SHOWOLDER-1: the publish picker's "Show older" button keeps the reader's place. aria-disabled (never
// `disabled`) while its read is out; a second press sends nothing; the last page puts focus on the
// picker (its options cannot take focus) unless a field holds it; a failed read or a re-read that
// removes the button moves nothing.

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachVideoPublicationsPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const SESSION_PATH = '/api/pilot/auth/session';
const clip = (overrides: Record<string, unknown>) => ({
  video_session_id: 'vid-x', title: 'Clip', athlete_id: 'ath-1', status: 'ready', created_at: '2026-11-01T00:00:00.000Z', ...overrides,
});
const unassigned = clip({ video_session_id: 'vid-team', title: 'Team warm-up', athlete_id: null, created_at: '2026-11-03T00:00:00.000Z' });
const olderReady = clip({ video_session_id: 'vid-old', title: 'Older pad work', created_at: '2026-09-02T00:00:00.000Z' });

type Held = { url: string; ok: (body: unknown) => void; fail: () => void };
let heldReads: Held[];
let reads: string[];
let firstPage: { items: unknown[]; has_more: boolean };

beforeEach(() => {
  heldReads = [];
  reads = [];
  firstPage = { items: [unassigned], has_more: true };
  global.fetch = jest.fn((input: RequestInfo | URL) => new Promise<Response>((resolve) => {
    const url = String(input);
    const reply = (body: unknown, ok = true, status = 200) => resolve({ ok, status, json: async () => body } as Response);
    if (url.endsWith(SESSION_PATH)) {
      reply({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' });
    } else if (url.includes('/api/pilot/video/list')) {
      reads.push(url);
      if (url.includes('before_at=')) {
        heldReads.push({ url, ok: (body) => reply(body), fail: () => reply({}, false, 503) });
      } else {
        reply(firstPage);
      }
    } else {
      reply({ items: [] });
    }
  })) as unknown as typeof fetch;
});

const olderReads = () => reads.filter((url) => url.includes('before_at='));

async function open() {
  await act(async () => { render(<CoachVideoPublicationsPage />); });
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '+ New Publication' })); });
  return screen.findByRole('button', { name: 'Show older' });
}
const picker = () => screen.getByDisplayValue('-- Choose Video --') as HTMLSelectElement;

describe('Coach Video Publications -- Show older keeps the reader\'s place', () => {
  it('is aria-disabled and never disabled while the read is out; a second press sends nothing', async () => {
    const button = await open();
    expect(button.hasAttribute('disabled')).toBe(false);
    button.focus();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(olderReads()).toHaveLength(1);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(button);
    await act(async () => { fireEvent.click(button); });
    expect(olderReads()).toHaveLength(1);
  });

  it('the last page moves focus to the picker', async () => {
    const button = await open();
    button.focus();
    await act(async () => { fireEvent.click(button); });
    await act(async () => { heldReads[0].ok({ items: [olderReady], has_more: false }); });
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(document.activeElement).toBe(picker());
  });

  it('the last page leaves focus alone when a text field holds it', async () => {
    const button = await open();
    await act(async () => { fireEvent.click(button); });
    const field = screen.getAllByRole('textbox')[0];
    field.focus();
    await act(async () => { heldReads[0].ok({ items: [olderReady], has_more: false }); });
    expect(document.activeElement).toBe(field);
  });

  it('a failed read leaves focus on the button, says so, and a retry press clears the line while it runs', async () => {
    const button = await open();
    button.focus();
    await act(async () => { fireEvent.click(button); });
    await act(async () => { heldReads[0].fail(); });
    expect(screen.getByText('Could not load older videos.')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry.getAttribute('aria-disabled')).toBe('false');
    expect(document.activeElement).toBe(retry);
    await act(async () => { fireEvent.click(retry); });
    expect(olderReads()).toHaveLength(2);
    expect(screen.queryByText('Could not load older videos.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Loading…' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('a re-read that takes the button away does not move focus', async () => {
    const button = await open();
    button.focus();
    firstPage = { items: [unassigned], has_more: false };
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
    jest.restoreAllMocks();
  });
});
