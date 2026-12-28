/**
 * The name other families see for an athlete (WORK ITEM FAMILY-NAME-1 PR b).
 * Jason 2026-12-26: "Each athlete gets a 'name other families see' field,
 * prefilled First + last initial, which staff confirm once."
 */

export const NAME_FOR_FAMILIES_MAX = 80;

/**
 * Letters that lower case and NFKD leave apart from the letter an ordinary
 * keyboard types: "Wa\u0142teston" is "Walteston". The last is the Greek sigma that
 * ends a word.
 */
const PLAIN_LETTERS: Record<string, string> = {
  '\u0142': 'l', '\u00F8': 'o', '\u0111': 'd', '\u00F0': 'd', '\u0131': 'i', '\u00DF': 'ss', '\u00E6': 'ae',
  '\u0153': 'oe', '\u00FE': 'th', '\u0127': 'h', '\u0167': 't', '\u014B': 'n', '\u0138': 'k', '\u0259': 'a',
  '\u025B': 'e', '\u0254': 'o', '\u0253': 'b', '\u0257': 'd', '\u0256': 'd', '\u0199': 'k', '\u01B4': 'y',
  '\u03C2': '\u03C3',
};
/** Lower case and plain letters. A letter on its own is an initial and stays one: "\u00C6." is not "ae". */
const plainLetters = (name: string) => name.normalize('NFKD').toLowerCase()
  .replace(/[\p{L}\p{M}]+/gu, (word) => (/^\p{L}\p{M}*$/u.test(word) ? word
    : word.replace(/\p{Ll}/gu, (letter) => PLAIN_LETTERS[letter] ?? letter)));
/**
 * Letters also typed as two, and the two: "M\u00FCller" as "Mueller" as well as "Muller".
 * Not at the cost of a whole word: "Ae" is a name, not an "a".
 */
const TYPED_AS_TWO: [RegExp, RegExp][] = ([
  [/a\p{M}*[\u0308\u030A]|\u00E6/u, 'a[ae]+'], [/o\p{M}*[\u0308\u030B]|[\u00F8\u0153]/u, 'oe+'], [/u\p{M}*[\u0308\u030B]/u, 'ue+'],
  [/\u0111/u, 'dj'], [/\u00F0/u, 'dh'], [/\u00DF/u, 'ss+'], [/\u00FE/u, 'th'], [/\u014B/u, 'ng'],
] as const).map(([letter, two]) => [letter, new RegExp(`(?<=\\p{L})${two}|${two}(?=\\p{L})`, 'gu')]);
/** Both names with the pairs of any such letter in either as one letter, so that its spellings are the same: "muller". */
function shortSpellings(typed: string, fullName: string): [string, string] | null {
  const written = `${typed} ${fullName}`.normalize('NFKD').toLowerCase();
  const pairs = TYPED_AS_TWO.filter(([letter]) => letter.test(written));
  const short = (name: string) => pairs.reduce((text, [, two]) => text.replace(two, (pair) => pair[0]),
    plainLetters(name).replace(/\p{M}/gu, ''));
  return pairs.length > 0 ? [short(typed), short(fullName)] : null;
}

