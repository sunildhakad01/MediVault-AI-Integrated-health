import * as React from 'react';
import { usePatientQuery } from '../../../lib/api/query';
import type { Output } from '../../../lib/api/typed';
import { formatDateDMY } from '../../../utils/helpers';

// Nutrition dashboard for one patient (brief §7.1 "Dashboard"): weight trend (clinic and
// patient-reported, told apart), BMI with the Asian-Indian band, waist, WHR, current plan
// version, next follow-up and the dropout-risk flag.

export type NutritionSummary = Output<'/v1/nutrition/patients/{patientId}/summary', 'get'>['data'];

/** A small trend line; patient-reported points are drawn hollow. */
export function WeightTrend({ points, label }: { points: NutritionSummary['weights']; label: string }) {
  if (points.length < 2) return null;
  const w = 220;
  const h = 56;
  const xs = points.map((p) => new Date(String(p.at)).getTime());
  const ys = points.map((p) => p.value);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const sx = (x: number) => (x1 === x0 ? w / 2 : 6 + ((x - x0) / (x1 - x0)) * (w - 12));
  const sy = (y: number) => (y1 === y0 ? h / 2 : h - 6 - ((y - y0) / (y1 - y0)) * (h - 12));
  const path = points
    .map((p, i) => `${i ? 'L' : 'M'}${sx(xs[i] as number).toFixed(1)},${sy(p.value).toFixed(1)}`)
    .join(' ');
  return (
    <svg role="img" aria-label={label} width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="text-teal-700">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
      {points.map((p, i) => (
        <circle
          key={i}
          cx={sx(xs[i] as number)}
          cy={sy(p.value)}
          r="3"
          fill={p.source === 'patient-reported' ? 'white' : 'currentColor'}
          stroke="currentColor"
        />
      ))}
    </svg>
  );
}

export function NutritionSummaryCard({ patientId }: { patientId: string }) {
  const q = usePatientQuery(patientId, '/v1/nutrition/patients/{patientId}/summary', { path: { patientId } });
  const s = q.data?.data;
  if (!s) return null;
  const latest = s.latest;
  const first = s.weights[0];
  const last = s.weights.at(-1);
  const trend =
    first && last && s.weights.length > 1
      ? `from ${first.value} kg to ${last.value} kg`
      : 'not enough measurements yet';
  return (
    <section
      aria-labelledby="nutrition-summary"
      className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
    >
      <h2 id="nutrition-summary" className="text-base font-semibold text-gray-900">
        Nutrition
      </h2>
      {s.dropoutRisk && (
        <p className="rounded-lg bg-amber-50 px-2 py-1 font-medium text-amber-900">
          Dropout risk: the planned follow-up was missed
        </p>
      )}
      <p>
        <span className="font-medium">Weight: </span>
        {latest.weightKg !== null ? `${latest.weightKg} kg` : 'not measured'}
        {s.previousWeightKg !== null ? ` (previous ${s.previousWeightKg} kg)` : ''}
      </p>
      <WeightTrend points={s.weights} label={`Weight trend ${trend}`} />
      {s.weights.some((p) => p.source === 'patient-reported') && (
        <p className="text-xs text-gray-700">Hollow points are patient-reported.</p>
      )}
      {latest.bmi !== null && (
        <p>
          <span className="font-medium">BMI: </span>
          {latest.bmi} ({latest.bmiBand ?? '—'}){' '}
          <span className="text-xs text-gray-700">Asian-Indian cut-offs: overweight ≥ 23, obesity ≥ 25</span>
        </p>
      )}
      {latest.waistCm !== null && (
        <p>
          <span className="font-medium">Waist: </span>
          {latest.waistCm} cm{latest.whr !== null ? ` · WHR ${latest.whr}` : ''}
        </p>
      )}
      {s.adherence.length > 0 && (
        <p>
          <span className="font-medium">Adherence (patient-reported): </span>
          {s.adherence.at(-1)?.value}/10
        </p>
      )}
      <p>
        <span className="font-medium">Plan: </span>
        {s.plan
          ? `version ${s.plan.versionNo}${s.plan.publishedAt ? ` · ${formatDateDMY(String(s.plan.publishedAt))}` : ''}`
          : 'none yet'}
      </p>
      <p>
        <span className="font-medium">Next follow-up: </span>
        {s.nextFollowUp ? formatDateDMY(s.nextFollowUp) : 'not planned'}
      </p>
    </section>
  );
}
