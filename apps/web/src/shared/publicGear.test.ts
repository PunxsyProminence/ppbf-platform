import { buyWords, gearPriceLine, gearShelves, stockLine } from './publicGear';

const item = (name: string, category: string, over: object = {}) => ({ name, category, retail_price_cents: 900, checkout_url: '', ...over });

test('a button says where it goes; the gym\'s own payment page is just Buy', () => {
  const at = (checkout_url: string, retail_price_cents = 900) => buyWords({ checkout_url, retail_price_cents });
  expect(at('https://www.squadlocker.com/x')).toBe('Buy at squadlocker.com');
  expect(at('https://buy.stripe.com/x')).toBe('Buy');
  expect(at('https://notstripe.com/x')).toBe('Buy at notstripe.com');
  expect(at('https://stripe.com.evil.example/x')).toBe('Buy at stripe.com.evil.example');
  expect(at('https://buy.stripe.com/x', 0)).toBe('Buy');
  expect(at('https://squadlocker.com/x', 0)).toBe('Shop at squadlocker.com');
  expect(at('not an address')).toBe('Buy');
});

test('no price of ours stands on a link to a whole store; an item with no link and no price still says $0.00', () => {
  expect(gearPriceLine({ retail_price_cents: 0, checkout_url: 'https://a.example' })).toBe('Prices are in their store');
  expect(gearPriceLine({ retail_price_cents: 0, checkout_url: '' })).toBe('$0.00');
  expect(gearPriceLine({ retail_price_cents: 4405, checkout_url: '' })).toBe('$44.05');
  // The gym's own payment page with no price typed is a missing price, not a store.
  expect(gearPriceLine({ retail_price_cents: 0, checkout_url: 'https://buy.stripe.com/x' })).toBe('$0.00');
});

test('stock is said of a thing, and of a whole store only when it is shut', () => {
  const store = { retail_price_cents: 0, checkout_url: 'https://a.example' };
  expect(stockLine({ ...store, availability: 'in_stock' })).toBe('');
  expect(stockLine({ ...store, availability: 'unavailable' })).toBe('Not available just now');
  expect(stockLine({ ...store, retail_price_cents: 900, availability: 'order_only' })).toBe('To order');
});

test('shelves: the newcomer\'s first, then by name, the unnamed last; two spellings are one; nothing is lost', () => {
  const products = [item('a', 'general'), item('b', 'Wraps'), item('c', ' wraps '), item('d', 'START HERE'), item('e', 'Bags'), item('f', ''), item('g', 'Wraps', { retail_price_cents: 0, checkout_url: 'https://a.example' }), item('h', 'wraps')];
  const shelves = gearShelves(products);
  expect(shelves.map((shelf) => [shelf.name, shelf.items.map((one) => one.name).join('')])).toEqual([['START HERE', 'd'], ['Bags', 'e'], ['Wraps', 'bchg'], ['More gear', 'af']]);
  expect(shelves.flatMap((shelf) => shelf.items)).toHaveLength(products.length);
});
