import * as React from 'react';
import {
  diagramById,
  siteLabel,
  HIDDEN_BY_DEFAULT,
  type Annotation,
  type AnnotationKind,
} from '@medivault/clinical-core/diagrams';
import { Button } from '../ui/button';
import { Input, Select } from '../ui/field';
import { human } from '../clinical/RecallEditor';
import { ARTWORK, centre, type HitRegion, type Shape } from './artwork';

// Diagram engine (brief §7.0.7): layered SVG artwork with named hit regions; findings are
// structured annotations with coordinates (stored as rows, never as an image). Clicking the
// drawing is a shortcut; the "Add a finding" form is the keyboard and screen-reader path, and
// every finding is listed with its site in words. Paired regions carry their side. Views hidden
// by default (the genital inset) are opened deliberately, or shown when a finding is on them.

const KIND_LABEL: Record<AnnotationKind, string> = { area: 'Area', pin: 'Point', arrow: 'Radiating (arrow)' };
let seq = 0;
const newId = () => `a${Date.now().toString(36)}${(seq++).toString(36)}`;

function ShapeEl({ s, ...rest }: { s: Shape } & React.SVGProps<SVGEllipseElement & SVGRectElement>) {
  return s.type === 'ellipse' ? (
    <ellipse cx={s.cx} cy={s.cy} rx={s.rx} ry={s.ry} {...rest} />
  ) : (
    <rect x={s.x} y={s.y} width={s.w} height={s.h} rx={s.r} {...rest} />
  );
}

