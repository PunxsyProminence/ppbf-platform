/**
 * @jest-environment jsdom
 */

/*
 * SHOWOLDER-1: the "Show older" button of the three passbook entry panels.
 * - while the read is out the button says aria-disabled="true" and is never `disabled` (a browser drops
 *   focus from a disabled button), and a second press sends nothing;
 * - a press while a save is out sends nothing;
 * - the last page puts focus on the first entry added, or on the heading when none was added, and only
 *   when nothing else holds focus (a field being typed in keeps it).
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentType } from 'react';

import ConfidenceEntries from './ConfidenceEntries';
import FrustrationResponses from './FrustrationResponses';
import ResetEntries from './ResetEntries';

const ID1 = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';

const CASES: Array<{
  name: string;
  Panel: ComponentType<{ athleteId: string }>;
  button: string;
  heading: string;
  entry: (id: string) => Record<string, unknown>;
  list: (entries: unknown[], more: boolean) => unknown;
  field: string;
  save: string;
  fill: () => void;
}> = [
  {
    name: 'confidence',
    Panel: ConfidenceEntries,
    button: 'Show older confidence entries',
    heading: 'Confidence entries',
    field: 'What you saw (optional)',
    save: 'Save confidence entry',
    fill: () => { fireEvent.click(screen.getByRole('button', { name: 'Before sparring' })); fireEvent.click(screen.getByRole('button', { name: 'Looked unsure' })); },
    entry: (id) => ({
      entry_id: id, athlete_id: 'ath-1', observed_on: '2026-12-01', moment: 'before_sparring', looked: 'looked_unsure',
      what_showed_it: null, context_note: null, author_name: 'Coach Rivera', author_role: 'coach', created_at: '2026-12-01T18:00:00.000Z', own: false,
    }),
    list: (entries, more) => ({
      ok: true,
      words: {
        moment: [{ word: 'before_sparring', shown: 'Before sparring' }],
        looked: [{ word: 'looked_unsure', shown: 'Looked unsure' }],
      },
      text_max: 500, entries, more, next: entries.length ? `c1.${(entries[entries.length - 1] as { entry_id: string }).entry_id}` : null,
    }),
  },
  {
    name: 'frustration',
    Panel: FrustrationResponses,
    button: 'Show older entries',
    heading: 'Frustration responses',
    field: 'What set it off',
    save: 'Save entry',
    fill: () => { fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'Lost the round' } }); fireEvent.click(screen.getByRole('button', { name: 'Went quiet' })); },
    entry: (id) => ({
      entry_id: id, athlete_id: 'ath-1', observed_on: '2026-12-01', set_off_by: 'Lost the round', response_word: 'went_quiet',
      response_note: null, back_to_work: null, author_name: 'Coach Rivera', author_role: 'coach', created_at: '2026-12-01T18:00:00.000Z', own: false,
    }),
    list: (entries, more) => ({ ok: true, words: [{ word: 'went_quiet', shown: 'Went quiet' }], text_max: 500, entries, more }),
  },
  {
    name: 'reset',
    Panel: ResetEntries,
    button: 'Show older reset entries',
    heading: 'Reset entries',
    field: 'What happened, in your words (optional)',
    save: 'Save reset entry',
    fill: () => { fireEvent.click(screen.getByRole('button', { name: 'A bad exchange' })); fireEvent.click(screen.getByRole('button', { name: 'A cue word' })); },
    entry: (id) => ({
      entry_id: id, athlete_id: 'ath-1', observed_on: '2026-12-01', setback: 'bad_exchange', what_happened: 'Got caught',
      reset_how: 'cue_word', reset_note: null, back_on_task: 'right_away', author_name: 'Coach Rivera', author_role: 'coach', created_at: '2026-12-01T18:00:00.000Z', own: false,
    }),
    list: (entries, more) => ({
      ok: true,
      words: {
        setback: [{ word: 'bad_exchange', shown: 'A bad exchange' }],
        reset_how: [{ word: 'cue_word', shown: 'A cue word' }],
        back_on_task: [{ word: 'right_away', shown: 'Right away' }],
      },
      text_max: 500, entries, more,
    }),
  },
];

type Deferred = { resolve: (body: unknown) => void; reject: () => void; method: string; url: string };
let sent: Deferred[];
let firstBody: unknown;

beforeEach(() => {
  sent = [];
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    if (sent.length === 0 && method === 'GET') {
      sent.push({ resolve: () => undefined, reject: () => undefined, method, url });
      resolve({ ok: true, status: 200, json: async () => firstBody } as Response);
      return;
    }
    sent.push({ method, url, resolve: (body) => resolve({ ok: true, status: 200, json: async () => body } as Response), reject: () => reject(new TypeError('Failed to fetch')) });
  })) as unknown as typeof fetch;
});

describe.each(CASES)('$name panel: Show older', ({ Panel, button, heading, entry, list, field, save, fill }) => {
  async function open() {
    firstBody = list([entry(ID1)], true);
    await act(async () => { render(<Panel athleteId="ath-1" />); });
    return screen.getByRole('button', { name: button });
  }

  it('is aria-disabled and never disabled while the read is out, and a second press sends nothing', async () => {
    const older = await open();
    expect(older.hasAttribute('disabled')).toBe(false);
    expect(older.getAttribute('aria-disabled')).toBe('false');
    older.focus();
    await act(async () => { fireEvent.click(older); fireEvent.click(older); });
    expect(sent).toHaveLength(2); // the first read and ONE older read
    const busy = screen.getByRole('button', { name: /Loading/ });
    expect(busy.hasAttribute('disabled')).toBe(false);
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(busy);
    await act(async () => { fireEvent.click(busy); });
    expect(sent).toHaveLength(2);
  });

  it('a press while a save is out sends nothing', async () => {
    const older = await open();
    fill();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: save })); });
    expect(sent).toHaveLength(2); // the first read and the save
    expect(sent[1].method).toBe('POST');
    expect(older.getAttribute('aria-disabled')).toBe('true');
    expect(older.hasAttribute('disabled')).toBe(false);
    await act(async () => { fireEvent.click(older); });
    expect(sent).toHaveLength(2);
  });

  it('the last page moves focus to the first entry added', async () => {
    const older = await open();
    older.focus();
    await act(async () => { fireEvent.click(older); });
    await act(async () => { sent[1].resolve(list([entry(ID2)], false)); });
    expect(screen.queryByRole('button', { name: button })).toBeNull();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(document.activeElement).toBe(rows[1]);
    expect(rows[1].getAttribute('tabindex')).toBe('-1');
    expect(rows[1].hasAttribute('aria-label')).toBe(false);
  });

  it('the last page with no row added moves focus to the heading', async () => {
    const older = await open();
    older.focus();
    await act(async () => { fireEvent.click(older); });
    await act(async () => { sent[1].resolve(list([entry(ID1)], false)); });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: heading }));
  });

  it('the last page leaves focus alone when a field holds it', async () => {
    const older = await open();
    await act(async () => { fireEvent.click(older); });
    const input = screen.getByLabelText(field);
    input.focus();
    await act(async () => { sent[1].resolve(list([entry(ID2)], false)); });
    expect(document.activeElement).toBe(input);
  });

  it('a failed read keeps focus on the button and moves nothing', async () => {
    const older = await open();
    older.focus();
    await act(async () => { fireEvent.click(older); });
    await act(async () => { sent[1].reject(); });
    const again = screen.getByRole('button', { name: button });
    expect(again.getAttribute('aria-disabled')).toBe('false');
    expect(document.activeElement).toBe(again);
  });
});
