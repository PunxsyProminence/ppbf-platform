import { fileKey, filmedAtLine, filmedAtMemory, readFilmedAt } from '@/lib/filmedAt';

/*
 * THE ZONE GUARD (ALGO-POSE-SLICE-5 plan, section 6; S5-07 d, S5R-04, S5R-09). Setting TZ inside Jest does not move
 * the clock, so a two-zone test proves nothing. Instead, while filmedAt.ts runs, every call that reads the device's
 * zone throws: a zone-less string to Date or Date.parse, Date's number-fields constructor, local getters and setters,
 * getTimezoneOffset, toString and friends, toLocale*String without a timeZone, and Intl.DateTimeFormat without one.
 * An object handed to Date is turned to its primitive first, as Date does. The positive control below calls every
 * patched method and each other way in, so a guard that misses one fails here.
 */
const RealDate = Date;
const RealDateTimeFormat = Intl.DateTimeFormat;
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

class ZoneRead extends Error {}

function refuse(what: string): never {
  throw new ZoneRead(`read the device's zone: ${what}`);
}

const LOCAL = [
  'getFullYear', 'getMonth', 'getDate', 'getDay', 'getHours', 'getMinutes', 'getSeconds', 'getMilliseconds',
  'getTimezoneOffset', 'getYear',
  'setFullYear', 'setMonth', 'setDate', 'setHours', 'setMinutes', 'setSeconds', 'setMilliseconds', 'setYear',
  'toString', 'toDateString', 'toTimeString',
] as const;
const LOCALE = ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'] as const;

// What Date does with an object that is not a Date: its primitive, by Symbol.toPrimitive, then valueOf, then toString.
function primitive(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || value instanceof RealDate) return value;
  const object = value as { [Symbol.toPrimitive]?: (hint: string) => unknown; valueOf?: () => unknown; toString?: () => unknown };
  if (typeof object[Symbol.toPrimitive] === 'function') return object[Symbol.toPrimitive]!('default');
  for (const each of [object.valueOf, object.toString]) {
    if (typeof each !== 'function') continue;
    const result = each.call(object);
    if (typeof result !== 'object' || result === null) return result;
  }
  return value;
}

function underGuard<T>(run: () => T): T {
  const proto = RealDate.prototype as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  for (const name of [...LOCAL, ...LOCALE]) saved.set(name, proto[name]);
  class GuardedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length > 1) refuse('Date(fields)');
      const value = primitive(args[0]);
      if (typeof value === 'string' && !HAS_ZONE.test(value.trim())) refuse(`Date('${value}')`);
      super(...(args as []));
    }
    static parse(text: string): number {
      if (!HAS_ZONE.test(String(text).trim())) refuse(`Date.parse('${text}')`);
      return RealDate.parse(text);
    }
  }
  function GuardedFormat(this: unknown, locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    if (!options?.timeZone) refuse('Intl.DateTimeFormat without timeZone');
    return new RealDateTimeFormat(locales, options);
  }
  for (const name of LOCAL) {
    if (saved.get(name)) proto[name] = () => refuse(name);
  }
  for (const name of LOCALE) {
    const real = saved.get(name) as (this: Date, ...rest: unknown[]) => string;
    proto[name] = function (this: Date, locales?: unknown, options?: Intl.DateTimeFormatOptions) {
      if (!options?.timeZone) refuse(`${name} without timeZone`);
      return real.call(this, locales, options);
    };
  }
  globalThis.Date = GuardedDate as DateConstructor;
  Intl.DateTimeFormat = GuardedFormat as unknown as typeof Intl.DateTimeFormat;
  try {
    return run();
  } finally {
    globalThis.Date = RealDate;
    Intl.DateTimeFormat = RealDateTimeFormat;
    for (const [name, value] of saved) proto[name] = value;
  }
}

const NOW = new RealDate('2027-01-01T00:00:00Z');
const read = (day: string, time: string, now: Date = NOW) => underGuard(() => readFilmedAt(day, time, now));