export function DiagramEditor({
  diagram,
  label,
  value,
  onChange,
  readOnly = false,
}: {
  diagram: string;
  label: string;
  value: Annotation[] | null;
  onChange?: (v: Annotation[] | null) => void;
  readOnly?: boolean;
}) {
  const config = diagramById(diagram);
  const art = ARTWORK[diagram];
  const list = value ?? [];
  const [view, setView] = React.useState(config?.views[0]?.id ?? '');
  const [kind, setKind] = React.useState<AnnotationKind>('area');
  const [finding, setFinding] = React.useState(config?.findings[0] ?? 'PAIN');
  const [arrowFrom, setArrowFrom] = React.useState<{ hit: HitRegion; x: number; y: number } | null>(null);
  const [site, setSite] = React.useState('');
  const [revealed, setRevealed] = React.useState(false);
  const uid = React.useId().replace(/:/g, '');
  if (!config || !art) return <p className="text-sm text-red-700">Unknown diagram {diagram}.</p>;
  const { w, h } = art.viewBox;
  const hits = art.views[view] ?? [];
  const emit = (next: Annotation[]) => onChange?.(next.length ? next : null);
  const hiddenViews = config.views.filter(
    (v) => HIDDEN_BY_DEFAULT.includes(v.id) && !revealed && !list.some((a) => a.view === v.id),
  );
  const views = config.views.filter((v) => !hiddenViews.includes(v));

  const add = (hit: HitRegion, x: number, y: number, end?: { x: number; y: number }) =>
    emit([
      ...list,
      {
        id: newId(),
        kind: end ? 'arrow' : kind === 'arrow' ? 'pin' : kind,
        view,
        region: hit.region,
        ...(hit.side && { side: hit.side }),
        finding,
        x: Math.round((x / w) * 1000) / 1000,
        y: Math.round((y / h) * 1000) / 1000,
        ...(end && { x2: Math.round((end.x / w) * 1000) / 1000, y2: Math.round((end.y / h) * 1000) / 1000 }),
      },
    ]);
  const update = (id: string, patch: Partial<Annotation>) =>
    emit(
      list.map((a) =>
        a.id === id
          ? (Object.fromEntries(
              Object.entries({ ...a, ...patch }).filter(([, v]) => v !== undefined),
            ) as unknown as Annotation)
          : a,
      ),
    );

  const onSvgClick = (ev: React.MouseEvent<SVGSVGElement>) => {
    if (readOnly) return;
    const t = ev.target as SVGElement;
    const idx = t.dataset.hit;
    if (idx === undefined) return;
    const hit = hits[Number(idx)];
    if (!hit) return;
    const box = ev.currentTarget.getBoundingClientRect();
    const x = ((ev.clientX - box.left) / box.width) * w;
    const y = ((ev.clientY - box.top) / box.height) * h;
    if (kind !== 'arrow') return add(hit, x, y);
    if (!arrowFrom) return setArrowFrom({ hit, x, y });
    add(arrowFrom.hit, arrowFrom.x, arrowFrom.y, { x, y });
    setArrowFrom(null);
  };
  const addFromForm = () => {
    const hit = hits[Number(site)];
    if (!hit) return;
    const c = centre(hit.shape);
    add(hit, c.x, c.y);
    setSite('');
  };

  const onView = list.filter((a) => a.view === view);
  const intensityFill = (i?: number) => `rgba(185, 28, 28, ${0.18 + ((i ?? 5) / 10) * 0.5})`;
  const viewLabel = config.views.find((v) => v.id === view)?.label ?? view;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`${label}: view`}>
        {views.map((v) => (
          <Button
            key={v.id}
            size="sm"
            variant={v.id === view ? 'primary' : 'secondary'}
            aria-pressed={v.id === view}
            onClick={() => {
              setView(v.id);
              setArrowFrom(null);
            }}
          >
            {v.label}
          </Button>
        ))}
        {hiddenViews.map((v) => (
          <Button
            key={v.id}
            size="sm"
            variant="ghost"
            onClick={() => {
              setRevealed(true);
              setView(v.id);
              setArrowFrom(null);
            }}
          >
            Open the {v.label.replace(/ \(.*\)$/, '').toLowerCase()} view
          </Button>
        ))}
        {!readOnly && (
          <>
            <label htmlFor={`${uid}-kind`} className="ml-2 text-sm text-gray-900">
              Mark as
            </label>
            <Select
              id={`${uid}-kind`}
              className="w-auto"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as AnnotationKind);
                setArrowFrom(null);
              }}
            >
              {config.kinds.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </Select>
            <label htmlFor={`${uid}-finding`} className="text-sm text-gray-900">
              Finding
            </label>
            <Select
              id={`${uid}-finding`}
              className="w-auto"
              value={finding}
              onChange={(e) => setFinding(e.target.value)}
            >
              {config.findings.map((f) => (
                <option key={f} value={f}>
                  {human(f)}
                </option>
              ))}
            </Select>
          </>
        )}
      </div>
      <div className="grid gap-4 md:grid-cols-[minmax(0,16rem)_1fr]">
        <div>
          {/* Clicking the drawing is a pointer shortcut; the "Add a finding" form is the keyboard path. */}
          <svg
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={`${label}, ${viewLabel} view: ${onView.length} finding${onView.length === 1 ? '' : 's'}`}
            className={`w-full max-w-[16rem] rounded-xl border border-gray-200 bg-slate-50 ${readOnly ? '' : 'cursor-crosshair'}`}
            onClick={onSvgClick}
          >
            <defs>
              <marker
                id={`${uid}-arrow`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M0,0 L10,5 L0,10 z" fill="#991b1b" />
              </marker>
            </defs>
            {hits.map((hit, i) => {
              const marked = onView.some(
                (a) => a.kind === 'area' && a.region === hit.region && (a.side ?? null) === (hit.side ?? null),
              );
              const area = onView.find(
                (a) => a.kind === 'area' && a.region === hit.region && (a.side ?? null) === (hit.side ?? null),
              );
              return (
                <ShapeEl
                  key={i}
                  s={hit.shape}
                  data-hit={i}
                  fill={marked ? intensityFill(area?.intensity) : '#e2e8f0'}
                  stroke="#64748b"
                  strokeWidth={0.8}
                />
              );
            })}
            {onView
              .filter((a) => a.kind !== 'area')
              .map((a) =>
                a.kind === 'arrow' ? (
                  <line
                    key={a.id}
                    x1={a.x * w}
                    y1={a.y * h}
                    x2={(a.x2 ?? a.x) * w}
                    y2={(a.y2 ?? a.y) * h}
                    stroke="#991b1b"
                    strokeWidth={2}
                    markerEnd={`url(#${uid}-arrow)`}
                    pointerEvents="none"
                  />
                ) : (
                  <circle key={a.id} cx={a.x * w} cy={a.y * h} r={4} fill="#991b1b" pointerEvents="none" />
                ),
              )}
            {arrowFrom && <circle cx={arrowFrom.x} cy={arrowFrom.y} r={3} fill="#1d4ed8" pointerEvents="none" />}
          </svg>
          {kind === 'arrow' && !readOnly && (
            <p className="mt-1 text-xs text-gray-700" role="status">
              {arrowFrom ? 'Now click where the symptoms spread to.' : 'Click where the symptoms start.'}
            </p>
          )}
        </div>
        <div className="space-y-3">
          {!readOnly && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <label htmlFor={`${uid}-site`} className="block text-sm text-gray-900">
                  Add a finding at
                </label>
                <Select id={`${uid}-site`} value={site} onChange={(e) => setSite(e.target.value)}>
                  <option value="">Choose a site ({viewLabel.toLowerCase()})…</option>
                  {hits.map((hit, i) => (
                    <option key={i} value={i}>
                      {siteLabel(config, hit)}
                    </option>
                  ))}
                </Select>
              </div>
              <Button size="sm" variant="secondary" disabled={site === ''} onClick={addFromForm}>
                Add {human(finding).toLowerCase()} {kind === 'pin' ? 'point' : 'area'}
              </Button>
            </div>
          )}
          {list.length === 0 ? (
            <p className="text-sm text-gray-700">No findings marked.</p>
          ) : (
            <ul className="space-y-2" aria-label={`${label}: findings`}>
              {list.map((a, i) => (
                <li key={a.id} className="rounded-lg border border-gray-200 p-2 text-sm">
                  <p className="font-medium text-gray-900">
                    {i + 1}. {siteLabel(config, a)} · {config.views.find((v) => v.id === a.view)?.label} ·{' '}
                    {KIND_LABEL[a.kind]}
                  </p>
                  {readOnly ? (
                    <p className="text-gray-800">
                      {human(a.finding)}
                      {a.intensity !== undefined ? ` ${a.intensity}/10` : ''}
                      {a.note ? ` — ${a.note}` : ''}
                    </p>
                  ) : (
                    <div className="mt-1 grid gap-2 sm:grid-cols-[auto_6rem_1fr_auto] sm:items-end">
                      <Select
                        aria-label={`Finding ${i + 1}`}
                        value={a.finding}
                        onChange={(e) => update(a.id, { finding: e.target.value })}
                      >
                        {config.findings.map((f) => (
                          <option key={f} value={f}>
                            {human(f)}
                          </option>
                        ))}
                      </Select>
                      <Input
                        aria-label={`Intensity 0–10, finding ${i + 1}`}
                        type="number"
                        min={0}
                        max={10}
                        step={1}
                        value={a.intensity ?? ''}
                        onChange={(e) =>
                          update(a.id, { intensity: e.target.value === '' ? undefined : Number(e.target.value) })
                        }
                      />
                      <Input
                        aria-label={`Note, finding ${i + 1}`}
                        maxLength={200}
                        value={a.note ?? ''}
                        onChange={(e) => update(a.id, { note: e.target.value || undefined })}
                      />
                      <Button variant="ghost" size="sm" onClick={() => emit(list.filter((x) => x.id !== a.id))}>
                        Remove finding {i + 1}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
