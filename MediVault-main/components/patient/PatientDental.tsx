import * as React from 'react';
import { useTranslations } from 'next-intl';
import { toothName } from '@medivault/clinical-core/dental';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { formatDateDMY } from '../../utils/helpers';

// The patient's own dental page (brief §7.3 "Patient portal"): the treatment plan (planned items
// by tooth, each tooth named in words), a simple summary of the chart, the latest dental
// prescription with its post-operative, diet and oral-hygiene instructions, and the next visit.

const UPPER = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
const LOWER = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
const UPPER_PRIMARY = [55, 54, 53, 52, 51, 61, 62, 63, 64, 65];
const LOWER_PRIMARY = [85, 84, 83, 82, 81, 71, 72, 73, 74, 75];

export default function PatientDental() {
  const t = useTranslations('dental');
  const q = useApiQuery('/v1/dental/me');
  if (q.isPending) return <Skeleton lines={8} />;
  if (q.isError)
    return <ErrorState message={t('failed')} requestId={requestIdOf(q.error)} onRetry={() => q.refetch()} />;
  const me = q.data.data;
  const marks = new Map((me.chart?.teeth ?? []).map((x) => [x.tooth, x]));
  const rows =
    me.chart?.dentition === 'PRIMARY'
      ? [UPPER_PRIMARY, LOWER_PRIMARY]
      : me.chart?.dentition === 'MIXED'
        ? [UPPER, UPPER_PRIMARY, LOWER_PRIMARY, LOWER]
        : [UPPER, LOWER];

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold text-gray-900">{t('title')}</h1>

      <section aria-labelledby="plan" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="plan" className="text-lg font-semibold text-gray-900">
          {t('plan')}
        </h2>
        {me.plan.length === 0 ? (
          <p className="text-gray-700">{t('noPlan')}</p>
        ) : (
          <ul className="space-y-1">
            {me.plan.map((p, i) => (
              <li key={i}>
                <span className="font-medium">{t('tooth', { n: p.tooth, name: toothName(p.tooth) ?? '' })}</span>:{' '}
                {p.text.replace(' (planned)', '')}
              </li>
            ))}
          </ul>
        )}
      </section>

      {me.chart && (
        <section aria-labelledby="chart" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
          <h2 id="chart" className="text-lg font-semibold text-gray-900">
            {t('chart', { date: formatDateDMY(String(me.chart.at)) })}
          </h2>
          <p className="text-gray-700">{t('chartHelp')}</p>
          {/* Focusable so the chart can be scrolled sideways with the keyboard on a small screen. */}
          <div
            className="space-y-1 overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be keyboard-reachable
            tabIndex={0}
            role="region"
            aria-label={t('chartRegion')}
          >
            {rows.map((row, r) => (
              <ol key={r} className={`flex gap-0.5 ${r === rows.length / 2 ? 'border-t-2 border-gray-400 pt-1' : ''}`}>
                {row.map((fdi) => {
                  const m = marks.get(fdi);
                  const words = m
                    ? t('marks', { planned: m.planned, completed: m.completed, existing: m.existing })
                    : t('nothing');
                  return (
                    <li
                      key={fdi}
                      aria-label={`${t('tooth', { n: fdi, name: toothName(fdi) ?? '' })}: ${words}`}
                      className={`flex h-10 min-w-[2.25rem] flex-col items-center justify-center rounded border text-xs ${
                        m?.planned
                          ? 'border-red-700 bg-red-50 font-bold text-red-900'
                          : m
                            ? 'border-blue-700 bg-blue-50 text-blue-900'
                            : 'border-gray-300 text-gray-700'
                      }`}
                    >
                      <span aria-hidden="true">{fdi}</span>
                      <span aria-hidden="true">{m?.planned ? '●' : m ? '○' : ''}</span>
                    </li>
                  );
                })}
              </ol>
            ))}
          </div>
          <p className="text-xs text-gray-700">{t('legend')}</p>
        </section>
      )}

      {!me.prescription ? (
        <EmptyState title={t('noRx')} />
      ) : (
        <section aria-labelledby="rx" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
          <h2 id="rx" className="text-lg font-semibold text-gray-900">
            {t('rx', { date: formatDateDMY(String(me.prescription.issuedAt)) })}
          </h2>
          {me.prescription.procedures.length > 0 && (
            <p>
              {t('done')}: {me.prescription.procedures.join('; ')}
            </p>
          )}
          {me.prescription.medicines.length > 0 && (
            <ul className="space-y-1">
              {me.prescription.medicines.map((m, i) => (
                <li key={i} className="rounded-xl border border-gray-200 p-2">
                  <p className="font-medium text-gray-900">{m.medicine}</p>
                  <p>
                    {[m.how, m.duration].filter(Boolean).join(' · ')}
                    {m.instructions ? ` · ${m.instructions}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <dl className="space-y-1">
            {(
              [
                ['postOp', me.prescription.postOp],
                ['diet', me.prescription.diet],
                ['oralHygiene', me.prescription.oralHygiene],
              ] as const
            ).map(([k, v]) =>
              v ? (
                <div key={k}>
                  <dt className="font-medium text-gray-900">{t(k)}</dt>
                  <dd className="text-gray-800">{v}</dd>
                </div>
              ) : null,
            )}
          </dl>
          <p className="text-gray-700">{t('pdf')}</p>
        </section>
      )}

      <section aria-labelledby="next" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="next" className="text-lg font-semibold text-gray-900">
          {t('nextVisit')}
        </h2>
        <p>
          {me.nextFollowUp
            ? `${formatDateDMY(me.nextFollowUp.dueDate)} — ${me.nextFollowUp.purpose}`
            : me.prescription?.reviewDate
              ? formatDateDMY(me.prescription.reviewDate)
              : t('noVisit')}
        </p>
      </section>
    </div>
  );
}
