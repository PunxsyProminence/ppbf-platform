/**
 * @jest-environment jsdom
 */

/* SHOWOLDER-1: the athlete's attempt log "Show older" button keeps the reader's place. */

import { act, fireEvent, render, screen } from '@testing-library/react';

import AthleteAttemptLog from './AthleteAttemptLog';

const row = (id: string, at: string) => ({
  organization_id: 'org-1', attempt_id: id, athlete_id: 'ath_a', athlete_name: 'Test', context_type: 'open_floor', context_id: null,
  metric_kind: 'reps', direction: 'at_least', target_value: '10', achieved_value: '8', made: false, note: `note ${id}`, attempted_at: at,
});

type Held = { url: string; resolve: (body: unknown) => void; reject: () => void };
let held: Held[];
let calls: string[];
let firstBodies: Record<string, unknown>;

beforeEach(() => {
  held = [];
  calls = [];
  firstBodies = {};
  global.fetch = jest.fn((input: RequestInfo | URL) => new Promise<Response>((resolve, reject) => {
    const url = String(input);
    calls.push(url);
    const athlete = /athlete_id=([^&]+)/.exec(url)?.[1] ?? '';
    if (!url.includes('before_id=') && firstBodies[athlete] !== undefined) {
      const body = firstBodies[athlete];
      resolve({ ok: true, status: 200, json: async () => body } as Response);
      return;
    }
    held.push({
      url,
      resolve: (body) => resolve({ ok: true, status: 200, json: async () => body } as Response),
      reject: () => reject(new TypeError('Failed to fetch')),
    });
  })) as unknown as typeof fetch;
});

async function open(athleteId = 'ath_a') {
  firstBodies[athleteId] = { items: [row('att-2', '2026-09-07T18:02:00.000Z')], has_more: true };
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<AthleteAttemptLog athleteId={athleteId} />); });
  return view;
}
const olderButton = () => screen.getByRole('button', { name: /Show older|Try again|Loading/ });
const olderCalls = () => calls.filter((url) => url.includes('before_id='));

it('is aria-disabled, never disabled, while the read is out, and a second press sends nothing', async () => {
  await open();
  const button = olderButton();
  expect(button.hasAttribute('disabled')).toBe(false);
  button.focus();
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(olderCalls()).toHaveLength(1);
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(button);
});

it('the last page moves focus to the first row added; with none added, to the heading; not out of a field', async () => {
  await open();
  olderButton().focus();
  await act(async () => { fireEvent.click(olderButton()); });
  await act(async () => { held[0].resolve({ items: [row('att-1', '2026-09-07T18:01:00.000Z')], has_more: false }); });
  const rows = screen.getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(document.activeElement).toBe(rows[1]);
});

it('with no row added, focus goes to the heading', async () => {
  await open();
  olderButton().focus();
  await act(async () => { fireEvent.click(olderButton()); });
  await act(async () => { held[0].resolve({ items: [], has_more: false }); });
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Attempt Log' }));
});

it('leaves focus alone when a field holds it', async () => {
  await open();
  await act(async () => { fireEvent.click(olderButton()); });
  const field = screen.getAllByRole('spinbutton')[0] ?? screen.getAllByRole('textbox')[0];
  field.focus();
  await act(async () => { held[0].resolve({ items: [row('att-1', '2026-09-07T18:01:00.000Z')], has_more: false }); });
  expect(document.activeElement).toBe(field);
});

it('a re-read that takes the button away does not move focus', async () => {
  await open();
  olderButton().focus();
  firstBodies.ath_a = { items: [row('att-2', '2026-09-07T18:02:00.000Z')], has_more: false };
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });
  expect(screen.queryByRole('button', { name: /Show older/ })).toBeNull();
  expect(document.activeElement).toBe(document.body);
});

it("athlete A's failed older read says nothing on athlete B's list, and B's button is not Loading", async () => {
  const view = await open('ath_a');
  await act(async () => { fireEvent.click(olderButton()); });
  firstBodies.ath_b = { items: [row('att-9', '2026-09-07T18:09:00.000Z')], has_more: true };
  await act(async () => { view.rerender(<AthleteAttemptLog athleteId="ath_b" />); });
  expect(screen.getByRole('button', { name: 'Show older' }).getAttribute('aria-disabled')).toBe('false');
  // B's own press starts at once, though A's read is still out.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older' })); });
  expect(olderCalls()).toHaveLength(2);
  expect(olderCalls()[1]).toContain('athlete_id=ath_b');
  await act(async () => { held[0].reject(); });
  expect(screen.queryByText(/Could not load older attempts/)).toBeNull();
  // A's end did not clear B's read: B's button still says it is busy.
  expect(screen.getByRole('button', { name: 'Loading…' }).getAttribute('aria-disabled')).toBe('true');
});
