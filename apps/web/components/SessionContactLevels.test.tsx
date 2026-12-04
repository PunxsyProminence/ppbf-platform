/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import '@testing-library/jest-dom';
import { useCallback, useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import SessionContactLevels, {
  CONTACT_LEVELS,
  NO_CHOICES,
  NOT_SET_WORDS,
  SessionContactLevelsOutcome,
  contactLevelsBody,
  rowLevel,
  sentSparringMember,
  settledLevelsOf,
  type ContactLevelChoices,
  type MarkedHere,
  type SettledContactLevels,
} from './SessionContactLevels';

/*
 * The session's contact level at End session (SP-14, D-SP14; lane SP14, plan PR #2410 section 6).
 * What the SURFACE promises: every choice starts at "Not set" (never "No contact"), a level the
 * coach did not set is not sent, each athlete's row follows the session's level until the coach
 * changes it, an unread list of who is marked here sends no athlete's level (unknown, never none),
 * and every control and line is held to the floor's 55px tap and 19.1px text. After the session
 * settles: P22's own words, the not-marked lines and the P14 notes, each named.
 */

jest.mock('@/lib/apiBase', () => ({ apiBase: () => '' }));

const ADA = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
const BEN = { athlete_id: 'ath-2', full_name: 'Ben Ortiz' };

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 500) {
  return { ok, status, json: async () => body } as unknown as Response;
}

let reads: string[];
function serve(...answers: Array<(() => Response | Promise<Response>)>) {
  reads = [];
  let call = 0;
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    reads.push(`${init?.method ?? 'GET'} ${String(url)}`);
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return answer();
  }) as unknown as typeof fetch;
}

/** The panel with the console's state around it (as SessionScriptLiveDelivery holds it): what the
 *  console would send is in <output>, and each report of who is marked here goes to `onReport`. */
function Harness({ presentCount = 0, start = NO_CHOICES, onReport }: {
  presentCount?: number;
  start?: ContactLevelChoices;
  onReport: (marked: MarkedHere) => void;
}) {
  const [choices, setChoices] = useState<ContactLevelChoices>(start);
  const [marked, setMarked] = useState<MarkedHere>('unknown');
  const onMarked = useCallback((next: MarkedHere) => { setMarked(next); onReport(next); }, [onReport]);
  return (
    <>
      <SessionContactLevels runId="ssrun_1" presentCount={presentCount} choices={choices} onChoices={setChoices} onMarked={onMarked} />
      <output data-testid="body">{JSON.stringify(contactLevelsBody(choices, marked))}</output>
    </>
  );
}

async function draw(props: { presentCount?: number; start?: ContactLevelChoices } = {}) {
  const marked: { current: MarkedHere } = { current: 'unknown' };
  const onReport = (next: MarkedHere) => { marked.current = next; };
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<Harness {...props} onReport={onReport} />); });
  const rerender = async (next: { presentCount?: number; start?: ContactLevelChoices }) => {
    await act(async () => { view.rerender(<Harness {...next} onReport={onReport} />); });
  };
  return { marked, view, rerender };
}

const sent = () => JSON.parse(screen.getByTestId('body').textContent ?? '{}') as Record<string, unknown>;
const pick = async (label: string, value: string) => {
  await act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
};
const shown = (label: string) => {
  const select = screen.getByLabelText(label) as HTMLSelectElement;
  return select.options[select.selectedIndex].text;
};

afterEach(() => {
  jest.restoreAllMocks();
});

// The same patterns as src/design/kioskTapFloor.test.tsx and AppNotesList.test.tsx.
const SUB_FLOOR = /var\(\s*--t-(?:sm|xs)\s*\)|\btext-(?:xs|sm|base)\b|fontSize\s*:\s*['"`]?\d/;
const TYPE_CLASSES = ['t-body', 't-label', 't-eyebrow'];
/** Every element holding text of its own (other than a control, or <strong> inside a voiced line) wears a voice. */
function untypedText(root: HTMLElement): string[] {
  return [...root.querySelectorAll('*')]
    .filter((el) => !['BUTTON', 'OPTION', 'OUTPUT'].includes(el.tagName) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()))
    .filter((el) => !TYPE_CLASSES.some((name) => el.classList.contains(name) || (el.tagName === 'STRONG' && el.parentElement?.classList.contains(name))))
    .map((el) => el.outerHTML.slice(0, 80));
}

