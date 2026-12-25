/* Pure, so a client page can name a coach the same way the server does
   (the schedule's coaching-request picker, #1536). Moved unchanged from
   src/server/pilot/achievements.ts, which still re-exports it. */

/**
 * The name a recognition is signed with.
 *
 * Derived server-side from the coach's own login, never taken from the request
 * body: a signature the sender supplies is a signature anybody in the coach
 * role can forge, and the whole value of this feature is that an athlete can
 * believe a named person said it.
 *
 * This is the name from the login: the local part of the address. The name
 * the gym types (Q1 part B) comes first wherever a reader has it -- see
 * coachDisplayNameFor below -- and this is what it falls back to.
 */
export function deriveCoachDisplayName(loginEmail: string | null | undefined): string {
  // "coach.dave@" is Dave, not "Coach Coach Dave" (parent walk 2026-10-19
  // item 6): the title is added once.
  const spoken = deriveStaffDisplayName(loginEmail)?.replace(/^Coach\s+/, '');
  return spoken ? `Coach ${spoken}` : 'Your coach';
}

/**
 * A signature stored as text before the role-word rule, read as the rule
 * would write it today: "Coach Coach" and "Coach Ppbf" read "Your coach",
 * "Coach Coach Dave" reads "Coach Dave" (Codex review of #1786; parent walk
 * 2026-10-19 item 6). Anything that is not a "Coach ..." signature, such as
 * the floor itself, is returned as stored. Nothing stored is rewritten.
 */
export function readStoredCoachSignature(stored: string): string {
  if (!/^Coach\s/.test(stored)) return stored;
  const rest = stored.replace(/^(Coach\s+)+/, '').trim();
  if (rest.split(/\s+/).every((part) => ROLE_WORDS.has(part.toLowerCase()))) return 'Your coach';
  return `Coach ${rest}`;
}

/**
 * Words a shared or role login is made of, which are not anybody's name.
 * coach@ read "Coach Coach" and ppbf@ read "From Ppbf" on family screens
 * (parent walk 2026-10-19 item 6). A stem made only of these names nobody,
 * and the caller's floor stands; one with a name in it ("gym-admin",
 * "pat.office") is read as before. Jason 2026-10-19, Q1
 * "C: A now, B later (Rec.)": a real display-name field comes later.
 */
const ROLE_WORDS: ReadonlySet<string> = new Set(['coach', 'admin', 'staff', 'office', 'info', 'ppbf']);

/**
 * The same name without the title, for a list of staff who are not all
 * coaches (#1558 item three: staff-credentials). Digits are dropped, as above:
 * a login like "mike1987" is most of an account id. Null when the address
 * gives no name; the caller chooses the floor.
 */
export function deriveStaffDisplayName(loginEmail: string | null | undefined): string | null {
  // A "+tag" is mail routing, not part of anybody's name (UI walk U-06):
  // "dave+test@" is Dave.
  const local = (loginEmail ?? '').split('@')[0]?.split('+')[0]?.trim() ?? '';
  const spoken = local
    .replace(/[._-]+/g, ' ')
    .replace(/\d+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  if (spoken.split(' ').every((part) => ROLE_WORDS.has(part.toLowerCase()))) return null;
  return spoken || null;
}

/* A title typed in front of the name ("Coach Jordan", "Admin: Pat"). Every
   screen adds its own title, so it comes off first; a word that only starts
   like one ("Coachman", "Coach's") is part of the name. */
const LEADING_TITLES = /^(?:(?:coach|admin)(?=[\s\-–—:.,]|$)[\s\-–—:.,]*)+/iu;

const ONE_TITLE = /^(?:coach|admin)(?=[\s\-–—:.,]|$)[\s\-–—:.,]*/iu;

/** A value as a sign-in is recognised: full-width and small forms read as ASCII. For comparing only. */
export function foldForSignIn(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

/** Whether a typed name is the person's own account id, with or without a leading title. */
export function isOwnAccountId(name: string | null | undefined, accountId: string | null | undefined): boolean {
  const id = foldForSignIn(accountId ?? '');
  if (!id) return false;
  // One title at a time: an id can itself begin with one ("coach-7").
  let rest = foldForSignIn(name ?? '');
  while (rest !== id) {
    const next = rest.replace(ONE_TITLE, '').trim();
    if (next === rest) return false;
    rest = next;
  }
  return true;
}

/**
 * The name the gym typed (pilot.account_profiles.staff_display_name; Jason
 * 2026-10-19, Q1 part B) without a leading title. Null when nothing is left
 * but titles and role words ("Coach", "Admin", "Staff"): those name nobody,
 * as with a login (ROLE_WORDS above), and the caller falls back to the login.
 *
 * Null too when the stored value is an identifier, not a name: an email
 * address (anything with "@"), or the person's own account id where the
 * caller has it (OD-2026-10-06-025). Decided at read time, so values already
 * stored are covered.
 */
export function bareTypedStaffName(
  storedName: string | null | undefined,
  accountId?: string,
): string | null {
  const bare = (storedName ?? '').trim().replace(LEADING_TITLES, '').trim();
  if (!bare || foldForSignIn(bare).includes('@')) return null;
  if (isOwnAccountId(storedName, accountId)) return null;
  if (bare.split(/\s+/).every((part) => ROLE_WORDS.has(part.toLowerCase()))) return null;
  return bare;
}

/**
 * A coach named by the name the gym typed, titled once ("Coach Jordan"
 * whether "Jordan" or "Coach Jordan" was typed), else by the login as above.
 */
export function coachDisplayNameFor(
  storedName: string | null | undefined,
  loginEmail: string | null | undefined,
  accountId?: string,
): string {
  const bare = bareTypedStaffName(storedName, accountId);
  return bare ? `Coach ${bare}` : deriveCoachDisplayName(loginEmail);
}

/**
 * The labels a coach picker prints, in the order given: a name only one entry
 * has stays as it is; entries that read the same are numbered, and dated when
 * a date is known ("(1 of 2, added <date>)", UI walk U-15). The rule runs
 * until no two labels match, so a typed name that already reads like a
 * numbered label is told apart as well.
 */
export function numberSameNames(entries: readonly { name: string; added: string | null }[]): string[] {
  let labels = entries.map((entry) => entry.name);
  while (new Set(labels).size < labels.length) {
    const current = labels;
    labels = current.map((label, index) => {
      const same = current.flatMap((other, at) => (other === label ? [at] : []));
      if (same.length < 2) return label;
      const { added } = entries[index];
      return `${label} (${same.indexOf(index) + 1} of ${same.length}${added ? `, added ${added}` : ''})`;
    });
  }
  return labels;
}

/** The same without the title, for staff who are not all coaches; null when neither names them. */
export function staffDisplayNameFor(
  storedName: string | null | undefined,
  loginEmail: string | null | undefined,
  accountId?: string,
): string | null {
  return bareTypedStaffName(storedName, accountId) ?? deriveStaffDisplayName(loginEmail);
}
