/**
 * @jest-environment jsdom
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import SentRecognitions from './SentRecognitions';

// CAPS-2 (23F-F8): the coach's list of what was said to one athlete can read
// past the newest 20. What these cases guard: an older read that adds rows
// twice, a re-read that throws away the older rows already loaded (or glues a
// list to a page it does not meet), a late answer landing against a list it was
// not asked for, a refusal told apart from a fault, and focus falling to the
// top of the page when the button goes.

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const ROSTER = [{ athlete_id: 'ath-1', full_name: 'Ada Reyes' }];

function row(i: number) {
  return {
    recognition_id: `rec-${String(i).padStart(3, '0')}`,
    athlete_id: 'ath-1',
    coach_display_name: 'Coach Dee',
    kind: 'helped_someone',
    note: `Note ${i}`,
    created_at: '2026-10-14T02:30:00.000Z',
  };
}
const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_v, k) => row(from + k));
const POS = (i: number) => ({ created_at: `2026-10-14 02:30:00.000${String(i).padStart(3, '0')}+00`, recognition_id: `rec-${String(i).padStart(3, '0')}` });

type Handler = (url: URL) => Response | Promise<Response> | undefined;
let calls: URL[];
function serve(handler: Handler) {
  calls = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    calls.push(url);
    return (await handler(url)) ?? respond({ ok: true, items: [], next: null });
  }) as unknown as typeof fetch;
}

async function pick() {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  });
}

async function showOlder(name = 'Show older') {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

const listItems = () => within(screen.getByRole('list')).getAllByRole('listitem');

afterEach(() => jest.restoreAllMocks());

test('Show older reads the next page by the position it was handed, adds it once, and says only "Older ones are shown."', async () => {
  serve((url) => {
    if (url.searchParams.get('before_recognition_id')) {
      // Page 2 repeats a row page 1 already showed: it is shown once.
      return respond({ ok: true, items: [row(19), ...rows(20, 24)], next: null });
    }
    return respond({ ok: true, items: rows(0, 19), next: POS(19) });
  });
  render(<SentRecognitions roster={ROSTER} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');

  await showOlder();

  await waitFor(() => expect(listItems()).toHaveLength(25));
  const older = calls.find((u) => u.searchParams.has('before_created_at'))!;
  expect(older.searchParams.get('before_created_at')).toBe(POS(19).created_at);
  expect(older.searchParams.get('before_recognition_id')).toBe('rec-019');
  expect(older.searchParams.get('athlete_id')).toBe('ath-1');
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Older ones are shown.');
  // No count anywhere.
  expect(document.body.textContent).not.toMatch(/\b25\b/);
});

test('focus goes to the first row just added', async () => {
  serve((url) => (url.searchParams.get('before_recognition_id')
    ? respond({ ok: true, items: rows(20, 22), next: null })
    : respond({ ok: true, items: rows(0, 19), next: POS(19) })));
  render(<SentRecognitions roster={ROSTER} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');

  await showOlder();

  await waitFor(() => expect(listItems()).toHaveLength(23));
  expect(document.activeElement).toBe(listItems()[20]);
  expect(document.activeElement?.getAttribute('data-recognition-id')).toBe('rec-020');
});

test('a failed older read (5xx, a 400, a dropped line) keeps the rows, says so, and Try again reads it', async () => {
  for (const failure of [() => respond({}, 503), () => respond({ error: 'bad position' }, 400), () => { throw new Error('offline'); }]) {
    let fail = true;
    serve((url) => {
      if (url.searchParams.get('before_recognition_id')) {
        if (fail) return failure();
        return respond({ ok: true, items: rows(20, 21), next: null });
      }
      return respond({ ok: true, items: rows(0, 19), next: POS(19) });
    });
    const { unmount } = render(<SentRecognitions roster={ROSTER} />);
    await pick();
    await screen.findByText('The newest are shown here. Older ones are kept.');

    await showOlder();

    expect(await screen.findByText('Older ones could not be read just now.')).toBeTruthy();
    expect(listItems()).toHaveLength(20);
    fail = false;
    await showOlder('Try again');
    await waitFor(() => expect(listItems()).toHaveLength(22));
    expect(screen.queryByText('Older ones could not be read just now.')).toBeNull();
    unmount();
  }
});

test.each([401, 403, 404])('only a refusal drops the list: %s', async (status) => {
  serve((url) => (url.searchParams.get('before_recognition_id')
    ? respond({}, status)
    : respond({ ok: true, items: rows(0, 19), next: POS(19) })));
  render(<SentRecognitions roster={ROSTER} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');

  await showOlder();

  expect(await screen.findByText(/could not be read just now/)).toBeTruthy();
  expect(screen.queryByRole('list')).toBeNull();
});

test('Show older does nothing while the list is being read again, and a re-read that lands during an older read drops the older answer', async () => {
  let release: (value: Response) => void = () => undefined;
  const heldOlder = new Promise<Response>((resolve) => { release = resolve; });
  let firstPageReads = 0;
  serve((url) => {
    if (url.searchParams.get('before_recognition_id')) return heldOlder;
    firstPageReads += 1;
    // The re-read after a send: one new row in front of the same first page.
    return firstPageReads === 1
      ? respond({ ok: true, items: rows(1, 20), next: POS(20) })
      : respond({ ok: true, items: rows(0, 19), next: POS(19) });
  });
  const { rerender } = render(<SentRecognitions roster={ROSTER} reloadKey={0} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');

  await showOlder(); // older read out, held
  await act(async () => {
    rerender(<SentRecognitions roster={ROSTER} reloadKey={1} />); // a send from the pad: re-read
  });
  await act(async () => {
    release(respond({ ok: true, items: rows(21, 25), next: null })); // the older answer lands late
  });

  // The older answer was not asked of the list the re-read made: it is not in it.
  expect(calls.filter((u) => !u.searchParams.has('before_recognition_id'))).toHaveLength(2);
  expect(listItems().map((li) => li.getAttribute('data-recognition-id'))).not.toContain('rec-021');
  // The button is not stuck on "Reading older ones".
  expect(screen.getByRole('button', { name: 'Show older' }).hasAttribute('disabled')).toBe(false);
});

test('the button does not read while a re-read of the list is out', async () => {
  let release: (value: Response) => void = () => undefined;
  const held = new Promise<Response>((resolve) => { release = resolve; });
  let reads = 0;
  serve((url) => {
    if (url.searchParams.get('before_recognition_id')) return respond({ ok: true, items: rows(20, 21), next: null });
    reads += 1;
    return reads === 1 ? respond({ ok: true, items: rows(0, 19), next: POS(19) }) : held;
  });
  const { rerender } = render(<SentRecognitions roster={ROSTER} reloadKey={0} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');

  await act(async () => {
    rerender(<SentRecognitions roster={ROSTER} reloadKey={1} />);
  });
  const button = screen.getByRole('button', { name: 'Show older' });
  expect(button.hasAttribute('disabled')).toBe(true);
  await act(async () => {
    fireEvent.click(button);
  });
  expect(calls.some((u) => u.searchParams.has('before_recognition_id'))).toBe(false);

  await act(async () => {
    release(respond({ ok: true, items: rows(0, 19), next: POS(19) }));
  });
  expect(screen.getByRole('button', { name: 'Show older' }).hasAttribute('disabled')).toBe(false);
});

test('a re-read that meets the rows shown puts new rows in front and keeps the older ones and the last position', async () => {
  let firstPageReads = 0;
  serve((url) => {
    if (url.searchParams.get('before_recognition_id')) return respond({ ok: true, items: rows(20, 24), next: POS(24) });
    firstPageReads += 1;
    // The re-read: rec-100 is new, then the same first page minus its last row.
    return firstPageReads === 1
      ? respond({ ok: true, items: rows(0, 19), next: POS(19) })
      : respond({ ok: true, items: [row(100), ...rows(0, 18)], next: POS(18) });
  });
  const { rerender } = render(<SentRecognitions roster={ROSTER} reloadKey={0} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');
  await showOlder();
  await waitFor(() => expect(listItems()).toHaveLength(25));

  await act(async () => {
    rerender(<SentRecognitions roster={ROSTER} reloadKey={1} />);
  });

  await waitFor(() => expect(listItems()).toHaveLength(26));
  const ids = listItems().map((li) => li.getAttribute('data-recognition-id'));
  expect(ids[0]).toBe('rec-100');
  expect(ids.slice(1)).toEqual(Array.from({ length: 25 }, (_v, i) => `rec-${String(i).padStart(3, '0')}`));
  // "Show older" still starts after the last row shown, not after the fresh page's own last row.
  await showOlder();
  const last = calls[calls.length - 1];
  expect(last.searchParams.get('before_recognition_id')).toBe('rec-024');
  expect(last.searchParams.get('before_created_at')).toBe(POS(24).created_at);
});

test('a re-read that shares no row with the list starts again from the fresh page and its own position', async () => {
  let firstPageReads = 0;
  serve((url) => {
    if (url.searchParams.get('before_recognition_id')) return respond({ ok: true, items: rows(20, 24), next: null });
    firstPageReads += 1;
    return firstPageReads === 1
      ? respond({ ok: true, items: rows(0, 19), next: POS(19) })
      : respond({ ok: true, items: rows(200, 219), next: POS(219) });
  });
  const { rerender } = render(<SentRecognitions roster={ROSTER} reloadKey={0} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');
  await showOlder();
  await waitFor(() => expect(listItems()).toHaveLength(25));

  await act(async () => {
    rerender(<SentRecognitions roster={ROSTER} reloadKey={1} />);
  });

  await waitFor(() => expect(listItems().map((li) => li.getAttribute('data-recognition-id'))[0]).toBe('rec-200'));
  expect(listItems()).toHaveLength(20);
  expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
  await showOlder();
  const last = calls[calls.length - 1];
  expect(last.searchParams.get('before_recognition_id')).toBe('rec-219');
});

test('a late older answer for the athlete before is dropped', async () => {
  const roster = [...ROSTER, { athlete_id: 'ath-2', full_name: 'Zed Young' }];
  let release: (value: Response) => void = () => undefined;
  const held = new Promise<Response>((resolve) => { release = resolve; });
  serve((url) => {
    if (url.searchParams.get('before_recognition_id')) return held;
    if (url.searchParams.get('athlete_id') === 'ath-2') {
      return respond({ ok: true, items: [{ ...row(500), athlete_id: 'ath-2' }], next: null });
    }
    return respond({ ok: true, items: rows(0, 19), next: POS(19) });
  });
  render(<SentRecognitions roster={roster} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');
  await showOlder();

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } });
  });
  await waitFor(() => expect(listItems()).toHaveLength(1));
  await act(async () => {
    release(respond({ ok: true, items: rows(20, 24), next: null }));
  });

  expect(listItems()).toHaveLength(1);
  expect(listItems()[0].getAttribute('data-recognition-id')).toBe('rec-500');
});

test('the button keeps the tap floor', async () => {
  serve(() => respond({ ok: true, items: rows(0, 19), next: POS(19) }));
  render(<SentRecognitions roster={ROSTER} />);
  await pick();
  await screen.findByText('The newest are shown here. Older ones are kept.');
  expect(screen.getByRole('button', { name: 'Show older' }).className).toContain('min-h-[var(--tap)]');
});
