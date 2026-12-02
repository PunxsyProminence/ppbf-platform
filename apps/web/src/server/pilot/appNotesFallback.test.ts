// sparringExposureNotes' last line of defence (Backbone P14; lane BB-2, PR
// BB2-12): when the evaluation itself throws, nothing reaches the save and
// every note comes back unchecked -- never silent, never "no notes".

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
jest.mock('./usabMembership', () => ({ readMembershipIfApplied: jest.fn(async () => null) }));
jest.mock('./athletePhysicals', () => ({ ...jest.requireActual('./athletePhysicals'), listPhysicalsIfApplied: jest.fn(async () => []) }));
jest.mock('./competenceCohorts', () => ({
  ...jest.requireActual('./competenceCohorts'),
  ageOnGymDay: jest.fn(() => {
    throw new Error('evaluation bug');
  }),
}));

import { SPARRING_NOTE_KEYS, sparringExposureNotes } from './appNotes';
import { queryOne, withTransaction } from './db';

test('an evaluation that throws: all five notes unchecked, nothing recorded, nothing thrown; only the event is logged', async () => {
  (queryOne as jest.Mock).mockResolvedValue({ dob: '2010-01-01' });
  const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await sparringExposureNotes({
      organizationId: 'org-1', shownToAccountId: 'acct-1', day: '2026-06-15',
      exposure: { exposure_id: 'exp-1', athlete_id: 'ath-1', partner_athlete_id: null },
    });
    expect(result).toEqual({
      notes: [],
      unchecked: SPARRING_NOTE_KEYS.map((key) => ({ key, athlete_id: 'ath-1', reason: 'could_not_read', detail: 'The notes could not be checked.' })),
    });
    expect(result.unchecked).toHaveLength(5);
    expect(withTransaction).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledWith({ event: 'app-notes-evaluation-failed', name: 'Error', code: null });
  } finally {
    logged.mockRestore();
  }
});