describe('the fields at End session', () => {
  it('every choice starts at "Not set", which is never "No contact", and nothing is sent', async () => {
    serve(() => jsonResponse({ present: [ADA, BEN], gym: [] }));
    await draw();
    expect(shown('Contact level reached')).toBe(NOT_SET_WORDS);
    expect(shown('Contact level: Ada Reyes')).toBe('Not set');
    expect(shown('Contact level: Ben Ortiz')).toBe('Not set');
    expect((screen.getByLabelText('Contact level reached') as HTMLSelectElement).value).toBe('');
    expect(sent()).toEqual({});
  });

  it('offers six choices: "Not set" first, then the five levels in their own words', async () => {
    serve(() => jsonResponse({ present: [ADA], gym: [] }));
    await draw();
    for (const label of ['Contact level reached', 'Contact level: Ada Reyes']) {
      const options = Array.from((screen.getByLabelText(label) as HTMLSelectElement).options);
      expect(options.map((option) => option.text)).toEqual([
        'Not set', 'No contact', 'Light technical contact', 'Conditioned contact', 'Controlled sparring', 'Open sparring',
      ]);
      expect(options.map((option) => option.value)).toEqual(['', ...CONTACT_LEVELS]);
    }
  });

  it('each row follows the session\'s level until the coach changes that row, and keeps its own after', async () => {
    serve(() => jsonResponse({ present: [ADA, BEN], gym: [] }));
    await draw();
    await pick('Contact level reached', 'conditioned');
    expect(shown('Contact level: Ada Reyes')).toBe('Conditioned contact');
    expect(shown('Contact level: Ben Ortiz')).toBe('Conditioned contact');

    await pick('Contact level: Ben Ortiz', 'open_sparring');
    await pick('Contact level reached', 'light_technical');
    expect(shown('Contact level: Ada Reyes')).toBe('Light technical contact');
    expect(shown('Contact level: Ben Ortiz')).toBe('Open sparring');
    expect(sent()).toEqual({
      contact_level_reached: 'light_technical',
      athlete_contact_levels: [
        { athlete_id: 'ath-1', contact_level: 'light_technical' },
        { athlete_id: 'ath-2', contact_level: 'open_sparring' },
      ],
    });
  });

  it('a row the coach set back to "Not set" is not sent, even under a session level', async () => {
    serve(() => jsonResponse({ present: [ADA, BEN], gym: [] }));
    await draw();
    await pick('Contact level reached', 'controlled_sparring');
    await pick('Contact level: Ada Reyes', '');
    expect(shown('Contact level: Ada Reyes')).toBe('Not set');
    expect(sent()).toEqual({
      contact_level_reached: 'controlled_sparring',
      athlete_contact_levels: [{ athlete_id: 'ath-2', contact_level: 'controlled_sparring' }],
    });
  });

  it('a row set with the session at "Not set" goes alone', async () => {
    serve(() => jsonResponse({ present: [ADA, BEN], gym: [] }));
    await draw();
    await pick('Contact level: Ben Ortiz', 'none');
    expect(shown('Contact level reached')).toBe('Not set');
    expect(sent()).toEqual({ athlete_contact_levels: [{ athlete_id: 'ath-2', contact_level: 'none' }] });
  });

  it('reads who is marked here from the session\'s own list, once, and again when the marks change', async () => {
    serve(
      () => jsonResponse({ present: [ADA], gym: [] }),
      () => jsonResponse({ present: [ADA, BEN], gym: [] }),
    );
    const { marked, rerender } = await draw({ presentCount: 1 });
    expect(reads).toEqual(['GET /api/pilot/session-scripts/runs/ssrun_1/athletes']);
    expect(marked.current).toEqual([ADA]);
    expect(screen.queryByLabelText('Contact level: Ben Ortiz')).not.toBeInTheDocument();

    await rerender({ presentCount: 2 });
    expect(reads).toHaveLength(2);
    expect(marked.current).toEqual([ADA, BEN]);
    expect(screen.getByLabelText('Contact level: Ben Ortiz')).toBeInTheDocument();
  });

  it('sends only who and the level: the names and the other fields the list carries stay here', async () => {
    serve(() => jsonResponse({ present: [{ ...ADA, marked_at: '2026-08-14T22:05:00.000Z' }], gym: [] }));
    const { marked } = await draw();
    expect(marked.current).toEqual([ADA]);
    await pick('Contact level: Ada Reyes', 'conditioned');
    expect(sent()).toEqual({ athlete_contact_levels: [{ athlete_id: 'ath-1', contact_level: 'conditioned' }] });
  });

  it('while the list is read it says so, and no athlete\'s level goes with the finish', async () => {
    let answer!: (response: Response) => void;
    serve(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const { marked } = await draw({ start: { session: 'conditioned', own: { 'ath-1': 'open_sparring' } } });
    const panel = screen.getByTestId('session-contact-levels');
    expect(within(panel).getByRole('status')).toHaveTextContent('Reading who is marked here...');
    expect(marked.current).toBe('unknown');
    expect(sent()).toEqual({ contact_level_reached: 'conditioned' });
    await act(async () => { answer(jsonResponse({ present: [ADA], gym: [] })); });
    expect(within(panel).queryByRole('status')).not.toBeInTheDocument();
    expect(marked.current).toEqual([ADA]);
  });

  it.each([
    ['a refusal', () => jsonResponse({ error: 'NOPE' }, false, 500)],
    ['a refusal, whatever list it carries', () => jsonResponse({ present: [ADA], gym: [] }, false, 500)],
    ['a thrown read', () => { throw new TypeError('Failed to fetch'); }],
    ['an answer with no list', () => jsonResponse({ gym: [] })],
    ['a list with a row it cannot read', () => jsonResponse({ present: [ADA, { athlete_id: 'ath-2' }], gym: [] })],
    ['an answer that is not JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }) as unknown as Response],
  ])('%s: it says the list could not be read, and only the session\'s level goes', async (_label, answer) => {
    serve(answer);
    const { marked } = await draw({ start: { session: 'open_sparring', own: { 'ath-1': 'conditioned' } } });
    expect(screen.getByTestId('contact-levels-unread')).toHaveTextContent(
      'Who is marked here could not be read, so no athlete\'s level goes with the finish. The session\'s level still does.',
    );
    expect(marked.current).toBe('unknown');
    expect(sent()).toEqual({ contact_level_reached: 'open_sparring' });
    expect(screen.queryByLabelText(/^Contact level: /)).not.toBeInTheDocument();
  });

  it('a newer read that fails makes the list unknown again: a finish never sends a list it no longer shows', async () => {
    serve(
      () => jsonResponse({ present: [ADA], gym: [] }),
      () => jsonResponse({}, false, 500),
    );
    const { marked, rerender } = await draw({ presentCount: 1, start: { session: 'conditioned', own: {} } });
    expect(marked.current).toEqual([ADA]);
    await rerender({ presentCount: 2, start: { session: 'conditioned', own: {} } });
    expect(marked.current).toBe('unknown');
    expect(screen.getByTestId('contact-levels-unread')).toBeInTheDocument();
  });

  it('an older read answering late never paints over a newer one', async () => {
    const answers: Array<(response: Response) => void> = [];
    serve(() => new Promise<Response>((resolve) => { answers.push(resolve); }));
    const { marked, rerender } = await draw({ presentCount: 1 });
    await rerender({ presentCount: 2 });
    expect(answers).toHaveLength(2);
    await act(async () => { answers[1](jsonResponse({ present: [ADA, BEN], gym: [] })); });
    await act(async () => { answers[0](jsonResponse({ present: [ADA], gym: [] })); });
    expect(marked.current).toEqual([ADA, BEN]);
    expect(screen.getByLabelText('Contact level: Ben Ortiz')).toBeInTheDocument();
  });

  it('closing the panel makes who is marked here unknown again', async () => {
    serve(() => jsonResponse({ present: [ADA], gym: [] }));
    const { marked, view } = await draw();
    expect(marked.current).toEqual([ADA]);
    act(() => { view.unmount(); });
    expect(marked.current).toBe('unknown');
  });

  it('nobody marked here: no rows, no line, and the session\'s level still goes', async () => {
    serve(() => jsonResponse({ present: [], gym: [BEN] }));
    const { marked } = await draw({ start: { session: 'none', own: {} } });
    expect(marked.current).toEqual([]);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-unread')).not.toBeInTheDocument();
    expect(sent()).toEqual({ contact_level_reached: 'none' });
  });

  it('sits on the floor surface: every select is 55px tall with 19.1px text, and so is every line', async () => {
    serve(() => jsonResponse({ present: [ADA], gym: [] }));
    await draw();
    const panel = screen.getByTestId('session-contact-levels');
    expect(panel).toHaveAttribute('data-surface', 'kiosk');
    const selects = within(panel).getAllByRole('combobox');
    expect(selects).toHaveLength(2);
    // input--kiosk: the legacy .select minimum (46px, unlayered) beats a min-h utility, so only
    // this modifier lifts a select to --tap (sweep finding P-2; measured in Chromium for this PR).
    for (const select of selects) expect(select).toHaveClass('select', 'input--kiosk');
    expect(within(panel).getByText('Contact level reached')).toHaveClass('t-label');
    expect(within(panel).getByText('Ada Reyes')).toHaveClass('t-body');
  });

  it('every text element wears a type voice the surface lifts, and the source sets no size below the floor', async () => {
    serve(() => jsonResponse({ present: [ADA], gym: [] }));
    const { view } = await draw();
    expect(untypedText(view.container)).toEqual([]);
    const source = readFileSync(path.join(__dirname, 'SessionContactLevels.tsx'), 'utf8');
    expect(source.split(/\r?\n/).filter((line) => SUB_FLOOR.test(line))).toEqual([]);
  });

  it('holds, gates and warns on nothing: no alert, no lock, no disabled control', async () => {
    serve(() => jsonResponse({}, false, 500));
    await draw({ start: { session: 'open_sparring', own: {} } });
    const panel = screen.getByTestId('session-contact-levels');
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
    for (const select of within(panel).getAllByRole('combobox')) expect(select).toBeEnabled();
    expect(panel.innerHTML).not.toMatch(/locked|warning|banner/i);
  });
});

describe('what the finish body carries', () => {
  it('nothing set sends nothing, whatever is marked', () => {
    expect(contactLevelsBody(NO_CHOICES, 'unknown')).toEqual({});
    expect(contactLevelsBody(NO_CHOICES, [ADA, BEN])).toEqual({});
    expect(contactLevelsBody({ session: null, own: { 'ath-1': null } }, [ADA])).toEqual({});
  });

  it('a row the coach changed for someone no longer marked here is not sent', () => {
    expect(contactLevelsBody({ session: null, own: { 'ath-2': 'open_sparring' } }, [ADA])).toEqual({});
  });

  it('rowLevel: the row\'s own when the coach changed it (even to "Not set"), else the session\'s', () => {
    const choices: ContactLevelChoices = { session: 'conditioned', own: { 'ath-1': null, 'ath-2': 'none' } };
    expect(rowLevel(choices, 'ath-1')).toBeNull();
    expect(rowLevel(choices, 'ath-2')).toBe('none');
    expect(rowLevel(choices, 'ath-3')).toBe('conditioned');
  });

  it('sentSparringMember: only a member at a sparring level can bring P14 notes', () => {
    expect(sentSparringMember({})).toBe(false);
    expect(sentSparringMember({ contact_level_reached: 'open_sparring' })).toBe(false);
    expect(sentSparringMember({ athlete_contact_levels: [{ athlete_id: 'a', contact_level: 'conditioned' }] })).toBe(false);
    expect(sentSparringMember({ athlete_contact_levels: [{ athlete_id: 'a', contact_level: 'controlled_sparring' }] })).toBe(true);
    expect(sentSparringMember({ athlete_contact_levels: [{ athlete_id: 'a', contact_level: 'none' }, { athlete_id: 'b', contact_level: 'open_sparring' }] })).toBe(true);
  });
});

// ---------------------------------------------------------------------------

const P22_WORDS = 'A USA Boxing medical restriction is on file for this member. No sparring until 2026-09-01. Training below sparring still saves.';
const NAMES = { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz', 'ath-3': 'Cy Marsh' };
const EVENT = '22222222-2222-4222-8222-222222222222';
const NOTE = {
  key: 'no_current_physical', athlete_id: 'ath-3', text: 'No current physical on file: test text.',
  sources: ['EXT-USAMB-PHYS'], lines: [], display: 'full', event_id: EVENT,
};

function outcome(settled: SettledContactLevels) {
  return render(<SessionContactLevelsOutcome settled={settled} />);
}

describe('what a settled finish answered for its levels', () => {
  it('settledLevelsOf: nothing when the answer carries no levels, so the run is handed over as before', () => {
    expect(settledLevelsOf({ run: { run_id: 'r' } }, NAMES)).toBeUndefined();
    expect(settledLevelsOf({ run: { run_id: 'r' }, app_notes: null }, NAMES)).toBeUndefined();
  });

  it('settledLevelsOf: the levels and P22\'s notes as they came, and the notes only when the answer has them', () => {
    const levels = { state: 'saved', saved: [], not_saved: [] };
    expect(settledLevelsOf({ run: {}, contact_levels: levels, medical_restriction_notes: [] }, NAMES)).toEqual({
      answer: { contact_levels: levels, medical_restriction_notes: [] }, names: NAMES,
    });
    expect(settledLevelsOf({ run: {}, contact_levels: levels, medical_restriction_notes: [] }, NAMES)?.answer).not.toHaveProperty('app_notes');
    const withNotes = settledLevelsOf({ run: {}, contact_levels: levels, medical_restriction_notes: [], app_notes: null }, NAMES);
    expect(withNotes?.answer).toHaveProperty('app_notes', null);
  });

  it('a finish that saved nobody at a sparring level has no notes, and says nothing about notes', () => {
    // The route leaves app_notes out when nobody was saved at a sparring level: that is none, not unknown.
    const settled = settledLevelsOf({
      run: {},
      contact_levels: { state: 'saved', saved: [{ athlete_id: 'ath-1', contact_level: 'conditioned' }], not_saved: [] },
      medical_restriction_notes: [],
    }, NAMES);
    const { container } = outcome(settled as SettledContactLevels);
    expect(container).toBeEmptyDOMElement();
  });

  it('P22\'s own words for a member it held back and for a member it noted, each named', () => {
    outcome({
      answer: {
        contact_levels: {
          state: 'saved',
          saved: [{ athlete_id: 'ath-2', contact_level: 'conditioned' }],
          not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION', message: `Not saved: ${P22_WORDS}` }],
        },
        medical_restriction_notes: [{ athlete_id: 'ath-2', on_file: true, minimum_end_date: '2026-09-01', release_needed: false, message: P22_WORDS }],
      },
      names: NAMES,
    });
    const lines = screen.getAllByTestId('contact-levels-p22');
    expect(lines.map((line) => line.textContent)).toEqual([
      `Ada Reyes: Not saved: ${P22_WORDS}`,
      `Ben Ortiz: ${P22_WORDS}`,
    ]);
    expect(screen.queryByTestId('contact-levels-not-saved')).not.toBeInTheDocument();
    expect(screen.queryByTestId('app-notes')).not.toBeInTheDocument();
  });

  it('a member no longer marked here when the session ended is named, with why no level was saved', () => {
    outcome({
      answer: {
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-2', reason: 'not_marked_present' }] },
        medical_restriction_notes: [],
      },
      names: NAMES,
    });
    expect(screen.getByTestId('contact-levels-not-marked')).toHaveTextContent(
      'Ben Ortiz was no longer marked here when the session ended, so no contact level was saved for them.',
    );
  });

  it('levels the session could not keep say so, once', () => {
    outcome({
      answer: {
        contact_levels: {
          state: 'not_saved',
          saved: [],
          not_saved: [{ athlete_id: 'ath-1', reason: 'not_available' }, { athlete_id: 'ath-2', reason: 'not_permitted', message: 'Other words.' }],
        },
        medical_restriction_notes: [],
      },
      names: NAMES,
    });
    expect(screen.getByTestId('contact-levels-not-saved')).toHaveTextContent('The contact levels were not saved with this session.');
    expect(screen.queryByTestId('contact-levels-not-marked')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-p22')).not.toBeInTheDocument();
  });

  it('the P14 notes come through AppNotesList, named for whose they are, with the one-tap seen', () => {
    outcome({
      answer: {
        contact_levels: { state: 'saved', saved: [{ athlete_id: 'ath-3', contact_level: 'open_sparring' }], not_saved: [] },
        medical_restriction_notes: [],
        app_notes: { notes: [NOTE], unchecked: [{ key: 'usab_pairing', athlete_id: 'ath-1', reason: 'not_recorded', detail: 'No partner is named on this entry.' }] },
      },
      names: NAMES,
    });
    const card = screen.getByTestId('app-note-no_current_physical');
    expect(card).toHaveTextContent('About Cy Marsh.');
    expect(within(card).getByRole('button', { name: 'Seen' })).toBeInTheDocument();
    expect(screen.getByTestId('app-notes-unchecked')).toHaveTextContent('About Ada Reyes.');
  });

  it('notes that could not be checked say so: unknown is never none', () => {
    outcome({
      answer: { contact_levels: { state: 'saved', saved: [], not_saved: [] }, medical_restriction_notes: [], app_notes: null },
      names: NAMES,
    });
    expect(screen.getByTestId('app-notes-not-checked')).toHaveTextContent('The notes could not be checked for this save. That does not mean there are none.');
  });

  it('an answer with nothing to say draws nothing', () => {
    const { container } = outcome({
      answer: { contact_levels: { state: 'saved', saved: [{ athlete_id: 'ath-1', contact_level: 'none' }], not_saved: [] }, medical_restriction_notes: [] },
      names: NAMES,
    });
    expect(container).toBeEmptyDOMElement();
  });

  it('a member whose name was not in hand is still told, without a name', () => {
    outcome({
      answer: {
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-9', reason: 'not_marked_present' }] },
        medical_restriction_notes: [{ athlete_id: 'ath-8', message: P22_WORDS }],
      },
      names: {},
    });
    expect(screen.getByTestId('contact-levels-p22')).toHaveTextContent(`An athlete marked here: ${P22_WORDS}`);
    expect(screen.getByTestId('contact-levels-not-marked')).toHaveTextContent('An athlete marked here was no longer marked here');
  });

  it('a finish whose answer was lost says the levels could not be checked, and the notes too when a member went at sparring', () => {
    const { unmount } = outcome({ answer: null, names: NAMES, sentSparring: true });
    expect(screen.getByTestId('contact-levels-outcome')).toHaveTextContent('Whether the contact levels sent with this finish were saved could not be checked.');
    expect(screen.getByTestId('app-notes-not-checked')).toBeInTheDocument();
    unmount();
    outcome({ answer: null, names: NAMES, sentSparring: false });
    expect(screen.getByTestId('contact-levels-outcome')).toHaveTextContent('could not be checked');
    expect(screen.queryByTestId('app-notes-not-checked')).not.toBeInTheDocument();
  });

  it('sits on the floor surface, as mat-paper information: no alert, no warning, no lock', () => {
    outcome({
      answer: {
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION', message: `Not saved: ${P22_WORDS}` }] },
        medical_restriction_notes: [],
        app_notes: { notes: [NOTE], unchecked: [] },
      },
      names: NAMES,
    });
    const box = screen.getByTestId('contact-levels-outcome');
    expect(box).toHaveAttribute('data-surface', 'kiosk');
    expect(screen.getByTestId('contact-levels-p22')).toHaveClass('mat-paper', 't-body');
    expect(untypedText(box)).toEqual([]);
    expect(within(box).queryByRole('alert')).not.toBeInTheDocument();
    expect(box.innerHTML).not.toMatch(/locked|warning|banner/i);
    // AppNotesList's own "Seen" button is raised to the tap floor by the surface it sits in (Law 5).
    expect(box.contains(within(box).getByRole('button', { name: 'Seen' }))).toBe(true);
  });

  it('rows it cannot read are left out, never guessed into a line', () => {
    const { container } = outcome({
      answer: {
        contact_levels: { state: 'saved', saved: [], not_saved: [null, 'x', { reason: 'MEDICAL_RESTRICTION' }, { athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION' }] },
        medical_restriction_notes: 'not a list',
      },
      names: NAMES,
    });
    expect(container).toBeEmptyDOMElement();
  });
});
