// Search query classification (brief §7.0.11): what a typed query most likely is.
import { isIcd10Shape } from '@medivault/clinical-core/fields';

export const MATCHED = ['mrn', 'phone', 'abha', 'appointment_date', 'diagnosis', 'name', 'workspace'] as const;
export type Matched = (typeof MATCHED)[number];

/** +91XXXXXXXXXX from a typed Indian mobile number, else null. */
export function normalisePhone(q: string): string | null {
  if (!/^[+\d\s()-]+$/.test(q)) return null;
  const d = q.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  if (/^0[6-9]\d{9}$/.test(d)) return `+91${d.slice(1)}`;
  return null;
}

/** What kind of query this is; name search is the fallback. */
export function classify(raw: string): { kind: Exclude<Matched, 'workspace'>; value: string } {
  const q = raw.trim();
  if (/^MV-[0-9A-HJKMNP-TV-Z]{10}$/i.test(q)) return { kind: 'mrn', value: q.toUpperCase() };
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) return { kind: 'appointment_date', value: q };
  const abhaDigits = q.replace(/[\s-]/g, '');
  if (/^\d{14}$/.test(abhaDigits)) return { kind: 'abha', value: abhaDigits };
  if (/^[a-z0-9._]+@(abdm|sbx)$/i.test(q)) return { kind: 'abha', value: q.toLowerCase() };
  const phone = normalisePhone(q);
  if (phone) return { kind: 'phone', value: phone };
  if (isIcd10Shape(q.toUpperCase())) return { kind: 'diagnosis', value: q.toUpperCase() };
  return { kind: 'name', value: q };
}
