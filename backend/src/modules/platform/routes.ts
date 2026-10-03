// /api/v1/platform — platform-administrator views. Platform administrators
// administer tenants, not patients (§3.4): everything here is an aggregate read
// through a SECURITY DEFINER function, never invoice or appointment rows.
import { z } from 'zod';
import { guardedRouter } from '../../platform/http/policy.ts';
import { DateOnly, route } from '../../platform/http/route.ts';
import { badRequest } from '../../platform/http/errors.ts';

export const platformRouter = guardedRouter('backend/src/modules/platform/routes.ts');

const IST_OFFSET_MS = 5.5 * 3_600_000;
/** Today's date in India (all platform reporting days are IST days). */
const istToday = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const istStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS);

route(platformRouter, {
  method: 'GET',
  path: '/revenue',
  summary: 'Paid-invoice totals (paise) for today, the last 7 days, this month and a chosen range — aggregates only',
  action: 'platform.read',
  resource: 'none',
  query: z.strictObject({ from: DateOnly.optional(), to: DateOnly.optional() }),
  response: z.object({
    todayPaise: z.number().int(),
    last7DaysPaise: z.number().int(),
    monthPaise: z.number().int(),
    range: z.object({
      from: z.string(),
      to: z.string(),
      totalPaise: z.number().int(),
      invoices: z.number().int(),
      byDay: z.array(z.object({ day: z.string(), paidPaise: z.number().int(), invoices: z.number().int() })),
      byHospital: z.array(
        z.object({ hospitalId: z.string(), paidPaise: z.number().int(), invoices: z.number().int() }),
      ),
      byDoctor: z.array(
        z.object({ doctorId: z.string().nullable(), paidPaise: z.number().int(), invoices: z.number().int() }),
      ),
    }),
  }),
  handler: async ({ db, query }) => {
    const today = istToday();
    const monthStart = `${today.slice(0, 8)}01`;
    const from = query.from ?? (monthStart < addDays(today, -6) ? monthStart : addDays(today, -6));
    const to = query.to ?? today;
    if (from > to) throw badRequest('from must not be after to');
    if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) throw badRequest('At most one year at a time');
    const earliest = [from, monthStart, addDays(today, -6)].sort()[0] as string;

    const rows = await db.$queryRaw<
      Array<{ hospital_id: string; doctor_id: string | null; day: Date; paid_paise: bigint; invoices: bigint }>
    >`
      SELECT hospital_id, doctor_id, day, paid_paise, invoices FROM mv_platform_revenue(${istStart(earliest)}, ${istStart(addDays(to > today ? to : today, 1))})`;
    const dayOf = (r: { day: Date }) => r.day.toISOString().slice(0, 10);
    const sumWhere = (pred: (d: string) => boolean) =>
      rows.filter((r) => pred(dayOf(r))).reduce((s, r) => s + Number(r.paid_paise), 0);

    const inRange = rows.filter((r) => dayOf(r) >= from && dayOf(r) <= to);
    const byDay = new Map<string, { paidPaise: number; invoices: number }>();
    const byHospital = new Map<string, { paidPaise: number; invoices: number }>();
    const byDoctor = new Map<string | null, { paidPaise: number; invoices: number }>();
    for (const r of inRange) {
      for (const [m, k] of [
        [byDay, dayOf(r)],
        [byHospital, r.hospital_id],
        [byDoctor, r.doctor_id],
      ] as const) {
        const mm = m as Map<string | null, { paidPaise: number; invoices: number }>;
        const g = mm.get(k) ?? { paidPaise: 0, invoices: 0 };
        g.paidPaise += Number(r.paid_paise);
        g.invoices += Number(r.invoices);
        mm.set(k, g);
      }
    }
    return {
      todayPaise: sumWhere((d) => d === today),
      last7DaysPaise: sumWhere((d) => d >= addDays(today, -6) && d <= today),
      monthPaise: sumWhere((d) => d >= monthStart && d <= today),
      range: {
        from,
        to,
        totalPaise: inRange.reduce((s, r) => s + Number(r.paid_paise), 0),
        invoices: inRange.reduce((s, r) => s + Number(r.invoices), 0),
        byDay: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, g]) => ({ day, ...g })),
        byHospital: [...byHospital.entries()]
          .sort((a, b) => b[1].paidPaise - a[1].paidPaise)
          .map(([hospitalId, g]) => ({ hospitalId, ...g })),
        byDoctor: [...byDoctor.entries()]
          .sort((a, b) => b[1].paidPaise - a[1].paidPaise)
          .map(([doctorId, g]) => ({ doctorId, ...g })),
      },
    };
  },
});