/**
 * The words of a name as compared: lower case, plain letters, no accents,
 * apostrophes, hyphens or joiners ("O\u2019Brien" is "obrien").
 */
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const allWords = (name: string) => plainLetters(name)
  .replace(/[\p{M}'\u2019\u02B9-\u02BF\u200C\u200D-]/gu, '')
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * A last "Junior" or "Senior" after two other words may be a suffix ("Rowan
 * Sampleton Junior") or the last name ("Mary Ann Senior"). These are the words
 * with it dropped as a suffix; the two checks below refuse on either reading.
 */
const withoutLongSuffix = (words: string[]) => (
  words.length > 2 && /^(junior|senior)$/.test(allWords(words[words.length - 1]).join('')) ? words.slice(0, -1) : words);
const withoutBrackets = (name: string) => name.replace(/\([^)]*\)/g, ' ');
/** A recorded name's own words: nothing in brackets, no "Jr", "III" or word with a digit. */
const comparedWords = (name: string) => allWords(withoutBrackets(name))
  .filter((word) => !SUFFIXES.has(word) && !/\p{N}/u.test(word));

/** One letter of a script with capitals. One Han character can be a whole surname, so it is not one. */
const isInitial = (word: string) => Array.from(word).length === 1 && word.toUpperCase() !== word;

/**
 * The record as read: a full-width comma is a comma, and text in round brackets is
 * out, unless there is no other name. A last name that is itself in them ("Rowan
 * Lee (Sampleton)") is not seen.
 */
const recordText = (fullName: string) => {
  const text = fullName.normalize('NFKC');
  return comparedWords(text).length > 0 ? withoutBrackets(text) : text.replace(/[()]/g, ' ');
};

/**
 * True when the typed name gives away the recorded one: the recorded first and
 * last words are both in it, in any order, case, accent or spacing. With a comma
 * or an "@" in the record ("Sampleton, Rowan J.") it is the first two words. A
 * one-word record is a whole name. Without a comma, a record that ends in one
 * letter ("Rowan S.") is read as a first name and an initial, and may be used.
 *
 * A guard against a slip, not a proof; showsLastName adds to it. Neither catches
 * the first word of a last name written as two ("Rowan Sampleton Kay", "Rowan De
 * La Cruz"), so neither a last name before a note in plain words ("Rowan Sampleton
 * trial"); names joined up ("RoSampleton S."), also in an email; a last word that
 * is one letter ("Malcolm X", "Rowan Sampleton V"); a letter from another script
 * typed as the Latin one it looks like, or a rarer spelling (\u0259 as "e"); or a
 * first name written before a comma ("Rowan, Sampleton").
 *
 * "Senior" or "Junior" after two other names is refused on both readings, so
 * "Mary Ann S." for "Mary Ann Senior" is refused as well: staff can confirm
 * "Mary S.". "Sampleton Kay, Junior" is read as first name Sampleton.
 */
export function givesWholeRecordedName(typed: string, fullName: string): boolean {
  const said = allWords(typed).join('');
  const text = recordText(fullName);
  const words = comparedWords(text);
  // The first two words are the names in "Sampleton, Rowan Lee" and in an email. A comma
  // may also come after the whole name ("Rowan Lee Senior, Jr"), which is read both ways.
  const orders = namesBeforeAndAfterComma(text).after.length > 0 ? [true]
    : /[,@]/.test(text) ? [true, false] : [false];
  return [withoutLongSuffix(words), words].some(
    (recorded) => orders.some((reversed) => holdsWholeName(said, recorded, reversed)),
  );
}

/** givesWholeRecordedName for one reading of the record; `said` is the typed words joined, `reversed` that the first two words are the names. */
function holdsWholeName(said: string, recorded: string[], reversed: boolean): boolean {
  if (recorded.length === 0) return false;
  const [first, last] = [recorded[0], recorded[reversed ? 1 : recorded.length - 1]];
  if (recorded.length === 1) return said.includes(first);
  if (!reversed && isInitial(last)) return false;
  if (said === recorded.join('')) return true;
  // The longer first, and taken out once, so "Mohamed M." is not read as "Mohamed Mohamed".
  const [longer, shorter] = [first, last].sort((a, b) => b.length - a.length);
  return said.includes(longer) && said.replace(longer, ' ').includes(shorter);
}

/** A given name as written: letters, with accents, apostrophes, hyphens and joiners inside. */
const GIVEN_NAME = /^\p{L}[\p{L}\p{M}'\u2019\u200C\u200D-]*$/u;

/** A part of a given name that is more than one letter: not "K", "K'" or the "K" of "K-L". */
const isWrittenOut = (part: string) => {
  const letters = part.normalize('NFKD').toLowerCase().replace(/[^\p{L}]/gu, '');
  return letters !== '' && !isInitial(letters);
};

/**
 * One or more given names, a space, then one letter with or without a full
 * stop: "Sam K.", "Mary Ann S.", "Jos\u00E9 L". A given name that is itself one
 * letter is a second initial. A Han or Hangul character, or a ligature, is more
 * of a surname than its first letter.
 */
export function isFirstNameAndInitial(typed: string): boolean {
  const words = typed.split(' ').filter(Boolean);
  const last = (words.pop() ?? '').normalize('NFKC');
  return words.length > 0
    && /^[\p{Lu}\p{Ll}\p{Lt}\p{Lo}]\p{M}*\.?$/u.test(last) && !/\p{Script=Han}|\p{Script=Hangul}/u.test(last)
    && words.every((word) => GIVEN_NAME.test(word) && word.split('-').every(isWrittenOut));
}

/** A word as compared, whole and by its parts at a hyphen, slash or apostrophe, initials left out. */
const comparedForms = (word: string) => [word, ...word.split(/[-\u2010-\u2015/'\u2019\u02B9-\u02BF]/)]
  .map((part) => allWords(part).join('')).filter((form) => form && !isInitial(form));

interface Reading {
  firstName?: string;
  lastName: string[];
}

/** A plain word of a record: a name, one with hyphens or slashes, an initial or "Jr.". */
const PLAIN_WORD = /^(?:\p{L}(?:[\p{L}\p{M}'\u2019\u200C\u200D]*[\p{L}\p{M}])?(?:[-\u2010-\u2015/](?=\p{L})|$|\.$))+$/u;

/** The words of part of a record that hold a name: not an email, a number or a suffix. */
const nameWords = (part: string, separator = /[\s,]+/) => part.split(/[\s,]+/)
  .filter((word) => !word.includes('@'))
  .flatMap((word) => word.split(separator))
  .filter((word) => comparedWords(word).length > 0);

/** The names on each side of a comma. `after` is empty when only a suffix follows: "Rowan Sampleton, Junior". */
function namesBeforeAndAfterComma(text: string): { before: string[]; after: string[] } {
  const parts = text.split(',');
  // "7, Rowan Sampleton": what comes before the first name word is no name.
  while (parts.length > 1 && nameWords(parts[0]).length === 0) parts.shift();
  const before = nameWords(parts[0]);
  const after = nameWords(parts.slice(1).join(' '));
  const onlySuffix = withoutLongSuffix([...before, ...after]).length <= before.length;
  return { before, after: onlySuffix ? [] : after };
}

/** True when every word is a plain one; "2nd" is, as the last word. An email is read on its own. */
function isPlainRecord(text: string): boolean {
  const words = text.split(/[\s,]+/).filter((word) => word && !word.includes('@'));
  return words.every((word, at) => PLAIN_WORD.test(word)
    || (at === words.length - 1 && /^\d+(?:st|nd|rd|th)$/i.test(word)));
}

/**
 * The ways a record (its brackets out) may be read. A typed word is refused when
 * it is a last name in any of them. A record that is not all plain words (a
 * quote, a number, a loose dash, "J.Sampleton") could end anywhere, so every
 * word but the first name counts as a last name, middle names too.
 */
function readings(text: string): Reading[] {
  const { before, after } = namesBeforeAndAfterComma(text);
  const anyWord = isPlainRecord(text) ? []
    : nameWords(text, /[^\p{L}\p{M}'\u2019\u200C\u200D\u2010-\u2015-]+/u);
  // "Sampleton, Rowan"
  if (after.length > 0) return [{ firstName: after[0], lastName: [...before, ...anyWord] }];
  // "Rowan Lee Senior", with a last "Junior" or "Senior" as the last name and as a suffix.
  const found = [before, withoutLongSuffix(before)]
    .filter((words) => words.length > 1)
    .map((words): Reading => ({ firstName: words[0], lastName: words.slice(-1) }));
  // "Rowan-Sampleton" as the whole record.
  const [first, ...rest] = before.length === 1 ? before[0].split(/[-\u2010-\u2015/]/) : [];
  return [...found, { firstName: first, lastName: rest }, { firstName: anyWord[0], lastName: anyWord.slice(1) }];
}

/**
 * True when a typed word is the recorded last name, or a part of it at a
 * hyphen, slash or apostrophe (fix order 8107247297): "Ro Sampleton S." for
 * "Rowan Sampleton". The last name is the last recorded word, or every word
 * before a comma ("Sampleton, Rowan"), in any reading of the record.
 * An email cannot say which of its words it is, so all of them count. A last
 * name that is also the first name ("Mohamed Mohamed") may be typed as one.
 *
 * A record written surname first with no comma ("Sampleton Rowan") cannot be
 * told apart, so its first name is refused until the record is corrected, and
 * "Sampleton R." is not caught.
 */
export function showsLastName(typed: string, fullName: string): boolean {
  const all = readings(recordText(fullName));
  // An email cannot say which word is the last name: "rowan.lee.sampleton2015@example.test".
  const emails = fullName.split(/[\s,]+/).filter((word) => word.includes('@'));
  if (emails.length > 0) {
    all.push({ lastName: [...comparedWords(fullName).slice(0, 2), ...emails.flatMap((email) => email.split('@')[0].split(/[^\p{L}\p{M}]+/u))] });
  }
  const refused = new Set(all.flatMap(({ firstName, lastName }) => {
    const allowed = new Set(firstName ? comparedForms(firstName) : []);
    return lastName.flatMap(comparedForms).filter((form) => !allowed.has(form));
  }));
  return typed.split(/\s+/).flatMap(comparedForms).some((form) => refused.has(form));
}

/**
 * Why a typed name may not be confirmed, or null. The server decides; the
 * screen asks first. The format comes last: "Ro Sampleton" is told that it shows
 * the last name, not to add an initial to it.
 */
export function refusalForNameForFamilies(typed: string, fullName: string): string | null {
  const short = shortSpellings(typed, fullName);
  const pairs = short ? [[typed, fullName], short] : [[typed, fullName]];
  if (pairs.some(([said, recorded]) => givesWholeRecordedName(said, recorded))) {
    return 'That is the whole recorded name. Other families see a first name and last initial.';
  }
  if (pairs.some(([said, recorded]) => showsLastName(said, recorded))) {
    return 'That shows the last name. Other families see a first name and last initial.';
  }
  if (!isFirstNameAndInitial(typed)) return 'Other families see a first name and one last initial, like Sam K.';
  return null;
}

/**
 * "Rowan Sampleton" -> "Rowan S.": a starting point for staff to read and
 * correct, never sent to a family. One recorded text field cannot say which
 * word is the first name, so a surname written first is suggested wrongly and
 * a person has to look. '' when there are not two words, when a comma or an "@"
 * says this is not first name first, or when the result could not be confirmed.
 */
export function suggestNameForFamilies(fullName: string): string {
  const words = withoutLongSuffix(
    fullName.replace(/\([^)]*\)/g, ' ').trim().split(/\s+/).filter((word) => comparedWords(word).length > 0),
  );
  const initial = words[words.length - 1]?.match(/[\p{Lu}\p{Ll}\p{Lt}\p{Lo}]\p{M}*/u)?.[0];
  if (words.length < 2 || /[,@]/.test(fullName) || !initial) return '';
  const suggestion = `${words[0]} ${initial.toUpperCase()}.`;
  return suggestion.length > NAME_FOR_FAMILIES_MAX || refusalForNameForFamilies(suggestion, fullName) ? '' : suggestion;
}
