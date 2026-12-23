/**
 * Exact decimal arithmetic for a comparison AT A BOUNDARY (PR #2977 rounds 2 and 3, ChatGPT F1 and F2 on 0e7c46a3 and b3352d95). A binary floating-point number cannot
 * hold most decimals exactly: 1.4 x 51 is 71.39999999999999, so a logged 71.4 g read as above a 1.4 g/kg top, and (54.6 - 52) / 52 is 5.000000000000003%, so an exact 5%
 * gain read as over 5%. These helpers take each number at the decimal it stands for and work in whole numbers (BigInt), so a value exactly at a boundary is at it. There
 * is NO tolerance and NO rounding: any real difference, however small, still counts. A product is kept exact (ExactDecimal) all the way to the comparison; nearestNumber
 * is for showing it only, never for comparing.
 *
 * THE DECIMAL A NUMBER STANDS FOR is its shortest round-trip form (String). That is exactly the stored decimal for every value this app compares: node-pg writes a number
 * parameter as that same form (pg/lib/utils.js prepareValue: val.toString()), so a weight saved from a check-in or the sparring form is stored as that text, and Number()
 * of it gives back the same number; a fixed-scale column read through ::float8 (targets numeric(9,3), logged protein numeric(6,1)) has at most 8 significant digits,
 * which a number holds and String gives back exactly.
 */

/** value = units / 10^scale, exactly. */
export interface ExactDecimal {
  readonly units: bigint;
  readonly scale: number;
}

const DECIMAL_FORM = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/;
const TEN = BigInt(10);
const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

/** The exact decimal a finite number stands for, from its shortest round-trip form; null for NaN or an infinity. */
export function decimalOf(value: number): ExactDecimal | null {
  if (!Number.isFinite(value)) return null;
  const match = DECIMAL_FORM.exec(String(value));
  if (!match) return null;
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const units = BigInt(`${sign}${whole}${fraction}`);
  const scale = fraction.length - Number(exponent);
  return scale >= 0 ? { units, scale } : { units: units * TEN ** BigInt(-scale), scale: 0 };
}

const atScale = (value: ExactDecimal, scale: number): bigint => value.units * TEN ** BigInt(scale - value.scale);

/** -1, 0 or 1 as a is below, equal to or above b, exactly. */
export function compareExact(a: ExactDecimal, b: ExactDecimal): -1 | 0 | 1 {
  const scale = Math.max(a.scale, b.scale);
  const x = atScale(a, scale);
  const y = atScale(b, scale);
  return x === y ? 0 : x > y ? 1 : -1;
}

const times = (a: ExactDecimal, b: ExactDecimal): ExactDecimal => ({ units: a.units * b.units, scale: a.scale + b.scale });

const plus = (a: ExactDecimal, b: ExactDecimal): ExactDecimal => {
  const scale = Math.max(a.scale, b.scale);
  return { units: atScale(a, scale) + atScale(b, scale), scale };
};

/** a x b, exactly (never rounded). null when either is not a finite number. */
export function exactProduct(a: number, b: number): ExactDecimal | null {
  const x = decimalOf(a);
  const y = decimalOf(b);
  return x && y ? times(x, y) : null;
}

/** The nearest number to an exact decimal, FOR SHOWING IT (one rounding). Compare with compareExact instead: 71.499999999999998 shows as 71.5 but is below it. */
export function nearestNumber(value: ExactDecimal): number {
  return Number(`${value.units.toString()}e-${value.scale}`);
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
  const hundred: ExactDecimal = { units: HUNDRED, scale: 0 };
  return compareExact(times(hundred, l), times(plus(hundred, pc), p)) > 0;
}

/**
 * -1, 0 or 1 as the rise from priorA to laterA is smaller than, equal to or larger than the rise from priorB to laterB, as ratios, exactly: laterA / priorA against
 * laterB / priorB, worked as laterA x priorB against laterB x priorA. null when a number is not finite or a prior is not above 0.
 */
export function compareRises(priorA: number, laterA: number, priorB: number, laterB: number): -1 | 0 | 1 | null {
  const pa = decimalOf(priorA);
  const la = decimalOf(laterA);
  const pb = decimalOf(priorB);
  const lb = decimalOf(laterB);
  if (!pa || !la || !pb || !lb || pa.units <= ZERO || pb.units <= ZERO) return null;
  return compareExact(times(la, pb), times(lb, pa));
}
