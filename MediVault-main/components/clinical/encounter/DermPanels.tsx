import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BORDER,
  COLOUR,
  CONFIGURATION,
  COUNT_BANDS,
  DISTRIBUTION,
  lesionProblems,
  MORPHOLOGY,
  SECONDARY,
  SURFACE,
  type LesionObservation,
} from '@medivault/clinical-core/derm';
import { DERM_MAP, HIDDEN_BY_DEFAULT, MEDIA_CONSENT_REGIONS, siteLabel } from '@medivault/clinical-core/diagrams';
import { Button } from '../../ui/button';
import { Field, Input, Select, Textarea } from '../../ui/field';
import { ToggleChip } from '../../ui/choice';
import { EmptyState, ErrorState, Skeleton } from '../../ui/states';
import { requestIdOf, useApiQuery, usePatientQuery } from '../../../lib/api/query';
import { apiSend, type Output } from '../../../lib/api/typed';
import apiClient, { errorMessage, idempotencyKey } from '../../../utils/api';
import { imageBlob } from '../../../utils/files';
import { formatDateDMY } from '../../../utils/helpers';
import { human } from '../RecallEditor';
import { ARTWORK, centre, type HitRegion } from '../../diagrams/artwork';
import { Trend } from './PhysioSummary';

// Dermatology workspace panels (brief §7.2): lesions recorded on the body map (each keeps its
// label and history across visits; laterality is required on paired regions), protocol-driven
// photography against a lesion with a side-by-side / slider comparison of two dated images,
// and the progress card (lesions, score trends, UAS7 from the diary, cumulative exposure).

type Lesions = Output<'/v1/derm/encounters/{encounterId}/lesions', 'get'>['data'];
type Lesion = Lesions['lesions'][number];
type Obs = Lesion['history'][number];
type PhotoSet = Output<'/v1/derm/patients/{patientId}/lesions/{lesionId}/photos', 'get'>['data'];
type Photo = PhotoSet['photos'][number];

const ART = ARTWORK['derm.bodymap'];
const optionsOf = (list: readonly string[]) =>
  list.map((v) => (
    <option key={v} value={v}>
      {human(v)}
    </option>
  ));

// ── an image fetched with the session (consent-checked, audited) ─────────────

export function SecureImage({
  id,
  alt,
  variant = 'thumbnail',
  className,
}: {
  id: string;
  alt: string;
  variant?: 'thumbnail' | 'original';
  className?: string;
}) {
  const q = useQuery({
    queryKey: ['clinical-image', id, variant],
    queryFn: () => imageBlob(`/v1/clinical-images/${id}/file?variant=${variant}`) as Promise<Blob>,
    staleTime: Infinity,
  });
  const url = React.useMemo(() => (q.data ? URL.createObjectURL(q.data) : null), [q.data]);
  React.useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url]);
  if (q.isError) return <p className="text-sm text-red-700">The photograph could not be loaded.</p>;
  if (!url) return <Skeleton lines={3} />;
  // eslint-disable-next-line @next/next/no-img-element -- an in-memory object URL of a consent-checked image; next/image cannot optimise it
  return <img src={url} alt={alt} className={className} />;
}

// ── the body map with lesions ─────────────────────────────────────────────────

interface Location {
  view: string;
  region: string;
  side?: 'LEFT' | 'RIGHT' | 'BILATERAL';
  x: number;
  y: number;
}

