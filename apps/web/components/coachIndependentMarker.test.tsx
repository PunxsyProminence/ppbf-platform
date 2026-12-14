/**
 * @jest-environment jsdom
 */

/**
 * Lane SKILL-1, PR SKILL-1b: the coach's "Did it on their own" panel.
 *
 * Pinned here: nothing is written until the coach presses the button; what
 * the mark rests on (a session, an attempt or a note) goes up exactly as the
 * coach picked it; a mark comes off only by withdrawing it with a reason; and
 * an answer for somebody picked earlier never fills in somebody else's form.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import CoachIndependentMarker from './CoachIndependentMarker';
import { gymDayIso } from '@/src/lib/gymTime';

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as unknown as Response;
}

const ROSTER = [
  { athlete_id: 'ath_1', full_name: 'Athlete One' },
  { athlete_id: 'ath_2', full_name: 'Athlete Two' },
];

type Call = { url: string; method: string; body: Record<string, unknown> };
let calls: Call[] = [];
let marks: Record<string, Array<Record<string, string>>> = {};
let postAnswer: { ok: boolean; body: unknown } = { ok: true, body: { ok: true } };
let holdMarksFor: string | null = null;
let releaseHeld: (() => void) | null = null;
let holdPost = false;
let releasePost: (() => void) | null = null;

beforeEach(() => {
  calls = [];
  marks = {
    ath_1: [{ mark_id: 'mark-1', drill_name: 'Jab-cross', performed_on: '2026-11-30', evidence_kind: 'note', note: 'Clean.' }],
    ath_2: [{ mark_id: 'mark-2', drill_name: 'Slip line', performed_on: '2026-11-02', evidence_kind: 'session', note: '' }],
  };
  postAnswer = { ok: true, body: { ok: true } };
  holdMarksFor = null;
  releaseHeld = null;
  holdPost = false;
  releasePost = null;

  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, method, body });
    const athlete = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';

    if (url.includes('/api/pilot/drills')) {
      return jsonResponse({ ok: true, items: [{ drill_id: 'drill-1', name: 'Jab-cross' }, { drill_id: 'drill-2', name: 'Slip line' }] });
    }
    if (url.includes('/sessions/list')) {
      return jsonResponse({ items: [{ session_id: `sess-${athlete}`, date: '2026-12-01' }] });
    }
    if (url.includes('/training-attempts')) {
      return jsonResponse({ items: [{
        attempt_id: `att-${athlete}`, metric_kind: 'rounds', achieved_value: '3', effective_achieved_value: '4', attempted_at: '2026-12-02T15:00:00Z',
      }] });
    }
    if (url.includes('/achievements/independent')) {
      if (method === 'POST') {
        if (holdPost) await new Promise<void>((resolve) => { releasePost = resolve; });
        return jsonResponse(postAnswer.body, postAnswer.ok);
      }
      if (athlete === holdMarksFor) {
        await new Promise<void>((resolve) => { releaseHeld = resolve; });
      }
      return jsonResponse({ ok: true, items: marks[athlete] ?? [] });
    }
    return jsonResponse({});
  }) as unknown as typeof fetch;
});

async function pick(athleteId: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Who'), { target: { value: athleteId } });
  });
}

async function renderAndPick(athleteId: string) {
  render(<CoachIndependentMarker roster={ROSTER} />);
  await waitFor(() => expect(screen.getByRole('option', { name: 'Jab-cross' })).toBeTruthy());
  await pick(athleteId);
  await waitFor(() => expect(screen.getByRole('list', { name: 'Already marked' })).toBeTruthy());
}

const posts = () => calls.filter((call) => call.method === 'POST');

describe('CoachIndependentMarker', () => {
  it('reads the athlete record and writes nothing until the coach presses the button', async () => {
    await renderAndPick('ath_1');
    const reads = calls.map((call) => call.url);
    expect(reads.some((url) => url.includes('/sessions/list?athlete_id=ath_1'))).toBe(true);
    expect(reads.some((url) => url.includes('/training-attempts?athlete_id=ath_1'))).toBe(true);
    expect(reads.some((url) => url.includes('/achievements/independent?athlete_id=ath_1'))).toBe(true);
    expect(screen.getByText(/Jab-cross · 2026-11-30 · A note only/)).toBeTruthy();
    expect(posts()).toHaveLength(0);
    expect((screen.getByRole('button', { name: 'Did it on their own' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('marks on the session the coach picked, on the day given, and reloads the record', async () => {
    await renderAndPick('ath_1');
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-2' } });
    fireEvent.change(screen.getByLabelText('Which session'), { target: { value: 'sess-ath_1' } });
    const day = screen.getByLabelText('Day it happened') as HTMLInputElement;
    expect(day.max).toBe(gymDayIso());
    fireEvent.change(day, { target: { value: '2026-12-01' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Did it on their own' }));
    });

    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toEqual({
      athlete_id: 'ath_1',
      drill_id: 'drill-2',
      performed_on: '2026-12-01',
      evidence_kind: 'session',
      session_id: 'sess-ath_1',
      note: '',
    });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Marked. It is on their record.'));
    const markReads = calls.filter((call) => call.method === 'GET' && call.url.includes('/achievements/independent?athlete_id=ath_1'));
    expect(markReads.length).toBe(2);
  });

  it('marks on an attempt, sending the attempt and no session', async () => {
    await renderAndPick('ath_1');
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-1' } });
    fireEvent.change(screen.getByLabelText('Seen in'), { target: { value: 'attempt' } });
    fireEvent.change(screen.getByLabelText('Which attempt'), { target: { value: 'att-ath_1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Did it on their own' }));
    });
    expect(posts()[0].body).toMatchObject({ evidence_kind: 'attempt', attempt_id: 'att-ath_1' });
    expect(posts()[0].body).not.toHaveProperty('session_id');
  });

  it('a note-only mark needs the note, and sends no session or attempt', async () => {
    await renderAndPick('ath_1');
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-1' } });
    fireEvent.change(screen.getByLabelText('Seen in'), { target: { value: 'note' } });
    const button = screen.getByRole('button', { name: 'Did it on their own' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: 'No cue, full round.' } });
    expect(button.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(button);
    });
    expect(posts()[0].body).toEqual({
      athlete_id: 'ath_1',
      drill_id: 'drill-1',
      performed_on: gymDayIso(),
      evidence_kind: 'note',
      note: 'No cue, full round.',
    });
  });

  it('shows the server refusal as it was given', async () => {
    postAnswer = { ok: false, body: { error: 'This drill is already marked as done on their own on 2026-11-30.' } };
    await renderAndPick('ath_1');
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-1' } });
    fireEvent.change(screen.getByLabelText('Which session'), { target: { value: 'sess-ath_1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Did it on their own' }));
    });
    expect(screen.getByRole('status').textContent).toBe('This drill is already marked as done on their own on 2026-11-30.');
  });

  it('withdraws a mark only with a reason', async () => {
    await renderAndPick('ath_1');
    const list = screen.getByRole('list', { name: 'Already marked' });
    fireEvent.click(within(list).getByRole('button', { name: 'Withdraw Jab-cross, 2026-11-30' }));
    const confirm = within(list).getByRole('button', { name: 'Withdraw this mark' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(list).getByLabelText('Why it is withdrawn'), { target: { value: 'Wrong drill picked.' } });
    expect(confirm.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toEqual({ athlete_id: 'ath_1', withdraw: true, mark_id: 'mark-1', reason: 'Wrong drill picked.' });
  });

  it('an answer for somebody picked earlier does not fill in the athlete on screen', async () => {
    holdMarksFor = 'ath_1';
    render(<CoachIndependentMarker roster={ROSTER} />);
    await waitFor(() => expect(screen.getByRole('option', { name: 'Jab-cross' })).toBeTruthy());
    await pick('ath_1');
    await waitFor(() => expect(releaseHeld).not.toBeNull());
    await pick('ath_2');
    await waitFor(() => expect(screen.getByText(/Slip line · 2026-11-02/)).toBeTruthy());

    await act(async () => {
      releaseHeld!();
    });
    expect(screen.queryByText(/Jab-cross · 2026-11-30/)).toBeNull();
    expect(screen.getByText(/Slip line · 2026-11-02/)).toBeTruthy();
    expect(screen.queryByRole('option', { name: '2026-12-01' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Which session'), { target: { value: 'sess-ath_1' } });
    expect((screen.getByLabelText('Which session') as HTMLSelectElement).value).not.toBe('sess-ath_1');
  });

  it('labels an attempt with its corrected value', async () => {
    await renderAndPick('ath_1');
    fireEvent.change(screen.getByLabelText('Seen in'), { target: { value: 'attempt' } });
    expect(screen.getByRole('option', { name: /rounds 4$/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /rounds 3$/ })).toBeNull();
  });

  it('picking somebody else clears the note, the message and the withdrawal typed for the last athlete', async () => {
    postAnswer = { ok: false, body: { error: 'Refused.' } };
    await renderAndPick('ath_1');
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-1' } });
    fireEvent.change(screen.getByLabelText('Seen in'), { target: { value: 'note' } });
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: 'About athlete one.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Did it on their own' }));
    });
    expect(screen.getByRole('status').textContent).toBe('Refused.');

    await pick('ath_2');
    expect((screen.getByLabelText(/^Note/) as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a save still running cannot land on the athlete picked next', async () => {
    holdPost = true;
    await renderAndPick('ath_1');
    fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'drill-1' } });
    fireEvent.change(screen.getByLabelText('Which session'), { target: { value: 'sess-ath_1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Did it on their own' }));
    });
    await waitFor(() => expect(releasePost).not.toBeNull());
    expect((screen.getByLabelText('Who') as HTMLSelectElement).disabled).toBe(true);

    // Forced past the disabled select, as a slow re-render could let through.
    await pick('ath_2');
    await waitFor(() => expect(screen.getByText(/Slip line · 2026-11-02/)).toBeTruthy());
    await act(async () => {
      releasePost!();
    });
    expect(screen.queryByText('Marked. It is on their record.')).toBeNull();
    expect(screen.getByText(/Slip line · 2026-11-02/)).toBeTruthy();
    expect(screen.getByRole('option', { name: '2026-12-01' })).toBeTruthy();
    expect(calls.filter((call) => call.method === 'GET' && call.url.includes('independent?athlete_id=ath_1'))).toHaveLength(1);
  });
});