describe('the zone guard (positive control)', () => {
  test.each<[string, () => unknown]>([
    ["new Date('2026-12-01T18:00')", () => new Date('2026-12-01T18:00')],
    ["Date.parse('2026-12-01T18:00')", () => Date.parse('2026-12-01T18:00')],
    ['new Date(2026, 11, 1)', () => new Date(2026, 11, 1)],
    ['getHours()', () => new Date(0).getHours()],
    ['setHours(1)', () => new Date(0).setHours(1)],
    ['getTimezoneOffset()', () => new Date(0).getTimezoneOffset()],
    ['toString()', () => String(new Date(0))],
    ['toDateString()', () => new Date(0).toDateString()],
    ['toTimeString()', () => new Date(0).toTimeString()],
    ['toLocaleString()', () => new Date(0).toLocaleString()],
    ["toLocaleDateString('en-US')", () => new Date(0).toLocaleDateString('en-US')],
    ["new Intl.DateTimeFormat('en-US')", () => new Intl.DateTimeFormat('en-US')],
    // An object Date turns into a zone-less string: a String object, and one with its own toString.
    ["new Date(new String('2026-12-01T18:00'))", () => new Date(new String('2026-12-01T18:00') as unknown as string)],
    ["new Date({ toString })", () => new Date({ toString: () => '2026-12-01T18:00' } as unknown as string)],
    // Date asks Symbol.toPrimitive before valueOf, and valueOf before toString: each object below hides its zone-less
    // string behind the way Date asks first.
    ['new Date({ [Symbol.toPrimitive], valueOf })', () => new Date({ [Symbol.toPrimitive]: () => '2026-12-01T18:00', valueOf: () => 0 } as unknown as string)],
    ['new Date({ valueOf, toString })', () => new Date({ valueOf: () => '2026-12-01T18:00', toString: () => '2026-12-01T18:00Z' } as unknown as string)],
    // A valueOf that is not a function is passed over, and toString is asked.
    ['new Date({ valueOf: null, toString })', () => new Date({ valueOf: null, toString: () => '2026-12-01T18:00' } as unknown as string)],
  ])('throws on %s', (_name, call) => {
    expect(() => underGuard(call)).toThrow(ZoneRead);
  });

  // Every Date method that reads the device's zone, found from Date itself, not from the guard's own lists.
  const ZONED = Object.getOwnPropertyNames(RealDate.prototype).filter((name) => (/^(get|set)/.test(name) && !name.includes('UTC') && !/^(get|set)Time$/.test(name))
    || /^to(Date|Time)?String$/.test(name) || name.startsWith('toLocale'));
  test('the guard is written for every zone-reading method Date has', () => {
    expect(ZONED.length).toBeGreaterThanOrEqual(24);
    expect([...LOCAL, ...LOCALE]).toEqual(expect.arrayContaining(ZONED));
  });
  test.each(ZONED)('throws on %s, as every zone-reading method does', (name) => {
    expect(() => underGuard(() => (new Date(0) as unknown as Record<string, (...rest: unknown[]) => unknown>)[name]!(1))).toThrow(ZoneRead);
  });

  test('lets the zone-free calls through, and puts everything back', () => {
    const iso = underGuard(() => new Date(Date.UTC(2026, 11, 1, 23)).toISOString());
    expect(iso).toBe('2026-12-01T23:00:00.000Z');
    expect(underGuard(() => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: 'numeric' }).format(new Date(0)))).toBe('12 AM');
    expect(underGuard(() => new Date(0).toLocaleString('en-US', { timeZone: 'UTC' }))).toBe('1/1/1970, 12:00:00 AM');
    expect(Date).toBe(RealDate);
    expect(Intl.DateTimeFormat).toBe(RealDateTimeFormat);
    expect(() => new Date(0).getHours()).not.toThrow();
  });
});

describe('readFilmedAt: the boxes read on the gym clock', () => {
  test.each([
    ['2026-12-01', '18:00', '2026-12-01T23:00:00.000Z'],
    ['2026-07-01', '18:00', '2026-07-01T22:00:00.000Z'],
    ['2026-11-01', '03:00', '2026-11-01T08:00:00.000Z'],
  ])('%s %s is %s', (day, time, instant) => {
    expect(read(day, time)).toEqual({ ok: true, instant });
  });

  test('both empty sends none', () => {
    expect(read('', ' ')).toEqual({ ok: true, instant: null });
  });

  test.each([
    ['2026-03-08', '02:30', 'That time did not happen on that day: the clocks went forward an hour.'],
    ['2026-11-01', '01:30', 'That time happened twice on that day, when the clocks went back an hour. Use a time outside that hour.'],
    ['2026-02-30', '10:00', 'That day or time does not exist.'],
    ['2026-12-01', '24:00', 'That day or time does not exist.'],
    ['2026-12-01', '', 'Fill in both the day and the time it was filmed, or leave both empty.'],
    ['', '18:00', 'Fill in both the day and the time it was filmed, or leave both empty.'],
    ['2026-12-01', '18:00:00', 'The day or the time it was filmed could not be read.'],
    ['12/01/2026', '18:00', 'The day or the time it was filmed could not be read.'],
    ['2026-12-01', '6:00', 'The day or the time it was filmed could not be read.'],
  ])('%s %s is refused', (day, time, reason) => {
    expect(read(day, time)).toEqual({ ok: false, reason });
  });

  test('a time later than now is refused; now itself is not', () => {
    const now = new RealDate('2026-12-01T23:00:00Z');
    expect(read('2026-12-01', '18:01', now)).toEqual({ ok: false, reason: 'That time is later than now.' });
    expect(read('2026-12-01', '18:00', now)).toEqual({ ok: true, instant: '2026-12-01T23:00:00.000Z' });
  });

  test('the edges of both clock changes are read, not refused', () => {
    expect(read('2026-03-08', '01:59')).toEqual({ ok: true, instant: '2026-03-08T06:59:00.000Z' });
    expect(read('2026-03-08', '03:00')).toEqual({ ok: true, instant: '2026-03-08T07:00:00.000Z' });
    expect(read('2026-11-01', '00:59')).toEqual({ ok: true, instant: '2026-11-01T04:59:00.000Z' });
    expect(read('2026-11-01', '02:00')).toEqual({ ok: true, instant: '2026-11-01T07:00:00.000Z' });
  });
});