function LesionMap({
  lesions,
  picked,
  onPick,
  disabled,
}: {
  lesions: Lesion[];
  picked: Location | null;
  onPick: (l: Location) => void;
  disabled: boolean;
}) {
  const [view, setView] = React.useState('anterior');
  const [revealed, setRevealed] = React.useState(false);
  const [site, setSite] = React.useState('');
  if (!ART) return null;
  const { w, h } = ART.viewBox;
  const hits = ART.views[view] ?? [];
  const last = (l: Lesion) => l.current ?? l.history.at(-1) ?? null;
  const pins = lesions.map((l) => ({ l, o: last(l) })).filter((p) => p.o && p.o.view === view);
  const views = DERM_MAP.views.filter(
    (v) => !HIDDEN_BY_DEFAULT.includes(v.id) || revealed || lesions.some((l) => last(l)?.view === v.id),
  );
  const viewLabel = DERM_MAP.views.find((v) => v.id === view)?.label ?? view;
  const pick = (hit: HitRegion, x: number, y: number) =>
    onPick({
      view,
      region: hit.region,
      ...(hit.side && { side: hit.side }),
      x: Math.round((x / w) * 1000) / 1000,
      y: Math.round((y / h) * 1000) / 1000,
    });
  const onClick = (ev: React.MouseEvent<SVGSVGElement>) => {
    if (disabled) return;
    const idx = (ev.target as SVGElement).dataset.hit;
    const hit = idx === undefined ? undefined : hits[Number(idx)];
    if (!hit) return;
    const box = ev.currentTarget.getBoundingClientRect();
    pick(hit, ((ev.clientX - box.left) / box.width) * w, ((ev.clientY - box.top) / box.height) * h);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Body map view">
        {views.map((v) => (
          <Button
            key={v.id}
            size="sm"
            variant={v.id === view ? 'primary' : 'secondary'}
            aria-pressed={v.id === view}
            onClick={() => setView(v.id)}
          >
            {v.label}
          </Button>
        ))}
        {!revealed && !views.some((v) => HIDDEN_BY_DEFAULT.includes(v.id)) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setRevealed(true);
              setView('genital');
            }}
          >
            Open the genital view
          </Button>
        )}
      </div>
      <div className="grid gap-3 md:grid-cols-[minmax(0,15rem)_1fr]">
        {/* Clicking the drawing is a pointer shortcut; the site list beside it is the keyboard path. */}
        <svg
          viewBox={`0 0 ${w} ${h}`}
          role="img"
          aria-label={`Body map, ${viewLabel} view: ${pins.length} lesion${pins.length === 1 ? '' : 's'}`}
          className={`w-full max-w-[15rem] rounded-xl border border-gray-200 bg-slate-50 ${disabled ? '' : 'cursor-crosshair'}`}
          onClick={onClick}
        >
          {hits.map((hit, i) => {
            const s = hit.shape;
            const common = { 'data-hit': i, fill: '#e2e8f0', stroke: '#64748b', strokeWidth: 0.8 };
            return s.type === 'ellipse' ? (
              <ellipse key={i} cx={s.cx} cy={s.cy} rx={s.rx} ry={s.ry} {...common} />
            ) : (
              <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} rx={s.r} {...common} />
            );
          })}
          {pins.map(({ l, o }) => (
            <g key={l.id} pointerEvents="none">
              <circle
                cx={(o as Obs).x * w}
                cy={(o as Obs).y * h}
                r={5}
                fill={l.status === 'RESOLVED' ? '#9ca3af' : '#991b1b'}
              />
              <text x={(o as Obs).x * w + 7} y={(o as Obs).y * h + 3} fontSize="9" fill="#111827" fontWeight="600">
                {l.label}
              </text>
            </g>
          ))}
          {picked && picked.view === view && (
            <circle
              cx={picked.x * w}
              cy={picked.y * h}
              r={5}
              fill="none"
              stroke="#1d4ed8"
              strokeWidth={2}
              pointerEvents="none"
            />
          )}
        </svg>
        {!disabled && (
          <div className="flex flex-wrap items-end gap-2">
            <Field label={`Site (${viewLabel.toLowerCase()})`}>
              {(p) => (
                <Select {...p} value={site} onChange={(e) => setSite(e.target.value)}>
                  <option value="">Choose a site…</option>
                  {hits.map((hit, i) => (
                    <option key={i} value={i}>
                      {siteLabel(DERM_MAP, hit)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Button
              size="sm"
              variant="secondary"
              disabled={site === ''}
              onClick={() => {
                const hit = hits[Number(site)];
                if (!hit) return;
                const c = centre(hit.shape);
                pick(hit, c.x, c.y);
                setSite('');
              }}
            >
              Use this site
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── one observation: morphology, size, colour … ───────────────────────────────

type Draft = Omit<LesionObservation, 'view' | 'region' | 'side' | 'x' | 'y'>;
const triBool = (v: boolean | undefined) => (v === undefined ? '' : v ? 'YES' : 'NO');
const fromTri = (v: string) => (v === '' ? undefined : v === 'YES');

function ObservationFields({ value, onChange }: { value: Draft; onChange: (d: Draft) => void }) {
  const set = (patch: Partial<Draft>) =>
    onChange(
      Object.fromEntries(
        Object.entries({ ...value, ...patch }).filter(([, v]) => v !== undefined && v !== ''),
      ) as Draft,
    );
  const sel = (k: 'configuration' | 'distribution' | 'count' | 'colour' | 'border' | 'surface', label: string) => {
    const list = {
      configuration: CONFIGURATION,
      distribution: DISTRIBUTION,
      count: COUNT_BANDS,
      colour: COLOUR,
      border: BORDER,
      surface: SURFACE,
    }[k];
    return (
      <Field label={label}>
        {(p) => (
          <Select
            {...p}
            value={value[k] ?? ''}
            onChange={(e) => set({ [k]: e.target.value || undefined } as Partial<Draft>)}
          >
            <option value="">Not recorded</option>
            {optionsOf(list)}
          </Select>
        )}
      </Field>
    );
  };
  const mm = (k: 'lengthMm' | 'widthMm', label: string) => (
    <Field label={label}>
      {(p) => (
        <Input
          {...p}
          inputMode="decimal"
          value={value[k] ?? ''}
          onChange={(e) => set({ [k]: e.target.value === '' ? undefined : Number(e.target.value) } as Partial<Draft>)}
        />
      )}
    </Field>
  );
  const yn = (k: 'induration' | 'warm' | 'tender', label: string) => (
    <Field label={label}>
      {(p) => (
        <Select
          {...p}
          value={triBool(value[k])}
          onChange={(e) => set({ [k]: fromTri(e.target.value) } as Partial<Draft>)}
        >
          <option value="">Not recorded</option>
          <option value="YES">Yes</option>
          <option value="NO">No</option>
        </Select>
      )}
    </Field>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Primary morphology" required>
        {(p) => (
          <Select
            {...p}
            value={value.morphology ?? ''}
            onChange={(e) => set({ morphology: e.target.value as Draft['morphology'] })}
          >
            <option value="">Choose…</option>
            {optionsOf(MORPHOLOGY)}
          </Select>
        )}
      </Field>
      {sel('configuration', 'Configuration')}
      {sel('distribution', 'Distribution')}
      <fieldset className="sm:col-span-3">
        <legend className="mb-1 text-sm font-medium text-gray-900">Secondary changes</legend>
        <div className="flex flex-wrap gap-2">
          {SECONDARY.map((s) => {
            const on = value.secondary?.includes(s) ?? false;
            return (
              <ToggleChip
                key={s}
                pressed={on}
                onPressedChange={(p) => {
                  const next = p ? [...(value.secondary ?? []), s] : (value.secondary ?? []).filter((x) => x !== s);
                  set({ secondary: next.length ? next : undefined });
                }}
              >
                {human(s)}
              </ToggleChip>
            );
          })}
        </div>
      </fieldset>
      {mm('lengthMm', 'Length (mm)')}
      {mm('widthMm', 'Width (mm)')}
      {sel('count', 'Count')}
      {sel('colour', 'Colour')}
      {sel('border', 'Border')}
      {sel('surface', 'Surface')}
      {yn('induration', 'Induration')}
      {yn('warm', 'Warm to touch')}
      {yn('tender', 'Tender')}
      <Field label="Notes" className="sm:col-span-3">
        {(p) => (
          <Textarea
            {...p}
            rows={2}
            maxLength={500}
            value={value.notes ?? ''}
            onChange={(e) => set({ notes: e.target.value || undefined })}
          />
        )}
      </Field>
    </div>
  );
}

const describe = (o: Obs) =>
  [
    human(o.morphology),
    o.secondary?.length ? `with ${o.secondary.map((s) => human(s).toLowerCase()).join(', ')}` : null,
    o.lengthMm ? `${o.lengthMm}${o.widthMm ? ` × ${o.widthMm}` : ''} mm` : null,
    o.colour ? human(o.colour).toLowerCase() : null,
  ]
    .filter(Boolean)
    .join(', ');
const draftOf = (o: Obs | null | undefined): Draft =>
  o
    ? (Object.fromEntries(
        Object.entries(o).filter(
          ([k, v]) =>
            v !== undefined &&
            v !== null &&
            !['id', 'encounterId', 'at', 'version', 'editable', 'view', 'region', 'side', 'x', 'y'].includes(k),
        ),
      ) as Draft)
    : ({} as Draft);

// ── lesions in this encounter ─────────────────────────────────────────────────

export function LesionsPanel({ encounterId, signed }: { encounterId: string; signed: boolean }) {
  const q = useApiQuery('/v1/derm/encounters/{encounterId}/lesions', { path: { encounterId } });
  const [picked, setPicked] = React.useState<Location | null>(null);
  const [editing, setEditing] = React.useState<{ lesionId: string | null; draft: Draft; at: Location | null } | null>(
    null,
  );
  const [confirmResolve, setConfirmResolve] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  if (q.isPending) return <Skeleton lines={6} />;
  if (q.isError)
    return (
      <ErrorState
        message="The lesions could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const data = q.data.data;
  const editable = data.editable && !signed;
  const lesions = data.lesions;

  const location = editing?.at ?? picked;
  const body = editing && location ? { ...location, ...editing.draft } : null;
  const problems = body ? lesionProblems(body as LesionObservation) : [];

  async function save() {
    if (!editing || !body) return;
    if (problems.length) return setStatus({ kind: 'error', text: problems[0] as string });
    setBusy(true);
    setStatus(null);
    try {
      if (editing.lesionId) {
        const l = lesions.find((x) => x.id === editing.lesionId);
        await apiSend('put', '/v1/derm/encounters/{encounterId}/lesions/{lesionId}', {
          path: { encounterId, lesionId: editing.lesionId },
          body: { ...body, ...(l?.current && { version: l.current.version }) } as never,
        });
        setStatus({ kind: 'ok', text: `${l?.label ?? 'Lesion'} saved for this visit.` });
      } else {
        const res = await apiSend(
          'post',
          '/v1/derm/encounters/{encounterId}/lesions',
          { path: { encounterId }, body: body as never },
          { headers: { 'Idempotency-Key': idempotencyKey() } },
        );
        setStatus({ kind: 'ok', text: `${res.data.lesions.at(-1)?.label ?? 'Lesion'} recorded.` });
      }
      setEditing(null);
      setPicked(null);
      await q.refetch();
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The lesion could not be saved' });
    } finally {
      setBusy(false);
    }
  }

  async function resolve(l: Lesion) {
    setBusy(true);
    setStatus(null);
    try {
      await apiSend(
        'post',
        '/v1/derm/encounters/{encounterId}/lesions/{lesionId}/resolve',
        { path: { encounterId, lesionId: l.id }, body: { version: l.version } },
        { headers: { 'Idempotency-Key': idempotencyKey() } },
      );
      setConfirmResolve(null);
      setStatus({ kind: 'ok', text: `${l.label} marked resolved.` });
      await q.refetch();
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The lesion could not be resolved' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="lesions-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="lesions-title" className="text-base font-semibold text-gray-900">
        Lesions
      </h3>
      <LesionMap
        lesions={lesions}
        picked={location}
        disabled={!editable}
        onPick={(at) => {
          setPicked(at);
          setEditing((e) => (e ? { ...e, at } : { lesionId: null, draft: {} as Draft, at }));
        }}
      />
      {editable && !editing && (
        <p className="text-sm text-gray-700">Click the map or choose a site to record a new lesion.</p>
      )}
      {editing && location && (
        <div className="space-y-3 rounded-xl border border-teal-700 p-3">
          <p className="text-sm font-medium text-gray-900">
            {editing.lesionId ? `${lesions.find((l) => l.id === editing.lesionId)?.label} — this visit` : 'New lesion'}{' '}
            at {siteLabel(DERM_MAP, location)} ({DERM_MAP.views.find((v) => v.id === location.view)?.label})
          </p>
          <ObservationFields value={editing.draft} onChange={(draft) => setEditing({ ...editing, draft })} />
          {problems.length > 0 && <p className="text-sm text-amber-900">{problems.join(' · ')}</p>}
          <div className="flex gap-2">
            <Button onClick={save} loading={busy} disabled={problems.length > 0}>
              Save lesion
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setEditing(null);
                setPicked(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {lesions.length === 0 ? (
        <EmptyState title="No lesions recorded for this patient yet." />
      ) : (
        <ul className="space-y-2" aria-label="Lesions">
          {lesions.map((l) => (
            <li key={l.id} className="rounded-xl border border-gray-200 p-3 text-sm">
              <p className="font-semibold text-gray-900">
                {l.label} · {l.site} ·{' '}
                {l.status === 'RESOLVED' ? `resolved ${formatDateDMY(String(l.resolvedAt))}` : 'active'}
                {l.photos > 0 && ` · ${l.photos} photograph${l.photos === 1 ? '' : 's'}`}
              </p>
              <ol className="mt-1 space-y-0.5 text-gray-800">
                {l.history.map((o) => (
                  <li key={o.id}>
                    {formatDateDMY(String(o.at))}
                    {o.encounterId === encounterId ? ' (this visit)' : ''}: {describe(o)}
                  </li>
                ))}
              </ol>
              {editable && l.status === 'ACTIVE' && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const o = l.current ?? l.history.at(-1);
                      setEditing({
                        lesionId: l.id,
                        draft: draftOf(o),
                        at: o
                          ? { view: o.view, region: o.region, ...(o.side && { side: o.side }), x: o.x, y: o.y }
                          : null,
                      });
                    }}
                  >
                    {l.current ? `Correct ${l.label} for this visit` : `Record ${l.label} at this visit`}
                  </Button>
                  {confirmResolve === l.id ? (
                    <>
                      <Button size="sm" variant="destructive" loading={busy} onClick={() => void resolve(l)}>
                        Confirm: {l.label} has resolved
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmResolve(null)}>
                        Keep active
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => setConfirmResolve(l.id)}>
                      Mark {l.label} resolved
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={status.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-teal-800'}
        >
          {status.text}
        </p>
      )}
    </section>
  );
}

// ── photography ───────────────────────────────────────────────────────────────

const IMAGE_TYPES = ['OVERVIEW', 'REGIONAL', 'CLOSE_UP', 'DERMOSCOPY'] as const;
const LATERALITY = ['LEFT', 'RIGHT', 'BILATERAL', 'MIDLINE', 'NOT_APPLICABLE'] as const;

export function PhotoCompare({ patientId, lesionId }: { patientId: string; lesionId: string }) {
  const q = usePatientQuery(patientId, '/v1/derm/patients/{patientId}/lesions/{lesionId}/photos', {
    path: { patientId, lesionId },
  });
  const [pair, setPair] = React.useState<{ before: string; after: string } | null>(null);
  const [mode, setMode] = React.useState<'side' | 'slider'>('side');
  const [split, setSplit] = React.useState(50);
  if (q.isPending) return <Skeleton lines={4} />;
  if (q.isError)
    return (
      <ErrorState
        message="The photographs could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const d = q.data.data;
  if (!d.compare)
    return (
      <p className="text-sm text-gray-700">Comparison needs photographs of {d.lesion.label} from two different days.</p>
    );
  const byId = (id: string) => d.photos.find((p) => p.id === id) as Photo;
  const before = byId(pair?.before ?? d.compare.before.id);
  const after = byId(pair?.after ?? d.compare.after.id);
  const caption = (p: Photo) => `${d.lesion.label} · ${formatDateDMY(String(p.capturedAt))} · ${human(p.imageType)}`;
  const choose = (k: 'before' | 'after', label: string) => (
    <Field label={label}>
      {(p) => (
        <Select
          {...p}
          value={(k === 'before' ? before : after).id}
          onChange={(e) => setPair({ before: before.id, after: after.id, [k]: e.target.value })}
        >
          {d.photos.map((ph) => (
            <option key={ph.id} value={ph.id}>
              {formatDateDMY(String(ph.capturedAt))} · {human(ph.imageType)}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        {choose('before', 'Before')}
        {choose('after', 'After')}
        <Button
          size="sm"
          variant="secondary"
          aria-pressed={mode === 'slider'}
          onClick={() => setMode(mode === 'side' ? 'slider' : 'side')}
        >
          {mode === 'side' ? 'Use the slider' : 'Side by side'}
        </Button>
      </div>
      {mode === 'side' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {[before, after].map((p) => (
            <figure key={p.id} className="space-y-1">
              <SecureImage
                id={p.id}
                variant="original"
                alt={caption(p)}
                className="w-full rounded-xl border border-gray-200"
              />
              <figcaption className="text-sm text-gray-800">{caption(p)}</figcaption>
            </figure>
          ))}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="relative overflow-hidden rounded-xl border border-gray-200">
            <SecureImage id={after.id} variant="original" alt={caption(after)} className="block w-full" />
            <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
              <SecureImage id={before.id} variant="original" alt={caption(before)} className="block w-full" />
            </div>
          </div>
          <Field
            label={`Before ${formatDateDMY(String(before.capturedAt))} ◂ ▸ after ${formatDateDMY(String(after.capturedAt))}`}
          >
            {(p) => (
              <input
                {...p}
                type="range"
                min={0}
                max={100}
                value={split}
                onChange={(e) => setSplit(Number(e.target.value))}
                className="w-full"
              />
            )}
          </Field>
        </div>
      )}
    </div>
  );
}

export function PhotoPanel({
  encounterId,
  appointmentId,
  patientId,
  signed,
}: {
  encounterId: string;
  appointmentId: string | null;
  patientId: string;
  signed: boolean;
}) {
  const lesionsQ = useApiQuery('/v1/derm/encounters/{encounterId}/lesions', { path: { encounterId } });
  const imagesQ = usePatientQuery(patientId, '/v1/clinical-images/patient/{patientId}', { path: { patientId } });
  const [lesionId, setLesionId] = React.useState('');
  const [region, setRegion] = React.useState('');
  const [laterality, setLaterality] = React.useState<(typeof LATERALITY)[number]>('NOT_APPLICABLE');
  const [imageType, setImageType] = React.useState<(typeof IMAGE_TYPES)[number]>('CLOSE_UP');
  const [sequence, setSequence] = React.useState('1');
  const [show, setShow] = React.useState(true);
  const [scale, setScale] = React.useState(true);
  const [consent, setConsent] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const [compare, setCompare] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const lesions = lesionsQ.data?.data.lesions ?? [];
  const lesion = lesions.find((l) => l.id === lesionId);
  const where = lesion ? lesion.region : region;
  const needsConsent = MEDIA_CONSENT_REGIONS.includes(where);
  const taken = (imagesQ.data?.data ?? []).filter((i) => i.encounterId === encounterId);
  const withPhotos = lesions.filter((l) => l.photos > 0);

  async function upload() {
    if (!appointmentId)
      return setStatus({ kind: 'error', text: 'This encounter has no appointment to file photographs under' });
    if (!file) return setStatus({ kind: 'error', text: 'Choose or take a photograph first' });
    if (!where) return setStatus({ kind: 'error', text: 'Choose the lesion or the region photographed' });
    if (needsConsent && !consent)
      return setStatus({ kind: 'error', text: 'Confirm the patient’s explicit consent to photograph this region' });
    const form = new FormData();
    form.append('file', file);
    form.append('region', where);
    form.append('laterality', lesion ? (lesion.side ?? 'NOT_APPLICABLE') : laterality);
    form.append('imageType', imageType);
    form.append('sequence', sequence || '1');
    form.append('showToPatient', String(show));
    form.append('encounterId', encounterId);
    if (lesion) form.append('lesionId', lesion.id);
    if (needsConsent) form.append('mediaConsent', 'true');
    if (scale) form.append('notes', 'Scale marker in frame');
    setBusy(true);
    setStatus(null);
    try {
      await apiClient.post(`/v1/clinical-images/appointments/${appointmentId}`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setStatus({ kind: 'ok', text: `Photograph saved${lesion ? ` for ${lesion.label}` : ''}.` });
      setFile(null);
      setSequence(String(Number(sequence || '1') + 1));
      if (fileRef.current) fileRef.current.value = '';
      await Promise.all([imagesQ.refetch(), lesionsQ.refetch()]);
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The photograph could not be saved' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="photos-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="photos-title" className="text-base font-semibold text-gray-900">
        Photography
      </h3>
      <details className="rounded-xl border border-gray-300 p-3 text-sm text-gray-800">
        <summary className="cursor-pointer font-medium text-gray-900">Capture protocol</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Use the same distance, pose and framing as at the earlier visit, so images compare.</li>
          <li>Overview first, then regional, then close-up; dermoscopy last.</li>
          <li>Even, diffuse light; no flash glare; plain background; jewellery removed from the field.</li>
          <li>Include a scale marker for close-ups.</li>
          <li>Location data is removed from every photograph when it is stored.</li>
        </ul>
      </details>
      {!signed && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Lesion">
            {(p) => (
              <Select {...p} value={lesionId} onChange={(e) => setLesionId(e.target.value)}>
                <option value="">Not linked to a lesion</option>
                {lesions
                  .filter((l) => l.status === 'ACTIVE')
                  .map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label} · {l.site}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          {!lesion && (
            <>
              <Field label="Region photographed" required>
                {(p) => (
                  <Select {...p} value={region} onChange={(e) => setRegion(e.target.value)}>
                    <option value="">Choose…</option>
                    {DERM_MAP.regions.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Side">
                {(p) => (
                  <Select
                    {...p}
                    value={laterality}
                    onChange={(e) => setLaterality(e.target.value as typeof laterality)}
                  >
                    {optionsOf(LATERALITY)}
                  </Select>
                )}
              </Field>
            </>
          )}
          <Field label="Image type">
            {(p) => (
              <Select {...p} value={imageType} onChange={(e) => setImageType(e.target.value as typeof imageType)}>
                {optionsOf(IMAGE_TYPES)}
              </Select>
            )}
          </Field>
          <Field label="Sequence">
            {(p) => <Input {...p} inputMode="numeric" value={sequence} onChange={(e) => setSequence(e.target.value)} />}
          </Field>
          <Field label="Photograph" required>
            {(p) => (
              <input
                {...p}
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                className="block w-full text-sm"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            )}
          </Field>
          <div className="flex flex-wrap items-end gap-2 sm:col-span-3">
            <ToggleChip pressed={show} onPressedChange={setShow}>
              Show to patient
            </ToggleChip>
            <ToggleChip pressed={scale} onPressedChange={setScale}>
              Scale marker in frame
            </ToggleChip>
          </div>
          {needsConsent && (
            <label className="flex items-start gap-2 rounded-xl border-2 border-amber-600 bg-amber-50 p-3 text-sm text-amber-900 sm:col-span-3">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-1"
              />
              <span>The patient has given explicit consent to photograph this region (recorded with the time).</span>
            </label>
          )}
          <div className="sm:col-span-3">
            <Button onClick={upload} loading={busy}>
              Save photograph
            </Button>
          </div>
        </div>
      )}
      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={status.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-teal-800'}
        >
          {status.text}
        </p>
      )}
      {taken.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold text-gray-900">Taken at this visit</h4>
          <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {taken.map((i) => {
              const label = lesions.find((l) => l.id === i.lesionId)?.label;
              const alt = `${label ? `${label}, ` : ''}${i.region}, ${human(i.imageType)}`;
              return (
                <li key={i.id}>
                  <SecureImage id={i.id} alt={alt} className="w-full rounded-lg border border-gray-200" />
                  <p className="text-xs text-gray-700">{alt}</p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {withPhotos.length > 0 && (
        <div className="space-y-2">
          <Field label="Compare a lesion over time">
            {(p) => (
              <Select {...p} value={compare} onChange={(e) => setCompare(e.target.value)}>
                <option value="">Choose a lesion…</option>
                {withPhotos.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label} · {l.site} ({l.photos})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {compare && <PhotoCompare patientId={patientId} lesionId={compare} />}
        </div>
      )}
    </section>
  );
}

// ── the progress card ─────────────────────────────────────────────────────────

export function DermSummaryCard({ patientId }: { patientId: string }) {
  const q = usePatientQuery(patientId, '/v1/derm/patients/{patientId}/summary', { path: { patientId } });
  const s = q.data?.data;
  if (!s) return null;
  const active = s.lesions.filter((l) => l.status === 'ACTIVE');
  return (
    <section
      aria-labelledby="derm-progress"
      className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
    >
      <h2 id="derm-progress" className="text-base font-semibold text-gray-900">
        Skin progress
      </h2>
      <p>
        {s.visits} signed visit{s.visits === 1 ? '' : 's'} · {active.length} active lesion
        {active.length === 1 ? '' : 's'}
      </p>
      {active.length > 0 && (
        <ul className="text-gray-800">
          {active.map((l) => (
            <li key={l.id}>
              {l.label} · {l.site} · seen {l.history.length}×
            </li>
          ))}
        </ul>
      )}
      {s.scores.map((sc) => {
        const from = sc.points[0]?.value;
        const to = sc.points.at(-1)?.value;
        const words = sc.points.length > 1 ? `from ${from} to ${to}` : `${to}`;
        return (
          <div key={sc.code}>
            <p>
              <span className="font-medium">{sc.label}: </span>
              {words}
            </p>
            <Trend points={sc.points} label={`${sc.label} trend ${words}`} />
          </div>
        );
      })}
      {s.uas7.value !== null ? (
        <p>
          <span className="font-medium">UAS7 (patient diary): </span>
          {s.uas7.value} / 42 · {s.uas7.from && formatDateDMY(s.uas7.from)}–{s.uas7.to && formatDateDMY(s.uas7.to)}
        </p>
      ) : (
        s.uas7.daysLogged > 0 && <p>UAS7: {s.uas7.daysLogged} of 7 diary days logged</p>
      )}
      {s.isotretinoin && (
        <p>
          <span className="font-medium">Isotretinoin so far: </span>
          {s.isotretinoin.totalMg} mg
          {s.isotretinoin.mgPerKg !== null
            ? ` · ${s.isotretinoin.mgPerKg} mg/kg (reference 120–150 mg/kg, information only)`
            : ' · no current weight'}
        </p>
      )}
      {s.phototherapyJcm2 && (
        <p>
          <span className="font-medium">Phototherapy so far: </span>
          {s.phototherapyJcm2.value} J/cm²
        </p>
      )}
      <p>
        <span className="font-medium">Next follow-up: </span>
        {s.nextFollowUp ? formatDateDMY(s.nextFollowUp) : 'none planned'}
      </p>
    </section>
  );
}
