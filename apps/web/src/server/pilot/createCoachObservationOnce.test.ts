import { createCoachObservationOnce } from './intake';
import { ConflictError } from './errors';

// LOSTREPLY-1 (23B-F6): the insert skips a repeat of (organization, note_id);
// a repeat is the same record only for the same athlete, author, type, words.
const NOTE = '3f2b8a54-6a1e-4d0f-9d51-0c4f0a1b2c3d';
const params = {
  organizationId: 'org-1', athleteId: 'ath-1', coachAccountId: 'acct-1', authorRole: 'coach' as const,
  noteType: 'athlete_message', noteText: 'Great work.', noteId: NOTE,
};

function clientWith(insertRows: unknown[], storedRow?: unknown) {
  const query = jest.fn(async (text: string) => ({
    rows: text.includes('insert into') ? insertRows : storedRow ? [storedRow] : [],
  }));
  return { query, client: { query } as never };
}

test('a first send is created', async () => {
  const { client, query } = clientWith([{ note_id: NOTE }]);
  expect(await createCoachObservationOnce(params, client)).toEqual({ noteId: NOTE, replayed: false });
  expect(query.mock.calls[0][0]).toContain('on conflict (organization_id, note_id) do nothing');
});

test('the same send again is a replay, not a second row', async () => {
  const { client } = clientWith([], { athlete_id: 'ath-1', coach_account_id: 'acct-1', note_type: 'athlete_message', note_text: 'Great work.' });
  expect(await createCoachObservationOnce(params, client)).toEqual({ noteId: NOTE, replayed: true });
});

test.each([
  ['athlete', { athlete_id: 'ath-2' }],
  ['author', { coach_account_id: 'acct-2' }],
  ['type', { note_type: 'coach_observation' }],
  ['words', { note_text: 'Different.' }],
])('the same id with a different %s is refused', async (_label, change) => {
  const { client } = clientWith([], { athlete_id: 'ath-1', coach_account_id: 'acct-1', note_type: 'athlete_message', note_text: 'Great work.', ...change });
  await expect(createCoachObservationOnce(params, client)).rejects.toBeInstanceOf(ConflictError);
});
