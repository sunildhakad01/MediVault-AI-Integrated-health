import * as React from 'react';
import { useTranslations } from 'next-intl';
import { orderedMeals, type DietPlanContent, type PlanTargets } from '@medivault/clinical-core/nutrition';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/field';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend } from '../../lib/api/typed';
import { errorMessage } from '../../utils/api';
import { formatDateDMY } from '../../utils/helpers';
import { WeightTrend } from '../clinical/encounter/NutritionSummary';

// The patient's diet plan (brief §7.1 "Patient portal", §7.7): the current plan's meal
// schedule in household units with alternatives, targets and instructions; the weight trend;
// and a weight / adherence log that the dietitian sees labelled as patient-reported.

const TARGET_KEYS: Array<keyof PlanTargets> = [
  'energyKcal',
  'proteinG',
  'carbsG',
  'fatG',
  'fibreG',
  'fluidMl',
  'goalWeightKg',
];
const UNIT: Record<keyof PlanTargets, string> = {
  energyKcal: 'kcal',
  proteinG: 'g',
  carbsG: 'g',
  fatG: 'g',
  fibreG: 'g',
  fluidMl: 'mL',
  goalWeightKg: 'kg',
};

export default function PatientDietPlan() {
  const t = useTranslations('dietPlan');
  const q = useApiQuery('/v1/nutrition/me');
  const [weight, setWeight] = React.useState('');
  const [adherence, setAdherence] = React.useState('');
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = React.useState(false);

  if (q.isPending) return <Skeleton lines={8} />;
  if (q.isError) return <ErrorState message={t('none')} requestId={requestIdOf(q.error)} onRetry={() => q.refetch()} />;
  const s = q.data.data;
  const plan = s.plan;
  const c = plan?.content as DietPlanContent | undefined;

  async function log() {
    const body = {
      ...(weight.trim() && { weightKg: Number(weight) }),
      ...(adherence.trim() && { adherence: Number(adherence) }),
    };
    if (!Object.keys(body).length) return setStatus({ kind: 'error', text: t('nothingToSave') });
    setSaving(true);
    setStatus(null);
    try {
      await apiSend('post', '/v1/nutrition/me/log', { body });
      setWeight('');
      setAdherence('');
      setStatus({ kind: 'ok', text: t('saved') });
      await q.refetch();
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || t('nothingToSave') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold text-gray-900">{t('title')}</h1>
      {!plan || !c ? (
        <EmptyState title={t('none')} />
      ) : (
        <>
          <p className="text-sm text-gray-800">
            {t('version', { n: plan.versionNo, date: plan.publishedAt ? formatDateDMY(String(plan.publishedAt)) : '' })}{' '}
            · {t('pattern')}: {t(`patterns.${c.pattern}`)}
          </p>
          <section aria-labelledby="schedule" className="rounded-2xl border border-gray-200 bg-white p-4">
            <h2 id="schedule" className="mb-2 text-lg font-semibold text-gray-900">
              {t('schedule')}
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-gray-200">
                    <th scope="col" className="py-1 pr-2">
                      {t('time')}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {t('meal')}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {t('food')}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {t('portion')}
                    </th>
                    <th scope="col" className="py-1">
                      {t('alternatives')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {orderedMeals(c.meals).flatMap((m) =>
                    m.items.map((it, i) => (
                      <tr key={`${m.slot}-${i}`} className="border-b border-gray-100 align-top">
                        <td className="py-1 pr-2">{i === 0 ? (m.time ?? '') : ''}</td>
                        {i === 0 ? (
                          <th scope="row" className="py-1 pr-2 font-medium">
                            {t(`slots.${m.slot}`)}
                          </th>
                        ) : (
                          <td />
                        )}
                        <td className="py-1 pr-2">{it.food}</td>
                        <td className="py-1 pr-2">
                          {it.portion} {t(`units.${it.unit}`)}
                          {it.gramsEquivalent ? ` (${it.gramsEquivalent} g)` : ''}
                        </td>
                        <td className="py-1">{(it.alternatives ?? []).join(', ')}</td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <div className="grid gap-4 md:grid-cols-2">
            <section aria-labelledby="targets" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
              <h2 id="targets" className="mb-2 text-lg font-semibold text-gray-900">
                {t('targets')}
              </h2>
              <ul className="space-y-1">
                {TARGET_KEYS.filter((k) => c.targets[k] !== undefined).map((k) => (
                  <li key={k}>
                    {t(`target.${k}`)}: {c.targets[k]} {UNIT[k]}
                    {k === 'goalWeightKg' ? '' : ` ${t('perDay')}`}
                  </li>
                ))}
              </ul>
            </section>
            {(c.rules.length > 0 || c.exercise) && (
              <section
                aria-labelledby="instructions"
                className="rounded-2xl border border-gray-200 bg-white p-4 text-sm"
              >
                <h2 id="instructions" className="mb-2 text-lg font-semibold text-gray-900">
                  {t('instructions')}
                </h2>
                <ul className="space-y-1">
                  {c.rules.map((r, i) => (
                    <li key={i}>
                      <strong>{t(`rules.${r.kind}`)}:</strong> {r.text}
                    </li>
                  ))}
                  {c.exercise && (
                    <li>
                      <strong>{t('exercise')}:</strong> {c.exercise}
                    </li>
                  )}
                </ul>
              </section>
            )}
          </div>
          <p className="text-sm text-gray-700">{t('pdf')}</p>
        </>
      )}

      <section aria-labelledby="my-weight" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
        <h2 id="my-weight" className="text-lg font-semibold text-gray-900">
          {t('myWeight')}
        </h2>
        <WeightTrend points={s.weights} label={t('trend')} />
        {s.weights.some((p) => p.source === 'patient-reported') && (
          <p className="text-xs text-gray-700">{t('reportedNote')}</p>
        )}
        {s.nextFollowUp && (
          <p className="text-sm text-gray-800">
            {t('nextVisit')}: {formatDateDMY(s.nextFollowUp)}
          </p>
        )}
        {plan && (
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
            <Field label={t('weightKg')}>
              {(p) => <Input {...p} inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} />}
            </Field>
            <Field label={t('adherence')}>
              {(p) => (
                <Input {...p} inputMode="numeric" value={adherence} onChange={(e) => setAdherence(e.target.value)} />
              )}
            </Field>
            <Button onClick={log} loading={saving}>
              {t('save')}
            </Button>
          </div>
        )}
        {status && (
          <p
            role={status.kind === 'error' ? 'alert' : 'status'}
            className={`text-sm ${status.kind === 'error' ? 'text-red-700' : 'text-teal-800'}`}
          >
            {status.text}
          </p>
        )}
      </section>
    </div>
  );
}
