import { all, any, eq, type Rule } from '../fields/rules.ts';

// Dental history (brief §7.3): pain characterisation, the space-infection escalation, the
// Indian habit module (smokeless tobacco by product, areca nut, betel quid, bidi, cigarettes,
// reverse smoking, alcohol) that makes the oral cancer / OSMF screen mandatory, and medical
// flags whose procedural consequences are surfaced as banners. Deterministic; never AI.

export const HABIT_PRODUCTS = [
  'KHAINI',
  'GUTKHA',
  'ZARDA',
  'MAWA',
  'PAN_MASALA',
  'ARECA_NUT',
  'BETEL_QUID_WITH_TOBACCO',
  'BETEL_QUID_WITHOUT_TOBACCO',
  'BIDI',
  'CIGARETTES',
  'REVERSE_SMOKING',
  'ALCOHOL',
  'OTHER',
] as const;
export const HABIT_STATUS = ['CURRENT', 'PAST'] as const;
/** Smokeless / chewed products: quid site and retention time apply. */
export const CHEWED_PRODUCTS: readonly string[] = [
  'KHAINI',
  'GUTKHA',
  'ZARDA',
  'MAWA',
  'PAN_MASALA',
  'ARECA_NUT',
  'BETEL_QUID_WITH_TOBACCO',
  'BETEL_QUID_WITHOUT_TOBACCO',
];

export const MUCOSAL_REGIONS = [
  'BUCCAL_MUCOSA',
  'LABIAL_MUCOSA',
  'TONGUE_DORSUM',
  'TONGUE_LATERAL',
  'TONGUE_VENTRAL',
  'FLOOR_OF_MOUTH',
  'HARD_PALATE',
  'SOFT_PALATE',
  'GINGIVA_ALVEOLUS',
  'RETROMOLAR',
  'LIPS',
  'OROPHARYNX',
] as const;
export const UNPAIRED_MUCOSA: readonly string[] = [
  'LABIAL_MUCOSA',
  'TONGUE_DORSUM',
  'TONGUE_VENTRAL',
  'FLOOR_OF_MOUTH',
  'HARD_PALATE',
  'SOFT_PALATE',
  'LIPS',
  'OROPHARYNX',
];
export const MUCOSAL_FINDINGS = [
  'LEUKOPLAKIA',
  'ERYTHROPLAKIA',
  'ULCER',
  'GROWTH',
  'SUBMUCOUS_FIBROSIS',
  'LICHENOID',
  'TOBACCO_POUCH_KERATOSIS',
  'OTHER',
] as const;

export const STORAGE_MEDIA = ['MILK', 'HBSS', 'SALIVA', 'SALINE', 'DRY', 'OTHER'] as const;
export const ANTIRESORPTIVES = ['ORAL_BISPHOSPHONATE', 'IV_BISPHOSPHONATE', 'DENOSUMAB'] as const;

/** Swelling with trismus or difficulty swallowing: possible spreading (fascial space) infection. */
export const SPACE_INFECTION: Rule = all(
  eq('dental.swelling', 'YES'),
  any(eq('dental.trismus', 'YES'), eq('dental.dysphagia', 'YES')),
);
export const HABITS_POSITIVE: Rule = eq('dental.habitsScreen', 'PRESENT');

export interface DentalAlert {
  code:
    | 'SPACE_INFECTION'
    | 'RECENT_CARDIAC_EVENT'
    | 'INR_HIGH'
    | 'MRONJ_RISK'
    | 'ORN_RISK'
    | 'IE_PROPHYLAXIS'
    | 'PREGNANCY'
    | 'LA_ALLERGY';
  severity: 'urgent' | 'warning' | 'info';
  message: string;
}

const DAY = 86_400_000;

/** Banners from the recorded history (§7.3); `today` is YYYY-MM-DD. */
export function dentalAlerts(v: Readonly<Record<string, unknown>>, today: string): DentalAlert[] {
  const out: DentalAlert[] = [];
  if (v['dental.swelling'] === 'YES' && (v['dental.trismus'] === 'YES' || v['dental.dysphagia'] === 'YES'))
    out.push({
      code: 'SPACE_INFECTION',
      severity: 'urgent',
      message:
        'Swelling with trismus or difficulty swallowing: possible spreading (fascial space) infection — escalate today and record the action taken',
    });
  const when = v['dental.cardiacEventDate'];
  if (
    v['dental.cardiacEvent'] === 'YES' &&
    typeof when === 'string' &&
    Date.parse(today) - Date.parse(when) < 183 * DAY &&
    Date.parse(when) <= Date.parse(today)
  )
    out.push({
      code: 'RECENT_CARDIAC_EVENT',
      severity: 'warning',
      message: 'Myocardial infarction or coronary stent within the last 6 months — elective surgery warning',
    });
  const inr = v['dental.inr'];
  if (v['dental.anticoagulant'] === 'YES' && typeof inr === 'number' && inr > 3.5)
    out.push({ code: 'INR_HIGH', severity: 'warning', message: `INR ${inr} (above 3.5) — extraction warning` });
  if (v['dental.antiresorptive'] === 'YES')
    out.push({
      code: 'MRONJ_RISK',
      severity: 'warning',
      message: 'Bisphosphonate or denosumab therapy — risk of medication-related osteonecrosis of the jaw (MRONJ)',
    });
  if (v['dental.radiotherapy'] === 'YES')
    out.push({
      code: 'ORN_RISK',
      severity: 'warning',
      message: 'Head and neck radiotherapy — risk of osteoradionecrosis (ORN)',
    });
  if (v['dental.ieProphylaxis'] === 'YES')
    out.push({
      code: 'IE_PROPHYLAXIS',
      severity: 'warning',
      message: 'Infective endocarditis prophylaxis is indicated — check before invasive procedures',
    });
  if (v['dental.pregnant'] === 'YES')
    out.push({
      code: 'PREGNANCY',
      severity: 'info',
      message: `Pregnant${typeof v['dental.trimester'] === 'string' ? `, ${String(v['dental.trimester']).toLowerCase()} trimester` : ''}`,
    });
  if (v['dental.laAllergy'] === 'YES')
    out.push({ code: 'LA_ALLERGY', severity: 'warning', message: 'Local anaesthetic allergy recorded' });
  return out;
}
