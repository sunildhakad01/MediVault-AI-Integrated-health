// Clinic-local dates and times ↔ instants. Instants are stored as timestamptz;
// what a person sees ("2026-10-02 09:30") is always interpreted in the hospital's
// IANA time zone (default Asia/Kolkata). No hand-written offsets.

export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{1,2}):(\d{2})$/;

/** "09:30" → 570; null for anything else. */
export function hhmmToMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = TIME_RE.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

/** 570 → "09:30"; 1440 → "24:00". */
export function minutesToHhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Validates "YYYY-MM-DD" as a real calendar date. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** A calendar date for a Postgres `date` column (UTC midnight), or null. */
export function toDateOnly(value: unknown): Date | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime())
      ? null
      : new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  if (typeof value !== 'string') return null;
  const head = value.slice(0, 10);
  return isCalendarDate(head) ? new Date(`${head}T00:00:00.000Z`) : null;
}

// One formatter per time zone: constructing one is slow, and this runs for every appointment row and
// slot (22 % of an API replica's main thread under the OPD surge, V7).
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, fmt);
  }
  return fmt;
}

/** Wall-clock parts of an instant in a time zone. */
function partsIn(instant: Date, timeZone: string) {
  const p = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(instant)
      .map((x) => [x.type, x.value]),
  );
  return {
    y: Number(p.year),
    mo: Number(p.month),
    d: Number(p.day),
    h: Number(p.hour),
    mi: Number(p.minute),
    s: Number(p.second),
  };
}

/** Offset (ms) of `timeZone` from UTC at `instant`. */
function offsetMs(instant: Date, timeZone: string): number {
  const p = partsIn(instant, timeZone);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - (instant.getTime() - instant.getUTCMilliseconds());
}

/** "2026-10-02" + 570 minutes in Asia/Kolkata → the corresponding instant. */
export function zonedToInstant(date: string, minutes: number, timeZone = DEFAULT_TIME_ZONE): Date {
  if (!isCalendarDate(date)) throw new RangeError('date must be YYYY-MM-DD');
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) throw new RangeError('minutes must be 0..1440');
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, mo - 1, d, 0, minutes);
  // Two passes settle DST transitions in zones that have them.
  let instant = guess - offsetMs(new Date(guess), timeZone);
  instant = guess - offsetMs(new Date(instant), timeZone);
  return new Date(instant);
}

/** The instant range [start of day, start of next day) for a local calendar date. */
export function localDayRange(date: string, timeZone = DEFAULT_TIME_ZONE): { gte: Date; lt: Date } {
  return { gte: zonedToInstant(date, 0, timeZone), lt: zonedToInstant(date, 1440, timeZone) };
}

/** Local calendar date and minutes-after-midnight of an instant. */
export function instantToZoned(instant: Date, timeZone = DEFAULT_TIME_ZONE): { date: string; minutes: number } {
  const p = partsIn(instant, timeZone);
  return { date: `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`, minutes: p.h * 60 + p.mi };
}
