import { query } from './db';
import { type LongRoadTable, type LongRoadTableUnavailable, readLongRoadTable } from './longRoadSupplementTable';

/**
 * The nutrition information screen's read (lane NUTRI-1, PR 9 route; docs/current/NUTRI1_PLAN.md 4.2 and 4.3; App Overwatch's ruling of 2026-12-19). READ-ONLY CONTENT for the
 * caller's own organization: the Long Road supplement table, the evidence note and the anti-doping text, each with its source. No athlete data in the request or the response,
 * no body mass, nothing calculated, no write.
 *
 * ONE SOURCE FOR THE NUMBERS. The table comes from the training-track row, through the SAME reader the dose check uses (longRoadSupplementTable.ts), so what the screen shows
 * is what the check compares with. This differs from NUTRI1_PLAN 4.2, which has the route read the table as text from pilot.pathway_stage_defaults: that text is the same table
 * a second time, and two copies drift. The table is available only when the check's own reading is available; otherwise the response says why (a code, no table).
 *
 * THE TWO TEXTS come from the pathway stage defaults rows the plan names (keys supplement_evidence_information and supplement_anti_doping_practice, source LR-160). Each is
 * stored once per stage with identical text; ONE copy is returned (the first by scope). The evidence row also carries the table as pipe text: only the paragraph BEFORE it
 * (the evidence note) is returned, never that second copy of the table. A text that is missing, or whose shape is not recognised, is unavailable with a code, never guessed.
 */

export const EVIDENCE_KEY = 'supplement_evidence_information';
export const ANTI_DOPING_KEY = 'supplement_anti_doping_practice';
export const NUTRITION_INFORMATION_SOURCE = 'LR-160';

export type InformationUnavailable = 'not_found' | 'unrecognised';

export type InformationText =
  | { readonly available: true; readonly lines: readonly string[]; readonly source: string }
  | { readonly available: false; readonly reason: InformationUnavailable };

export interface NutritionInformation {
  readonly supplement_table: LongRoadTable & { readonly source?: string };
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

async function readText(organizationId: string, key: string): Promise<{ text: string; source: string } | null> {
  const rows = await query<{ display_text: string | null; value_text: string | null; sources: string[] | null }>(
    `select display_text, value_text, sources from pilot.pathway_stage_defaults
      where organization_id = $1 and default_key = $2 and active_flag = true and $3 = any(coalesce(sources, '{}'::text[]))
      order by scope limit 1`,
    [organizationId, key, NUTRITION_INFORMATION_SOURCE],
  );
  const row = rows[0];
  const text = row ? (row.display_text ?? row.value_text ?? '').trim() : '';
  return row && text !== '' ? { text, source: NUTRITION_INFORMATION_SOURCE } : null;
}

/** The nutrition information for the caller's organization. Each part fails on its own: a missing text does not hide the table. */
export async function readNutritionInformation(organizationId: string): Promise<NutritionInformation> {
  const [table, evidence, antiDoping] = await Promise.all([
    readLongRoadTable(organizationId),
    readText(organizationId, EVIDENCE_KEY),
    readText(organizationId, ANTI_DOPING_KEY),
  ]);
  const note = evidence ? evidenceNoteLines(evidence.text) : null;
  const antiLines = antiDoping ? textLines(antiDoping.text) : [];
  return {
    supplement_table: table.available ? { ...table, source: NUTRITION_INFORMATION_SOURCE } : table,
    evidence_note: !evidence ? { available: false, reason: 'not_found' } : note ? { available: true, lines: note, source: evidence.source } : { available: false, reason: 'unrecognised' },
    anti_doping: !antiDoping ? { available: false, reason: 'not_found' } : antiLines.length > 0 ? { available: true, lines: antiLines, source: antiDoping.source } : { available: false, reason: 'unrecognised' },
  };
}

export type { LongRoadTableUnavailable };
