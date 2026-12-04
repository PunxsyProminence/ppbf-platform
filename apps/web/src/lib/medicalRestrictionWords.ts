// The words a staff screen shows for a USA Boxing medical restriction's source
// (Backbone P22; lane BB2-FU, PR FU-4, plan PR #2379). One list, used by the
// Medical restrictions panel (its Source choice and each record) and by the
// bout records panel (a restriction linked to a bout), so the two say the same
// thing and neither shows a stored key. The keys are the server's
// MEDICAL_RESTRICTION_SOURCES (src/server/pilot/medicalRestrictions.ts), in
// its order; medicalRestrictionWords.test.ts holds the two lists together.
//
// THE ISSUER, NAMED (OD-2026-12-02-005 item 1, applying
// docs/research/claude-science/2026-12-02-usab-design-items-validation.md item 8):
// - ringside_affidavit: "a restriction affidavit will be issued by the ringside
//   physician" (USA Boxing Sanction Manual, 29 Dec 2023, 9.2; USA Boxing
//   National Rule Book 2026, 5.3 and 5.4(8)). The key is unchanged.
// - usab_unsanctioned_event: USA Boxing places athletes found in an
//   unsanctioned event "on a 30-day medical suspension" (USA Boxing Sanction
//   Manual, 29 Dec 2023, p.8).
// - training_knockout_or_concussion and other: unchanged. No issuer was found
//   for a training knockout (the same research, item 8 and section 5).
// The citations are the research's; this lane did not re-read the manuals.
//
// The citations stay in this comment and the PR, never on the screen (App
// Overwatch's GO on #2379: no source line under the choice). Nothing is
// worked out from them: no minimum end date comes from the 30 days, and the
// Source choice still starts at "Choose…" (OD-2026-11-17-009, OW25-36 A).
// All wording PROPOSED; Jason's to change.

export const MEDICAL_RESTRICTION_SOURCE_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['ringside_affidavit', 'Ringside physician (Restriction Affidavit)'],
  ['training_knockout_or_concussion', 'Training knockout or concussion'],
  ['usab_unsanctioned_event', 'USA Boxing (unsanctioned event, 30-day medical suspension)'],
  ['other', 'Other'],
];
