/**
 * @jest-environment jsdom
 */

/* SHOWOLDER-1: the capacity-notes "Show older" button keeps its place. */

import { act, fireEvent, render, screen } from '@testing-library/react';

import CapacityNotesPanel from './CapacityNotesPanel';

const note = (id: string) => ({ note_id: id, note: `Note ${id}`, author_name: 'Coach A', created_at: '2026-10-08T12:00:00.000Z', own: false });

type Pending = { method: string; url: string; resolve: (body: unknown) => void };
let calls: Pending[];

beforeEach(() => {
  calls = [];
  Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => '4f9d2c1e-6b3a-4e8f-9c2d-1a2b3c4d5e6f' }, configurable: true });
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    const reply = (body: unknown) => resolve({ ok: true, status: 200, json: async () => body } as Response);
    if (calls.length === 0) {
      calls.push({ method, url, resolve: reply });
      reply({ ok: true, note_max: 2000, notes: [note('n1')], older_notes: true });
      return;
    }
    calls.push({ method, url, resolve: reply });
  })) as unknown as typeof fetch;
});

async function open() {
  render(<CapacityNotesPanel athleteId="ath-1" athleteName="Sam" />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Capacity notes' })); });
  return screen.getByRole('button', { name: 'Show older' });
}

it('is aria-disabled, not disabled, while the read is out; a second press sends nothing', async () => {
  const older = await open();
  older.focus();
  await act(async () => { fireEvent.click(older); fireEvent.click(older); });
  expect(calls).toHaveLength(2);
  expect(older.hasAttribute('disabled')).toBe(false);
  expect(older.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(older);
});

it('a press while a note is being saved sends nothing', async () => {
  const older = await open();
  fireEvent.change(screen.getByLabelText(/New note/), { target: { value: 'A new note' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add note' })); });
  expect(calls).toHaveLength(2);
  expect(calls[1].method).toBe('POST');
  expect(older.getAttribute('aria-disabled')).toBe('true');
  await act(async () => { fireEvent.click(older); });
  expect(calls).toHaveLength(2);
});

it('the last page moves focus to the first note added', async () => {
  const older = await open();
  older.focus();
  await act(async () => { fireEvent.click(older); });
  await act(async () => { calls[1].resolve({ ok: true, note_max: 2000, notes: [note('n2')], older_notes: false }); });
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  const rows = screen.getAllByRole('listitem');
  expect(document.activeElement).toBe(rows[1]);
});

it('the last page with no note added moves focus to the panel title', async () => {
  const older = await open();
  older.focus();
  await act(async () => { fireEvent.click(older); });
  await act(async () => { calls[1].resolve({ ok: true, note_max: 2000, notes: [note('n1')], older_notes: false }); });
  expect(document.activeElement?.textContent).toContain('Capacity notes — Sam');
});

it('the last page leaves focus alone when the note box holds it', async () => {
  const older = await open();
  await act(async () => { fireEvent.click(older); });
  const box = screen.getByLabelText(/New note/);
  box.focus();
  await act(async () => { calls[1].resolve({ ok: true, note_max: 2000, notes: [note('n2')], older_notes: false }); });
  expect(document.activeElement).toBe(box);
});
