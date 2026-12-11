/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import '@testing-library/jest-dom';
import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

import SessionContactLevels, {
  CONTACT_LEVELS,
  NO_CHOICES,
  NOT_SET_WORDS,
  SessionContactLevelsOutcome,
  contactLevelsBody,
  rowLevel,
  notShownWords,
  sentLevels,
  sentSparringMember,
  settledLevelsOf,
  type ContactLevelChoices,
  type MarkedHere,
  type SettledContactLevels,
} from './SessionContactLevels';
import { VOCABULARIES } from '@/src/server/pilot/contentImport/vocabularies';

/*
 * The session's contact level at End session (SP-14, D-SP14; lane SP14, plan PR #2410 section 6).
 * What the SURFACE promises: every choice starts at "Not set" (never "No contact"), a level the
 * coach did not set is not sent, each athlete's row follows the session's level until the coach
 * changes it, an unread list of who is marked here sends no athlete's level (unknown, never none),
 * and every control and line is held to the floor's 55px tap and 19.1px text. After the session
 * settles: P22's own words, the not-marked lines and the P14 notes, each named; anything it cannot
 * read is said to be not checked, never drawn as nothing. Who is marked here is the class screen's
 * own list (SessionRunPresence; its suite tests what it reports), handed down as `marked`.
 */

const ADA = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
const BEN = { athlete_id: 'ath-2', full_name: 'Ben Ortiz' };

/** The panel with the console's choices around it: what the console would send is in <output>. */
function Harness({ marked, start = NO_CHOICES }: { marked: MarkedHere; start?: ContactLevelChoices }) {
  const [choices, setChoices] = useState<ContactLevelChoices>(start);
  return (
    <>
      <SessionContactLevels marked={marked} choices={choices} onChoices={setChoices} />
      <output data-testid="body">{JSON.stringify(contactLevelsBody(choices, marked))}</output>
    </>
  );
}

function draw(marked: MarkedHere, start?: ContactLevelChoices) {
  const view = render(<Harness marked={marked} start={start} />);
  return { view, redraw: (next: MarkedHere) => view.rerender(<Harness marked={next} start={start} />) };
}

const sent = () => JSON.parse(screen.getByTestId('body').textContent ?? '{}') as Record<string, unknown>;
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const shown = (label: string) => {
  const select = screen.getByLabelText(label) as HTMLSelectElement;
  return select.options[select.selectedIndex].text;
};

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
/** A voice class on a mat-paper card itself takes the card's ink: bone on paper (reviewer measured 1.05:1). */
function voicedPaper(root: HTMLElement): string[] {
  return [...root.querySelectorAll('.mat-paper')]
    .filter((el) => TYPE_CLASSES.some((name) => el.classList.contains(name)))
    .map((el) => el.outerHTML.slice(0, 80));
}

