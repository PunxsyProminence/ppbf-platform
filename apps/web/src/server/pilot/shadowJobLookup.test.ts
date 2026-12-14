import { query } from './db';
import { findActiveJobForRequest } from './shadowJobLookup';
import { getJobStatusForActor } from './shadowJobQueue';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./shadowJobQueue', () => ({ getJobStatusForActor: jest.fn() }));

const mockQuery = jest.mocked(query);
const mockStatus = jest.mocked(getJobStatusForActor);
const coach = { accountId: 'coach-1', organizationId: 'org-1', role: 'coach' as const, athleteId: null };
const lookup = { jobType: 'film_study' as const, videoSessionId: 'vs-1', subjectId: 'athlete-1' };
const status = (jobId: string, state: string) => ({ jobId, status: state }) as never;

describe('findActiveJobForRequest (34C-F3)', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockStatus.mockReset();
  });

  it('asks only for this gym, this video, this athlete, waiting or running', async () => {
    mockQuery.mockResolvedValueOnce([] as never);
    await expect(findActiveJobForRequest(coach, lookup)).resolves.toBeNull();
    const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("status IN ('pending', 'running')");
    expect(sql).toContain("input_payload ->> 'videoSessionId'");
    expect(params).toEqual(['org-1', 'film_study', 'vs-1', 'athlete-1']);
  });

  it('hands back a running job the actor may open', async () => {
    mockQuery.mockResolvedValueOnce([{ job_id: 'job-9' }] as never);
    mockStatus.mockResolvedValueOnce(status('job-9', 'running'));
    await expect(findActiveJobForRequest(coach, lookup)).resolves.toEqual({ jobId: 'job-9', status: 'running' });
    expect(mockStatus).toHaveBeenCalledWith('job-9', coach);
  });

  it('never names a job the actor may not open (the status check answers null)', async () => {
    mockQuery.mockResolvedValueOnce([{ job_id: 'job-9' }] as never);
    mockStatus.mockResolvedValueOnce(null);
    await expect(findActiveJobForRequest(coach, lookup)).resolves.toBeNull();
  });

  it('skips one it may not open and hands back the next it may', async () => {
    mockQuery.mockResolvedValueOnce([{ job_id: 'job-1' }, { job_id: 'job-2' }] as never);
    mockStatus.mockResolvedValueOnce(null).mockResolvedValueOnce(status('job-2', 'pending'));
    await expect(findActiveJobForRequest(coach, lookup)).resolves.toEqual({ jobId: 'job-2', status: 'pending' });
  });

  it('ignores a job that finished between the two reads', async () => {
    mockQuery.mockResolvedValueOnce([{ job_id: 'job-9' }] as never);
    mockStatus.mockResolvedValueOnce(status('job-9', 'completed'));
    await expect(findActiveJobForRequest(coach, lookup)).resolves.toBeNull();
  });
});
