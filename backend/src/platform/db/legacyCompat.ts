// TEMPORARY read-side adapter (delete in Phase 5): the Phase 2 schema stores money
// in paise and appointment times as instants, but the current web app still reads
// the old JSON fields. These computed fields reproduce them on every query result
// so the UI keeps working until the Phase 5 output schemas and the Phase 8 data
// layer replace them. Never use these fields in new code or in writes.
import { Prisma } from '@prisma/client';
import { paiseToRupees } from '../money/paise.ts';
import { DEFAULT_TIME_ZONE, instantToZoned, minutesToHhmm } from '../time/zoned.ts';

const day = (d: Date) => instantToZoned(d, DEFAULT_TIME_ZONE).date;
const time = (d: Date) => minutesToHhmm(instantToZoned(d, DEFAULT_TIME_ZONE).minutes);

export const legacyCompat = Prisma.defineExtension({
  name: 'legacy-compat',
  result: {
    appointment: {
      appointmentDate: { needs: { startsAt: true }, compute: (a) => day(a.startsAt) },
      slotStart: { needs: { startsAt: true }, compute: (a) => time(a.startsAt) },
      slotEnd: { needs: { endsAt: true }, compute: (a) => time(a.endsAt) },
    },
    doctor: {
      consultationFee: { needs: { consultationFeePaise: true }, compute: (d) => paiseToRupees(d.consultationFeePaise) },
    },
    doctorInvite: {
      consultationFee: { needs: { consultationFeePaise: true }, compute: (d) => paiseToRupees(d.consultationFeePaise) },
    },
    invoice: {
      subtotal: { needs: { subtotalPaise: true }, compute: (i) => paiseToRupees(i.subtotalPaise) },
      gstAmount: { needs: { gstAmountPaise: true }, compute: (i) => paiseToRupees(i.gstAmountPaise) },
      totalAmount: { needs: { totalPaise: true }, compute: (i) => paiseToRupees(i.totalPaise) },
      gstPercent: { needs: { gstRateBp: true }, compute: (i) => i.gstRateBp / 100 },
    },
    insuranceClaim: {
      claimAmount: { needs: { claimAmountPaise: true }, compute: (c) => paiseToRupees(c.claimAmountPaise) },
      approvedAmount: { needs: { approvedAmountPaise: true }, compute: (c) => paiseToRupees(c.approvedAmountPaise) },
    },
    pharmacyItem: {
      unitPrice: { needs: { unitPricePaise: true }, compute: (p) => paiseToRupees(p.unitPricePaise) },
    },
    doctorAvailability: {
      startTime: { needs: { startMinute: true }, compute: (a) => minutesToHhmm(a.startMinute) },
      endTime: { needs: { endMinute: true }, compute: (a) => minutesToHhmm(a.endMinute) },
    },
    hospitalStaff: {
      shiftStart: {
        needs: { shiftStartMinute: true },
        compute: (s) => (s.shiftStartMinute === null ? null : minutesToHhmm(s.shiftStartMinute)),
      },
      shiftEnd: {
        needs: { shiftEndMinute: true },
        compute: (s) => (s.shiftEndMinute === null ? null : minutesToHhmm(s.shiftEndMinute)),
      },
    },
  },
});
