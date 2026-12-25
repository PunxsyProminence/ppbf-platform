/** @jest-environment jsdom */

import { createHash } from 'node:crypto';
import { TextEncoder } from 'node:util';

import { accountTag, dropStartDayRecord, dropStartDayRecords, keepStartDayRecord, startDayRecordsFor } from './gapStartDayRecords';

const record = (gap_id: string) => ({
  request_id: 'request-1', gap_id, expected_start_day_version: 0, day: '2026-12-05', sent_at: '2026-12-05T12:00:00.000Z',
});

beforeEach(() => {
  window.sessionStorage.clear();
  globalThis.TextEncoder ??= TextEncoder as typeof globalThis.TextEncoder;
  Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: {
    digest: async (_name: string, data: Uint8Array) => new Uint8Array(createHash('sha256').update(data).digest()).buffer,
  } });
});

test('the tag is one-way, the same for one account and different for another', async () => {
  const tag = await accountTag('acct-made-up-1');
  expect(tag).toMatch(/^[0-9a-f]{64}$/);
  expect(await accountTag('acct-made-up-1')).toBe(tag);
  expect(await accountTag('acct-made-up-2')).not.toBe(tag);
});

test('records are kept apart by account, athlete and gap, whatever characters the ids hold', () => {
  keepStartDayRecord('tag-a', 'ath-1', record('gap/1'));
  keepStartDayRecord('tag-a', 'ath-1', record('gap-2'));
  keepStartDayRecord('tag-a', 'ath-1/gap', record('gap-3'));
  keepStartDayRecord('tag-b', 'ath-1', record('gap-4'));
  expect(startDayRecordsFor('tag-a', 'ath-1').map((entry) => entry.gap_id).sort()).toEqual(['gap-2', 'gap/1']);
  expect(startDayRecordsFor('tag-a', 'ath-1/gap')).toEqual([record('gap-3')]);
  dropStartDayRecord('tag-a', 'ath-1', { ...record('gap/1'), request_id: 'an-earlier-one' });
  expect(startDayRecordsFor('tag-a', 'ath-1')).toHaveLength(2);
  dropStartDayRecord('tag-a', 'ath-1', record('gap/1'));
  expect(startDayRecordsFor('tag-a', 'ath-1')).toEqual([record('gap-2')]);
});

test('another account drops every record but its own; a sign-out drops them all, and nothing else in storage', () => {
  window.sessionStorage.setItem('another.feature', 'kept');
  keepStartDayRecord('tag-a', 'ath-1', record('gap-1'));
  keepStartDayRecord('tag-b', 'ath-1', record('gap-1'));
  dropStartDayRecords('tag-b');
  expect(startDayRecordsFor('tag-a', 'ath-1')).toEqual([]);
  expect(startDayRecordsFor('tag-b', 'ath-1')).toHaveLength(1);
  dropStartDayRecords();
  expect(Object.keys({ ...window.sessionStorage })).toEqual(['another.feature']);
});
