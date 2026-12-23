/**
 * Exact decimal arithmetic for a comparison AT A BOUNDARY (PR #2977 round 2, ChatGPT F1 and F2 on 0e7c46a3). A binary floating-point number cannot hold most decimals
 * exactly: 1.4 x 51 is 71.39999999999999, so a logged 71.4 g read as above a 1.4 g/kg top, and (54.6 - 52) / 52 is 5.000000000000003%, so an exact 5% gain read as
 * over 5%. These helpers take each number at the decimal it stands for (its shortest round-trip form, which for a value read from a numeric column is the stored decimal,
 * trailing zeros aside) and work in whole numbers (BigInt), so a value exactly at a boundary is at it. There is NO tolerance: any real difference, however small, still
 * counts, and nothing is rounded except, in exactProduct, once at the end to the nearest number.
 */

/** value = units / 10^scale, exactly. */
interface Decimal {
  readonly units: bigint;
  readonly scale: number;
}

const DECIMAL_FORM = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/;
const TEN = BigInt(10);
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

/** The exact decimal a finite number stands for, from its shortest round-trip form; null for NaN or an infinity. */
export function decimalOf(value: number): Decimal | null {
  if (!Number.isFinite(value)) return null;
  const match = DECIMAL_FORM.exec(String(value));
  if (!match) return null;
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const units = BigInt(`${sign}${whole}${fraction}`);
  const scale = fraction.length - Number(exponent);
  return scale >= 0 ? { units, scale } : { units: units * TEN ** BigInt(-scale), scale: 0 };
}

const atScale = (value: Decimal, scale: number): bigint => value.units * TEN ** BigInt(scale - value.scale);

/** -1, 0 or 1 as a is below, equal to or above b, exactly. */
function compare(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const x = atScale(a, scale);
  const y = atScale(b, scale);
  return x === y ? 0 : x > y ? 1 : -1;
}

const times = (a: Decimal, b: Decimal): Decimal => ({ units: a.units * b.units, scale: a.scale + b.scale });

const plus = (a: Decimal, b: Decimal): Decimal => {
  const scale = Math.max(a.scale, b.scale);
  return { units: atScale(a, scale) + atScale(b, scale), scale };
};

/**
 * a x b worked out exactly, then given as the nearest number (one rounding, at the end). So 1.4 x 51 is 71.4, the same number a logged "71.4" reads as, and a logged
 * value is above the product exactly when its decimal is. null when either is not a finite number.
 */
export function exactProduct(a: number, b: number): number | null {
  const x = decimalOf(a);
  const y = decimalOf(b);
  if (!x || !y) return null;
  const product = times(x, y);
  return Number(`${product.units.toString()}e-${product.scale}`);
}

/**
 * Whether `later` is MORE than `percent` per cent above `prior`, exactly: (later - prior) / prior x 100 > percent, worked as 100 x later > (100 + percent) x prior.
 * Exactly `percent` above is not more. null when a number is not finite or prior is not above 0 (no ratio to take).
 */
export function risesByMoreThanPercent(prior: number, later: number, percent: number): boolean | null {
  const p = decimalOf(prior);
  const l = decimalOf(later);
  const pc = decimalOf(percent);
  if (!p || !l || !pc || p.units <= ZERO) return null;
  const hundred: Decimal = { units: HUNDRED, scale: 0 };
  return compare(times(hundred, l), times(plus(hundred, pc), p)) > 0;
}
