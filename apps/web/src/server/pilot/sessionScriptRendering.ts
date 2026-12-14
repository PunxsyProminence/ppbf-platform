import { orNotWritten } from '@/src/lib/drillPresentation';
import { explainLine, holdsUnsetMinutes, stepMinutesWords } from '@/src/lib/sessionScriptWords';
import type { SessionScriptBlockRow } from './sessionScripts';

// THE TWO PURE RULES A PLAN'S WORDS AND LENGTH FOLLOW, shared by the in-app
// editor (sessionScriptAuthoring.ts) and the content importer
// (contentImport/datasets/sessionScripts.ts), so a script edited in the app and
// one revised by an import render and measure the same way (IMPORT-1, 27B-F1,
// 27B-F2). Moved word for word from sessionScriptAuthoring.ts; no database, no
// import of either caller.

// THE STATED LENGTH is the author's figure -- the template's duration, or what
// an imported script says -- and is kept apart from what the blocks add up to
// (sessionScripts.ts coveredMinutes). One rule holds it on create and on edit:
// it stays as stated, except that it is never shorter than the blocks, so a
// plan whose last block ends at minute 50 does not read "45 min". The table
// checks it 10..300; outside that it is not stated. A length not stated stays
// not stated, on create and on edit: the blocks' end is not the author's figure
// (lane NOTSET; Q1 A on #2437, Q4 A on #2441).
export function statedLength(stated: number | null, lastEnd: number): number | null {
  if (stated === null) return null;
  const length = Math.max(stated, lastEnd);
  return length >= 10 && length <= 300 ? length : null;
}

export type RenderedBlock = Pick<
  SessionScriptBlockRow,
  'start_offset_min' | 'end_offset_min' | 'block_label' | 'what_to_say' | 'what_to_explain' | 'what_to_watch' | 'what_to_fix'
>
  // Missing reads set: an imported plan states its minutes (lane LIVEMIN-1), so the importer names neither.
  & Partial<Pick<SessionScriptBlockRow, 'minutes_set' | 'contact_level'>>;

/**
 * A plan as plain text, from its blocks in the order given: the plan's name,
 * then each block's minutes and title and its four coaching lines, under the
 * labels the plan page and the live screen use; a line the author left empty
 * reads "Not written yet". Pure.
 */
export function renderingFromBlocks(name: string, blocks: readonly RenderedBlock[]): string {
  const lines = [name];
  // A step whose minutes were not set reads as such, and its plan's steps by their own lengths
  // (lane LIVEMIN-1); a plan whose steps are all set reads as it always did.
  const unsetPlan = holdsUnsetMinutes(blocks);
  for (const block of blocks) {
    lines.push('', `${stepMinutesWords(block, unsetPlan)}  ${block.block_label}`);
    const explain = explainLine(block.what_to_explain ?? '');
    for (const [label, value] of [
      ['Say', block.what_to_say ?? ''],
      [explain.label, explain.value],
      ['Watch', block.what_to_watch ?? ''],
      ['Fix', block.what_to_fix ?? ''],
    ]) {
      // A field the author left empty says so, as the plan page's block list does.
      lines.push(`  ${label}: ${orNotWritten(value.trim())}`);
    }
  }
  return lines.join('\n');
}
