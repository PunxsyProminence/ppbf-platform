import { listPublicGear, type PublicGearProduct } from './gearCatalog';
import { clearHomepageGearCache, getHomepageGear, READ_TIMEOUT_MS } from './homepageGear';

jest.mock('./gearCatalog', () => ({ listPublicGear: jest.fn() }));
jest.mock('./organizationProfileStore', () => ({ OPERATING_ORGANIZATION_ID: 'punxsy_prominence' }));

const list = jest.mocked(listPublicGear);
const item = (overrides: Partial<PublicGearProduct> = {}): PublicGearProduct => ({
  product_id: 'wraps', name: 'Hand wraps', brand: '', description: '', category: 'Wraps',
  retail_price_cents: 1200, availability: 'in_stock', checkout_url: '', ...overrides,
});

const configured = process.env.AZURE_POSTGRES_CONNECTION_STRING;
let logged: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  list.mockReset();
  clearHomepageGearCache();
  process.env.AZURE_POSTGRES_CONNECTION_STRING = 'set-for-this-test';
  logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  logged.mockRestore();
  if (configured === undefined) delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
  else process.env.AZURE_POSTGRES_CONNECTION_STRING = configured;
});

test('reads the operating gym by name, and leaves off what it cannot supply', async () => {
  list.mockResolvedValue([item(), item({ product_id: 'gone', availability: 'unavailable' })]);
  expect((await getHomepageGear()).map((p) => p.product_id)).toEqual(['wraps']);
  expect(list).toHaveBeenCalledWith('punxsy_prominence');
});

test('holds the list for a minute, then shows only a fresh one', async () => {
  list.mockResolvedValueOnce([item({ retail_price_cents: 1200 })]).mockResolvedValueOnce([item({ retail_price_cents: 1500 })]);
  await getHomepageGear();
  jest.advanceTimersByTime(59_000);
  expect((await getHomepageGear())[0].retail_price_cents).toBe(1200);
  expect(list).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1_000);
  expect((await getHomepageGear())[0].retail_price_cents).toBe(1500);
});

test('a failed read shows nothing, does not throw, and is not retried at once', async () => {
  list.mockRejectedValueOnce(new Error('connection refused')).mockResolvedValueOnce([item()]);
  expect(await getHomepageGear()).toEqual([]);
  expect(await getHomepageGear()).toEqual([]);
  expect(list).toHaveBeenCalledTimes(1);
  expect(logged).toHaveBeenCalledWith('HOMEPAGE_GEAR_UNAVAILABLE', 'connection refused');
  jest.advanceTimersByTime(20_000);
  expect(await getHomepageGear()).toHaveLength(1);
});

test('a hung read holds one visitor for the timeout, and the list appears once it lands', async () => {
  let land: (rows: PublicGearProduct[]) => void = () => undefined;
  list.mockReturnValueOnce(new Promise((resolve) => { land = resolve; }));
  const first = getHomepageGear();
  await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  expect(await first).toEqual([]);
  expect(logged).toHaveBeenCalledWith('HOMEPAGE_GEAR_UNAVAILABLE', 'no answer after 2500 ms');
  // The next visitor does not wait, and does not start a second query.
  expect(await getHomepageGear()).toEqual([]);
  expect(list).toHaveBeenCalledTimes(1);
  land([item()]);
  await jest.advanceTimersByTimeAsync(0);
  expect(await getHomepageGear()).toHaveLength(1);
  expect(list).toHaveBeenCalledTimes(1);
});

test('a read that never settles is given up for a new one, and cannot come back over it', async () => {
  let landLate: (rows: PublicGearProduct[]) => void = () => undefined;
  list.mockReturnValueOnce(new Promise((resolve) => { landLate = resolve; })).mockResolvedValueOnce([item({ product_id: 'fresh' })]);
  const first = getHomepageGear();
  await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  await first;
  await jest.advanceTimersByTimeAsync(5 * 60_000);
  expect((await getHomepageGear()).map((p) => p.product_id)).toEqual(['fresh']);
  landLate([item({ product_id: 'late' })]);
  await jest.advanceTimersByTimeAsync(0);
  expect((await getHomepageGear()).map((p) => p.product_id)).toEqual(['fresh']);
});

test('a slow read counts from when it began, so its price is never held past a minute', async () => {
  list
    .mockReturnValueOnce(new Promise((resolve) => { setTimeout(() => resolve([item({ retail_price_cents: 1200 })]), 2_000); }))
    .mockResolvedValueOnce([item({ retail_price_cents: 1500 })]);
  const first = getHomepageGear();
  await jest.advanceTimersByTimeAsync(2_000);
  expect((await first)[0].retail_price_cents).toBe(1200);
  await jest.advanceTimersByTimeAsync(58_000);
  expect((await getHomepageGear())[0].retail_price_cents).toBe(1500);
});

test('outside production with no database, nothing is asked for', async () => {
  delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
  expect(await getHomepageGear()).toEqual([]);
  expect(list).not.toHaveBeenCalled();
});
