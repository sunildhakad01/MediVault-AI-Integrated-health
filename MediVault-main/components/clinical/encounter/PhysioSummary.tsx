import * as React from 'react';
import { positiveRedFlags } from '@medivault/clinical-core/forms/physiotherapy';
import { precautionText, RED_FLAG_LABELS, type PrecautionRecord } from '@medivault/clinical-core/physio';
import { usePatientQuery } from '../../../lib/api/query';
import type { Output } from '../../../lib/api/typed';
import { formatDateDMY } from '../../../utils/helpers';

// Physiotherapy dashboard for one patient (brief §7.5 "Progress tracking"): precautions as
// banners on every session, red-flag escalation, and trends over sessions — pain, ROM per
// joint, strength, function and gait, adherence (clinic and patient-reported), goals, the
// body-chart change between the first and the latest chart, and the dropout-risk flag.

export type PhysioSummary = Output<'/v1/physio/patients/{patientId}/summary', 'get'>['data'];

export function Trend({
  points,
  label,
  hollow,
}: {
  points: Array<{ at: unknown; value: number }>;
  label: string;
  hollow?: (i: number) => boolean;
}) {
  if (points.length < 2) return null;
  const w = 180;
  const h = 44;
  const xs = points.map((p) => new Date(String(p.at)).getTime());
  const ys = points.map((p) => p.value);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const sx = (x: number) => (x1 === x0 ? w / 2 : 5 + ((x - x0) / (x1 - x0)) * (w - 10));
  const sy = (y: number) => (y1 === y0 ? h / 2 : h - 5 - ((y - y0) / (y1 - y0)) * (h - 10));
  const d = points
    .map((p, i) => `${i ? 'L' : 'M'}${sx(xs[i] as number).toFixed(1)},${sy(p.value).toFixed(1)}`)
    .join(' ');
  return (
    <svg role="img" aria-label={label} width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="text-teal-700">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" />
      {points.map((p, i) => (
        <circle
          key={i}
          cx={sx(xs[i] as number)}
          cy={sy(p.value)}
          r="2.5"
          fill={hollow?.(i) ? 'white' : 'currentColor'}
          stroke="currentColor"
        />
      ))}
    </svg>
  );
}

const fromTo = (pts: Array<{ value: number }>, unit = '') =>
  pts.length > 1 ? `from ${pts[0]?.value}${unit} to ${pts.at(-1)?.value}${unit}` : `${pts[0]?.value ?? '—'}${unit}`;

