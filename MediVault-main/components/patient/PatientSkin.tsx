import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '../ui/button';
import { Field, Select } from '../ui/field';
import { SegmentedControl } from '../ui/choice';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend } from '../../lib/api/typed';
import { errorMessage } from '../../utils/api';
import { formatDateDMY } from '../../utils/helpers';
import { ARTWORK } from '../diagrams/artwork';
import { Trend } from '../clinical/encounter/PhysioSummary';
import { SecureImage } from '../clinical/encounter/DermPanels';

// The patient's own skin-care page (brief §7.2 "Patient portal"): the current treatment with
// where to apply each medicine (in words and shaded on the body map), the advice printed on the
// prescription, photographs the dermatologist chose to show (with dates, per lesion), score
// trends, the hives diary (patient-reported → UAS7) and the next visit.

const ART = ARTWORK['derm.bodymap'];
const VIEW_NAMES: Record<string, string> = { anterior: 'front', posterior: 'back' };
const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const daysBack = (k: number) => new Date(Date.parse(istToday()) - k * 86_400_000).toISOString().slice(0, 10);

function ApplicationMap({ sites, label }: { sites: Array<{ region: string; side: string | null }>; label: string }) {
  if (!ART) return null;
  const { w, h } = ART.viewBox;
  const on = (region: string, side?: string) =>
    sites.some((s) => s.region === region && (s.side === null || s.side === 'BILATERAL' || s.side === side));
  const views = Object.entries(ART.views).filter(([, hits]) => hits.some((x) => on(x.region, x.side)));
  return (
    <div className="flex flex-wrap gap-3">
      {views.map(([view, hits]) => (
        <svg
          key={view}
          viewBox={`0 0 ${w} ${h}`}
          role="img"
          aria-label={`${label} (${VIEW_NAMES[view] ?? view})`}
          className="w-32 rounded-xl border border-gray-200 bg-slate-50"
        >
          {hits.map((x, i) => {
            const fill = on(x.region, x.side) ? '#0f766e' : '#e2e8f0';
            const s = x.shape;
            return s.type === 'ellipse' ? (
              <ellipse key={i} cx={s.cx} cy={s.cy} rx={s.rx} ry={s.ry} fill={fill} stroke="#64748b" strokeWidth={0.8} />
            ) : (
              <rect
                key={i}
                x={s.x}
                y={s.y}
                width={s.w}
                height={s.h}
                rx={s.r}
                fill={fill}
                stroke="#64748b"
                strokeWidth={0.8}
              />
            );
          })}
        </svg>
      ))}
    </div>
  );
}

