/* What a saved coach review's decision says, in the words the Coach Workspace
   picker offers. The stored value is the code; a coach who picked "Not decided
   yet" reads that back, never "hold", which elsewhere in the app is a training
   hold. One map, so the picker and every screen that reads a review back say
   the same thing (moved here from CoachWorkspace.tsx for the Passbook's review
   detail, lane REC, REC-1). */
export const REVIEW_DECISION_LABEL: Readonly<Record<string, string>> = {
  approved: 'Approved',
  follow_up: 'Needs follow-up',
  hold: 'Not decided yet',
};

/** The picker's words for a stored code, or null for a code it does not offer. */
export function reviewDecisionWords(code: string): string | null {
  return Object.prototype.hasOwnProperty.call(REVIEW_DECISION_LABEL, code) ? REVIEW_DECISION_LABEL[code] : null;
}
