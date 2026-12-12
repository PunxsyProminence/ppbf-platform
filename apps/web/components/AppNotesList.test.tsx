/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import AppNotesList, { type NotesAnswer, readNotesAnswer } from './AppNotesList';

/*
 * The P14 notes on a save (BB2-13). The server decides which notes, full or
 * badge, and records the showing (appNotes.ts, app-notes/route.ts); this holds
 * what the SURFACE promises: it draws `display`, a badge opens to the full
 * text, the seen tap posts only { event_id } and says what came back, and
 * unknown is never none.
 */

const EVENT = '22222222-2222-4222-8222-222222222222';
const LINE = { text: 'No active USA Boxing membership on file.', sources: ['USA Boxing Insurance Manual, January 2025, pp.4, 7'] };
const ALSO = { text: 'Eye damage after LASIK.', sources: ['USA Boxing Rule Book, effective 1 Jan 2026, App. H 9b'] };
const COVERED = {
  key: 'not_covered_usab', athlete_id: 'ath-1', text: 'Not covered by USA Boxing insurance: test text.',
  sources: ['Jason 2026-10-24', 'EXT-USAB-INS'], lines: [LINE], also_not_covered: [ALSO], display: 'full', event_id: EVENT,
};
const PHYSICAL = {
  key: 'no_current_physical', athlete_id: 'ath-1', text: 'No current physical on file: test text.',
  sources: ['EXT-USAMB-PHYS'], lines: [], display: 'badge', event_id: EVENT,
};
const UNCHECKED = { key: 'usab_pairing', athlete_id: 'ath-1', reason: 'not_recorded', detail: 'No partner is named on this entry.' };

let posts: Array<{ url: string; body: unknown; credentials?: RequestCredentials }>;

function serve(answer: { status: number; body?: unknown } | 'throw') {
  posts = [];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)), credentials: init?.credentials });
    if (answer === 'throw') throw new TypeError('Failed to fetch');
    return { ok: answer.status < 300, status: answer.status, json: async () => answer.body ?? {} } as Response;
  }) as unknown as typeof fetch;
}

function draw(answer: NotesAnswer, whoOf?: (id: string) => string | null) {
  return render(<AppNotesList answer={answer} whoOf={whoOf} />);
}

const answer = (notes: unknown[], unchecked: unknown[] = []) => readNotesAnswer({ notes, unchecked });
const tapSeen = async (scope: HTMLElement, name = 'Seen') => {
  await act(async () => { fireEvent.click(within(scope).getByRole('button', { name })); });
};

afterEach(() => jest.restoreAllMocks());

test('a full note shows its text, lines, sources and the standing also-not-covered lines', () => {
  draw(answer([COVERED]));
  const card = screen.getByTestId('app-note-not_covered_usab');
  expect(card.getAttribute('class')).toContain('mat-paper');
  expect(card.textContent).toContain('Not covered by USA Boxing insurance');
  expect(card.textContent).toContain('Not covered by USA Boxing insurance: test text.');
  expect(within(card).getByText(LINE.text)).toBeTruthy();
  expect(card.textContent).toContain('Sources: USA Boxing Insurance Manual, January 2025, pp.4, 7');
  expect(within(card).getByText('Also not covered')).toBeTruthy();
  expect(within(card).getByText(ALSO.text)).toBeTruthy();
  expect(card.textContent).toContain('Sources: Jason 2026-10-24; EXT-USAB-INS');
  // Information, never a warning, a lock or a hold.
  expect(card.outerHTML).not.toMatch(/alert|locked/);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a badge names the note and opens to the full text; its seen tap shows without opening', () => {
  draw(answer([PHYSICAL]));
  const card = screen.getByTestId('app-note-no_current_physical');
  expect(within(card).getByText('No current physical on file')).toBeTruthy();
  expect(card.textContent).not.toContain('No current physical on file: test text.');
  expect(within(card).getByRole('button', { name: 'Seen' })).toBeTruthy();
  const open = within(card).getByRole('button', { name: 'Read the note' });
  expect(open.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(open);
  expect(card.textContent).toContain('No current physical on file: test text.');
  expect(card.textContent).toContain('Sources: EXT-USAMB-PHYS');
  expect(within(card).getByRole('button', { name: 'Hide the note' }).getAttribute('aria-expanded')).toBe('true');
});

// FLOOR-1 (27D-F5): a finish read back after a reload sends when a showing was already marked seen.
test('a showing already marked seen is said as seen, with no tap to make again and nothing posted', () => {
  serve({ status: 200, body: {} });
  draw(answer([{ ...COVERED, seen_at: '2026-12-02T23:30:00.000000Z' }, { ...PHYSICAL, key: 'usab_pairing', seen_at: null }]));
  const seenCard = screen.getByTestId('app-note-not_covered_usab');
  expect(seenCard.textContent).toContain('Seen December 2, 2026 at 6:30 PM.');
  expect(within(seenCard).queryByRole('button', { name: 'Seen' })).toBeNull();
  // seen_at null, or absent (every fresh save): the tap as before.
  expect(within(screen.getByTestId('app-note-usab_pairing')).getByRole('button', { name: 'Seen' })).toBeTruthy();
  expect(posts).toEqual([]);
});

test('the seen tap posts exactly { event_id } with credentials, and a 200 shows Seen with the time', async () => {
  serve({ status: 200, body: { ok: true, event: { event_id: EVENT, seen_by_account_id: 'x', seen_at: '2026-12-02T23:30:00.000000Z' } } });
  draw(answer([COVERED]));
  const card = screen.getByTestId('app-note-not_covered_usab');
  await tapSeen(card);
  expect(posts).toEqual([{ url: expect.stringContaining('/api/pilot/coach/app-notes'), body: { event_id: EVENT }, credentials: 'include' }]);
  expect(card.textContent).toContain('Seen December 2, 2026 at 6:30 PM.');
  expect(within(card).queryByRole('button', { name: 'Seen' })).toBeNull();
});

test('a 409 reads "Already marked seen"', async () => {
  serve({ status: 409, body: { error: 'This note is already marked seen.', code: 'APP_NOTE_ALREADY_SEEN' } });
  draw(answer([COVERED]));
  await tapSeen(screen.getByTestId('app-note-not_covered_usab'));
  expect(screen.getByText('Already marked seen.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Seen' })).toBeNull();
});

