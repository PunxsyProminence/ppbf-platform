/**
 * @jest-environment jsdom
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import EarnedItemsCard, { type EarnedItemsPayload } from './EarnedItemsCard';

// CAPS-2 (23F-F8): the earned card shows the newest 100 recognitions and, when
// the read found an older one, offers it ("Show older"), 100 at a time.

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function rec(i: number) {
  return {
    recognition_id: `r-${String(i).padStart(3, '0')}`,
    coach_display_name: 'Coach J.',
    kind: 'good_partner',
    note: `Note ${i}`,
    created_at: '2026-11-22T18:00:00.000Z',
  };
}
const recs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_v, k) => rec(from + k));
const POS = (i: number) => ({ created_at: `2026-11-22 18:00:00.000${String(i).padStart(3, '0')}+00`, recognition_id: `r-${String(i).padStart(3, '0')}` });

function payload(items: ReturnType<typeof rec>[], next: ReturnType<typeof POS> | null, athleteId = 'ath-1'): EarnedItemsPayload {
  return {
    athlete_id: athleteId,
    session_seals: [],
    milestones: [],
    recognitions: items,
    recognitions_capped: next !== null,
    recognitions_next: next,
    goals_reached: [],
    one_percent_club: [],
  };
}

let calls: URL[];
function serve(handler: (url: URL) => Response | Promise<Response>) {
  calls = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    calls.push(url);
    return handler(url);
  }) as unknown as typeof fetch;
}

const rowIds = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-recognition-id]')).map((el) => el.getAttribute('data-recognition-id'));

async function showOlder(name = 'Show older') {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

afterEach(() => jest.restoreAllMocks());

test('no older one, no button and no sentence', () => {
  serve(() => respond({}));
  render(<EarnedItemsCard earned={payload(recs(0, 99), null)} audience="athlete" />);
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  expect(screen.queryByText(/Older ones are still kept/)).toBeNull();
});

test('Show older reads 100 from the position it was handed, adds them once, focuses the first added, says only "Older ones are shown."', async () => {
  serve(() => respond({ ok: true, items: [rec(99), ...recs(100, 129)], next: null }));
  const { container } = render(<EarnedItemsCard earned={payload(recs(0, 99), POS(99))} audience="athlete" />);
  expect(screen.getByText('The newest are shown here. Older ones are still kept.')).toBeTruthy();

  await showOlder();

  await waitFor(() => expect(rowIds(container)).toHaveLength(130));
  const url = calls[0];
  expect(url.searchParams.get('athlete_id')).toBe('ath-1');
  expect(url.searchParams.get('limit')).toBe('100');
  expect(url.searchParams.get('before_created_at')).toBe(POS(99).created_at);
  expect(url.searchParams.get('before_recognition_id')).toBe('r-099');
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Older ones are shown.');
  expect(document.activeElement?.getAttribute('data-recognition-id')).toBe('r-100');
});

test('a failed older read (5xx, 400, a dropped line) keeps the rows and says so; Try again reads it', async () => {
  for (const failure of [() => respond({}, 503), () => respond({}, 400), () => { throw new Error('offline'); }]) {
    let fail = true;
    serve(() => {
      if (fail) return failure();
      return respond({ ok: true, items: recs(100, 101), next: null });
    });
    const onRefused = jest.fn();
    const { container, unmount } = render(<EarnedItemsCard earned={payload(recs(0, 99), POS(99))} audience="athlete" onRefused={onRefused} />);

    await showOlder();

    expect(onRefused).not.toHaveBeenCalled();
    expect(await screen.findByText('Older ones could not be read just now.')).toBeTruthy();
    expect(rowIds(container)).toHaveLength(100);
    fail = false;
    await showOlder('Try again');
    await waitFor(() => expect(rowIds(container)).toHaveLength(102));
    unmount();
  }
});

test('a fresh page that meets the rows keeps the older ones; one that does not starts again; a late older answer is dropped', async () => {
  let release: (value: Response) => void = () => undefined;
  const held = new Promise<Response>((resolve) => { release = resolve; });
  let reads = 0;
  serve(() => {
    reads += 1;
    return reads === 1 ? respond({ ok: true, items: recs(100, 104), next: POS(104) }) : held;
  });
  const first = payload(recs(0, 99), POS(99));
  const { container, rerender } = render(<EarnedItemsCard earned={first} audience="athlete" />);
  await showOlder();
  await waitFor(() => expect(rowIds(container)).toHaveLength(105));

  // The page is read again: one new row in front, the same page behind it. Older rows stay.
  rerender(<EarnedItemsCard earned={payload([rec(900), ...recs(0, 98)], POS(98))} audience="athlete" />);
  await waitFor(() => expect(rowIds(container)).toHaveLength(106));
  expect(rowIds(container)[0]).toBe('r-900');
  await showOlder();
  expect(calls[calls.length - 1].searchParams.get('before_recognition_id')).toBe('r-104'); // the last row shown

  // A late older answer for a list that has since been read again is dropped.
  rerender(<EarnedItemsCard earned={payload(recs(700, 799), POS(799))} audience="athlete" />);
  await act(async () => {
    release(respond({ ok: true, items: recs(105, 110), next: null }));
  });
  // No row shared with what was shown: start again from the fresh page.
  expect(rowIds(container)).toHaveLength(100);
  expect(rowIds(container)[0]).toBe('r-700');
  expect(rowIds(container)).not.toContain('r-105');
});

test('without the athlete the route did not send, nothing older is offered', () => {
  serve(() => respond({}));
  render(<EarnedItemsCard earned={{ ...payload(recs(0, 99), POS(99)), athlete_id: undefined }} audience="athlete" />);
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
});

test.each([401, 403, 404])('a refusal (%s) is told to the page, which decides what happens to the card', async (status) => {
  serve(() => respond({}, status));
  const onRefused = jest.fn();
  render(<EarnedItemsCard earned={payload(recs(0, 99), POS(99))} audience="family" onRefused={onRefused} />);

  await showOlder();

  expect(onRefused).toHaveBeenCalledTimes(1);
});

test('a refusal with no page to tell does not throw', async () => {
  serve(() => respond({}, 403));
  render(<EarnedItemsCard earned={payload(recs(0, 99), POS(99))} audience="family" />);

  await showOlder();

  expect(screen.getByText('Older ones could not be read just now.')).toBeTruthy();
});

test('"Older ones are shown." goes when a fresh page shares no row and the list starts again', async () => {
  serve(() => respond({ ok: true, items: recs(100, 104), next: null }));
  const { container, rerender } = render(<EarnedItemsCard earned={payload(recs(0, 99), POS(99))} audience="athlete" />);
  await showOlder();
  await waitFor(() => expect(rowIds(container)).toHaveLength(105));
  expect(screen.getByRole('status').textContent).toBe('Older ones are shown.');

  // Meets the rows shown: the line stays.
  rerender(<EarnedItemsCard earned={payload([rec(900), ...recs(0, 98)], POS(98))} audience="athlete" />);
  expect(screen.getByRole('status').textContent).toBe('Older ones are shown.');

  // Shares no row: the list started again, so the line goes.
  rerender(<EarnedItemsCard earned={payload(recs(700, 799), POS(799))} audience="athlete" />);
  expect(screen.queryByRole('status')).toBeNull();
});

test('the "Show older" button keeps the tap floor and the card\'s text size', () => {
  serve(() => respond({}));
  render(<EarnedItemsCard earned={payload(recs(0, 99), POS(99))} audience="athlete" />);
  const className = screen.getByRole('button', { name: 'Show older' }).className;
  expect(className).toContain('min-h-[var(--tap)]');
  expect(className).toContain('text-[length:var(--t-md)]');
});
