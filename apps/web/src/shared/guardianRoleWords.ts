import { foldForSignIn } from './coachDisplayName';

/**
 * Words that name nobody on a guardian's row. Intake once stored "Guardian"
 * when it was given no name (intake.ts, upsertGuardian), and a login can be
 * guardian@ or parent@. The rule ROLE_WORDS has for a staff login
 * (coachDisplayName.ts; OD-2026-10-19-008), kept apart from it because only
 * the guardian path reads these two words.
 */
const GUARDIAN_ROLE_WORDS: ReadonlySet<string> = new Set(['guardian', 'parent']);

/** Whether a name is made only of those words, in any case, spacing or punctuation. A name with no word in it is not. */
export function isGuardianRoleWordOnly(name: string): boolean {
  const words = foldForSignIn(name).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length > 0 && words.every((word) => GUARDIAN_ROLE_WORDS.has(word));
}
