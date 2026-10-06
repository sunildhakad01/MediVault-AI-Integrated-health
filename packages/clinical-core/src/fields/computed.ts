import { bmi, BMI } from '../calc/universal.ts';
import {
  ACTIVITY_FACTORS,
  ADJBW,
  BMR_MSJ,
  bmrMsj,
  FLUID_ADULT,
  FLUID_PAEDS,
  fluidAdult,
  fluidPaeds,
  IBW_DEVINE,
  ibwDevine,
  PER_CAPITA_OIL,
  perCapitaOil,
  PROTEIN_TARGET,
  proteinTarget,
  TDEE,
  tdee,
  WHR,
  whr,
  type ActivityLevel,
} from '../calc/nutrition.ts';
import { GAIT_SPEED, gaitSpeed, LSI_PCT, limbSymmetryIndex } from '../calc/physiotherapy.ts';
import {
  areaGrade,
  BSA_PALM,
  bsaPalm,
  EASI,
  easi,
  IHS4,
  MASI,
  masi,
  MMASI,
  mmasi,
  ihs4,
  NAPSI,
  napsi,
  PASI,
  pasi,
  SALT,
  salt,
  SCORAD,
  scorad,
  VASI,
  vasi,
} from '../calc/dermatology.ts';
import type { CalcMeta, CalcResult, Sex } from '../calc/core.ts';
import type { FormDefinition } from './types.ts';

// Computed (P2) field values (brief §7.0.8): calculated from the entered values and patient
// facts, stored with the calculator id, version and inputs, never typed in. The browser and
// the API run this same code, so the screen shows what will be signed.

export interface ComputeFacts {
  sex: Sex | null;
  ageYears: number | null;
}
export interface ComputedValue {
  value: number;
  calcId: string;
  calcVersion: number;
  inputs: Record<string, number | string>;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v: number, dp: number) => Math.round(v * 10 ** dp) / 10 ** dp;
const result = (
  r: CalcResult<number>,
  meta: CalcMeta,
  dp: number,
  inputs: ComputedValue['inputs'],
): ComputedValue | null =>
  r.ok ? { value: round(r.value, dp), calcId: meta.id, calcVersion: meta.version, inputs } : null;

type AreaKey = 'head' | 'upperLimbs' | 'trunk' | 'lowerLimbs';
const AREA_KEYS: Record<string, AreaKey> = {
  HEAD: 'head',
  UPPER_LIMBS: 'upperLimbs',
  TRUNK: 'trunk',
  LOWER_LIMBS: 'lowerLimbs',
};
/** A four-area grading grid (PASI / EASI) as calculator input: every area present, area % → grade 0–6. */
function fourAreas(rows: unknown, cols: readonly string[]): Record<AreaKey, Record<string, number>> | null {
  if (!Array.isArray(rows) || rows.length !== 4) return null;
  const out: Partial<Record<AreaKey, Record<string, number>>> = {};
  for (const r of rows as Array<Record<string, unknown>>) {
    const k = AREA_KEYS[String(r.area)];
    const g = areaGrade(r.areaPct as number);
    if (!k || out[k] || !g.ok) return null;
    const row: Record<string, number> = { area: g.value };
    for (const c of cols) {
      if (typeof r[c] !== 'number') return null;
      row[c] = r[c] as number;
    }
    out[k] = row;
  }
  return out as Record<AreaKey, Record<string, number>>;
}