describe('the fields at End session', () => {
  it('every choice starts at "Not set", which is never "No contact", and nothing is sent', () => {
    draw([ADA, BEN]);
    expect(shown('Contact level reached')).toBe(NOT_SET_WORDS);
    expect(shown('Contact level: Ada Reyes')).toBe('Not set');
    expect(shown('Contact level: Ben Ortiz')).toBe('Not set');
    expect((screen.getByLabelText('Contact level reached') as HTMLSelectElement).value).toBe('');
    // No level is sent; who the list showed still goes (FLOOR-1, 27D-F3).
    expect(sent()).toEqual({ levels_shown: ['ath-1', 'ath-2'] });
  });

  it('offers six choices: "Not set" first, then the five levels in their own words', () => {
    draw([ADA]);
    for (const label of ['Contact level reached', 'Contact level: Ada Reyes']) {
      const options = Array.from((screen.getByLabelText(label) as HTMLSelectElement).options);
      expect(options.map((option) => option.text)).toEqual([
        'Not set', 'No contact', 'Light technical contact', 'Conditioned contact', 'Controlled sparring', 'Open sparring',
      ]);
      expect(options.map((option) => option.value)).toEqual(['', ...CONTACT_LEVELS]);
    }
  });

  it('the five levels are the server\'s own contact-level vocabulary, in its order', () => {
    expect([...CONTACT_LEVELS]).toEqual([...VOCABULARIES.contact_level.values]);
  });

  it('each row follows the session\'s level until the coach changes that row, and keeps its own after', () => {
    draw([ADA, BEN]);
    pick('Contact level reached', 'conditioned');
    expect(shown('Contact level: Ada Reyes')).toBe('Conditioned contact');
    expect(shown('Contact level: Ben Ortiz')).toBe('Conditioned contact');

    pick('Contact level: Ben Ortiz', 'open_sparring');
    pick('Contact level reached', 'light_technical');
    expect(shown('Contact level: Ada Reyes')).toBe('Light technical contact');
    expect(shown('Contact level: Ben Ortiz')).toBe('Open sparring');
    expect(sent()).toEqual({
      contact_level_reached: 'light_technical',
      athlete_contact_levels: [
        { athlete_id: 'ath-1', contact_level: 'light_technical' },
        { athlete_id: 'ath-2', contact_level: 'open_sparring' },
      ],
      levels_shown: ['ath-1', 'ath-2'],
    });
  });

  it('a row the coach set back to "Not set" is not sent, even under a session level', () => {
    draw([ADA, BEN]);
    pick('Contact level reached', 'controlled_sparring');
    pick('Contact level: Ada Reyes', '');
    expect(shown('Contact level: Ada Reyes')).toBe('Not set');
    expect(sent()).toEqual({
      contact_level_reached: 'controlled_sparring',
      athlete_contact_levels: [{ athlete_id: 'ath-2', contact_level: 'controlled_sparring' }],
      levels_shown: ['ath-1', 'ath-2'],
    });
  });

  it('a row set with the session at "Not set" goes alone', () => {
    draw([ADA, BEN]);
    pick('Contact level: Ben Ortiz', 'none');
    expect(shown('Contact level reached')).toBe('Not set');
    expect(sent()).toEqual({ athlete_contact_levels: [{ athlete_id: 'ath-2', contact_level: 'none' }], levels_shown: ['ath-1', 'ath-2'] });
  });

  it('the rows are who the list says is marked now: a member marked since gets a row, one taken back loses it', () => {
    const { redraw } = draw([ADA], { session: 'open_sparring', own: {} });
    expect(screen.queryByLabelText('Contact level: Ben Ortiz')).not.toBeInTheDocument();
    redraw([BEN]);
    expect(screen.queryByLabelText('Contact level: Ada Reyes')).not.toBeInTheDocument();
    expect(shown('Contact level: Ben Ortiz')).toBe('Open sparring');
    expect(sent()).toEqual({
      contact_level_reached: 'open_sparring',
      athlete_contact_levels: [{ athlete_id: 'ath-2', contact_level: 'open_sparring' }],
      levels_shown: ['ath-2'],
    });
  });

  it('sends only who and the level: names stay on the screen', () => {
    draw([ADA]);
    pick('Contact level: Ada Reyes', 'conditioned');
    expect(sent()).toEqual({ athlete_contact_levels: [{ athlete_id: 'ath-1', contact_level: 'conditioned' }], levels_shown: ['ath-1'] });
    expect(screen.getByTestId('body').textContent).not.toContain('Ada');
  });

  it('while the list is read it says so, and no athlete\'s level goes with the finish', () => {
    draw('reading', { session: 'conditioned', own: { 'ath-1': 'open_sparring' } });
    const panel = screen.getByTestId('session-contact-levels');
    expect(within(panel).getByRole('status')).toHaveTextContent('Reading who is marked here...');
    expect(within(panel).queryByLabelText(/^Contact level: /)).not.toBeInTheDocument();
    expect(sent()).toEqual({ contact_level_reached: 'conditioned' });
  });

  it('a list that could not be read says so, and only the session\'s level goes', () => {
    draw('unreadable', { session: 'open_sparring', own: { 'ath-1': 'conditioned' } });
    expect(screen.getByTestId('contact-levels-unread')).toHaveTextContent(
      'Who is marked here could not be read, so no athlete\'s level goes with the finish. The session\'s level still does.',
    );
    expect(screen.queryByLabelText(/^Contact level: /)).not.toBeInTheDocument();
    expect(sent()).toEqual({ contact_level_reached: 'open_sparring' });
  });

  it('nobody marked here: no rows, no line, and the session\'s level still goes', () => {
    draw([], { session: 'none', own: {} });
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-unread')).not.toBeInTheDocument();
    expect(sent()).toEqual({ contact_level_reached: 'none', levels_shown: [] });
  });

  it('sits on the floor surface: every select is 55px tall with 19.1px text, and so is every line', () => {
    draw([ADA]);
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

  it('every text element wears a type voice the surface lifts, and the source sets no size below the floor', () => {
    for (const marked of [[ADA], 'reading', 'unreadable'] as const) {
      const { view } = draw(marked);
      expect(untypedText(view.container)).toEqual([]);
      view.unmount();
    }
    const source = readFileSync(path.join(__dirname, 'SessionContactLevels.tsx'), 'utf8');
    expect(source.split(/\r?\n/).filter((line) => SUB_FLOOR.test(line))).toEqual([]);
  });

  it('holds, gates and warns on nothing: no alert, no lock, no disabled control', () => {
    draw('unreadable', { session: 'open_sparring', own: {} });
    const panel = screen.getByTestId('session-contact-levels');
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
    for (const select of within(panel).getAllByRole('combobox')) expect(select).toBeEnabled();
    expect(panel.innerHTML).not.toMatch(/locked|warning|banner|danger/i);
  });
});

describe('End session refused for someone the list did not show (FLOOR-1, 27D-F3)', () => {
  const TAIL = 'Set their contact level below (or leave it Not set), then end the session again.';
  it('names them from the list as now read, and says only what is known', () => {
    expect(notShownWords(['ath-2'], [ADA, BEN])).toBe(
      `The session has not ended. Ben Ortiz is marked here and this list had not shown them. ${TAIL}`,
    );
    expect(notShownWords(['ath-1', 'ath-2'], [ADA, BEN])).toContain('Ada Reyes, Ben Ortiz are marked here');
    expect(notShownWords(['ath-2'], [ADA, BEN])).not.toMatch(/device|tab/);
  });
  it('counts one the list does not name yet, never leaving them out', () => {
    expect(notShownWords(['ath-2', 'ath-9'], [ADA, BEN])).toContain('Ben Ortiz and 1 more are marked here');
    expect(notShownWords(['ath-9'], [])).toBe(`The session has not ended. Someone is marked here and this list had not shown them. ${TAIL}`);
  });
  it('while the list is read again, or when it could not be, it does not offer a row that is not there', () => {
    expect(notShownWords(['ath-9'], 'reading')).toBe(
      'The session has not ended. Someone is marked here whom this list had not shown. '
      + 'The list is being read again; set their contact level once it shows them (or leave it Not set), then end the session again.',
    );
    expect(notShownWords(['ath-9'], 'unreadable')).toBe(
      'The session has not ended. Someone is marked here whom this list had not shown. '
      + 'Who is marked here could not be read again, so they cannot be shown yet. Try ending the session again; it will not end without them.',
    );
  });
});

describe('what the finish body carries', () => {
  it('nothing set sends no level, whatever is marked; who the list showed goes whenever it was read', () => {
    expect(contactLevelsBody(NO_CHOICES, 'reading')).toEqual({});
    expect(contactLevelsBody(NO_CHOICES, 'unreadable')).toEqual({});
    expect(contactLevelsBody(NO_CHOICES, [ADA, BEN])).toEqual({ levels_shown: ['ath-1', 'ath-2'] });
    expect(contactLevelsBody({ session: null, own: { 'ath-1': null } }, [ADA])).toEqual({ levels_shown: ['ath-1'] });
    expect(contactLevelsBody(NO_CHOICES, [])).toEqual({ levels_shown: [] });
  });

  it('levels_shown alone is not "levels sent": the finish answers no levels for it', () => {
    expect(sentLevels(contactLevelsBody(NO_CHOICES, [ADA]))).toBe(false);
  });

  it('no athlete goes while the list is reading or unreadable, whatever the rows were set to', () => {
    const choices: ContactLevelChoices = { session: 'open_sparring', own: { 'ath-1': 'conditioned' } };
    expect(contactLevelsBody(choices, 'reading')).toEqual({ contact_level_reached: 'open_sparring' });
    expect(contactLevelsBody(choices, 'unreadable')).toEqual({ contact_level_reached: 'open_sparring' });
  });

  it('sentLevels: only a body with a level field sent levels', () => {
    expect(sentLevels({ action: 'finish', run_state: 'completed' })).toBe(false);
    expect(sentLevels({ contact_level_reached: 'none' })).toBe(true);
    expect(sentLevels({ athlete_contact_levels: [] })).toBe(true);
  });

  it('a row the coach changed for someone no longer marked here is not sent', () => {
    expect(contactLevelsBody({ session: null, own: { 'ath-2': 'open_sparring' } }, [ADA])).toEqual({ levels_shown: ['ath-1'] });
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
const PLAIN = { action: 'finish', run_state: 'completed' };
const SPARRING_BODY = { ...PLAIN, athlete_contact_levels: [{ athlete_id: 'ath-3', contact_level: 'open_sparring' }] };
const EVENT = '22222222-2222-4222-8222-222222222222';
const NOTE = {
  key: 'no_current_physical', athlete_id: 'ath-3', text: 'No current physical on file: test text.',
  sources: ['EXT-USAMB-PHYS'], lines: [], display: 'full', event_id: EVENT,
};

function outcome(settled: SettledContactLevels) {
  return render(<SessionContactLevelsOutcome settled={settled} />);
}

describe('what a settled finish answered for its levels', () => {
  it('settledLevelsOf: nothing for a finish that sent no levels, so the run is handed over as before', () => {
    expect(settledLevelsOf({ run: { run_id: 'r' } }, PLAIN, NAMES)).toBeUndefined();
    expect(settledLevelsOf({ run: { run_id: 'r' }, contact_levels: { state: 'saved', saved: [], not_saved: [] } }, PLAIN, NAMES)).toBeUndefined();
  });

  it('settledLevelsOf: a finish that sent levels and got an answer without them is not known, never nothing', () => {
    expect(settledLevelsOf({ run: { run_id: 'r' } }, SPARRING_BODY, NAMES)).toEqual({ answer: null, names: NAMES, sentSparring: true });
    expect(settledLevelsOf({ run: { run_id: 'r' } }, { ...PLAIN, contact_level_reached: 'conditioned' }, NAMES))
      .toEqual({ answer: null, names: NAMES, sentSparring: false });
  });

  it('settledLevelsOf: the levels and P22\'s notes as they came, and the notes only when the answer has them', () => {
    const levels = { state: 'saved', saved: [], not_saved: [] };
    expect(settledLevelsOf({ run: {}, contact_levels: levels, medical_restriction_notes: [] }, SPARRING_BODY, NAMES)).toEqual({
      answer: { contact_levels: levels, medical_restriction_notes: [] }, names: NAMES, sent: ['ath-3'],
    });
    // Only the session's level sent: no member was sent, so none can be missing from the answer.
    expect(settledLevelsOf({ run: {}, contact_levels: levels, medical_restriction_notes: [] }, { ...PLAIN, contact_level_reached: 'none' }, NAMES)?.sent).toEqual([]);
    expect(settledLevelsOf({ run: {}, contact_levels: levels, medical_restriction_notes: [] }, SPARRING_BODY, NAMES)?.answer).not.toHaveProperty('app_notes');
    const withNotes = settledLevelsOf({ run: {}, contact_levels: levels, medical_restriction_notes: [], app_notes: null }, SPARRING_BODY, NAMES);
    expect(withNotes?.answer).toHaveProperty('app_notes', null);
  });

  it('a finish that saved nobody at a sparring level has no notes, and says nothing about notes', () => {
    // The route leaves app_notes out when nobody was saved at a sparring level: that is none, not unknown.
    const settled = settledLevelsOf({
      run: {},
      contact_levels: { state: 'saved', saved: [{ athlete_id: 'ath-1', contact_level: 'conditioned' }], not_saved: [] },
      medical_restriction_notes: [],
    }, { ...PLAIN, contact_level_reached: 'conditioned' }, NAMES);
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
    expect(screen.getByTestId('contact-levels-p22')).toHaveTextContent(`An athlete: ${P22_WORDS}`);
    expect(screen.getByTestId('contact-levels-not-marked')).toHaveTextContent('An athlete was no longer marked here when the session ended');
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
        contact_levels: {
          state: 'not_saved',
          saved: [],
          not_saved: [
            { athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION', message: `Not saved: ${P22_WORDS}` },
            { athlete_id: 'ath-2', reason: 'not_marked_present' },
            { athlete_id: 'ath-3', reason: 'MEDICAL_RESTRICTION' },
            'x',
          ],
        },
        medical_restriction_notes: [],
        app_notes: { notes: [NOTE], unchecked: [] },
      },
      names: NAMES,
    });
    const box = screen.getByTestId('contact-levels-outcome');
    expect(box).toHaveAttribute('data-surface', 'kiosk');
    for (const id of ['contact-levels-p22', 'contact-levels-not-marked', 'contact-levels-member-not-saved', 'contact-levels-not-saved', 'contact-levels-unchecked']) {
      expect(screen.getByTestId(id)).toHaveClass('mat-paper');
    }
    // The words sit in their own voiced element inside each card, never on the card: a voice class
    // on mat-paper itself leaves bone ink on paper (reviewer measured 1.05:1).
    expect(voicedPaper(box)).toEqual([]);
    expect(untypedText(box)).toEqual([]);
    expect(within(box).queryByRole('alert')).not.toBeInTheDocument();
    expect(box.innerHTML).not.toMatch(/locked|warning|banner|danger/i);
    // AppNotesList's own "Seen" button is raised to the tap floor by the surface it sits in (Law 5).
    expect(box.contains(within(box).getByRole('button', { name: 'Seen' }))).toBe(true);
  });

  it('a lost answer\'s card has its words in their own voiced element too', () => {
    const { container } = outcome({ answer: null, names: NAMES, sentSparring: true });
    expect(screen.getByTestId('contact-levels-unchecked')).toHaveClass('mat-paper');
    expect(voicedPaper(container)).toEqual([]);
    expect(untypedText(container)).toEqual([]);
  });

  it('a member P22 held back whose words are not in the answer is still named, as not saved', () => {
    // A resend's answer after the restriction left the record: P22 has no words for it now.
    outcome({
      answer: {
        contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION' }] },
        medical_restriction_notes: [],
      },
      names: NAMES,
    });
    expect(screen.getByTestId('contact-levels-member-not-saved')).toHaveTextContent('No contact level was saved for Ada Reyes.');
    expect(screen.queryByTestId('contact-levels-p22')).not.toBeInTheDocument();
  });

  it.each([
    ['a row with no member', { state: 'saved', saved: [], not_saved: [null] }, []],
    ['a row with a reason it does not know', { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-1', reason: 'SOMETHING_NEW' }] }, []],
    ['P22\'s note without words', { state: 'saved', saved: [], not_saved: [] }, [{ athlete_id: 'ath-1' }]],
  ])('%s: the levels are said to be not checked, never drawn as nothing', (_label, levels, notes) => {
    outcome({ answer: { contact_levels: levels, medical_restriction_notes: notes }, names: NAMES });
    expect(screen.getByTestId('contact-levels-unchecked')).toHaveTextContent('Whether the contact levels sent with this finish were saved could not be checked.');
  });

  it.each([
    ['no levels object', null],
    ['an unknown state', { state: 'partly', saved: [], not_saved: [] }],
    ['no lists', { state: 'saved' }],
  ])('an answer with %s is not checked, and its notes too, never nothing', (_label, levels) => {
    outcome({ answer: { contact_levels: levels, medical_restriction_notes: [] }, names: NAMES });
    expect(screen.getByTestId('contact-levels-unchecked')).toBeInTheDocument();
    expect(screen.getByTestId('app-notes-not-checked')).toBeInTheDocument();
  });

  it('P22\'s notes that are not a list are not checked, never nothing', () => {
    outcome({ answer: { contact_levels: { state: 'saved', saved: [], not_saved: [] }, medical_restriction_notes: 'not a list' }, names: NAMES });
    expect(screen.getByTestId('contact-levels-unchecked')).toBeInTheDocument();
  });

  it('refusals the "not saved" line covers are not repeated per member; the same refusals on a saved answer are named', () => {
    const { unmount } = outcome({
      answer: { contact_levels: { state: 'not_saved', saved: [], not_saved: [{ athlete_id: 'ath-1', reason: 'not_permitted' }] }, medical_restriction_notes: [] },
      names: NAMES,
    });
    expect(screen.getByTestId('contact-levels-not-saved')).toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-member-not-saved')).not.toBeInTheDocument();
    unmount();
    outcome({
      answer: { contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'ath-1', reason: 'not_available' }] }, medical_restriction_notes: [] },
      names: NAMES,
    });
    expect(screen.getByTestId('contact-levels-member-not-saved')).toHaveTextContent('No contact level was saved for Ada Reyes.');
  });

  // Reviewer findings on the rework (SP14-3, before it opened).
  it('a member the finish sent that a saved answer does not name is not known: the levels could not be checked', () => {
    outcome({
      answer: { contact_levels: { state: 'saved', saved: [{ athlete_id: 'ath-1', contact_level: 'conditioned' }], not_saved: [] }, medical_restriction_notes: [] },
      names: NAMES,
      sent: ['ath-1', 'ath-2'],
    });
    expect(screen.getByTestId('contact-levels-unchecked')).toHaveTextContent('Whether the contact levels sent with this finish were saved could not be checked.');
  });

  it('every member sent and named in the answer, saved or not: nothing is unknown', () => {
    const { container } = outcome({
      answer: {
        contact_levels: { state: 'saved', saved: [{ athlete_id: 'ath-1', contact_level: 'conditioned' }], not_saved: [{ athlete_id: 'ath-2', reason: 'not_marked_present' }] },
        medical_restriction_notes: [],
      },
      names: NAMES,
      sent: ['ath-1', 'ath-2'],
    });
    expect(screen.queryByTestId('contact-levels-unchecked')).toBeNull();
    expect(container).toHaveTextContent('Ben Ortiz was no longer marked here');
  });

  it('a "not saved" answer covers every member sent: none of them is unknown', () => {
    outcome({
      answer: { contact_levels: { state: 'not_saved', saved: [], not_saved: [] }, medical_restriction_notes: [] },
      names: NAMES,
      sent: ['ath-1'],
    });
    expect(screen.getByTestId('contact-levels-not-saved')).toBeInTheDocument();
    expect(screen.queryByTestId('contact-levels-unchecked')).toBeNull();
  });

  it('a saved row it cannot read is not known either', () => {
    outcome({ answer: { contact_levels: { state: 'saved', saved: ['x'], not_saved: [] }, medical_restriction_notes: [] }, names: NAMES });
    expect(screen.getByTestId('contact-levels-unchecked')).toBeInTheDocument();
  });

  it('a member saved at a sparring level with no notes in the answer: the notes are said to be not checked, never none', () => {
    // The route sends app_notes whenever a member saved at a sparring level; absent, it has not said.
    outcome({
      answer: { contact_levels: { state: 'saved', saved: [{ athlete_id: 'ath-3', contact_level: 'open_sparring' }], not_saved: [] }, medical_restriction_notes: [] },
      names: NAMES,
      sent: ['ath-3'],
    });
    expect(screen.getByTestId('app-notes-not-checked')).toBeInTheDocument();
  });

  it('a member id that is not one of the names in hand is "An athlete", even one named like an object\'s own key', () => {
    outcome({
      answer: { contact_levels: { state: 'saved', saved: [], not_saved: [{ athlete_id: 'constructor', reason: 'not_marked_present' }] }, medical_restriction_notes: [] },
      names: NAMES,
    });
    expect(screen.getByTestId('contact-levels-not-marked')).toHaveTextContent('An athlete was no longer marked here');
  });

  it('an answer that names a member twice draws them once', () => {
    outcome({
      answer: {
        contact_levels: {
          state: 'saved',
          saved: [],
          not_saved: [
            { athlete_id: 'ath-1', reason: 'not_marked_present' },
            { athlete_id: 'ath-1', reason: 'not_marked_present' },
            { athlete_id: 'ath-2', reason: 'MEDICAL_RESTRICTION' },
            { athlete_id: 'ath-2', reason: 'MEDICAL_RESTRICTION' },
            { athlete_id: 'ath-3', reason: 'MEDICAL_RESTRICTION', message: `Not saved: ${P22_WORDS}` },
            { athlete_id: 'ath-3', reason: 'MEDICAL_RESTRICTION', message: `Not saved: ${P22_WORDS}` },
          ],
        },
        medical_restriction_notes: [],
      },
      names: NAMES,
    });
    expect(screen.getAllByTestId('contact-levels-not-marked')).toHaveLength(1);
    expect(screen.getAllByTestId('contact-levels-member-not-saved')).toHaveLength(1);
    expect(screen.getAllByTestId('contact-levels-p22')).toHaveLength(1);
  });
});
