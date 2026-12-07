/*
 * GOAL OVERLAP (CAP-C-012, lane GOAL-1; docs/current/GOAL1_PLAN.md section 2).
 * Which of one athlete's open goals overlap, and why, by fixed rules on fields
 * the goals already hold. No AI, stemming, synonyms, weights or scores. Pure.
 *   OV-1 same words    titles equal once lower-cased, punctuation gone, spaces collapsed
 *   OV-2 shared words  two or more key words shared, or every key word of the shorter title
 *   OV-3 same area     both SMART athlete goals with the same category
 * Overlapping pairs join into groups. Goals already in one link are not
 * suggested to each other again. Nothing here changes a goal.
 */

export type GoalSource = 'athlete' | 'family';

export interface OverlapGoal {
  source: GoalSource;
  goal_id: string;
  title: string;
  category: string | null; // an athlete's SMART goal only
  smart: boolean; // OV-3 compares only these
  set_by: string;
  open: boolean; // only open goals are compared
}

export type OverlapReason =
  | { rule: 'same_words' }
  | { rule: 'shared_words'; words: string[] }
  | { rule: 'same_area'; category: string };

export interface OverlapPair {
  a: string;
  b: string;
  reasons: OverlapReason[];
}

export interface SuggestedGroup {
  goals: OverlapGoal[];
  pairs: OverlapPair[];
}

export interface LinkMemberInput {
  source: GoalSource;
  goal_id: string;
  is_lead: boolean;
}

export interface LinkedGroup {
  link_id: string;
  /** Lead first. `goal` is null when no reader returns it (a family goal since retired). */
  members: Array<{ source: GoalSource; goal_id: string; is_lead: boolean; goal: OverlapGoal | null }>;
}

/** Plain English function words, never key words; nothing else is ignored. */
export const IGNORED_WORDS: readonly string[] = [
  'about', 'after', 'all', 'also', 'and', 'any', 'are', 'before', 'but', 'can', 'each', 'every',
  'for', 'from', 'get', 'got', 'had', 'has', 'have', 'her', 'him', 'his', 'how', 'into', 'its',
  'more', 'most', 'not', 'off', 'our', 'out', 'over', 'she', 'than', 'that', 'the', 'their',
  'them', 'then', 'they', 'this', 'too', 'until', 'very', 'was', 'were', 'what', 'when', 'who',
  'will', 'with', 'you', 'your',
];

const IGNORED = new Set(IGNORED_WORDS);

/** One Unicode form, lower-cased, punctuation removed, spaces collapsed. */
export function normalizeTitle(title: string): string {
  return title.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

const letters = (word: string) => (word.match(/\p{L}/gu) ?? []).length;

/** Title words of three or more letters (digits are not letters) that are not ignored, once each, in order. */
export function keyWords(title: string): string[] {
  const words = normalizeTitle(title).split(' ').filter((w) => letters(w) >= 3 && !IGNORED.has(w));
  return [...new Set(words)];
}

export const keyOf = (goal: { source: GoalSource; goal_id: string }) => `${goal.source}:${goal.goal_id}`;

/** Why two goals overlap; empty when they do not. */
export function overlapReasons(a: OverlapGoal, b: OverlapGoal): OverlapReason[] {
  const reasons: OverlapReason[] = [];
  const na = normalizeTitle(a.title);
  if (na !== '' && na === normalizeTitle(b.title)) reasons.push({ rule: 'same_words' });

  const ka = keyWords(a.title);
  const kb = new Set(keyWords(b.title));
  const shared = ka.filter((w) => kb.has(w));
  const shorter = Math.min(ka.length, kb.size);
  if (shared.length >= 2 || (shared.length >= 1 && shared.length === shorter)) {
    reasons.push({ rule: 'shared_words', words: shared });
  }

  if (a.smart && b.smart && a.category !== null && a.category === b.category) {
    reasons.push({ rule: 'same_area', category: a.category });
  }
  return reasons;
}

/** `goals`: every goal the coach's readers returned, open or not; `links`: the live links. */
export function findGoalOverlaps(
  goals: OverlapGoal[],
  links: Array<{ link_id: string; members: LinkMemberInput[] }>,
): { suggested: SuggestedGroup[]; linked: LinkedGroup[] } {
  const byKey = new Map(goals.map((g) => [keyOf(g), g]));
  const order = new Map(goals.map((g, i) => [keyOf(g), i]));
  const linkOf = new Map<string, string>();
  for (const link of links) for (const m of link.members) linkOf.set(keyOf(m), link.link_id);

  const open = goals.filter((g) => g.open);
  const parent = new Map(open.map((g) => [keyOf(g), keyOf(g)]));
  const root = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r) as string;
    parent.set(k, r);
    return r;
  };

  // Each group carries the one link its goals already sit in, if any: a group
  // spanning two links could only be refused (unlink one first).
  const linkOfRoot = new Map(open.map((g) => [keyOf(g), linkOf.get(keyOf(g))]));
  const pairs: OverlapPair[] = [];
  for (let i = 0; i < open.length; i += 1) {
    for (let j = i + 1; j < open.length; j += 1) {
      const [a, b] = [open[i], open[j]];
      // Both already linked: together (nothing to suggest), or in two links,
      // which linking would refuse (unlink one first).
      if (linkOf.has(keyOf(a)) && linkOf.has(keyOf(b))) continue;
      const reasons = overlapReasons(a, b);
      if (reasons.length === 0) continue;
      const [ra, rb] = [root(keyOf(a)), root(keyOf(b))];
      const [la, lb] = [linkOfRoot.get(ra), linkOfRoot.get(rb)];
      if (la !== undefined && lb !== undefined && la !== lb) continue;
      pairs.push({ a: keyOf(a), b: keyOf(b), reasons });
      parent.set(ra, rb);
      linkOfRoot.set(rb, la ?? lb);
    }
  }

  const groups = new Map<string, SuggestedGroup>();
  for (const g of open) {
    if (!pairs.some((p) => p.a === keyOf(g) || p.b === keyOf(g))) continue;
    const r = root(keyOf(g));
    const group = groups.get(r) ?? { goals: [], pairs: [] };
    group.goals.push(g);
    groups.set(r, group);
  }
  for (const p of pairs) groups.get(root(p.a))?.pairs.push(p);

  const linked: LinkedGroup[] = links.map((link) => ({
    link_id: link.link_id,
    members: link.members
      .map((m) => ({ source: m.source, goal_id: m.goal_id, is_lead: m.is_lead, goal: byKey.get(keyOf(m)) ?? null }))
      .sort((x, y) => Number(y.is_lead) - Number(x.is_lead)
        || (order.get(keyOf(x)) ?? Number.MAX_SAFE_INTEGER) - (order.get(keyOf(y)) ?? Number.MAX_SAFE_INTEGER)),
  }));

  return { suggested: [...groups.values()], linked };
}