export function computeValues(
  form: FormDefinition,
  values: Readonly<Record<string, unknown>>,
  facts: ComputeFacts = { sex: null, ageYears: null },
): Record<string, ComputedValue> {
  const w = num(values['vitals.weight']);
  const h = num(values['vitals.height']);
  const { sex, ageYears: age } = facts;
  const out: Record<string, ComputedValue> = {};
  const bmrOf = () => (w !== null && h !== null && age !== null && sex ? bmrMsj(w, h, age, sex) : null);

  for (const f of form.fields) {
    let c: ComputedValue | null = null;
    switch (f.computed) {
      case 'bmi':
        if (w !== null && h !== null) c = result(bmi(w, h), BMI, 1, { weightKg: w, heightCm: h });
        break;
      case 'whr': {
        const waist = num(values['nutrition.waist']);
        const hip = num(values['nutrition.hip']);
        if (waist !== null && hip !== null && sex) {
          const r = whr(waist, hip, sex);
          if (r.ok)
            c = {
              value: round(r.value.ratio, 2),
              calcId: WHR.id,
              calcVersion: WHR.version,
              inputs: { waistCm: waist, hipCm: hip, sex },
            };
        }
        break;
      }
      case 'per_capita_oil': {
        const oil = num(values['nutrition.oilLitresPerMonth']);
        const size = num(values['nutrition.householdSize']);
        if (oil !== null && size !== null)
          c = result(perCapitaOil(oil, size), PER_CAPITA_OIL, 0, { litresPerMonth: oil, householdSize: size });
        break;
      }
      case 'bmr_msj': {
        const r = bmrOf();
        if (r && w !== null && h !== null && age !== null && sex)
          c = result(r, BMR_MSJ, 0, { weightKg: w, heightCm: h, ageYears: age, sex });
        break;
      }
      case 'tdee': {
        const r = bmrOf();
        const activity = values['nutrition.activityLevel'];
        if (r?.ok && typeof activity === 'string' && Object.hasOwn(ACTIVITY_FACTORS, activity))
          c = result(tdee(r.value, activity as ActivityLevel), TDEE, 0, { bmrKcal: round(r.value, 0), activity });
        break;
      }
      case 'ibw_devine':
        if (h !== null && sex) c = result(ibwDevine(h, sex), IBW_DEVINE, 1, { heightCm: h, sex });
        break;
      case 'adjbw': {
        // Used only when BMI ≥ 30 (§8.2).
        const b = w !== null && h !== null ? bmi(w, h) : null;
        const i = h !== null && sex ? ibwDevine(h, sex) : null;
        if (b?.ok && b.value >= 30 && i?.ok && w !== null)
          c = {
            value: round(i.value + 0.4 * (w - i.value), 1),
            calcId: ADJBW.id,
            calcVersion: ADJBW.version,
            inputs: { ibwKg: round(i.value, 1), weightKg: w },
          };
        break;
      }
      case 'protein_target': {
        const g = num(values['nutrition.proteinGPerKg']) ?? 0.83;
        if (w !== null && h !== null && sex) {
          const r = proteinTarget({ weightKg: w, heightCm: h, sex, gPerKg: g });
          if (r.ok)
            c = {
              value: round(r.value.grams, 0),
              calcId: PROTEIN_TARGET.id,
              calcVersion: PROTEIN_TARGET.version,
              inputs: { gPerKg: g, basis: r.value.basis, basisKg: round(r.value.basisKg, 1) },
            };
        }
        break;
      }
      case 'fluid':
        if (w !== null && age !== null)
          c =
            age >= 18
              ? result(fluidAdult(w, age), FLUID_ADULT, 0, { weightKg: w, ageYears: age })
              : result(fluidPaeds(w), FLUID_PAEDS, 0, { weightKg: w });
        break;
      case 'gait_speed': {
        const d = num(values['physio.tenMwtDistance']);
        const t = num(values['physio.tenMwtTime']);
        if (d !== null && t !== null) c = result(gaitSpeed(d, t), GAIT_SPEED, 2, { distanceM: d, timeS: t });
        break;
      }
      case 'lsi_pct': {
        // Grip: involved ÷ uninvolved, the involved side recorded by the clinician.
        const side = values['physio.involvedSide'];
        const l = num(values['physio.gripLeft']);
        const r = num(values['physio.gripRight']);
        if ((side === 'LEFT' || side === 'RIGHT') && l !== null && r !== null) {
          const [inv, uninv] = side === 'LEFT' ? [l, r] : [r, l];
          c = result(limbSymmetryIndex(inv, uninv), LSI_PCT, 0, {
            involvedSide: side,
            involvedKg: inv,
            uninvolvedKg: uninv,
          });
        }
        break;
      }
      case 'pasi': {
        const g = fourAreas(values['derm.pasiGrid'], ['erythema', 'induration', 'desquamation']);
        if (g) c = result(pasi(g as never), PASI, 1, { grid: JSON.stringify(g) });
        break;
      }
      case 'easi': {
        const g = fourAreas(values['derm.easiGrid'], ['erythema', 'oedema', 'excoriation', 'lichenification']);
        if (g && age !== null) c = result(easi(age, g as never), EASI, 1, { ageYears: age, grid: JSON.stringify(g) });
        break;
      }
      case 'scorad': {
        const intensity = ['Erythema', 'Oedema', 'Oozing', 'Excoriation', 'Lichenification', 'Dryness'].map((n) =>
          num(values[`derm.scorad${n}`]),
        );
        const extent = num(values['derm.scoradExtent']);
        const itch = num(values['derm.scoradItch']);
        const sleep = num(values['derm.scoradSleep']);
        if (extent !== null && itch !== null && sleep !== null && intensity.every((x) => x !== null))
          c = result(
            scorad({ bsaPercent: extent, intensity: intensity as number[], itchVas: itch, sleeplessnessVas: sleep }),
            SCORAD,
            1,
            {
              bsaPercent: extent,
              intensity: (intensity as number[]).join(','),
              itchVas: itch,
              sleeplessnessVas: sleep,
            },
          );
        break;
      }
      case 'bsa_palm': {
        const palms = num(values['derm.bsaPalms']);
        if (palms !== null) c = result(bsaPalm(palms), BSA_PALM, 1, { palms });
        break;
      }
      case 'ihs4': {
        const [n, a, t] = ['derm.ihs4Nodules', 'derm.ihs4Abscesses', 'derm.ihs4Tunnels'].map((k) => num(values[k]));
        if (n != null && a != null && t != null) {
          const r = ihs4(n, a, t);
          if (r.ok)
            c = {
              value: r.value.score,
              calcId: IHS4.id,
              calcVersion: IHS4.version,
              inputs: { nodules: n, abscesses: a, drainingTunnels: t },
            };
        }
        break;
      }
      case 'salt': {
        const [v, rr, l, po] = ['Vertex', 'Right', 'Left', 'Posterior'].map((q) => num(values[`derm.salt${q}`]));
        if (v != null && rr != null && l != null && po != null)
          c = result(salt({ vertex: v, right: rr, left: l, posterior: po }), SALT, 1, {
            vertex: v,
            right: rr,
            left: l,
            posterior: po,
          });
        break;
      }
      case 'napsi': {
        const rows = values['derm.napsiGrid'];
        if (Array.isArray(rows) && rows.length)
          c = result(napsi(rows as Array<{ matrix: number; bed: number }>), NAPSI, 0, { nails: rows.length });
        break;
      }
      case 'vasi': {
        const rows = values['derm.vasiGrid'];
        if (Array.isArray(rows) && rows.length) {
          const regions = (rows as Array<Record<string, unknown>>).map((r) => ({
            handUnits: r.handUnits as number,
            depigmentation: Number(r.depigmentation),
          }));
          c = result(vasi(regions), VASI, 2, { regions: JSON.stringify(regions) });
        }
        break;
      }
      case 'masi':
      case 'mmasi': {
        const withH = f.computed === 'masi';
        const grid: Record<string, Record<string, number>> = {};
        let complete = true;
        for (const [k, key] of [
          ['Forehead', 'forehead'],
          ['RightMalar', 'rightMalar'],
          ['LeftMalar', 'leftMalar'],
          ['Chin', 'chin'],
        ] as const) {
          const area = num(values[`derm.masi${k}Area`]);
          const dark = num(values[`derm.masi${k}Darkness`]);
          const hom = num(values[`derm.masi${k}Homogeneity`]);
          if (area === null || dark === null || (withH && hom === null)) complete = false;
          else grid[key] = { area, darkness: dark, ...(withH && { homogeneity: hom as number }) };
        }
        if (complete)
          c = withH
            ? result(masi(grid as never), MASI, 1, { grid: JSON.stringify(grid) })
            : result(mmasi(grid as never), MMASI, 1, { grid: JSON.stringify(grid) });
        break;
      }
      default:
        break;
    }
    if (c) out[f.id] = c;
  }
  return out;
}