describe('filmedAtMemory: a file keeps the time it was first sent with', () => {
  const T1 = '2026-12-01T23:00:00.000Z';
  const T2 = '2026-12-02T23:00:00.000Z';

  test('a later send under the id carries the first time; another id its own', () => {
    const memory = filmedAtMemory();
    expect(memory.timeFor('a', T1)).toBe(T1);
    memory.answered('a', 'not_known');
    expect(memory.timeFor('a', T2)).toBe(T1);
    expect(memory.timeFor('b', T2)).toBe(T2);
  });

  test('a first send of none keeps none', () => {
    const memory = filmedAtMemory();
    expect(memory.timeFor('a', null)).toBeNull();
    memory.answered('a', 'stored');
    expect(memory.timeFor('a', T2)).toBeNull();
  });

  test('refusals forget it only while every send was refused', () => {
    const memory = filmedAtMemory();
    memory.timeFor('a', T1);
    memory.answered('a', 'refused');
    expect(memory.timeFor('a', T2)).toBe(T2);
    memory.answered('a', 'refused');
    expect(memory.timeFor('a', T1)).toBe(T1);
  });

  test.each(['stored', 'not_known'] as const)('after %s, no refusal forgets it', (first) => {
    const memory = filmedAtMemory();
    memory.timeFor('a', T1);
    memory.answered('a', first);
    for (let i = 0; i < 3; i += 1) {
      expect(memory.timeFor('a', T2)).toBe(T1);
      memory.answered('a', 'refused');
    }
    expect(memory.timeFor('a', T2)).toBe(T1);
  });

  test('no upload id, nothing kept', () => {
    const memory = filmedAtMemory();
    expect(memory.timeFor(null, T1)).toBe(T1);
    memory.answered(null, 'stored');
    expect(memory.timeFor(null, T2)).toBe(T2);
  });
});

describe('filmedAtMemory: a retry of the same file keeps its time, another file does not', () => {
  const T1 = '2026-12-01T23:00:00.000Z';
  const T2 = '2026-12-02T14:15:00.000Z';
  const one = fileKey(new File(['x'], 'one.mp4', { lastModified: 7 }), 'ath-1');

  test('one file for one athlete: its name, size, date and athlete', () => {
    expect(fileKey(new File(['x'], 'one.mp4', { lastModified: 7 }), 'ath-1')).toBe(one);
    expect(fileKey(new File(['x'], 'two.mp4', { lastModified: 7 }), 'ath-1')).not.toBe(one);
    expect(fileKey(new File(['xy'], 'one.mp4', { lastModified: 7 }), 'ath-1')).not.toBe(one);
    expect(fileKey(new File(['x'], 'one.mp4', { lastModified: 8 }), 'ath-1')).not.toBe(one);
    expect(fileKey(new File(['x'], 'one.mp4', { lastModified: 7 }), 'ath-2')).not.toBe(one);
  });

  test.each(['refused', 'not_known'] as const)('after a send %s, empty boxes give that file its time; another file gets none', (outcome) => {
    const memory = filmedAtMemory();
    memory.retryAfter(one, outcome, T1);
    expect(memory.typedOrRetry(one, null)).toBe(T1);
    expect(memory.typedOrRetry(fileKey(new File(['x'], 'two.mp4', { lastModified: 7 }), 'ath-1'), null)).toBeNull();
  });

  test('a time typed now goes instead, and a stored send keeps nothing for a retry', () => {
    const memory = filmedAtMemory();
    expect(memory.typedOrRetry(one, null)).toBeNull();
    memory.retryAfter(one, 'refused', T1);
    expect(memory.typedOrRetry(one, T2)).toBe(T2);
    memory.retryAfter(one, 'stored', T1);
    expect(memory.typedOrRetry(one, null)).toBeNull();
  });
});

describe('filmedAtLine', () => {
  const T1 = '2026-12-01T23:00:00.000Z';
  const line = (sent: string | null, typed: string | null, saved: boolean) => underGuard(() => filmedAtLine(sent, typed, saved));

  test('names the time sent, in gym time, or says none was sent', () => {
    expect(line(T1, T1, false)).toBe('Filming time sent: December 1, 2026 at 6:00 PM, gym time.');
    expect(line(null, null, true)).toBe('No filming time was sent.');
  });

  test('says when the typed time was not used, and that the stored file was not changed', () => {
    expect(line(T1, '2026-12-02T14:15:00.000Z', true)).toBe(
      'Filming time sent: December 1, 2026 at 6:00 PM, gym time. The time typed now was not used: this file keeps the filming time it was first sent with. The stored file was not changed.',
    );
    // Boxes left empty: nothing was typed, so the line does not say a typed time was set aside.
    expect(line(T1, null, false)).toBe(
      'Filming time sent: December 1, 2026 at 6:00 PM, gym time. No time was typed now: this file keeps the filming time it was first sent with.',
    );
    expect(line(null, T1, false)).toBe(
      'No filming time was sent. The time typed now was not used: this file keeps the filming time it was first sent with, which was none.',
    );
  });
});