/** Precaution and red-flag banners for a physiotherapy encounter. */
export function PhysioBanners({ patientId, values }: { patientId: string; values: Record<string, unknown> }) {
  const q = usePatientQuery(patientId, '/v1/physio/patients/{patientId}/summary', { path: { patientId } });
  const own = Array.isArray(values['physio.precautions'])
    ? (values['physio.precautions'] as Array<Record<string, unknown>>).filter((r) => r.type && r.type !== 'NONE')
    : null;
  const precautions = own
    ? own.map((r) => precautionText(r as unknown as PrecautionRecord))
    : (q.data?.data.precautions ?? []).map((p) => p.text);
  const flags = positiveRedFlags(values);
  const decision = values['physio.redFlagDecision'];
  return (
    <>
      {precautions.length > 0 && (
        <section
          aria-labelledby="precautions-banner"
          className="rounded-xl border-2 border-amber-600 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          <h2 id="precautions-banner" className="font-semibold">
            Precautions
          </h2>
          <ul className="list-disc pl-5">
            {precautions.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>
      )}
      {flags.length > 0 && (!decision || decision === 'REFERRED_HOLD_TREATMENT') && (
        <p role="alert" className="rounded-xl border-2 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900">
          <strong>Red flag:</strong> {flags.map((f) => RED_FLAG_LABELS[f]).join('; ')}.{' '}
          {decision === 'REFERRED_HOLD_TREATMENT'
            ? 'Treatment is on hold pending referral.'
            : 'Consider urgent referral and record your decision — the exercise plan cannot be published until you do.'}
        </p>
      )}
    </>
  );
}

export function PhysioProgressCard({ patientId }: { patientId: string }) {
  const q = usePatientQuery(patientId, '/v1/physio/patients/{patientId}/summary', { path: { patientId } });
  const s = q.data?.data;
  if (!s) return null;
  const pain = s.measures.find((m) => m.code === '72514-3');
  return (
    <section
      aria-labelledby="physio-progress"
      className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
    >
      <h2 id="physio-progress" className="text-base font-semibold text-gray-900">
        Rehabilitation progress
      </h2>
      <p>
        {s.sessions} signed visit{s.sessions === 1 ? '' : 's'}
        {s.plan ? ` · plan version ${s.plan.versionNo}` : ' · no plan yet'}
      </p>
      {s.dropoutRisk && (
        <p className="rounded-lg bg-amber-50 px-2 py-1 font-medium text-amber-900">
          Dropout risk: the planned follow-up was missed
        </p>
      )}
      {pain && (
        <div>
          <p>
            <span className="font-medium">Pain (NPRS): </span>
            {fromTo(pain.points, '/10')}
          </p>
          <Trend points={pain.points} label={`Pain trend ${fromTo(pain.points, ' out of 10')}`} />
        </div>
      )}
      {s.rom.length > 0 && (
        <div>
          <p className="font-medium">Range of motion (active)</p>
          <ul className="space-y-1">
            {s.rom.map((r) => {
              const pts = r.points.map((p) => ({ at: p.at, value: p.active }));
              return (
                <li key={r.key}>
                  {r.label}: {fromTo(pts, '°')}
                  <Trend points={pts} label={`${r.label} trend ${fromTo(pts, ' degrees')}`} />
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {s.strength.length > 0 && (
        <div>
          <p className="font-medium">Strength (MMT)</p>
          <ul>
            {s.strength.map((r) => (
              <li key={r.key}>
                {r.label}: {r.points.map((p) => p.grade).join(' → ')}
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.measures
        .filter((m) => m.code !== '72514-3')
        .map((m) => (
          <div key={m.code}>
            <p>
              <span className="font-medium">{m.label}: </span>
              {fromTo(m.points)} {m.unit}
              {m.points.some((p) => p.source === 'patient-reported') ? ' (patient-reported)' : ''}
            </p>
            <Trend
              points={m.points}
              label={`${m.label} trend ${fromTo(m.points)} ${m.unit}`}
              hollow={(i) => m.points[i]?.source === 'patient-reported'}
            />
          </div>
        ))}
      {s.psfs.length > 0 && (
        <p>
          <span className="font-medium">PSFS average: </span>
          {fromTo(
            s.psfs.map((p) => ({ value: p.average })),
            '/10',
          )}
        </p>
      )}
      {s.goals.length > 0 && (
        <div>
          <p className="font-medium">Goals</p>
          <ul className="list-disc pl-5">
            {s.goals.map((g) => (
              <li key={g.goal}>
                {g.goal}
                {g.targetDate ? ` (by ${formatDateDMY(g.targetDate)})` : ''}
                {g.status ? ` — ${g.status.toLowerCase().replace(/_/g, ' ')}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.chart.changes.length > 0 && s.chart.from !== s.chart.to && (
        <div>
          <p className="font-medium">
            Body chart: {s.chart.from ? formatDateDMY(String(s.chart.from)) : ''} →{' '}
            {s.chart.to ? formatDateDMY(String(s.chart.to)) : ''}
          </p>
          <ul className="list-disc pl-5">
            {s.chart.changes.map((c) => (
              <li key={`${c.site}-${c.finding}`}>
                {c.site}, {c.finding.toLowerCase()}: {c.kind}
                {c.kind === 'changed' ? ` (${c.before ?? '—'} → ${c.after ?? '—'})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p>
        <span className="font-medium">Next visit: </span>
        {s.nextFollowUp ? formatDateDMY(s.nextFollowUp) : 'not planned'}
      </p>
    </section>
  );
}
