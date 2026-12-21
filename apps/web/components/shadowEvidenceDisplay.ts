// Plain-language display layer for SHADOW's evidence vocabulary.
//
// The four tier names render as badges on every answer, but nothing anywhere
// explained what they mean -- a parent seeing EMERGING had no definition of it
// on the page, in a tooltip, or in any doc they can reach. The names stay
// (they are load-bearing in the doctrine, the validator, and the stored rows);
// this module supplies the one-line meanings the UI shows beside them.
//
// Kept separate from the chat page so the meanings are importable by any
// surface that renders a tier badge, and testable without mounting the page.

import type { ShadowEvidenceTier } from '@/src/server/pilot/shadowEvidenceTier';

// What each grade measures: the strongest source the answer cites
// (shadowEvidenceTier.ts). The old lines said EMERGING was "not yet fully
// verified", but every passage SHADOW serves is approved and verified, and
// PROVEN's "reviewed and approved" was true of every grade. Wording PROPOSED in
// audit item 11, accepted with Jason's ruling A (relayed by Overwatch
// 2026-10-17); EXPERIMENTAL also names low-tier sources, which the rule grades
// there too.
export const EVIDENCE_TIER_MEANINGS: Record<ShadowEvidenceTier, string> = {
  PROVEN: 'The strongest source cited is verified, boxing-specific evidence from a top-tier source.',
  EMERGING: 'The strongest source cited is verified or strongly supported, but from a lower tier or another sport.',
  EXPERIMENTAL: 'Cites only contested, hypothesis, film-study or low-tier material, or no Library source.',
  RESEARCH_NEEDED: 'No approved evidence was found for this question.',
};

// Display order for the legend: most evidenced first, matching the visual
// convention that "the bigger the shadow, the more authentic the message."
export const EVIDENCE_TIER_ORDER: readonly ShadowEvidenceTier[] = [
  'PROVEN',
  'EMERGING',
  'EXPERIMENTAL',
  'RESEARCH_NEEDED',
];

// Shape of a citation as the chat API returns it to the browser
// (publicEvidenceCitations in shadowEvidence.ts). Declared here rather than
// imported from the server module so the client bundle does not pull server
// code, and so a server-side change to the internal type fails typecheck here
// instead of silently changing what the UI expects.
export interface ShadowDisplayCitation {
  evidenceId: string;
  token: string;
  sourceTitle: string;
  documentName: string;
  /** The cited passage; sent only within the rights rule (A-Q11). */
  excerpt?: string;
  /** Who the cited study was done on, and a curator's call on whether that is like this gym's athletes
   *  (shadowStudyPopulation.ts, OD-2026-12-20-004 D24). Absent on an answer saved before they existed. */
  studyPopulation?: string;
  populationApplicability?: string;
}

// U2 (OD-2026-12-20-004 D24, label only): under each source, say plainly who the evidence is about and
// whether a reviewer has confirmed it fits this gym's athletes. These lines describe; they never say a
// source may not be used, and an unrecorded or unreviewed value is shown as exactly that. Each field is
// shown only when the server sent it: when it sent neither (an answer reopened by an older server, or one
// finished by a background job that does not carry them yet) NO line is shown, because "not recorded"
// could contradict a reviewer's call the screen was never given. A word the server sent but this list
// does not know (a future one) reads "not shown here": it was recorded, this screen cannot say what it
// means, and it is never read as a confirmation.
const STUDY_POPULATION_WORDS: Record<string, string> = {
  unknown: 'Who the study was done on: not recorded yet.',
  children: 'The study was done on children.',
  adolescents: 'The study was done on adolescents.',
  children_and_adolescents: 'The study was done on children and adolescents.',
  adults: 'The study was done on adults.',
  mixed_ages: 'The study was done on a mix of ages.',
};

const POPULATION_APPLICABILITY_WORDS: Record<string, string> = {
  pending: 'Whether it fits our athletes: not reviewed yet.',
  applies: 'A reviewer confirmed it fits our athletes.',
  applies_with_limits: 'A reviewer confirmed it fits our athletes, with limits.',
  does_not_apply: 'A reviewer found it does not fit our athletes.',
};

export function citationPopulationLines(
  citation: Pick<ShadowDisplayCitation, 'studyPopulation' | 'populationApplicability'>,
): string[] {
  const lines: string[] = [];
  const { studyPopulation: population, populationApplicability: applicability } = citation;
  if (population !== undefined) {
    lines.push(Object.hasOwn(STUDY_POPULATION_WORDS, population) ? STUDY_POPULATION_WORDS[population] : 'Who the study was done on: not shown here.');
  }
  if (applicability !== undefined) {
    lines.push(Object.hasOwn(POPULATION_APPLICABILITY_WORDS, applicability)
      ? POPULATION_APPLICABILITY_WORDS[applicability]
      : 'Whether it fits our athletes: not shown here.');
  }
  return lines;
}
