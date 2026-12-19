import { query } from './db';
import { isSupplementTableBlock, type LongRoadTable, type LongRoadTableUnavailable, readLongRoadTable, readTrackDetails } from './longRoadSupplementTable';

/**
 * The nutrition information screen's read (lane NUTRI-1, PR 9 route; docs/current/NUTRI1_PLAN.md 4.2 and 4.3; App Overwatch's ruling of 2026-12-19). READ-ONLY CONTENT for the
 * caller's own organization: the Long Road supplement table, the evidence note and the anti-doping text, each with its source. No athlete data in the request or the response,
 * no body mass, nothing calculated, no write.
 *
 * ONE SOURCE FOR THE NUMBERS. The table comes from the training-track row, through the SAME reader the dose check uses (longRoadSupplementTable.ts), so what the screen shows
 * is what the check compares with. This differs from NUTRI1_PLAN 4.2, which has the route read the table as text from pilot.pathway_stage_defaults: that text is the same table
 * a second time, and two copies drift. The table is available only when the check's own reading is available; otherwise the response says why (a code, no table).
 *
 * THE TRACK'S READINGS ("Learn more", NUTRI1_PLAN 4.3; App Overwatch's ruling of 2026-12-19): the nutrition track's own text, group by group (heading, source, blocks of text, bullet or
 * subheading), read from the SAME current track row as the table. The group that carries the table (the group holding the supplement table block, by the table reader's own test) is left out whole: its introduction is the evidence
 * note, its table is the table, and its "2.7.1 Contamination and anti-doping" part is the anti-doping text, each shown once from its own place. Nothing is rewritten or summarised.
 * Unavailable with a code when there is not exactly one current track row, or when a block's type is not one this reader knows (it never shows part of a track).
 *
 * THE TWO TEXTS come from the pathway stage defaults rows the plan names (keys supplement_evidence_information and supplement_anti_doping_practice, source LR-160). Each is
 * stored once per stage with identical text; ONE AGREED copy is returned. If the stages' texts are not all the same (a gym edited one stage) the answer is `ambiguous`, never the first by scope. The evidence row also carries the table as pipe text: only the paragraph BEFORE it
 * (the evidence note) is returned, never that second copy of the table. A text that is missing, or whose shape is not recognised, is unavailable with a code, never guessed.
 */

export const EVIDENCE_KEY = 'supplement_evidence_information';
export const ANTI_DOPING_KEY = 'supplement_anti_doping_practice';
export const NUTRITION_INFORMATION_SOURCE = 'LR-160';

export type InformationUnavailable = 'not_found' | 'unrecognised' | 'ambiguous';

export type InformationText =
  | { readonly available: true; readonly lines: readonly string[]; readonly source: string }
  | { readonly available: false; readonly reason: InformationUnavailable };

export type ReadingsUnavailable = 'no_current_track' | 'ambiguous_track' | 'unrecognised';

export interface ReadingBlock {
  readonly kind: 'text' | 'bullet' | 'subheading';
  readonly text: string;
}

export interface ReadingSection {
  readonly heading: string;
  readonly source: string;
  readonly blocks: readonly ReadingBlock[];
}

export type NutritionReadings =
  | { readonly available: true; readonly sections: readonly ReadingSection[] }
  | { readonly available: false; readonly reason: ReadingsUnavailable };

export interface NutritionInformation {
  readonly supplement_table: LongRoadTable & { readonly source?: string };
  readonly nutrition_readings: NutritionReadings;
  readonly evidence_note: InformationText;
  readonly anti_doping: InformationText;
}

