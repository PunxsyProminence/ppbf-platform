// Presentation helpers for drill instruction (OD-2026-09-19-001).
//
// Pure and client-safe: no server imports but types. They change how stored values READ,
// never what is stored -- contact levels stay their CHECK-constrained enum in
// the database, and prose stays the text the author wrote.

import type { ReferenceLifecycleState } from '@/src/server/pilot/drillLibraryV3';

const CONTACT_LEVEL_LABELS: Record<string, string> = {
  none: 'No contact',
  light_technical: 'Light technical contact',
  conditioned: 'Conditioned contact',
  controlled_sparring: 'Controlled sparring',
  open_sparring: 'Open sparring',
};

/** "light_technical" -> "Light technical contact". Unknown values degrade readably rather than vanishing. */
export function humanizeContactLevel(value: string | null | undefined): string {
  const key = (value ?? '').trim();
  if (!key) return 'Not stated';
  const known = CONTACT_LEVEL_LABELS[key];
  if (known) return known;
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * What a reader sees where the content left a standard teaching field empty.
 * One wording, one place (the design rule: an unknown value never looks blank,
 * zero or complete). Content is shown as written; this only names the gap.
 */
export const NOT_WRITTEN_YET = 'Not written yet';

/**
 * What a reader sees where a workout template's difficulty or length is not set
 * (Jason, 2026-12-04: "showing "not set" for length and difficulty"; lane NOTSET).
 * Lower case, as he wrote it. Content is shown as written; this only names the gap.
 */
export const NOT_SET = 'not set';

/** True when a text field holds nothing a reader could use. */
export function isNotWritten(text: string | null | undefined): boolean {
  return (text ?? '').trim() === '';
}

/** The text as written, or NOT_WRITTEN_YET when it is empty. */
export function orNotWritten(text: string | null | undefined): string {
  return isNotWritten(text) ? NOT_WRITTEN_YET : (text as string);
}

/** Lines of a text field, or one NOT_WRITTEN_YET line when it is empty. */
export function listItemsOrNotWritten(text: string | null | undefined): string[] {
  const items = listItems(text);
  return items.length > 0 ? items : [NOT_WRITTEN_YET];
}

/**
 * Ordered steps, but only where the author wrote them as steps.
 *
 * The source-manual drills separate execution steps with blank lines; the
 * generated drafts are a single paragraph. Splitting a paragraph on sentences
 * would invent a sequence the author never wrote, so a text with no line
 * breaks comes back as ONE item and is rendered as prose, not as a list.
 */
export function executionSteps(text: string | null | undefined): string[] {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return [];
  const byParagraph = trimmed.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  if (byParagraph.length > 1) return byParagraph.map(collapseLineBreaks);
  const byLine = trimmed.split('\n').map((part) => part.trim()).filter(Boolean);
  return byLine.length > 1 ? byLine : [trimmed];
}

/** Newline-separated observations or corrections as a list; a single line stays a single item. */
export function listItems(text: string | null | undefined): string[] {
  return (text ?? '')
    .split('\n')
    .map((part) => part.trim())
    .filter(Boolean);
}

function collapseLineBreaks(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ');
}

/** The three scale levels, named for what they do rather than by letter alone. */
export function scaleLevelName(level: string): string {
  switch (level) {
    case 'A':
      return 'Easier (A)';
    case 'B':
      return 'Standard (B)';
    case 'C':
      return 'Harder (C)';
    default:
      return level;
  }
}

/**
 * The five source-manual drills whose blank equipment Jason ruled "none needed"
 * (OD-2026-10-08-008 D8). Identified by drill_id or lineage_id (a newer
 * version of a drill gets a new drill_id and keeps its lineage_id; for these
 * five the seeded lineage_id equals the drill_id). All five carry
 * field_provenance 'PPBF source manual v3' and source_ref
 * 'Punxsy_Drill_Library_Source_v3.docx' in seed_drill_library.csv. Every other
 * blank equipment value is unknown, not "none" (Jason 2026-11-19, "A: Not
 * written yet").
 */
export const D8_BLANK_EQUIPMENT_IS_NONE: ReadonlySet<string> = new Set([
  'drl_7f812fecacfee4',
  'drl_2d0193a7c52e58',
  'drl_08c95a746f83e9',
  'drl_7af719b3b85e94',
  'drl_0c72ef57315f70',
]);

/**
 * An equipment value as a reader should see it. A written "none" means none is
 * needed; a blank value is "Not written yet", except for the D8 drills, where
 * the owner ruled blank means none needed.
 */
export function equipmentLabel(
  equipment: string | null | undefined,
  drillId?: string | null,
  lineageId?: string | null,
): string {
  const value = (equipment ?? '').trim();
  if (value.toLowerCase() === 'none') return 'No equipment needed';
  if (!value) {
    const isD8 = [drillId, lineageId].some((id) => !!id && D8_BLANK_EQUIPMENT_IS_NONE.has(id));
    return isD8 ? 'No equipment needed' : NOT_WRITTEN_YET;
  }
  return value;
}

/**
 * Setup instructions and equipment, each under its true label.
 *
 * In 114 of the 119 seeded reference drills `standard_setup` is not setup
 * instructions at all: it holds the same equipment word as `equipment_needed`
 * ("focus mitt", "none"). Printing it under "Setup" is the mislabel the owner
 * ruled out (OD-2026-09-19-001). The rule is exact data equality -- setup that
 * IS the equipment value, or is "none", is shown as equipment -- never a guess
 * from how the prose reads. Both values stay stored as they are.
 */
export function setupAndEquipment(
  setup: string | null | undefined,
  equipment: string | null | undefined,
  drillId?: string | null,
  lineageId?: string | null,
): { setup: string | null; equipment: string } {
  const setupText = (setup ?? '').trim();
  const equipmentText = (equipment ?? '').trim();
  const setupIsEquipment = setupText !== ''
    && (setupText.toLowerCase() === 'none' || setupText.toLowerCase() === equipmentText.toLowerCase());

  if (!setupText || setupIsEquipment) {
    // The equipment column is the authority on equipment; the setup word is
    // used only when equipment itself is blank.
    return { setup: null, equipment: equipmentLabel(equipmentText || setupText, drillId, lineageId) };
  }
  return { setup: setupText, equipment: equipmentLabel(equipmentText, drillId, lineageId) };
}

/**
 * Where a reference drill stands in this gym (W-D4C), as the server derives it
 * from durable rows on every read. Worded for the coach deciding what to do.
 * Read by /coach/drills and the Constraint Library, so the two say it alike.
 */
export const LIFECYCLE_LABELS: Record<ReferenceLifecycleState, string> = {
  available: 'Not adopted',
  operational: 'Operational in this gym',
  retired: 'Retired in this gym',
  superseded: 'A newer version exists',
  unavailable: 'Withdrawn',
  // The current version of a drill this gym adopted at an earlier version.
  // The browse lists current versions only, so this is the card a coach
  // running v1 sees for v2.
  newer_version_available: "Newer version of this gym's drill",
  // The same, when the gym retired its drill and Restore can bring it back.
  newer_version_retired: 'Newer version of a drill this gym retired',
};
