import { decimalOf, exactProduct, risesByMoreThanPercent } from './exactDecimal';

// PR #2977 round 2 (ChatGPT F1 and F2 on 0e7c46a3): a value exactly at a boundary is at it, and any real difference still counts.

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

describe('exactProduct', () => {
  it('gives the exact product as the nearest number, where binary floating point misses it', () => {
    expect(1.4 * 51).toBe(71.39999999999999); // the error F1 found
    expect(exactProduct(1.4, 51)).toBe(71.4);
    expect(1.1 * 50).toBe(55.00000000000001); // and the other way: a product a hair too high
    expect(exactProduct(1.1, 50)).toBe(55);
    expect(exactProduct(1.234, 78.35)).toBe(96.6839);
    expect(exactProduct(2, 78)).toBe(156);
    expect(exactProduct(0, 78)).toBe(0);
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
        const top = exactProduct(gPerKgMilli / 1000, massCenti / 100)!;
        const nearestTenth = Math.round(topTimes1e5 / 10_000);
        for (const loggedTenths of [nearestTenth - 1, nearestTenth, nearestTenth + 1]) {
          const truth = loggedTenths * 10_000 > topTimes1e5;
          if (loggedTenths * 10_000 === topTimes1e5) atTheTop += 1;
          expect({ gPerKgMilli, massCenti, loggedTenths, above: loggedTenths / 10 > top }).toEqual({ gPerKgMilli, massCenti, loggedTenths, above: truth });
        }
      }
    }
    expect(atTheTop).toBeGreaterThan(40); // the equality cases were reached, not only the easy ones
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
