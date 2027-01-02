/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';

import DrillDetail from './DrillDetail';
import { fromAthleteDrillDetail, fromCoachDrillDetail } from './drillDetailView';
import type { AthleteDrillDetail, DrillWithDetail } from '@/src/server/pilot/drillLibraryV3';
import { AI_DRAFT_MARK, DRAFT_NOT_CHECKED } from '@/src/lib/sessionScriptWords';

// THE SHORT CARD (Jason, 2026-12-28: "can we put that in only one spot so it doesnt show up in so many
// different places? less noise on the card"). The gym's rules once, above the card and never folded; the
// drill's own stop rules on it; one draft line; the whole record behind the coach's one switch.

const INJURY = 'Stop the drill for any injury.';
const REWARM = 'Re-warm before contact after 20 minutes idle.';
const OWN = 'Stop when the hand stops coming home.';
const DRILL = {
  drill_id: 'd-1', lineage_id: 'd-1', version: 1, supersedes_drill_id: null, superseded_at: null, active: true,
  name: 'Jab return', discipline: 'boxing', category: 'technical', difficulty: 'beginner', skill_id: null,
  contact_level: 'light_technical', requires_coach_authorization: false,
  field_provenance: 'PPBF source manual v3', content_class: 'COACHING CRAFT', source_ref: 'test', grounding_claim_ids: [],
  scale_levels: ['A', 'B'].map((level) => ({
    scale_level: level, is_starting_point: level === 'B', demand_description: `Level ${level} text.`, constraint_applied: '',
    contact_level: 'light_technical', coach_watch_point: `Watch ${level}?`, authoring_state: 'scaffold_needs_coach_review',
  })),
  stop_rules: [
    { ordinal: 1, condition_text: OWN, rule_kind: 'technique_degradation', scope: 'drill_specific', origin: 'drill' },
    { ordinal: 2, condition_text: REWARM, rule_kind: 'warmup_decay', scope: 'universal', origin: 'drill' },
  ],
  universal_stop_rules: [{ ordinal: 1, condition_text: INJURY, rule_kind: 'safety', origin: 'universal' }],
  cues: [{ cue_family: 'jab', cue_text: 'Snap back' }], secondary_skills: [],
  target_behavior: 'Return the hand', purpose: 'Keep the jab safe.', standard_setup: 'Pairs, one pad each.', equipment_needed: 'gloves',
  execution: 'Jab. Return.', what_good_looks_like: 'Hand back at the chin [A8-007].', what_bad_looks_like: 'Hand drops',
  common_errors: 'Pawing', corrections: 'Touch the chin', transfer: 'Straight punches', exit_condition: 'Ten clean', correction_path: 'Slow down',
};
const drafts = (state: boolean | null, labelled: boolean | null = true) => ({ purpose: state, execution: state, scale_levels: { A: state, B: state }, labelled });

const coach = (over: Record<string, unknown> = {}) => fromCoachDrillDetail({ ...DRILL, ...over } as unknown as DrillWithDetail);
const athlete = (over: Record<string, unknown> = {}) => fromAthleteDrillDetail({
  ...DRILL, setup: DRILL.standard_setup, cues: ['Snap back'], ...over,
} as unknown as AthleteDrillDetail);
const box = () => screen.queryByRole('region', { name: 'Gym safety' });
const card = () => screen.getByRole('article', { name: 'Jab return' });

