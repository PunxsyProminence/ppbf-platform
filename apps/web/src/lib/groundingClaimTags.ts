// PURE and client-safe: the server's athlete projection and the short drill card strip the same tags.

/** The same shape written inline in drill prose: "... [A2-070]". */
export const INLINE_CLAIM_TAG_PATTERN = /\[([A-Z][A-Z0-9]-\d{3})\]/g;

/**
 * Inline grounding-claim tags -- `[A2-070]`, `[B4-027]`, `[PS-012]`,
 * `[CB-003]` -- are the evidence model's citations. In the seeded corpus they
 * sit in what_good_looks_like, what_bad_looks_like and corrections among the
 * fields above (and in transfer, which athletes do not get); every field here
 * is stripped regardless, so a tag added to another one later cannot leak.
 * They are provenance, and OD-2026-09-17-001 clause 8 keeps grounding claim ids
 * off an athlete's screen, so they are removed before the text leaves the
 * server rather than left for a renderer to remember.
 *
 * THE SHAPE IS the one contentImport/ids.ts checks, not a copy of it. This regex used to be
 * its own `\[[A-Z]\d+-\d+\]`, which accepts only letter-digit tracks -- so a
 * PS- or CB- claim, which the registry also holds and which the content
 * validator accepts in drill prose, reached athletes verbatim. Every tag in
 * the committed drill CSVs matches the imported shape (291 of 291 checked when
 * this changed), so nothing the old pattern stripped is now left behind. The
 * pattern is the claim-id shape only, so ordinary bracketed prose is untouched;
 * the leading spaces or tabs are taken with the tag so no gap is left before
 * the punctuation that follows it.
 */
const GROUNDING_CLAIM_TAG = new RegExp(`[ \\t]*${INLINE_CLAIM_TAG_PATTERN.source}`, 'g');

export function stripGroundingClaimTags(text: string): string {
  return text.replace(GROUNDING_CLAIM_TAG, '');
}