test.each([
  ['a 500', { status: 500 }],
  ['a 401 (signed out)', { status: 401, body: { error: 'Unauthorized' } }],
  ['no answer', 'throw'],
] as const)('%s says the tap was not recorded and offers to try again', async (_name, reply) => {
  serve(reply);
  draw(answer([COVERED]));
  const card = screen.getByTestId('app-note-not_covered_usab');
  await tapSeen(card);
  expect(card.textContent).toContain('Seen was not recorded. Try again.');
  serve({ status: 200, body: { ok: true, event: { seen_at: '2026-12-02T23:30:00.000000Z' } } });
  await tapSeen(card, 'Try again');
  expect(posts).toHaveLength(1);
  expect(card.textContent).toContain('Seen December 2, 2026 at 6:30 PM.');
});

// app-notes/route.ts: 400 a refused body, 403 the role gate, 404 gone or not yours. A retry cannot change them.
test.each([400, 403, 404])('a %s is final: it says so, politely, and offers no retry', async (status) => {
  serve({ status, body: { error: 'refused' } });
  draw(answer([COVERED]));
  const card = screen.getByTestId('app-note-not_covered_usab');
  await tapSeen(card);
  const said = within(card).getByText('This showing cannot be marked seen.');
  expect(said.closest('[aria-live="polite"]')).not.toBeNull();
  expect(within(card).queryByRole('button', { name: /Seen|Try again/ })).toBeNull();
});

test('a 200 without seen_at shows "Seen."; two quick taps send one POST', async () => {
  serve({ status: 200, body: { ok: true, event: {} } });
  draw(answer([COVERED]));
  const card = screen.getByTestId('app-note-not_covered_usab');
  const button = within(card).getByRole('button', { name: 'Seen' });
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(posts).toHaveLength(1);
  expect(within(card).getByText('Seen.').closest('[aria-live="polite"]')).not.toBeNull();
});
test('a showing that was not recorded (event_id null) shows in full with no tap, and says so', () => {
  draw(answer([{ ...PHYSICAL, display: 'full', event_id: null }]));
  const card = screen.getByTestId('app-note-no_current_physical');
  expect(card.textContent).toContain('No current physical on file: test text.');
  expect(within(card).queryByRole('button')).toBeNull();
  expect(card.textContent).toContain('This showing was not recorded, so it cannot be marked seen.');
});

test('unchecked notes are "could not check", with a neutral title, the reason and the detail', () => {
  draw(answer([], [UNCHECKED, { ...UNCHECKED, key: 'masters_check', reason: 'could_not_read', detail: "Could not read this member's date of birth." }]));
  const box = screen.getByTestId('app-notes-unchecked');
  expect(box.textContent).toContain('Could not check');
  expect(box.textContent).toContain('USA Boxing pairing: could not check, not recorded. No partner is named on this entry.');
  expect(box.textContent).toContain("Masters check: could not check, could not be read. Could not read this member's date of birth.");
});

test('an unchecked physical never opens with the negative the server could not establish', () => {
  draw(answer([], [{ key: 'no_current_physical', athlete_id: 'ath-1', reason: 'could_not_read', detail: "Could not read this member's physicals." }]));
  const box = screen.getByTestId('app-notes-unchecked');
  expect(box.textContent).not.toContain('No current physical on file');
  expect(box.textContent).toContain("Current physical: could not check, could not be read. Could not read this member's physicals.");
});

