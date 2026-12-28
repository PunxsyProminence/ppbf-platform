/**
 * How a product for sale reads to a shopper, said once: the gym's shop page
 * and the homepage both use these, so a price or a "can I buy this" answer
 * cannot differ between them. Nothing here knows a cost or a supplier.
 */
export type GearAvailability = 'in_stock' | 'order_only' | 'unavailable';

export const GEAR_AVAILABILITY_LABEL: Record<GearAvailability, string> = {
  in_stock: 'In stock',
  order_only: 'To order',
  unavailable: 'Not available just now',
};

/** Cents to a displayed price. Integer arithmetic throughout; no float ever. */
export function formatGearPrice(cents: number): string {
  const dollars = Math.trunc(cents / 100);
  const remainder = Math.abs(cents % 100).toString().padStart(2, '0');
  return `$${dollars}.${remainder}`;
}

/** Sold online right now: it has a hosted checkout and the gym can supply it. */
export function canBuyOnline(product: { checkout_url: string; availability: GearAvailability }): boolean {
  return product.checkout_url !== '' && product.availability !== 'unavailable';
}

/**
 * What stands where Buy would be. "Not sold online" only when there is no
 * checkout at all (FAM-21): an item that has one but is unavailable just now
 * is still sold online, and its availability line already says so.
 */
export function noBuyLine(product: { checkout_url: string }): string {
  return product.checkout_url === '' ? 'Not sold online. Ask at the gym.' : 'Ask at the gym.';
}

/** Whose page a checkout link opens, or '' when it is not an address. */
function sellerHost(checkoutUrl: string): string {
  try {
    return new URL(checkoutUrl).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** The gym's own payment page. Anything else belongs to another company. */
const isOwnCheckout = (host: string) => /(?:^|\.)stripe\.com$/.test(host);

/**
 * A whole store at another company, listed as one line because its things cannot be listed one by one: a link, and
 * no price of ours (the gym leaves the price at 0). The gym's own payment page is never one: at 0 it is a price
 * nobody typed, and it must look like it.
 */
export function isWholeStore(product: { retail_price_cents: number; checkout_url: string }): boolean {
  return product.retail_price_cents === 0 && product.checkout_url !== '' && !isOwnCheckout(sellerHost(product.checkout_url));
}

/** Whether it can be had. Nothing to say of a whole store that is open: what is in stock there is on its own pages. */
export function stockLine(product: { retail_price_cents: number; checkout_url: string; availability: GearAvailability }): string {
  return isWholeStore(product) && canBuyOnline(product) ? '' : GEAR_AVAILABILITY_LABEL[product.availability];
}

export function gearPriceLine(product: { retail_price_cents: number; checkout_url: string }): string {
  return isWholeStore(product) ? 'Prices are in their store' : formatGearPrice(product.retail_price_cents);
}

/** What the button says: where it goes, before anybody presses it. The gym's own payment page is just "Buy". */
export function buyWords(product: { retail_price_cents: number; checkout_url: string }): string {
  const verb = isWholeStore(product) ? 'Shop' : 'Buy';
  const host = sellerHost(product.checkout_url);
  return host === '' || isOwnCheckout(host) ? verb : `${verb} at ${host}`;
}

/** Said over the shelves, wherever they are shown. The seller is the gym's own payment page or another company's store. */
export const GEAR_INTRO = "Every purchase supports the gym. You pay on the seller's own checkout page. Your card details are never entered on this site.";

/** A first-timer's kit goes on this shelf, and this shelf goes first. */
export const START_SHELF = 'Start here';
/** What the server stores when nobody named a category. */
const UNNAMED = 'general';

export interface GearShelf<T> { readonly name: string; readonly items: readonly T[] }

/**
 * The store by what a person came for, not by company: a parent knows "gloves", not a maker's name. The company is on
 * each item. A shelf is the category the gym typed; two spellings of one word are one shelf. A link to a whole store
 * comes after the things on its shelf.
 */
export function gearShelves<T extends { readonly category: string; readonly retail_price_cents: number; readonly checkout_url: string }>(products: readonly T[]): GearShelf<T>[] {
  const shelves = new Map<string, { name: string; items: T[] }>();
  for (const product of [...products.filter((one) => !isWholeStore(one)), ...products.filter(isWholeStore)]) {
    const name = product.category.trim() || UNNAMED;
    const key = name.toLowerCase();
    const shelf = shelves.get(key) ?? { name: key === UNNAMED ? 'More gear' : name, items: [] };
    shelf.items.push(product);
    shelves.set(key, shelf);
  }
  const place = (key: string) => (key === START_SHELF.toLowerCase() ? 0 : key === UNNAMED ? 2 : 1);
  return [...shelves].sort(([a], [b]) => place(a) - place(b) || a.localeCompare(b)).map(([, shelf]) => shelf);
}
