/**
 * The name other families see for an athlete (WORK ITEM FAMILY-NAME-1 PR b).
 * Jason 2026-12-26: "Each athlete gets a 'name other families see' field,
 * prefilled First + last initial, which staff confirm once."
 */

export const NAME_FOR_FAMILIES_MAX = 80;

const wordsOf = (name: string) => name.trim().split(/\s+/).filter(Boolean);

/**
 * "Rowan Sampleton" -> "Rowan S.": a starting point for staff to read and
 * correct, never sent to a family. One recorded text field cannot say which
 * word is the first name, so a surname written first is suggested wrongly and
 * a person has to look. '' when the name is not two or more words, or holds a
 * comma or an "@", where first and last are plainly not where this looks.
 */
export function suggestNameForFamilies(fullName: string): string {
  const words = wordsOf(fullName);
  const initial = words[words.length - 1]?.match(/\p{L}\p{M}*/u)?.[0];
  if (words.length < 2 || /[,@]/.test(fullName) || !initial) return '';
  return `${words[0]} ${initial.toUpperCase()}.`;
}

const longWords = (name: string) => name.normalize('NFKC').toLowerCase()
  .split(/[^\p{L}\p{M}\p{N}'\u2019]+/u).filter((word) => Array.from(word).length > 1);

/**
 * True when the typed name gives away the whole recorded name: every recorded
 * word longer than one letter is in it, in any order, case or spacing. A record
 * that is itself a first name and an initial ("Rowan S.") may be used as it is.
 */
export function givesWholeRecordedName(typed: string, fullName: string): boolean {
  const recorded = longWords(fullName);
  const squash = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  if (recorded.length === 1 && wordsOf(fullName).length > 1) return false;
  if (squash(typed) === squash(fullName)) return true;
  const said = new Set(longWords(typed));
  return recorded.length > 0 && recorded.every((word) => said.has(word));
}