test('a malformed unchecked item (no detail, a bad athlete_id, an unknown reason) is counted as hidden', () => {
  const read = answer([], [UNCHECKED, { ...UNCHECKED, detail: undefined }, { ...UNCHECKED, athlete_id: 7 }, { ...UNCHECKED, reason: 'maybe' }]);
  expect(read).toEqual({ notes: [], unchecked: [UNCHECKED], hidden: 3 });
});

test('a note with a malformed line, or an event_id but no display, is not drawn but counted', () => {
  const bad = [
    { ...COVERED, lines: [{ text: 'x', sources: 'not a list' }] },
    { ...COVERED, also_not_covered: [{ text: 7, sources: [] }] },
    { key: 'usab_incident_report', text: 't', sources: [], event_id: EVENT },
  ];
  expect(answer([COVERED, ...bad])).toEqual({ notes: [COVERED], unchecked: [], hidden: 3 });
});

test('a note about another member is labelled with the name whoOf gives', () => {
  draw(answer([{ ...COVERED, key: 'usab_pairing', athlete_id: 'ath-2' }]), (id) => (id === 'ath-2' ? 'Marcus Webb' : null));
  expect(screen.getByTestId('app-note-usab_pairing').textContent).toContain('About Marcus Webb.');
});

test('notes that did not come back say they could not be checked, never none', () => {
  expect(readNotesAnswer(null)).toBe('not_checked');
  expect(readNotesAnswer(undefined)).toBe('not_checked');
  expect(readNotesAnswer({ notes: [] })).toBe('not_checked');
  draw('not_checked');
  expect(screen.getByTestId('app-notes-not-checked').textContent)
    .toBe('The notes could not be checked for this save. That does not mean there are none.');
});

test('no notes and nothing unchecked shows nothing; a note that cannot be drawn is counted', () => {
  const { container, unmount } = draw(answer([]));
  expect(container.textContent).toBe('');
  unmount();
  draw(answer([COVERED, { ...PHYSICAL, display: 'sometimes' }, { ...PHYSICAL, sources: 'EXT' }]));
  expect(screen.getAllByTestId(/^app-note-/)).toHaveLength(1);
  expect(screen.getByText('2 notes could not be shown. That does not mean there are none.')).toBeTruthy();
});

// The same patterns as src/design/kioskTapFloor.test.tsx (SUB_FLOOR is not exported there).
const SUB_FLOOR = /var\(\s*--t-(?:sm|xs)\s*\)|\btext-(?:xs|sm|base)\b|fontSize\s*:\s*['"`]?\d/;
const TYPE_CLASSES = ['t-body', 't-label', 't-eyebrow'];

/** Every element that holds text of its own, other than a button (btn), wears a type class. */
function untypedText(root: HTMLElement): string[] {
  return [...root.querySelectorAll('*')]
    .filter((el) => el.tagName !== 'BUTTON' && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()))
    .filter((el) => !TYPE_CLASSES.some((name) => el.classList.contains(name)))
    .map((el) => el.outerHTML.slice(0, 80));
}

test('every text element wears a type class, and the source has no sub-floor size', async () => {
  serve({ status: 409 });
  const { container } = draw(answer([COVERED, PHYSICAL, { ...PHYSICAL, key: 'masters_check', display: 'full', event_id: null },
    { ...PHYSICAL, key: 'x', sources: 'bad' }], [UNCHECKED]), () => 'Marcus Webb');
  fireEvent.click(within(screen.getByTestId('app-note-no_current_physical')).getByRole('button', { name: 'Read the note' }));
  await tapSeen(screen.getByTestId('app-note-not_covered_usab'));
  expect(container.textContent).toContain('Already marked seen.');
  expect(untypedText(container)).toEqual([]);
  draw('not_checked');
  expect(untypedText(document.body)).toEqual([]);
  const source = readFileSync(path.join(__dirname, 'AppNotesList.tsx'), 'utf8');
  expect(source.split(/\r?\n/).filter((line) => SUB_FLOOR.test(line))).toEqual([]);
});

test('controls are floor-sized buttons; text uses the type classes', () => {
  const source = readFileSync(path.join(__dirname, 'AppNotesList.tsx'), 'utf8');
  const buttons = [...source.matchAll(/<button[^>]*className="([^"]*)"/g)].map((m) => m[1]);
  expect(buttons.length).toBeGreaterThan(0);
  expect(buttons.every((name) => name.split(' ').includes('btn'))).toBe(true);
  const classes = [...source.matchAll(/className="([^"]*)"/g)].map((m) => m[1]).join(' ');
  expect(classes).not.toMatch(/alert|--locked|btn--ghost/);
  expect(source).not.toMatch(/role="(alert|status)"/);
});
