/**
 * @jest-environment jsdom
 */

// Mentorship pairing. What this pins: a pairings read that failed is said to
// have failed, never shown as "Nothing yet for this athlete".

import { act, fireEvent, render, screen } from '@testing-library/react';

import CoachMentorshipPairing from './CoachMentorshipPairing';

const ROSTER = [
  { athlete_id: 'a1', full_name: 'Jordan P.' },
  { athlete_id: 'a2', full_name: 'Casey S.' },
];

function mockFetch(ok: boolean) {
  return jest.fn(async () => (ok
    ? { ok: true, json: async () => ({ items: [] }) }
    : { ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

async function pickMentor() {
  render(<CoachMentorshipPairing roster={ROSTER} />);
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a1' } });
  });
}

test('a pairings read that succeeds empty says nothing yet', async () => {
  global.fetch = mockFetch(true);
  await pickMentor();
  expect(await screen.findByText('Nothing yet for this athlete.')).toBeTruthy();
  expect(screen.queryByTestId('pairings-unreadable')).toBeNull();
});

test('a failed pairings read says so and never claims nothing yet', async () => {
  global.fetch = mockFetch(false);
  await pickMentor();
  expect(await screen.findByTestId('pairings-unreadable')).toBeTruthy();
  expect(screen.queryByText('Nothing yet for this athlete.')).toBeNull();
});

const ROW = (id: string, mentor: string) => ({
  mentorship_id: id, mentor_athlete_id: mentor, mentor_name: `Mentor ${mentor}`,
  mentee_athlete_id: 'z', mentee_name: 'Mentee', started_on: '2026-01-01', ended_on: null,
});

function deferred() {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('MENTOR-1 PR a', () => {
  test('a slow answer for the first athlete never replaces the second athlete\'s list', async () => {
    const slow = deferred();
    global.fetch = jest.fn((input: RequestInfo | URL) => (String(input).includes('athlete_id=a1')
      ? slow.promise
      : Promise.resolve({ ok: true, json: async () => ({ items: [ROW('m2', 'a2')] }) } as Response))) as unknown as typeof fetch;
    render(<CoachMentorshipPairing roster={ROSTER} />);
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a1' } }); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a2' } }); });
    expect(await screen.findByText(/Mentor a2 looks after/)).toBeTruthy();
    await act(async () => { slow.resolve({ ok: true, json: async () => ({ items: [ROW('m1', 'a1')] }) } as Response); });
    expect(screen.queryByText(/Mentor a1 looks after/)).toBeNull();
    expect(screen.getByText(/Mentor a2 looks after/)).toBeTruthy();
  });

  test('a late failure for the first athlete does not mark the second unreadable', async () => {
    const slow = deferred();
    global.fetch = jest.fn((input: RequestInfo | URL) => (String(input).includes('athlete_id=a1')
      ? slow.promise
      : Promise.resolve({ ok: true, json: async () => ({ items: [] }) } as Response))) as unknown as typeof fetch;
    render(<CoachMentorshipPairing roster={ROSTER} />);
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a1' } }); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a2' } }); });
    await screen.findByText('Nothing yet for this athlete.');
    await act(async () => { slow.resolve({ ok: false, status: 500, json: async () => ({}) } as Response); });
    expect(screen.queryByTestId('pairings-unreadable')).toBeNull();
    expect(screen.getByText('Nothing yet for this athlete.')).toBeTruthy();
  });

  function closeFetch(del: () => Promise<Response>) {
    return jest.fn((input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'DELETE'
      ? del()
      : Promise.resolve({ ok: true, json: async () => ({ items: [ROW('m1', 'a1')] }) } as Response))) as unknown as typeof fetch;
  }

  test('a refused close shows the server\'s words', async () => {
    global.fetch = closeFetch(async () => ({ ok: false, status: 403, json: async () => ({ error: 'Only the pairing coach can close it.' }) } as Response));
    await pickMentor();
    await act(async () => { fireEvent.click(await screen.findByText('Close it out')); });
    expect(await screen.findByText('Only the pairing coach can close it.')).toBeTruthy();
  });

  test('a close that failed to reach the server says it did not save', async () => {
    global.fetch = closeFetch(async () => { throw new Error('offline'); });
    await pickMentor();
    await act(async () => { fireEvent.click(await screen.findByText('Close it out')); });
    expect(await screen.findByText('That did not save.')).toBeTruthy();
  });

  test('a close with no readable error says it did not save', async () => {
    global.fetch = closeFetch(async () => ({ ok: false, status: 500, json: async () => { throw new Error('x'); } } as unknown as Response));
    await pickMentor();
    await act(async () => { fireEvent.click(await screen.findByText('Close it out')); });
    expect(await screen.findByText('That did not save.')).toBeTruthy();
  });

  test('a successful close still says closed', async () => {
    global.fetch = closeFetch(async () => ({ ok: true, json: async () => ({}) } as Response));
    await pickMentor();
    await act(async () => { fireEvent.click(await screen.findByText('Close it out')); });
    expect(await screen.findByText(/^Closed\./)).toBeTruthy();
  });

  test('a close answered after switching athlete does not cancel the new athlete\'s list', async () => {
    const del = deferred();
    const second = deferred();
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return del.promise;
      if (String(input).includes('athlete_id=a2')) return second.promise;
      return Promise.resolve({ ok: true, json: async () => ({ items: [ROW('m1', 'a1')] }) } as Response);
    }) as unknown as typeof fetch;
    await pickMentor();
    await act(async () => { fireEvent.click(await screen.findByText('Close it out')); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a2' } }); });
    // The close answers while a2's read is still out, then a2's answer arrives.
    await act(async () => { del.resolve({ ok: true, json: async () => ({}) } as Response); });
    await act(async () => { second.resolve({ ok: true, json: async () => ({ items: [ROW('m2', 'a2')] }) } as Response); });
    expect(await screen.findByText(/Mentor a2 looks after/)).toBeTruthy();
    expect(screen.queryByText('Nothing yet for this athlete.')).toBeNull();
  });
});

