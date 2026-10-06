import * as React from 'react';
import { useTranslations } from 'next-intl';
import { bandLabel } from '@medivault/clinical-core/instruments';
import { MODALITY_LABELS, SAFETY_SECTIONS, type Modality } from '@medivault/clinical-core/psych';
import { Button } from '../ui/button';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend } from '../../lib/api/typed';
import { errorMessage } from '../../utils/api';
import { formatDateDMY } from '../../utils/helpers';
import { Trend } from '../clinical/encounter/PhysioSummary';

// The client's own therapy page (brief §7.4 "Patient portal"): the crisis line first, goals,
// homework with a check-in (patient-reported), progress measures with reliable change, the
// safety plan (printable, readable without further requests once loaded) and the next
// session. Process notes and raw risk notes are never part of this page.

export default function PatientTherapy() {
  const t = useTranslations('therapy');
  const q = useApiQuery('/v1/psych/me');
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  if (q.isPending) return <Skeleton lines={8} />;
  if (q.isError)
    return <ErrorState message={t('failed')} requestId={requestIdOf(q.error)} onRetry={() => q.refetch()} />;
  const me = q.data.data;

  async function checkIn(s: 'DONE' | 'PARTLY_DONE' | 'NOT_DONE') {
    setBusy(true);
    setStatus(null);
    try {
      await apiSend('post', '/v1/psych/me/homework', { body: { status: s } });
      setStatus({ kind: 'ok', text: t('checkedIn') });
      await q.refetch();
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || t('failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold text-gray-900">{t('title')}</h1>
      <section aria-labelledby="crisis" className="rounded-2xl border-2 border-red-700 bg-red-50 p-4 text-red-900">
        <h2 id="crisis" className="text-lg font-semibold">
          {t('crisisTitle')}
        </h2>
        {me.crisisLines.map((c) => (
          <p key={c.number}>
            <a className="font-semibold underline" href={`tel:${c.number}`}>
              {t('crisisLine', { name: c.name, number: c.number })}
            </a>
          </p>
        ))}
      </section>

      {me.goals.length === 0 ? (
        <EmptyState title={t('none')} />
      ) : (
        <section aria-labelledby="goals" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
          <h2 id="goals" className="mb-2 text-lg font-semibold text-gray-900">
            {t('goals')}
          </h2>
          <ul className="list-disc pl-5">
            {me.goals.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
          {me.modality && (
            <p className="mt-2 text-gray-800">
              {t('approach', {
                modality: MODALITY_LABELS[me.modality as Modality] ?? me.modality,
                frequency: me.sessionFrequency ?? '',
              })}
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="homework" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="homework" className="text-lg font-semibold text-gray-900">
          {t('homework')}
        </h2>
        {!me.homework ? (
          <p className="text-gray-700">{t('homeworkNone')}</p>
        ) : (
          <>
            <p className="text-gray-900">{me.homework.text}</p>
            <fieldset className="space-y-1">
              <legend className="font-medium text-gray-900">{t('checkIn')}</legend>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ['DONE', t('done')],
                    ['PARTLY_DONE', t('partly')],
                    ['NOT_DONE', t('notDone')],
                  ] as const
                ).map(([v, label]) => (
                  <Button
                    key={v}
                    variant={me.homework?.checkIn === v ? 'primary' : 'secondary'}
                    aria-pressed={me.homework?.checkIn === v}
                    loading={busy}
                    onClick={() => void checkIn(v)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </fieldset>
          </>
        )}
        {status && (
          <p
            role={status.kind === 'error' ? 'alert' : 'status'}
            className={status.kind === 'error' ? 'text-red-700' : 'text-teal-800'}
          >
            {status.text}
          </p>
        )}
      </section>

      {me.outcomes.length > 0 && (
        <section
          aria-labelledby="progress"
          className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
        >
          <h2 id="progress" className="text-lg font-semibold text-gray-900">
            {t('progress')}
          </h2>
          {me.outcomes.map((o) => {
            const pts = o.points.filter((p) => p.raw !== null).map((p) => ({ at: p.date, value: p.raw as number }));
            const last = o.points.at(-1);
            return (
              <div key={o.instrumentId}>
                <p>
                  <span className="font-medium">{o.name}: </span>
                  {pts.map((p) => p.value).join(' → ')}
                  {last?.band ? ` (${bandLabel(last.band).toLowerCase()})` : ''}
                </p>
                <Trend points={pts} label={`${o.name}: ${pts.map((p) => p.value).join(', ')}`} />
                {o.reliableChange && (
                  <p className="text-gray-800">{t('reliable', { direction: o.reliableChange.direction })}</p>
                )}
              </div>
            );
          })}
        </section>
      )}

      <section
        aria-labelledby="safety"
        className="space-y-2 rounded-2xl border-2 border-indigo-300 bg-white p-4 text-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="safety" className="text-lg font-semibold text-gray-900">
            {t('safetyPlan')}
            {me.safetyPlan ? ` · ${t('version', { n: me.safetyPlan.versionNo })}` : ''}
          </h2>
          {me.safetyPlan && (
            <Button variant="secondary" size="sm" onClick={() => window.print()}>
              {t('print')}
            </Button>
          )}
        </div>
        {!me.safetyPlan ? (
          <p className="text-gray-700">{t('safetyNone')}</p>
        ) : (
          <ol className="space-y-2">
            {SAFETY_SECTIONS.map(([k], i) => {
              const items = me.safetyPlan?.content[k] ?? [];
              if (!items.length) return null;
              return (
                <li key={k}>
                  <h3 className="font-medium text-gray-900">
                    {i + 1}. {t(`sections.${k}`)}
                  </h3>
                  <ul className="list-disc pl-5">
                    {items.map((x, j) =>
                      typeof x === 'string' ? (
                        <li key={j}>{x}</li>
                      ) : (
                        <li key={j}>
                          {x.name}
                          {x.phone && (
                            <>
                              {' — '}
                              <a className="underline" href={`tel:${x.phone.replace(/\s/g, '')}`}>
                                {x.phone}
                              </a>
                            </>
                          )}
                        </li>
                      ),
                    )}
                  </ul>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {me.nextSession && (
        <p className="text-sm text-gray-800">
          {t('nextSession')}: {formatDateDMY(me.nextSession)}
        </p>
      )}
    </div>
  );
}
