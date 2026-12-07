/**
 * @jest-environment jsdom
 */

/**
 * Lane SKILL-1, PR SKILL-1c: the athlete's and the family's read of the drills
 * a coach marked as first done on their own.
 *
 * Pinned here: the panel reads only this athlete's record through the
 * independent-executions route; it shows the drill, the day, what it was seen
 * in, the note and the coach's name, in the order the server gives (oldest
 * first); it writes nothing and offers nothing to press; an empty record shows
 * nothing, and a failed read is never shown as an empty one.
 */

import { act, render, screen } from '@testing-library/react';

import IndependentSkills from './IndependentSkills';

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as unknown as Response;
}

const MARKS = [
  { drill_name: 'Jab-cross', performed_on: '2026-10-04', evidence_kind: 'session', note: 'Ran the whole round, no cue.', marked_by_name: 'Coach Oak' },
  { drill_name: 'Slip line', performed_on: '2026-11-30', evidence_kind: 'note', note: '', marked_by_name: 'Maple' },
];

let calls: Array<{ url: string; method: string }> = [];
let answer: { ok: boolean; body: unknown } = { ok: true, body: { ok: true, items: MARKS } };

beforeEach(() => {
  calls = [];
  answer = { ok: true, body: { ok: true, items: MARKS } };
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    return jsonResponse(answer.body, answer.ok);
  }) as unknown as typeof fetch;
});

async function renderPanel(props: Parameters<typeof IndependentSkills>[0]) {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(<IndependentSkills {...props} />);
  });
  return view!;
}

describe('IndependentSkills', () => {
  it('reads only this athlete, once, and writes nothing', async () => {
    await renderPanel({ athleteId: 'ath 1' });
    expect(calls).toEqual([{ url: expect.stringMatching(/\/api\/pilot\/achievements\/independent\?athlete_id=ath%201$/), method: 'GET' }]);
  });

  it('shows the athlete each drill, the day, what it was seen in, the note and the coach, oldest first', async () => {
    await renderPanel({ athleteId: 'ath-1' });
    const section = screen.getByRole('region', { name: 'On your own' });
    const rows = section.querySelectorAll('li');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toBe('Jab-cross · Oct 4, 2026 · seen in a session · Coach OakRan the whole round, no cue.');
    expect(rows[1].textContent).toBe('Slip line · Nov 30, 2026 · from the coach’s note · Maple');
    expect(section.textContent).toContain('as your coach saw it');
  });

  it('says it to the family in their words', async () => {
    await renderPanel({ athleteId: 'ath-1', audience: 'family' });
    const section = screen.getByRole('region', { name: 'Does it without help' });
    expect(section.textContent).toContain('as their coach saw it');
    expect(screen.queryByRole('region', { name: 'On your own' })).toBeNull();
  });

  it('offers nothing to press: no mark, no withdraw, no suggestion', async () => {
    await renderPanel({ athleteId: 'ath-1', audience: 'family' });
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('shows nothing for an empty record, and reads nothing before the athlete is known', async () => {
    answer = { ok: true, body: { ok: true, items: [] } };
    const { container } = await renderPanel({ athleteId: 'ath-1' });
    expect(container.innerHTML).toBe('');

    calls = [];
    const none = await renderPanel({ athleteId: null });
    expect(none.container.innerHTML).toBe('');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['a refusal', { ok: false, body: { error: 'Forbidden' } }],
    ['an answer without items', { ok: true, body: { ok: true } }],
  ])('after %s it says the record could not be loaded, never that there is nothing, and raises no alert', async (_label, failed) => {
    answer = failed;
    const { container } = await renderPanel({ athleteId: 'ath-1' });
    const section = screen.getByRole('region', { name: 'On your own' });
    expect(section.textContent).toBe('On your own: this could not be loaded just now.');
    expect(section.querySelectorAll('li')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });
});