describe('MENTOR-2 PR a', () => {
  test('a read still out shows a loading line, then an empty answer says nothing yet', async () => {
    const slow = deferred();
    global.fetch = jest.fn(() => slow.promise) as unknown as typeof fetch;
    await pickMentor();
    expect(screen.getByTestId('pairings-loading')).toBeTruthy();
    expect(screen.queryByText('Nothing yet for this athlete.')).toBeNull();
    await act(async () => { slow.resolve({ ok: true, json: async () => ({ items: [] }) } as Response); });
    expect(screen.getByText('Nothing yet for this athlete.')).toBeTruthy();
    expect(screen.queryByTestId('pairings-loading')).toBeNull();
  });

  test('the previous athlete\'s rows never show under a new pick', async () => {
    const second = deferred();
    global.fetch = jest.fn((input: RequestInfo | URL) => (String(input).includes('athlete_id=a2')
      ? second.promise
      : Promise.resolve({ ok: true, json: async () => ({ items: [ROW('m1', 'a1')] }) } as Response))) as unknown as typeof fetch;
    await pickMentor();
    expect(await screen.findByText(/Mentor a1 looks after/)).toBeTruthy();
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a2' } }); });
    expect(screen.queryByText(/Mentor a1 looks after/)).toBeNull();
    expect(screen.getByTestId('pairings-loading')).toBeTruthy();
  });

  test('a pair that finishes after switching to the other person re-reads that person', async () => {
    const post = deferred();
    let a2Reads = 0;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') return post.promise;
      if (String(input).includes('athlete_id=a2')) {
        a2Reads += 1;
        return Promise.resolve({ ok: true, json: async () => ({ items: a2Reads > 1 ? [ROW('m9', 'a1')] : [] }) } as Response);
      }
      return Promise.resolve({ ok: true, json: async () => ({ items: [] }) } as Response);
    }) as unknown as typeof fetch;
    render(<CoachMentorshipPairing roster={ROSTER} />);
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a1' } }); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Looking after'), { target: { value: 'a2' } }); });
    await act(async () => { fireEvent.click(screen.getByText('Pair them up')); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a2' } }); });
    await screen.findByText('Nothing yet for this athlete.');
    await act(async () => { post.resolve({ ok: true, json: async () => ({}) } as Response); });
    expect(await screen.findByText(/Mentor a1 looks after/)).toBeTruthy();
  });

  test('a close that finishes after switching to the other person re-reads that person', async () => {
    const del = deferred();
    let a2Reads = 0;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return del.promise;
      if (String(input).includes('athlete_id=a2')) {
        a2Reads += 1;
        return Promise.resolve({ ok: true, json: async () => ({ items: a2Reads > 1 ? [] : [ROW('m1', 'a1')] }) } as Response);
      }
      return Promise.resolve({ ok: true, json: async () => ({ items: [ROW('m1', 'a1')] }) } as Response);
    }) as unknown as typeof fetch;
    await pickMentor();
    await act(async () => { fireEvent.click(await screen.findByText('Close it out')); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Mentor'), { target: { value: 'a2' } }); });
    await screen.findByText(/Mentor a1 looks after/);
    await act(async () => { del.resolve({ ok: true, json: async () => ({}) } as Response); });
    expect(await screen.findByText('Nothing yet for this athlete.')).toBeTruthy();
  });
});
