import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '../ui/button';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend, type Output } from '../../lib/api/typed';
import { errorMessage } from '../../utils/api';
import { formatDateDMY } from '../../utils/helpers';
import { Trend } from '../clinical/encounter/PhysioSummary';

// The patient's home exercise programme (brief §7.5 "patient-portal home exercise programme
// with checkboxes for adherence (P4)", §7.7): goals, precautions, each home exercise with its
// dose and instructions, today's ticks (saved as patient-reported adherence the
// physiotherapist sees), the adherence trend and the next visit.

type Me = Output<'/v1/physio/me', 'get'>['data'];
type Exercise = NonNullable<Me['plan']>['home'][number];

function Dose({ x }: { x: Exercise }) {
  const t = useTranslations('exercisePlan');
  const parts = [
    x.sets && x.reps ? t('setsReps', { sets: x.sets, reps: x.reps }) : x.reps ? t('reps', { reps: x.reps }) : null,
    x.holdS ? t('hold', { s: x.holdS }) : null,
    x.durationMin ? t('minutes', { m: x.durationMin }) : null,
    x.loadKg ? t('load', { kg: x.loadKg }) : null,
    x.perDay ? t('perDay', { n: x.perDay }) : null,
    x.daysPerWeek ? t('daysPerWeek', { n: x.daysPerWeek }) : null,
  ].filter(Boolean);
  return <>{parts.join(', ')}</>;
}

export default function PatientExercisePlan() {
  const t = useTranslations('exercisePlan');
  const q = useApiQuery('/v1/physio/me');
  const [done, setDone] = React.useState<number[] | null>(null);
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = React.useState(false);

  if (q.isPending) return <Skeleton lines={8} />;
  if (q.isError)
    return <ErrorState message={t('failed')} requestId={requestIdOf(q.error)} onRetry={() => q.refetch()} />;
  const me = q.data.data;
  const plan = me.plan;
  const ticked = done ?? me.doneToday;
  const toggle = (i: number, on: boolean) =>
    setDone((cur) => {
      const base = cur ?? me.doneToday;
      return on ? [...new Set([...base, i])].sort((a, b) => a - b) : base.filter((x) => x !== i);
    });

  async function save() {
    setSaving(true);
    setStatus(null);
    try {
      await apiSend('post', '/v1/physio/me/log', { body: { done: ticked } });
      setStatus({ kind: 'ok', text: t('saved') });
      await q.refetch();
      setDone(null);
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || t('failed') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold text-gray-900">{t('title')}</h1>
      {me.precautions.length > 0 && (
        <section
          aria-labelledby="my-precautions"
          className="rounded-2xl border-2 border-amber-600 bg-amber-50 p-4 text-sm text-amber-900"
        >
          <h2 id="my-precautions" className="font-semibold">
            {t('precautions')}
          </h2>
          <ul className="list-disc pl-5">
            {me.precautions.map((p) => (
              <li key={p.text}>{p.text}</li>
            ))}
          </ul>
        </section>
      )}
      {!plan ? (
        <EmptyState title={t('none')} />
      ) : (
        <>
          <p className="text-sm text-gray-800">
            {t('version', { n: plan.versionNo, date: plan.publishedAt ? formatDateDMY(String(plan.publishedAt)) : '' })}
          </p>
          <section aria-labelledby="my-goals" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
            <h2 id="my-goals" className="mb-2 text-lg font-semibold text-gray-900">
              {t('goals')}
            </h2>
            <ul className="list-disc pl-5">
              {plan.goals.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="my-exercises" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
            <h2 id="my-exercises" className="text-lg font-semibold text-gray-900">
              {t('today')}
            </h2>
            <p className="text-sm text-gray-700">{t('tickHelp')}</p>
            <ol className="space-y-3">
              {plan.home.map((x, i) => (
                <li key={`${x.name}-${i}`} className="rounded-xl border border-gray-200 p-3 text-sm">
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      className="mt-1 h-5 w-5"
                      checked={ticked.includes(i)}
                      onChange={(e) => toggle(i, e.target.checked)}
                    />
                    <span className="space-y-1">
                      <span className="block font-medium text-gray-900">
                        {i + 1}. {x.name}
                      </span>
                      <span className="block text-gray-800">
                        {t('dose')}: <Dose x={x} />
                      </span>
                      {x.instructions && (
                        <span className="block text-gray-800">
                          {t('how')}: {x.instructions}
                        </span>
                      )}
                      {x.progression && (
                        <span className="block text-gray-700">
                          {t('progress')}: {x.progression}
                        </span>
                      )}
                      {x.precautions && (
                        <span className="block text-gray-700">
                          {t('care')}: {x.precautions}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={save} loading={saving}>
                {t('save')}
              </Button>
              <span className="text-sm text-gray-800">
                {t('percentDone', { pct: plan.home.length ? Math.round((ticked.length / plan.home.length) * 100) : 0 })}
              </span>
            </div>
            {status && (
              <p
                role={status.kind === 'error' ? 'alert' : 'status'}
                className={`text-sm ${status.kind === 'error' ? 'text-red-700' : 'text-teal-800'}`}
              >
                {status.text}
              </p>
            )}
            <p className="text-sm text-gray-800">{t('safety')}</p>
          </section>
          {plan.education && (
            <section aria-labelledby="my-advice" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
              <h2 id="my-advice" className="mb-1 text-lg font-semibold text-gray-900">
                {t('advice')}
              </h2>
              <p>{plan.education}</p>
            </section>
          )}
          <p className="text-sm text-gray-700">{t('pdf')}</p>
        </>
      )}
      {me.adherence.length > 0 && (
        <section aria-labelledby="my-adherence" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
          <h2 id="my-adherence" className="mb-1 text-lg font-semibold text-gray-900">
            {t('trend')}
          </h2>
          <p>{t('logged', { n: me.adherence.length })}</p>
          <Trend points={me.adherence} label={t('trend')} />
        </section>
      )}
      {(me.nextFollowUp || plan?.reviewDate) && (
        <p className="text-sm text-gray-800">
          {me.nextFollowUp && `${t('nextVisit')}: ${formatDateDMY(me.nextFollowUp)}`}
          {me.nextFollowUp && plan?.reviewDate ? ' · ' : ''}
          {plan?.reviewDate && `${t('review')}: ${formatDateDMY(plan.reviewDate)}`}
        </p>
      )}
    </div>
  );
}
