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
