// Drill easier links, the module without a database (lane EASYLINK-1, PR 1b).
// The real table runs in drillEasierLinks.pg.test.ts; this pins what needs no
// database: the list's only order is the name, a note's limits, and an error the
// module does not know is passed on as it came, never turned into a refusal.

import { query } from './db';
import { cleanNote, EASIER_LINK_NOTE_MAX, listEasierLinks, mapWriteError } from './drillEasierLinks';
import { ConflictError } from './errors';

jest.mock('./db', () => ({ query: jest.fn() }));

const mockQuery = query as jest.Mock;

const row = (drillId: string, name: string, recordedAt: Date | string) => ({
  link_id: `link-${drillId}`, drill_id: drillId, name, difficulty: 'beginner', version: '2', recorded_version: 1,
  note: null, recorded_by_role: 'coach', recorded_at: recordedAt,
});

test('links come back alphabetical by name whatever order they were written in, with an ISO time', async () => {
  mockQuery.mockResolvedValue([
    row('z', 'wall hook', '2026-12-03T10:00:00.000Z'),
    row('b', 'Slow jab', new Date('2026-12-01T10:00:00Z')),
    row('a', 'slow jab', new Date('2026-12-02T10:00:00Z')),
  ]);

  const links = await listEasierLinks('org-1', 'hook');

  expect(links.map((link) => link.drill_id)).toEqual(['a', 'b', 'z']);
  expect(links[1]).toMatchObject({ version: 2, recorded_version: 1, recorded_at: '2026-12-01T10:00:00.000Z' });
  expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', 'hook']);
  // One step: the read names this drill's lineage and follows nothing further.
  expect(mockQuery.mock.calls[0][0]).toMatch(/l\.drill_lineage_id = \$2 and l\.removed_at is null/);
});

test(`a note is trimmed, blank is none, and ${EASIER_LINK_NOTE_MAX} characters is the most`, () => {
  expect(cleanNote(undefined)).toBeNull();
  expect(cleanNote('  ')).toBeNull();
  expect(cleanNote(' Slower feet ')).toBe('Slower feet');
  expect(cleanNote('x'.repeat(EASIER_LINK_NOTE_MAX))).toHaveLength(EASIER_LINK_NOTE_MAX);
  expect(() => cleanNote('x'.repeat(EASIER_LINK_NOTE_MAX + 1))).toThrow(/at most 300/);
});

test('an error the module does not know is passed on as it came', () => {
  const unknown = Object.assign(new Error('connection lost'), { code: '08006' });
  expect(mapWriteError(unknown)).toBe(unknown);
  const otherCheck = Object.assign(new Error('refused'), { code: '23514', constraint: 'some_other_check' });
  expect(mapWriteError(otherCheck)).toBe(otherCheck);
  expect(mapWriteError(Object.assign(new Error('deadlock'), { code: '40P01' }))).toBeInstanceOf(ConflictError);
});
