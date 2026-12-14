import { MEDICAL_RESTRICTION_SOURCES } from '@/src/server/pilot/medicalRestrictions';

import { MEDICAL_RESTRICTION_SOURCE_WORDS } from './medicalRestrictionWords';

// Lane BB2-FU, PR FU-4 (plan PR #2379): the words both staff panels show for a
// medical restriction's source. The issuer is named; no citation reaches the
// screen (App Overwatch's GO on #2379).

describe('the words for a medical restriction source', () => {
  test("one pair for each of the server's sources, in its order", () => {
    expect(MEDICAL_RESTRICTION_SOURCE_WORDS.map(([key]) => key)).toEqual([...MEDICAL_RESTRICTION_SOURCES]);
  });

  test('the issuer is named for the ringside affidavit and the USA Boxing suspension; the other two are unchanged', () => {
    expect(MEDICAL_RESTRICTION_SOURCE_WORDS).toEqual([
      ['ringside_affidavit', 'Ringside physician (Restriction Affidavit)'],
      ['training_knockout_or_concussion', 'Training knockout or concussion'],
      ['usab_unsanctioned_event', 'USA Boxing (unsanctioned event, 30-day medical suspension)'],
      ['other', 'Other'],
    ]);
  });

  test('no label is a stored key or names a document, and no two are the same', () => {
    const labels = MEDICAL_RESTRICTION_SOURCE_WORDS.map(([, label]) => label);
    for (const label of labels) {
      expect(label).not.toMatch(/[a-z0-9]_[a-z0-9]/i);
      expect(label).not.toMatch(/Sanction Manual|Rule ?Book|p\.\s?\d/i);
    }
    expect(new Set(labels).size).toBe(labels.length);
  });
});
