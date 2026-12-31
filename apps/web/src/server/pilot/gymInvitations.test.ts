import { query } from './db';
import { listOpenInvitations, listSentInvitations } from './gymInvitations';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

const principal = { accountId: 'coach-1', role: 'coach', organizationId: 'gym-1', athleteId: null, sessionToken: 't', authProvider: 'microsoft' } as never;
const lists = [['the person\'s', () => listOpenInvitations(principal)], ['the gym\'s', () => listSentInvitations('gym-1')]] as const;

// The code can reach a database a little before the table's migration does.
test.each(lists)('%s list is empty while the table is not there yet', async (_, list) => {
  (query as jest.Mock).mockRejectedValue(Object.assign(new Error('relation does not exist'), { code: '42P01' }));
  expect(await list()).toEqual([]);
});

test.each(lists)('%s list does not hide any other fault as "nobody"', async (_, list) => {
  (query as jest.Mock).mockRejectedValue(Object.assign(new Error('connection lost'), { code: '57P01' }));
  await expect(list()).rejects.toThrow('connection lost');
});
