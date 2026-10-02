import { describe, test, expect } from 'vitest';
import {
  hhmmToMinutes,
  minutesToHhmm,
  isCalendarDate,
  toDateOnly,
  zonedToInstant,
  localDayRange,
  instantToZoned,
} from '../../src/platform/time/zoned.ts';
import { rupeesToPaise, paiseToRupees, gstPaise, formatInr } from '../../src/platform/money/paise.ts';

describe('zoned time', () => {
  test('HH:MM ↔ minutes', () => {
    expect(hhmmToMinutes('09:30')).toBe(570);
    expect(hhmmToMinutes('9:05')).toBe(545);
    expect(hhmmToMinutes('24:00')).toBeNull();
    expect(hhmmToMinutes('12:60')).toBeNull();
    expect(hhmmToMinutes(930)).toBeNull();
    expect(minutesToHhmm(570)).toBe('09:30');
    expect(minutesToHhmm(1440)).toBe('24:00');
  });

  test('calendar dates are validated, not coerced', () => {
    expect(isCalendarDate('2026-02-28')).toBe(true);
    expect(isCalendarDate('2026-02-29')).toBe(false);
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('02/10/2026')).toBe(false);
    expect(toDateOnly('2026-10-02T18:30:00Z')?.toISOString()).toBe('2026-10-02T00:00:00.000Z');
    expect(toDateOnly('not a date')).toBeNull();
    expect(toDateOnly(undefined)).toBeNull();
  });

  test('IST wall clock → instant (UTC+05:30, no DST)', () => {
    expect(zonedToInstant('2026-10-02', 570).toISOString()).toBe('2026-10-02T04:00:00.000Z');
    expect(zonedToInstant('2026-10-02', 0).toISOString()).toBe('2026-10-01T18:30:00.000Z');
  });

  test('DST zone: New York spring-forward and fall-back', () => {
    // 2026-03-08 is EST until 02:00, then EDT. 09:00 local is EDT (UTC-4).
    expect(zonedToInstant('2026-03-08', 540, 'America/New_York').toISOString()).toBe('2026-03-08T13:00:00.000Z');
    // 2026-11-01 09:00 local is EST (UTC-5).
    expect(zonedToInstant('2026-11-01', 540, 'America/New_York').toISOString()).toBe('2026-11-01T14:00:00.000Z');
  });

  test('local day range and round trip', () => {
    const r = localDayRange('2026-10-02');
    expect(r.gte.toISOString()).toBe('2026-10-01T18:30:00.000Z');
    expect(r.lt.toISOString()).toBe('2026-10-02T18:30:00.000Z');
    expect(instantToZoned(new Date('2026-10-02T04:00:00.000Z'))).toEqual({ date: '2026-10-02', minutes: 570 });
    expect(instantToZoned(new Date('2026-10-01T18:30:00.000Z'))).toEqual({ date: '2026-10-02', minutes: 0 });
  });

  test('invalid input throws', () => {
    expect(() => zonedToInstant('2026-13-01', 0)).toThrow(RangeError);
    expect(() => zonedToInstant('2026-10-02', 1441)).toThrow(RangeError);
  });
});

describe('paise', () => {
  test('rupees → paise without floating-point drift', () => {
    expect(rupeesToPaise('499.5')).toBe(49950);
    expect(rupeesToPaise('0.30')).toBe(30);
    expect(rupeesToPaise(1947)).toBe(194700);
    expect(rupeesToPaise('1.005')).toBeNull();
    expect(rupeesToPaise(-1)).toBeNull();
    expect(rupeesToPaise('abc')).toBeNull();
    expect(rupeesToPaise(null)).toBeNull();
  });

  test('GST in basis points, half-up', () => {
    expect(gstPaise(165000, 1800)).toBe(29700);
    expect(gstPaise(1, 1800)).toBe(0);
    expect(gstPaise(3, 1800)).toBe(1); // 0.54 paise rounds up
    expect(() => gstPaise(-1, 1800)).toThrow(RangeError);
    expect(() => gstPaise(100, 10001)).toThrow(RangeError);
  });

  test('display helpers', () => {
    expect(paiseToRupees(194700)).toBe(1947);
    expect(paiseToRupees(null)).toBeNull();
    expect(formatInr(12345650)).toBe('₹1,23,456.50');
  });
});
