import { createGearVendor, updateGearVendor, type GearVendorInput } from './gearVendors';
import { query } from './db';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
const mockQuery = query as jest.Mock;

const INPUT: GearVendorInput = {
  vendor_id: ' everlast ',
  vendor_name: ' Everlast ',
  account_number: '',
  discount_tier: '',
  net_terms_days: null,
  portal_url: '',
  rep_name: '',
  rep_email: '',
  rep_phone: '',
  notes: '',
  active: true,
};
const VERSION = '2026-12-14 02:35:11.123456+00';

beforeEach(() => mockQuery.mockReset());

describe('ADMINFORMS-1c: the write itself refuses', () => {
  it('create does not overwrite: do-nothing on conflict, and a taken id is a 409', async () => {
    mockQuery.mockResolvedValueOnce([]);
    await expect(createGearVendor('org-1', INPUT)).rejects.toMatchObject({ status: 409 });
    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toMatch(/on conflict \(organization_id, vendor_id\) do nothing/);
    expect(sql).not.toMatch(/do update/);
  });

  it('update compares the version as a moment, inside the gym', async () => {
    mockQuery.mockResolvedValueOnce([{ vendor_id: 'everlast' }]);
    await updateGearVendor('org-1', INPUT, VERSION);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/updated_at = \$13::timestamptz/);
    expect(sql).toMatch(/organization_id = \$1/);
    expect(params[0]).toBe('org-1');
    expect(params[1]).toBe('everlast');
    expect(params[12]).toBe(VERSION);
  });

  it('update of a row that moved on is a 409; of one that is gone is a 404', async () => {
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([{ vendor_id: 'everlast' }]);
    await expect(updateGearVendor('org-1', INPUT, VERSION)).rejects.toMatchObject({ status: 409 });
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(updateGearVendor('org-1', INPUT, VERSION)).rejects.toMatchObject({ status: 404 });
  });
});