describe.each([['coach', coach], ['athlete', athlete]] as const)('the short card, %s', (audience, view) => {
  test('says the gym rules and the re-warm line once, in an open box above the card, and not on it', () => {
    render(<DrillDetail view={view()} audience={audience} />);
    for (const text of [INJURY, REWARM]) {
      expect(screen.getAllByText(text)).toHaveLength(1);
      expect(box()).toContainElement(screen.getByText(text));
      expect(within(card()).queryByText(text)).toBeNull();
    }
    expect(box()!.closest('details')).toBeNull();
    expect(box()!.compareDocumentPosition(card()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Focus lands on the heading, below the box: it names the box as its description.
    expect(screen.getByRole('heading', { level: 2 })).toHaveAccessibleDescription(expect.stringContaining(INJURY));
  });

  test("keeps the drill's own stop rule and contact level on the card, before the set-up, never folded", () => {
    render(<DrillDetail view={view()} audience={audience} />);
    const own = within(card()).getByText(OWN);
    expect(own.closest('details')).toBeNull();
    expect(box()).not.toContainElement(own);
    expect(own.compareDocumentPosition(screen.getByText('Pairs, one pad each.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card()).getByText('Light technical contact').closest('details')).toBeNull();
  });

  test("keeps a readiness rule written for this drill alone on the card, not in the gym's box", () => {
    const only = 'Stop the set when the work stops sharpening position.';
    render(<DrillDetail view={view({ stop_rules: [{ ordinal: 1, condition_text: only, rule_kind: 'warmup_decay', scope: 'drill_specific', origin: 'drill' }] })} audience={audience} />);
    expect(within(card()).getByText(only).closest('details')).toBeNull();
    expect(box()).not.toContainElement(screen.getByText(only));
  });

  test('says a required coach authorization, unfolded, and says nothing when none is required', () => {
    const { unmount } = render(<DrillDetail view={view({ requires_coach_authorization: true })} audience={audience} />);
    expect(screen.getByText(/^Coach authorization required\./).closest('details')).toBeNull();
    unmount();
    render(<DrillDetail view={view()} audience={audience} />);
    expect(screen.queryByText(/Coach authorization/)).toBeNull();
  });

  test('a drill with no stop rule at all says so, never an empty box', () => {
    render(<DrillDetail view={view({ stop_rules: [], universal_stop_rules: [] })} audience={audience} />);
    expect(box()).toHaveTextContent('No stop rules are recorded for this drill.');
  });

  test('everything folded is still there, with no citation codes', () => {
    render(<DrillDetail view={view({ corrections: '' })} audience={audience} />);
    const more = screen.getByText(/^More:/).closest('details') as HTMLElement;
    expect(more).not.toHaveAttribute('open');
    for (const text of ['Hand back at the chin.', 'Hand drops', 'Pawing', 'Ten clean', 'Slow down']) expect(within(more).getByText(text)).toBeInTheDocument();
    expect(within(more).getAllByText('Not written yet')).toHaveLength(1);
    expect(card()).not.toHaveTextContent('A8-007');
  });

  test('the chosen level opens instead of the starting one', () => {
    render(<DrillDetail view={view()} audience={audience} chosenScale="A" />);
    expect(screen.getByText('Level A text.').closest('details')).toHaveAttribute('open');
    expect(screen.getByText('Level B text.').closest('details')).not.toHaveAttribute('open');
  });

  // ALGO-IMPROVE slice 14a (#3005, 8299864730): only a single drill's own level changes these two lines.
  test.each([
    ['a block chose the level, and every caller that does not say', {}, 'Light technical contact', 'Easier (A) · chosen for this block'],
    ['the level was set for a single drill', { setForDrill: true }, "Drill's contact level: Light technical contact", 'Easier (A) · set for this drill'],
  ])('%s: the header\'s contact and the level\'s words', (_name, props, contact, level) => {
    render(<DrillDetail view={view()} audience={audience} chosenScale="A" {...props} />);
    expect(card().querySelector('header .plaque')?.textContent).toBe(contact);
    expect(screen.getByText('Level A text.').closest('details')?.querySelector('summary')?.textContent).toBe(level);
    expect(screen.getByText('Level B text.').closest('details')?.querySelector('summary')?.textContent).toBe('Standard (B) · where to start');
  });
});

describe('the one draft line', () => {
  const NOT_CHECKED = `(${DRAFT_NOT_CHECKED})`;
  const AUTHORED = DRILL.scale_levels.map((level) => ({ ...level, authoring_state: 'authored' }));
  test.each([
    ['any drafted field', drafts(true), DRILL.scale_levels, 'AI draft. Coach review is not finished.'],
    ['no drafted field, levels not floor-validated', drafts(false), DRILL.scale_levels, 'Some levels are drafts, not floor-validated.'],
    ['a field nobody checked', drafts(null), AUTHORED, NOT_CHECKED],
    ['no label row', drafts(true, false), AUTHORED, NOT_CHECKED],
    ['a read that failed', drafts(true, null), AUTHORED, NOT_CHECKED],
    ['no answer at all', undefined, AUTHORED, NOT_CHECKED],
    ['a read that failed, levels not floor-validated', drafts(true, null), DRILL.scale_levels, `Some levels are drafts, not floor-validated. ${NOT_CHECKED}`],
    ['nothing in draft', drafts(false), AUTHORED, null],
  ])('%s', (_case, field_drafts, scale_levels, line) => {
    render(<DrillDetail view={coach({ field_drafts, scale_levels })} audience="coach" />);
    expect(screen.queryAllByText(/draft/i).map((each) => each.textContent)).toEqual(line === null ? [] : [line]);
    expect(screen.queryByText(AI_DRAFT_MARK)).toBeNull();
  });

  test('never for an athlete, who has no switch to the full form either', () => {
    render(<DrillDetail view={coach({ field_drafts: drafts(true) })} audience="athlete" review={{ open: true, onChange: jest.fn() }} />);
    expect(card()).not.toHaveTextContent(/draft/i);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});

describe('the full form', () => {
  const props = { audience: 'coach', reviewActions: <button type="button">Adopt</button>, actions: <p>This gym has retired this drill.</p> } as const;

  test('opens and closes with one switch, focus on the heading each time; the rules are said once in either form', () => {
    render(<DrillDetail view={coach({ field_drafts: drafts(true) })} {...props} />);
    expect(screen.queryByRole('button', { name: 'Adopt' })).toBeNull();
    expect(card()).toHaveTextContent('This gym has retired this drill.');
    fireEvent.click(screen.getByRole('button', { name: 'Full details and review: Jab return' }));
    expect(screen.getByRole('heading', { level: 2 })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Adopt' })).toBeInTheDocument();
    expect(card()).toHaveTextContent('This gym has retired this drill.');
    expect(screen.getAllByText(AI_DRAFT_MARK).length).toBeGreaterThan(1);
    expect(box()).toBeNull();
    expect(within(card()).getByRole('region', { name: 'Safety' })).toHaveTextContent(INJURY);
    expect(screen.getAllByText(INJURY)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the short card: Jab return' }));
    expect(screen.getByRole('heading', { level: 2 })).toHaveFocus();
    expect(box()).toHaveTextContent(INJURY);
  });

  test('a superseded or retracted version says so on the short card; a current one says nothing', () => {
    const { unmount } = render(<DrillDetail view={coach({ superseded_at: '2026-12-01' })} audience="coach" />);
    expect(card()).toHaveTextContent('Superseded by a newer version.');
    unmount();
    const retracted = render(<DrillDetail view={coach({ active: false })} audience="coach" />);
    expect(card()).toHaveTextContent('Retracted.');
    retracted.unmount();
    render(<DrillDetail view={coach()} audience="coach" />);
    expect(card()).not.toHaveTextContent('Content:');
  });
});
