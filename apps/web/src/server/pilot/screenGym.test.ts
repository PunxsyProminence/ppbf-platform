import { resolvePrincipal } from './auth';
import { queryOne } from './db';
import { getScreenGym } from './screenGym';

let mockCookie = '';
jest.mock('next/headers', () => ({ headers: async () => new Headers(mockCookie ? { cookie: mockCookie } : {}) }));
jest.mock('./auth', () => ({ resolvePrincipal: jest.fn() }));
jest.mock('./db', () => ({ queryOne: jest.fn() }));

const mockResolve = resolvePrincipal as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const database = process.env.AZURE_POSTGRES_CONNECTION_STRING;

beforeEach(() => {
  mockCookie = 'ppbf_pilot_session=a-session';
  process.env.AZURE_POSTGRES_CONNECTION_STRING = 'postgres://configured-for-this-test';
  mockResolve.mockReset();
  mockQueryOne.mockReset().mockResolvedValue(null);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  if (database === undefined) delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
  else process.env.AZURE_POSTGRES_CONNECTION_STRING = database;
});

test('a visitor with no session cookie costs no session read', async () => {
  mockCookie = '';
  await expect(getScreenGym()).resolves.toMatchObject({ signedIn: false });
  expect(mockResolve).not.toHaveBeenCalled();
});

test('with no database there are no sessions, and nothing is asked or logged', async () => {
  delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
  await expect(getScreenGym()).resolves.toMatchObject({ signedIn: false, profile: { brand: 'Example Gym & Fitness (development profile)' } });
  expect(mockResolve).not.toHaveBeenCalled();
  expect(console.error).not.toHaveBeenCalled();
});

test('a session that cannot be read names no gym, and the page goes on', async () => {
  mockResolve.mockRejectedValue(new Error('connection refused'));
  await expect(getScreenGym()).resolves.toEqual({ signedIn: false, profile: null });
});

test('a session whose gym has neither a profile nor a name shows none', async () => {
  mockResolve.mockResolvedValue({ organizationId: 'gym-nowhere' });
  await expect(getScreenGym()).resolves.toEqual({ signedIn: true, profile: null });
  expect(mockQueryOne.mock.calls.map(([, values]) => values)).toEqual([['gym-nowhere'], ['gym-nowhere']]);
});
