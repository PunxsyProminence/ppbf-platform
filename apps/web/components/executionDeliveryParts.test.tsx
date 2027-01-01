/**
 * @jest-environment jsdom
 */

// The shared parts a screen uses to record a drill or workout and its days, beyond The Work's own tests: the drill
// read a screen that already names a drill makes, what Record quotes as sent, and the note a lost save leaves
// (moved from The Work for the live console, Overwatch 8281217451).

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { NotKnownNote, optionOf, readDrill, recordSentLine, type LibraryItem } from './ExecutionDelivery';

const JAB: LibraryItem = { kind: 'drill', id: 'd-jab-4', lineage_id: 'lin-jab', version: 4, name: 'Jab ladder', supersedes: 'd-jab-3' };
const realFetch = global.fetch;
let asked: string[] = [];
const answering = (status: number, body: unknown) => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return { ok: status < 400, status, json: async () => body } as Response;
  }) as unknown as typeof fetch;
};

beforeEach(() => { asked = []; });
afterEach(() => { global.fetch = realFetch; cleanup(); });

describe('readDrill: one drill version by its id, with its levels', () => {
  test("the drill library's own read of that version: its lineage, version, name and levels", async () => {
    answering(200, { drill: { drill_id: 'd-jab-4', lineage_id: 'lin-jab', version: 4, name: 'Jab ladder', supersedes_drill_id: 'd-jab-3',
      scale_levels: [{ scale_level: 'A', is_starting_point: false }, { scale_level: 'B', is_starting_point: true }] } });
    expect(await readDrill('d-jab-4')).toEqual({
      item: JAB,
      levels: [{ scale_level: 'A', is_starting_point: false }, { scale_level: 'B', is_starting_point: true }],
    });
    expect(asked).toEqual(['/api/pilot/drill-library?drill_id=d-jab-4']);
    expect(optionOf(JAB, 'B')).toEqual({ kind: 'drill', lineage_id: 'lin-jab', version: 4, demand_level: 'B' });
  });

  test('a read that fails, a drill it does not find, or one with no levels: it throws, never a drill without levels', async () => {
    answering(500, {});
    await expect(readDrill('d-jab-4')).rejects.toThrow();
    answering(404, { error: 'Not found.' });
    await expect(readDrill('d-jab-4')).rejects.toThrow();
    answering(200, { drill: { drill_id: 'd-jab-4', lineage_id: 'lin-jab', version: 4, name: 'Jab ladder' } });
    await expect(readDrill('d-jab-4')).rejects.toThrow();
    answering(200, { drill: { drill_id: 'd-jab-4', lineage_id: 'lin-jab', version: 4, name: 'Jab ladder', scale_levels: [] } });
    await expect(readDrill('d-jab-4')).rejects.toThrow();
    answering(200, { drill: { drill_id: 'd-jab-4', version: 4, name: 'Jab ladder', scale_levels: [{ scale_level: 'B', is_starting_point: true }] } });
    await expect(readDrill('d-jab-4')).rejects.toThrow();
  });
});

test("Record's sent line: the drill or workout, then the days added, each only when sent", () => {
  const option = optionOf(JAB, 'B');
  expect(recordSentLine(option, ['2026-12-31'], [JAB])).toBe('Drill: Jab ladder, version 4, level B; Sessions: Dec 31, 2026 (1)');
  expect(recordSentLine(option, [], [JAB])).toBe('Drill: Jab ladder, version 4, level B');
  expect(recordSentLine(undefined, ['2026-12-30', '2026-12-31'], [JAB])).toBe('Sessions: Dec 30, 2026; Dec 31, 2026 (2)');
});

test("the note a lost save leaves: its fixed words and record, named by its key, and only its own \"I've checked it\" takes it", () => {
  const checked = jest.fn();
  const { rerender } = render(<NotKnownNote noteKey={7} about="Hands home (v2) · Jordan P." words="Not known whether this was saved." busy={false} onChecked={checked} />);
  const note = screen.getByRole('alert');
  expect(note.id).toBe('not-known-7');
  // The markup The Work drew before the move, element for element.
  expect(note.outerHTML).toBe('<div id="not-known-7" class="alert alert--warning" role="alert"><span class="alert-icon" aria-hidden="true">▲</span>'
    + '<div class="alert-body"><p class="alert-title">Not known</p><p class="alert-msg">Hands home (v2) · Jordan P.</p>'
    + '<p class="alert-msg">Not known whether this was saved.</p><button type="button" class="btn btn--ghost">I\'ve checked it</button></div></div>');
  fireEvent.click(screen.getByRole('button', { name: "I've checked it" }));
  expect(checked).toHaveBeenCalledTimes(1);
  rerender(<NotKnownNote noteKey={7} about="Hands home (v2) · Jordan P." words="Not known whether this was saved." busy onChecked={checked} />);
  expect((screen.getByRole('button', { name: "I've checked it" }) as HTMLButtonElement).disabled).toBe(true);
});
