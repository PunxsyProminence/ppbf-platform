/**
 * @jest-environment jsdom
 */

// SHOWOLDER-1: the library's "Show older" button keeps the reader's place. It is aria-disabled (never
// `disabled`, which drops focus in a browser) while its read is out, a second press sends nothing, the
// last page puts focus on the first clip added (else the heading) unless a field holds it, and a failed
// or re-read-removed button moves nothing.

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachVideoAnalysisPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const SESSION_PATH = '/api/pilot/auth/session';

const video = (id: string, title: string, at: string) => ({
  video_session_id: id, title, notes: '', file_name: `${id}.mp4`, file_size_bytes: 1000, mime_type: 'video/mp4',
  status: 'ready', athlete_id: 'ath-1', uploaded_by_account_id: 'coach-1', created_at: at,
});
const newest = video('vid-new', 'Newest bag work', '2026-11-02T00:00:00.000Z');
const older = video('vid-old', 'Older pad work', '2026-09-02T00:00:00.000Z');

type Held = { url: string; ok: (body: unknown) => void; fail: () => void };
let heldReads: Held[];
let reads: string[];
let firstPage: { items: unknown[]; has_more: boolean };

beforeEach(() => {
  heldReads = [];
  reads = [];
  firstPage = { items: [newest], has_more: true };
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
    } else if (url.includes('/api/pilot/coach/behaviour-drafts')) {
      // A 200 with no list: the page cannot tell which notes are held, and offers "Read pose drafts again".
      reply({ ok: true });
    } else {
      reply({ items: [], proposals: [] });
    }
  })) as unknown as typeof fetch;
});

const olderReads = () => reads.filter((url) => url.includes('before_at='));
const showOlder = () => screen.getByRole('button', { name: /Show older|Try again|Loading/ });

async function open() {
  await act(async () => { render(<CoachVideoAnalysisPage />); });
  return screen.findByRole('button', { name: 'Show older' });
}

describe('Coach Video Analysis -- Show older keeps the reader\'s place', () => {
  it('the pose-draft retry is its own button, never taken for Show older (S5-06)', async () => {
    await open();
    expect(await screen.findAllByRole('button', { name: 'Read pose drafts again' })).toHaveLength(2);
    expect(showOlder().textContent).toBe('Show older');
  });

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

  it('the last page moves focus to the first clip added', async () => {
    const button = await open();
    button.focus();
    await act(async () => { fireEvent.click(button); });
    await act(async () => { heldReads[0].ok({ items: [older], has_more: false }); });
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    const row = document.querySelector('[data-row-key="vid-old"]');
    expect(row).not.toBeNull();
    expect(document.activeElement).toBe(row);
    expect(row?.getAttribute('tabindex')).toBe('-1');
  });

  it('the last page with no clip added moves focus to the "Session footage" heading', async () => {
    const button = await open();
    button.focus();
    await act(async () => { fireEvent.click(button); });
    await act(async () => { heldReads[0].ok({ items: [], has_more: false }); });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Session footage' }));
  });

  it('the last page leaves focus alone when a text field holds it', async () => {
    const button = await open();
    await act(async () => { fireEvent.click(button); });
    const field = document.getElementById('upload-title') as HTMLInputElement;
    field.focus();
    await act(async () => { heldReads[0].ok({ items: [older], has_more: false }); });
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
    expect(showOlder().getAttribute('aria-disabled')).toBe('true');
  });

  it('a re-read (after an upload) that takes the button away does not move focus', async () => {
    const button = await open();
    button.focus();
    firstPage = { items: [newest], has_more: false };
    const file = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
    fireEvent.change(document.getElementById('video-file') as HTMLInputElement, { target: { files: [file] } });
    await act(async () => { fireEvent.submit(document.getElementById('video-file')!.closest('form')!); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });
});