export default function PatientSkin() {
  const t = useTranslations('skin');
  const q = useApiQuery('/v1/derm/me');
  const [date, setDate] = React.useState(istToday());
  const [wheals, setWheals] = React.useState<string | null>(null);
  const [itch, setItch] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  if (q.isPending) return <Skeleton lines={8} />;
  if (q.isError)
    return <ErrorState message={t('failed')} requestId={requestIdOf(q.error)} onRetry={() => q.refetch()} />;
  const me = q.data.data;
  const topical = me.treatment?.items.filter((i) => i.category === 'TOPICAL') ?? [];
  const other = me.treatment?.items.filter((i) => i.category !== 'TOPICAL') ?? [];

  async function logDay() {
    if (wheals === null || itch === null) return setStatus({ kind: 'error', text: t('diaryPick') });
    setBusy(true);
    setStatus(null);
    try {
      const res = await apiSend('post', '/v1/derm/me/diary', {
        body: { date, wheals: Number(wheals), itch: Number(itch) },
      });
      setStatus({
        kind: 'ok',
        text:
          res.data.value !== null
            ? t('diarySavedScore', { score: res.data.value })
            : t('diarySaved', { n: res.data.daysLogged }),
      });
      setWheals(null);
      setItch(null);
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

      {!me.treatment ? (
        <EmptyState title={t('none')} />
      ) : (
        <section
          aria-labelledby="treatment"
          className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
        >
          <h2 id="treatment" className="text-lg font-semibold text-gray-900">
            {t('treatment')}
          </h2>
          <p className="text-gray-700">{t('issued', { date: formatDateDMY(String(me.treatment.issuedAt)) })}</p>
          {topical.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-semibold text-gray-900">{t('onSkin')}</h3>
              <ul className="space-y-2">
                {topical.map((i, k) => (
                  <li key={k} className="rounded-xl border border-gray-200 p-3">
                    <p className="font-medium text-gray-900">{i.medicine}</p>
                    <p>
                      {t('where')}: {i.sites.map((s) => s.label).join(', ')}
                    </p>
                    <p>
                      {[i.how, i.duration].filter(Boolean).join(' · ')}
                      {i.instructions ? ` · ${i.instructions}` : ''}
                    </p>
                    {i.taper && (
                      <p>
                        {t('taper')}: {i.taper}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
              {me.applicationMap.length > 0 && <ApplicationMap sites={me.applicationMap} label={t('mapLabel')} />}
            </div>
          )}
          {other.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-semibold text-gray-900">{t('byMouth')}</h3>
              <ul className="space-y-2">
                {other.map((i, k) => (
                  <li key={k} className="rounded-xl border border-gray-200 p-3">
                    <p className="font-medium text-gray-900">{i.medicine}</p>
                    <p>
                      {[i.how, i.duration].filter(Boolean).join(' · ')}
                      {i.instructions ? ` · ${i.instructions}` : ''}
                    </p>
                    {i.taper && (
                      <p>
                        {t('taper')}: {i.taper}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {me.treatment.advice.length > 0 && (
            <div>
              <h3 className="font-semibold text-gray-900">{t('advice')}</h3>
              <dl className="mt-1 space-y-1">
                {me.treatment.advice.map((a) => (
                  <div key={a.heading}>
                    <dt className="font-medium text-gray-900">{a.heading}</dt>
                    <dd className="text-gray-800">{a.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          <p className="text-gray-700">{t('pdf')}</p>
        </section>
      )}

      <section aria-labelledby="next" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="next" className="text-lg font-semibold text-gray-900">
          {t('nextVisit')}
        </h2>
        <p>{me.nextFollowUp ? formatDateDMY(me.nextFollowUp) : t('noVisit')}</p>
      </section>

      {me.scores.length > 0 && (
        <section aria-labelledby="scores" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
          <h2 id="scores" className="text-lg font-semibold text-gray-900">
            {t('progress')}
          </h2>
          {me.scores.map((s) => {
            const values = s.points.map((p) => p.value).join(' → ');
            return (
              <div key={s.code}>
                <p>
                  <span className="font-medium">{s.label}: </span>
                  {values}
                </p>
                <Trend points={s.points} label={`${s.label}: ${values}`} />
              </div>
            );
          })}
          <p className="text-gray-700">{t('lowerBetter')}</p>
        </section>
      )}

      {me.photos.length > 0 && (
        <section aria-labelledby="photos" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
          <h2 id="photos" className="text-lg font-semibold text-gray-900">
            {t('photos')}
          </h2>
          <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {me.photos.map((p) => {
              const caption = `${p.lesionLabel ? `${p.lesionLabel} · ` : ''}${formatDateDMY(String(p.capturedAt))}`;
              return (
                <li key={p.id}>
                  <SecureImage
                    id={p.id}
                    alt={t('photoAlt', { caption })}
                    className="w-full rounded-lg border border-gray-200"
                  />
                  <p className="text-xs text-gray-700">{caption}</p>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <section aria-labelledby="diary" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="diary" className="text-lg font-semibold text-gray-900">
          {t('diary')}
        </h2>
        <p className="text-gray-700">{t('diaryHelp')}</p>
        {me.diary.uas7.value !== null ? (
          <p className="font-medium text-gray-900">{t('uas7', { score: me.diary.uas7.value })}</p>
        ) : (
          <p className="text-gray-700">{t('uas7Partial', { n: me.diary.uas7.daysLogged })}</p>
        )}
        <Field label={t('diaryDay')}>
          {(p) => (
            <Select {...p} value={date} onChange={(e) => setDate(e.target.value)} className="w-auto">
              {Array.from({ length: 7 }, (_, k) => daysBack(k)).map((d, k) => (
                <option key={d} value={d}>
                  {k === 0 ? t('today') : formatDateDMY(d)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <SegmentedControl
          label={t('wheals')}
          options={[
            { value: '0', label: t('whealsNone') },
            { value: '1', label: t('whealsMild') },
            { value: '2', label: t('whealsModerate') },
            { value: '3', label: t('whealsIntense') },
          ]}
          value={wheals}
          onChange={setWheals}
        />
        <SegmentedControl
          label={t('itch')}
          options={[
            { value: '0', label: t('itchNone') },
            { value: '1', label: t('itchMild') },
            { value: '2', label: t('itchModerate') },
            { value: '3', label: t('itchIntense') },
          ]}
          value={itch}
          onChange={setItch}
        />
        <Button onClick={logDay} loading={busy}>
          {t('diarySave')}
        </Button>
        {status && (
          <p
            role={status.kind === 'error' ? 'alert' : 'status'}
            className={status.kind === 'error' ? 'text-red-700' : 'text-teal-800'}
          >
            {status.text}
          </p>
        )}
      </section>
    </div>
  );
}