/** The stored text uses " / " (or a newline) between its lines. */
export function textLines(text: string): string[] {
  return text.split(/\s\/\s|\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
}

/**
 * The evidence row's note: the lines BEFORE its pipe table (the header row starts "| Supplement"). Null when there is no pipe table to cut at, or nothing before it:
 * the shape is not recognised, and the whole text (which would include the table) is never returned instead. Pure.
 */
export function evidenceNoteLines(displayText: string): string[] | null {
  const lines = textLines(displayText);
  const at = lines.findIndex((line) => /^\|\s*Supplement\s*\|/i.test(line));
  if (at <= 0) return null;
  return lines.slice(0, at);
}

const READING_KINDS = new Set(['text', 'bullet', 'subheading']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The nutrition track's readings from the current track row(s) that cite LR-160. Pure. Exactly one row, else a code; the table-carrying group is left out (see the header);
 * the groups come in the record's own order; a table block that is NOT the supplement table is skipped (its group's text stays); any unknown block type refuses the whole reading.
 */
export function nutritionReadingsFrom(detailsList: readonly unknown[]): NutritionReadings {
  if (detailsList.length === 0) return { available: false, reason: 'no_current_track' };
  if (detailsList.length > 1) return { available: false, reason: 'ambiguous_track' };
  const details = detailsList[0];
  if (!isRecord(details) || !Array.isArray(details.groups)) return { available: false, reason: 'unrecognised' };
  // A group that is not an object refuses the whole reading: dropping it would show part of a track.
  if (!details.groups.every(isRecord)) return { available: false, reason: 'unrecognised' };
  const groups = details.groups.filter(isRecord).slice().sort((left, right) => Number(left.order ?? 0) - Number(right.order ?? 0));
  const sections: ReadingSection[] = [];
  for (const group of groups) {
    // Structural, not by label: the group that holds THE supplement table (the table reader's own test) is shown by the table, the evidence note and the anti-doping text.
    if (Array.isArray(group.blocks) && group.blocks.some(isSupplementTableBlock)) continue;
    if (typeof group.heading !== 'string' || group.heading.trim() === '' || typeof group.source !== 'string' || !Array.isArray(group.blocks)) return { available: false, reason: 'unrecognised' };
    const blocks: ReadingBlock[] = [];
    for (const block of group.blocks) {
      if (!isRecord(block) || typeof block.type !== 'string') return { available: false, reason: 'unrecognised' };
      if (block.type === 'table') continue;
      if (!READING_KINDS.has(block.type) || typeof block.text !== 'string') return { available: false, reason: 'unrecognised' };
      if (block.text.trim() === '') continue;
      blocks.push({ kind: block.type as ReadingBlock['kind'], text: block.text });
    }
    if (blocks.length > 0) sections.push({ heading: group.heading, source: group.source, blocks });
  }
  return sections.length > 0 ? { available: true, sections } : { available: false, reason: 'unrecognised' };
}

/** One agreed copy of a text, or why there is none: missing, or stored at several stages with DIFFERENT text (a gym edited one stage), which is never resolved by picking one. */
type TextRead = { readonly kind: 'text'; readonly text: string; readonly source: string } | { readonly kind: 'not_found' } | { readonly kind: 'ambiguous' };

async function readText(organizationId: string, key: string): Promise<TextRead> {
  const rows = await query<{ display_text: string | null; value_text: string | null; sources: string[] | null }>(
    `select display_text, value_text, sources from pilot.pathway_stage_defaults
      where organization_id = $1 and default_key = $2 and active_flag = true and $3 = any(coalesce(sources, '{}'::text[]))
      order by scope`,
    [organizationId, key, NUTRITION_INFORMATION_SOURCE],
  );
  const texts = rows.map((row) => (row.display_text ?? row.value_text ?? '').trim()).filter((text) => text !== '');
  if (texts.length === 0) return { kind: 'not_found' };
  // The same text is stored at every stage; if any stage's copy differs, there is no single copy to show.
  if (new Set(texts).size > 1) return { kind: 'ambiguous' };
  return { kind: 'text', text: texts[0], source: NUTRITION_INFORMATION_SOURCE };
}

/** The nutrition information for the caller's organization. Each part fails on its own: a missing text does not hide the table. */
export async function readNutritionInformation(organizationId: string): Promise<NutritionInformation> {
  const [table, details, evidence, antiDoping] = await Promise.all([
    readLongRoadTable(organizationId),
    readTrackDetails(organizationId),
    readText(organizationId, EVIDENCE_KEY),
    readText(organizationId, ANTI_DOPING_KEY),
  ]);
  const evidenceNote = (): InformationText => {
    if (evidence.kind !== 'text') return { available: false, reason: evidence.kind };
    const lines = evidenceNoteLines(evidence.text);
    return lines ? { available: true, lines, source: evidence.source } : { available: false, reason: 'unrecognised' };
  };
  const antiDopingText = (): InformationText => {
    if (antiDoping.kind !== 'text') return { available: false, reason: antiDoping.kind };
    const lines = textLines(antiDoping.text);
    return lines.length > 0 ? { available: true, lines, source: antiDoping.source } : { available: false, reason: 'unrecognised' };
  };
  return {
    supplement_table: table.available ? { ...table, source: NUTRITION_INFORMATION_SOURCE } : table,
    nutrition_readings: nutritionReadingsFrom(details),
    evidence_note: evidenceNote(),
    anti_doping: antiDopingText(),
  };
}

export type { LongRoadTableUnavailable };
