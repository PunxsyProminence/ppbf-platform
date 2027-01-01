// The words for a plan's planned contact (WEEKONE-1 PR b). Words only: the stored
// contact_structure, the caps, gates and clearance checks, and what athletes and families read
// do not change. A plan from Week 1 Monday with one light technical block of seven is stored as
// 'contact' (sessionScriptAuthoring.ts contactStructure); this says "Light technical contact in
// 1 of 7 blocks" instead, from the blocks' own levels.

import { VOCABULARIES } from '@/src/server/pilot/contentImport/vocabularies';
import { humanizeContactLevel } from './drillPresentation';

/** The contact ladder, lowest to highest: the one list athleteContactCaps.ts CONTACT_STAGES reads. */
const LADDER: readonly string[] = VOCABULARIES.contact_level.values;

/** The stored label as it has always read ("split non contact then contact"). */
function storedWords(storedLabel: string): string {
  return storedLabel.replace(/_/g, ' ');
}

/**
 * "<highest level> in <n> of <m> blocks" where the blocks carry their levels; otherwise the
 * stored label's own words. The page must never say less contact than the record does, so the
 * stored words are kept where the blocks say nothing (an imported plan, no blocks, every block
 * 'none' under a label that says contact) or carry a level off the ladder, which cannot be ranked.
 */
export function plannedContactWords(storedLabel: string, blockLevels: readonly string[] | null | undefined): string {
  const levels = blockLevels ?? [];
  if (levels.length === 0) return storedWords(storedLabel);
  if (levels.some((level) => !LADDER.includes(level))) return storedWords(storedLabel);
  const withContact = levels.filter((level) => level !== 'none');
  if (withContact.length === 0) return storedWords(storedLabel);
  const highest = withContact.reduce((top, level) => (LADDER.indexOf(level) > LADDER.indexOf(top) ? level : top));
  return `${humanizeContactLevel(highest)} in ${withContact.length} of ${levels.length} blocks`;
}

/** Whether a plan holds any contact, by its stored label or by any of its blocks. A label nobody knows counts as one. */
export function plansContact(storedLabel: string, blockLevels: readonly string[] | null | undefined): boolean {
  return !['non_contact', 'observation_only'].includes(storedLabel) || (blockLevels ?? []).some((level) => level !== 'none');
}
