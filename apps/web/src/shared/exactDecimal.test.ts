import { compareExact, compareRises, decimalOf, exactProduct, nearestNumber, risesByMoreThanPercent } from './exactDecimal';

// PR #2977 rounds 2 and 3 (ChatGPT F1 and F2 on 0e7c46a3 and b3352d95): a value exactly at a boundary is at it, and any real difference still counts.

describe('decimalOf', () => {
  it('reads a number at the decimal it stands for', () => {
    expect(decimalOf(71.4)).toEqual({ units: BigInt(714), scale: 1 });
    expect(decimalOf(51)).toEqual({ units: BigInt(51), scale: 0 });
    expect(decimalOf(Number('54.60'))).toEqual({ units: BigInt(546), scale: 1 }); // a numeric column's trailing zero changes nothing
    expect(decimalOf(-0.001)).toEqual({ units: BigInt(-1), scale: 3 });
    expect(decimalOf(1.5e-7)).toEqual({ units: BigInt(15), scale: 8 });
    expect(decimalOf(2e21)).toEqual({ units: BigInt('2000000000000000000000'), scale: 0 });
  });

  it('is null for NaN and the infinities', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(decimalOf(value)).toBeNull();
  });
});

describe('exactProduct, compareExact and nearestNumber', () => {
  const above = (logged: number, limit: ReturnType<typeof exactProduct>) => compareExact(decimalOf(logged)!, limit!);

  it('keeps the product exact, where binary floating point misses it', () => {
    expect(1.4 * 51).toBe(71.39999999999999); // the error round 2's F1 found
    expect(exactProduct(1.4, 51)).toEqual({ units: BigInt(714), scale: 1 });
    expect(above(71.4, exactProduct(1.4, 51))).toBe(0);
    expect(1.1 * 50).toBe(55.00000000000001); // and the other way: a product a hair too high
    expect(above(55, exactProduct(1.1, 50))).toBe(0);
    expect(nearestNumber(exactProduct(1.234, 78.35)!)).toBe(96.6839);
    expect(nearestNumber(exactProduct(2, 78)!)).toBe(156);
    expect(nearestNumber(exactProduct(0, 78)!)).toBe(0);
  });

  it('never turns the product back into a number before comparing (round 3, F1): 1.4 x 51.07142857142857 is below 71.5, though it shows as 71.5', () => {
    const top = exactProduct(1.4, 51.07142857142857)!;
    expect(top).toEqual({ units: BigInt('71499999999999998'), scale: 15 }); // 71.499999999999998
    expect(nearestNumber(top)).toBe(71.5); // the rounding that hid the overage
    expect(above(71.5, top)).toBe(1);
    expect(above(71.4, top)).toBe(-1);
    expect(above(71.5, exactProduct(1.4, 51.07142857142858))).toBe(-1); // 71.500000000000012: 71.5 is below it
  });

  it('is null when a number is not finite', () => {
    expect(exactProduct(Number.NaN, 51)).toBeNull();
    expect(exactProduct(1.4, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('a logged amount (1 decimal) is above a g/kg top (3 decimals) x a body mass (2 decimals) exactly when its decimal is: checked against whole-number arithmetic', () => {
    // Every value here is a whole number of its smallest unit, small enough to be exact in a plain number, so the integer comparison is the truth.
    let atTheTop = 0;
    for (let gPerKgMilli = 1000; gPerKgMilli <= 2500; gPerKgMilli += 7) {
      for (const massCenti of [2000, 4510, 5100, 5217, 6850, 7835, 9999, 12001]) {
        const topTimes1e5 = gPerKgMilli * massCenti; // grams x 100000
        const top = exactProduct(gPerKgMilli / 1000, massCenti / 100);
        const nearestTenth = Math.round(topTimes1e5 / 10_000);
        for (const loggedTenths of [nearestTenth - 1, nearestTenth, nearestTenth + 1]) {
          const truth = Math.sign(loggedTenths * 10_000 - topTimes1e5);
          if (truth === 0) atTheTop += 1;
          expect({ gPerKgMilli, massCenti, loggedTenths, side: above(loggedTenths / 10, top) }).toEqual({ gPerKgMilli, massCenti, loggedTenths, side: truth });
        }
      }
    }
    expect(atTheTop).toBeGreaterThan(40); // the equality cases were reached, not only the easy ones
  });

  it('a body mass with many decimals (the sparring path stores any number): checked against whole-number arithmetic in BigInt', () => {
    // Masses of 11 decimals (13 to 14 significant digits, which a number holds and String gives back), each placed so g/kg x mass lands just below, on or just
    // above a tenth of a gram.
    let checked = 0;
    for (const gPerKgMilli of [1200, 1400, 1650, 2000]) {
      for (let tenths = 400; tenths <= 1400; tenths += 97) {
        // mass = tenths/10 / (g/kg), to 11 decimals, rounded down, on, and up a unit.
        const exactUnits = (BigInt(tenths) * BigInt(10) ** BigInt(13)) / BigInt(gPerKgMilli); // mass x 10^11, rounded down
        for (const units of [exactUnits - BigInt(1), exactUnits, exactUnits + BigInt(1)]) {
          const mass = Number(`${units}e-11`);
          if (String(mass) !== `${units / BigInt(10) ** BigInt(11)}.${(units % BigInt(10) ** BigInt(11)).toString().padStart(11, '0')}`.replace(/\.?0+$/, '')) continue;
          // logged x 10^14 against g/kg x 10^3 x mass x 10^11
          const lhs = BigInt(tenths) * BigInt(10) ** BigInt(13);
          const rhs = BigInt(gPerKgMilli) * units;
          const truth = lhs === rhs ? 0 : lhs > rhs ? 1 : -1;
          expect({ gPerKgMilli, tenths, mass, side: above(tenths / 10, exactProduct(gPerKgMilli / 1000, mass)) }).toEqual({ gPerKgMilli, tenths, mass, side: truth });
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('risesByMoreThanPercent', () => {
  it('exactly the percent above is not more; any step above it is', () => {
    expect(((54.6 - 52) / 52) * 100).toBeGreaterThan(5); // the error F2 found
    expect(risesByMoreThanPercent(52, 54.6, 5)).toBe(false);
    expect(risesByMoreThanPercent(52, 54.59, 5)).toBe(false);
    expect(risesByMoreThanPercent(52, 54.61, 5)).toBe(true);
    expect(risesByMoreThanPercent(100, 105, 5)).toBe(false);
    expect(risesByMoreThanPercent(100, 105.0001, 5)).toBe(true);
    expect(risesByMoreThanPercent(80, 70, 5)).toBe(false); // a loss is no rise
  });

  it('agrees with whole-number arithmetic on 2-decimal weights', () => {
    let atTheLine = 0;
    for (let priorCenti = 2000; priorCenti <= 25000; priorCenti += 37) {
      const lineCenti = Math.round((priorCenti * 105) / 100);
      for (const laterCenti of [lineCenti - 1, lineCenti, lineCenti + 1]) {
        const truth = laterCenti * 100 > priorCenti * 105;
        if (laterCenti * 100 === priorCenti * 105) atTheLine += 1;
        expect({ priorCenti, laterCenti, rises: risesByMoreThanPercent(priorCenti / 100, laterCenti / 100, 5) }).toEqual({ priorCenti, laterCenti, rises: truth });
      }
    }
    expect(atTheLine).toBeGreaterThan(20);
  });

  it('is null with no ratio to take', () => {
    expect(risesByMoreThanPercent(0, 5, 5)).toBeNull();
    expect(risesByMoreThanPercent(-1, 5, 5)).toBeNull();
    expect(risesByMoreThanPercent(Number.NaN, 5, 5)).toBeNull();
  });
});

describe('compareRises', () => {
  it('orders two rises by their exact ratio (round 3, F2), where floating point orders them the other way', () => {
    expect((44.52 - 42.4) / 42.4).toBeGreaterThan((42.105000000000004 - 40.1) / 40.1); // the floating-point order
    expect(compareRises(42.4, 44.52, 40.1, 42.105000000000004)).toBe(-1); // exactly 5% against just over 5%
    expect(compareRises(40.1, 42.105000000000004, 42.4, 44.52)).toBe(1);
    expect(compareRises(40.1, 42.105000000000004, 60.7, 63.73500000000001)).toBe(-1); // both just over 5%; floating point orders them the other way too
    expect(compareRises(100, 110, 50, 55)).toBe(0); // both exactly 10%
    expect(compareRises(80, 70, 100, 101)).toBe(-1); // a loss is below any rise
  });

  it('is null with no ratio to take', () => {
    expect(compareRises(0, 5, 1, 2)).toBeNull();
    expect(compareRises(1, 2, -1, 5)).toBeNull();
    expect(compareRises(1, Number.NaN, 1, 2)).toBeNull();
  });
});
