import { createGearProduct, updateGearProduct, type GearProductInput } from './gearCatalog';
import { query } from './db';

jest.mock('./db', () => ({ query: jest.fn() }));
const mockQuery = query as jest.Mock;

const INPUT: GearProductInput = {
  product_id: ' gloves ',
  name: ' Gloves ',
  brand: '',
  description: '',
  category: '',
  vendor_id: null,
  wholesale_cost_cents: 100,
  retail_price_cents: 200,
  listed_publicly: false,
  availability: 'in_stock',
  checkout_url: '',
};
const VERSION = '2026-12-14 02:35:11.123456+00';

beforeEach(() => mockQuery.mockReset());

describe('ADMINFORMS-1a: the write itself refuses', () => {
  it('create does not overwrite: do-nothing on conflict, and a taken id is a 409', async () => {
    mockQuery.mockResolvedValueOnce([]);
    await expect(createGearProduct('org-1', INPUT)).rejects.toMatchObject({ status: 409 });
    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toMatch(/on conflict \(organization_id, product_id\) do nothing/);
    expect(sql).not.toMatch(/do update/);
  });

  it('create succeeds when a row comes back', async () => {
    mockQuery.mockResolvedValueOnce([{ product_id: 'gloves' }]);
    await expect(createGearProduct('org-1', INPUT)).resolves.toBeUndefined();
  });

  it('update compares the version as a moment, not as text, inside the gym', async () => {
    mockQuery.mockResolvedValueOnce([{ product_id: 'gloves' }]);
    await updateGearProduct('org-1', INPUT, VERSION);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/updated_at = \$13::timestamptz/);
    expect(sql).toMatch(/organization_id = \$1/);
    expect(params[0]).toBe('org-1');
    expect(params[1]).toBe('gloves');
    expect(params[5]).toBe('general'); // empty category stored as general
    expect(params[12]).toBe(VERSION);
  });

  it('update of a row that moved on is a 409; of one that is gone is a 404', async () => {
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([{ product_id: 'gloves' }]);
    await expect(updateGearProduct('org-1', INPUT, VERSION)).rejects.toMatchObject({ status: 409 });
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(updateGearProduct('org-1', INPUT, VERSION)).rejects.toMatchObject({ status: 404 });
  });
});
