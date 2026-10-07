import * as React from 'react';
import {
  CARIES_DEPTH,
  CODE_LABELS,
  dentalAlerts,
  furcationEntrances,
  ICDAS,
  itemProblem,
  itemText,
  ITEM_STATES,
  laVisitCheck,
  LA_TECHNIQUES,
  MATERIALS,
  MISSING_REASONS,
  OBTURATION_QUALITY,
  parse,
  perioSuggestions,
  perioSummary,
  PROCEDURE_DETAILS,
  PROCEDURE_LABELS,
  PROCEDURE_TYPES,
  render as renderTooth,
  RESTORATION_CONDITION,
  SEXTANT_LABELS,
  SITES,
  SURFACE_CODES,
  SURFACE_LABELS,
  SURFACES,
  TOOTH_CODES,
  toothName,
  WEAR_TYPES,
  type ChartItem,
  type ChartTooth,
  type DentitionKind,
  type ItemCode,
  type ItemState,
  type LaRecord,
  type Notation,
  type OdontogramContent,
  type PerioChart,
  type PerioTooth,
  type ProcedureType,
  type Site,
  type Surface,
} from '@medivault/clinical-core/dental';
import { LA_LIMITS } from '@medivault/clinical-core/calc';
import { Button } from '../../ui/button';
import { Field, Input, Select, Textarea } from '../../ui/field';
import { SegmentedControl, ToggleChip } from '../../ui/choice';
import { EmptyState, ErrorState, Skeleton } from '../../ui/states';
import { requestIdOf, useApiQuery, usePatientQuery } from '../../../lib/api/query';
import { apiSend, type Output } from '../../../lib/api/typed';
import apiClient, { errorMessage, idempotencyKey } from '../../../utils/api';
import { SecureImage } from '../SecureImage';
import { formatDateDMY } from '../../../utils/helpers';
import { human } from '../RecallEditor';
import { Trend } from './PhysioSummary';

// Dentistry workspace panels (brief §7.3): the odontogram (the record — whole-tooth and surface
// items, Existing / Planned / Completed shown by colour and pattern, compared with the previous
// version), the periodontal chart with fast keyboard entry and its summary, procedures with the
// local-anaesthetic check, the history banners and the progress card. Teeth are shown in the
// clinician's notation (FDI, Universal or Palmer) and always named in words for screen readers.

type OdontogramView = Output<'/v1/dental/encounters/{encounterId}/odontogram', 'get'>['data'];
type PerioView = Output<'/v1/dental/encounters/{encounterId}/perio', 'get'>['data'];
type ProceduresView = Output<'/v1/dental/encounters/{encounterId}/procedures', 'get'>['data'];
type Status = { kind: 'ok' | 'error'; text: string } | null;

const StatusLine = ({ status }: { status: Status }) =>
  status ? (
    <p
      role={status.kind === 'error' ? 'alert' : 'status'}
      className={status.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-teal-800'}
    >
      {status.text}
    </p>
  ) : null;

// ── notation preference (a per-viewer convenience) ───────────────────────────

const NOTATIONS: readonly Notation[] = ['FDI', 'Universal', 'Palmer'];
const NOTATION_KEY = 'mv.dental.notation';
function readNotation(): Notation {
  try {
    const v = window.localStorage.getItem(NOTATION_KEY);
    return NOTATIONS.includes(v as Notation) ? (v as Notation) : 'FDI';
  } catch {
    return 'FDI'; // storage unavailable (private mode): FDI
  }
}
export function useNotation() {
  const [notation, setNotation] = React.useState<Notation>(() =>
    typeof window === 'undefined' ? 'FDI' : readNotation(),
  );
  const choose = (n: Notation) => {
    setNotation(n);
    try {
      window.localStorage.setItem(NOTATION_KEY, n);
    } catch {
      // not remembered on this device; the choice still applies now
    }
  };
  return [notation, choose] as const;
}
export const toothLabel = (fdi: number, n: Notation) => renderTooth(fdi, n) ?? String(fdi);
export const toothWords = (fdi: number) => `${toothName(fdi) ?? fdi} (FDI ${fdi})`;

function NotationPicker({ notation, onChange }: { notation: Notation; onChange: (n: Notation) => void }) {
  return (
    <SegmentedControl
      label="Tooth notation"
      options={NOTATIONS.map((n) => ({ value: n, label: n }))}
      value={notation}
      onChange={onChange}
    />
  );
}

// ── the chart drawing ─────────────────────────────────────────────────────────

const UPPER = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
const LOWER = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
const UPPER_PRIMARY = [55, 54, 53, 52, 51, 61, 62, 63, 64, 65];
const LOWER_PRIMARY = [85, 84, 83, 82, 81, 71, 72, 73, 74, 75];
const rowsFor = (d: DentitionKind) =>
  d === 'PERMANENT'
    ? [UPPER, LOWER]
    : d === 'PRIMARY'
      ? [UPPER_PRIMARY, LOWER_PRIMARY]
      : [UPPER, UPPER_PRIMARY, LOWER_PRIMARY, LOWER];

const STATE_STYLE: Record<ItemState, { colour: string; fill: (uid: string) => string; label: string }> = {
  EXISTING: { colour: '#1d4ed8', fill: () => '#1d4ed8', label: 'Existing — solid blue' },
  PLANNED: { colour: '#b91c1c', fill: (u) => `url(#${u}-planned)`, label: 'Planned — red hatching' },
  COMPLETED: { colour: '#15803d', fill: (u) => `url(#${u}-completed)`, label: 'Completed — green dots' },
};

function Patterns({ uid }: { uid: string }) {
  return (
    <defs>
      <pattern id={`${uid}-planned`} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="4" height="4" fill="#fee2e2" />
        <line x1="0" y1="0" x2="0" y2="4" stroke="#b91c1c" strokeWidth="2" />
      </pattern>
      <pattern id={`${uid}-completed`} width="4" height="4" patternUnits="userSpaceOnUse">
        <rect width="4" height="4" fill="#dcfce7" />
        <circle cx="2" cy="2" r="1.1" fill="#15803d" />
      </pattern>
    </defs>
  );
}

/** One tooth: centre occlusal / incisal, outer buccal and lingual, sides mesial and distal. */
function ToothGlyph({ fdi, tooth, uid }: { fdi: number; tooth: ChartTooth | undefined; uid: string }) {
  const q = Math.floor(fdi / 10);
  // Mesial faces the midline: on the viewer's right for the patient's right quadrants.
  const mesialRight = q === 1 || q === 4 || q === 5 || q === 8;
  const upper = q === 1 || q === 2 || q === 5 || q === 6;
  const at = (s: Surface) =>
    tooth?.items
      .filter((i) => i.surface === s)
      .sort((a, b) => ITEM_STATES.indexOf(b.state) - ITEM_STATES.indexOf(a.state))[0];
  const fill = (s: Surface) => {
    const i = at(s);
    return i ? STATE_STYLE[i.state].fill(uid) : '#ffffff';
  };
  const whole = tooth?.items.filter((i) => !i.surface) ?? [];
  const has = (c: ItemCode) => whole.find((i) => i.code === c);
  const missing = has('MISSING');
  const extraction = has('EXTRACTION');
  const crown = has('CROWN') ?? has('BRIDGE_ABUTMENT');
  const rct = has('RCT');
  const implant = has('IMPLANT');
  const pontic = has('BRIDGE_PONTIC');
  const top: Surface = upper ? 'B_L' : 'L_P';
  const bottom: Surface = upper ? 'L_P' : 'B_L';
  const left: Surface = mesialRight ? 'D' : 'M';
  const right: Surface = mesialRight ? 'M' : 'D';
  return (
    <svg viewBox="0 0 30 30" className="h-9 w-9" aria-hidden="true" focusable="false">
      <polygon points="0,0 30,0 22,8 8,8" fill={fill(top)} stroke="#475569" strokeWidth="0.8" />
      <polygon points="0,30 30,30 22,22 8,22" fill={fill(bottom)} stroke="#475569" strokeWidth="0.8" />
      <polygon points="0,0 8,8 8,22 0,30" fill={fill(left)} stroke="#475569" strokeWidth="0.8" />
      <polygon points="30,0 22,8 22,22 30,30" fill={fill(right)} stroke="#475569" strokeWidth="0.8" />
      <rect x="8" y="8" width="14" height="14" fill={fill('O_I')} stroke="#475569" strokeWidth="0.8" />
      {crown && (
        <rect
          x="1"
          y="1"
          width="28"
          height="28"
          fill="none"
          stroke={STATE_STYLE[crown.state].colour}
          strokeWidth="2.5"
        />
      )}
      {rct && <line x1="15" y1="3" x2="15" y2="27" stroke={STATE_STYLE[rct.state].colour} strokeWidth="3" />}
      {implant && (
        <text x="15" y="20" textAnchor="middle" fontSize="14" fontWeight="700" fill={STATE_STYLE[implant.state].colour}>
          I
        </text>
      )}
      {pontic && <line x1="0" y1="15" x2="30" y2="15" stroke={STATE_STYLE[pontic.state].colour} strokeWidth="3" />}
      {(missing || extraction) && (
        <g
          stroke={missing ? '#111827' : STATE_STYLE[(extraction as ChartItem).state].colour}
          strokeWidth="2.5"
          strokeDasharray={missing ? undefined : '3 2'}
        >
          <line x1="2" y1="2" x2="28" y2="28" />
          <line x1="28" y1="2" x2="2" y2="28" />
        </g>
      )}
    </svg>
  );
}

function ChartGrid({
  content,
  notation,
  selected,
  onSelect,
  label,
}: {
  content: OdontogramContent;
  notation: Notation;
  selected?: number | null;
  onSelect?: (fdi: number) => void;
  label: string;
}) {
  const uid = React.useId().replace(/:/g, '');
  const byTooth = new Map(content.teeth.map((t) => [t.tooth, t]));
  return (
    <div className="space-y-1 overflow-x-auto" role="group" aria-label={label}>
      <svg width="0" height="0" className="absolute" aria-hidden="true">
        <Patterns uid={uid} />
      </svg>
      {rowsFor(content.dentition).map((row, r) => (
        <div
          key={r}
          className={`flex gap-0.5 ${r === rowsFor(content.dentition).length / 2 ? 'border-t-2 border-gray-400 pt-1' : ''}`}
        >
          {row.map((fdi) => {
            const t = byTooth.get(fdi);
            const words = t?.items.length ? `: ${t.items.map(itemText).join('; ')}` : ': nothing recorded';
            const name = `Tooth ${toothLabel(fdi, notation)}, ${toothWords(fdi)}${words}${t?.mobility ? `; mobility ${t.mobility}` : ''}`;
            const glyph = (
              <>
                <ToothGlyph fdi={fdi} tooth={t} uid={uid} />
                <span className="text-[10px] leading-none text-gray-900">{toothLabel(fdi, notation)}</span>
              </>
            );
            return onSelect ? (
              <button
                key={fdi}
                type="button"
                aria-label={name}
                aria-pressed={selected === fdi}
                onClick={() => onSelect(fdi)}
                className={`flex min-h-[44px] min-w-[2.5rem] flex-col items-center rounded-md p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 ${selected === fdi ? 'bg-teal-100 ring-2 ring-teal-700' : 'hover:bg-gray-100'}`}
              >
                {glyph}
              </button>
            ) : (
              <span key={fdi} role="img" aria-label={name} className="flex min-w-[2.5rem] flex-col items-center p-0.5">
                {glyph}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-3 text-xs text-gray-800" aria-label="Chart legend">
      {ITEM_STATES.map((s) => (
        <li key={s} className="flex items-center gap-1">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-3 border border-gray-500"
            style={{
              background:
                s === 'EXISTING'
                  ? STATE_STYLE.EXISTING.colour
                  : s === 'PLANNED'
                    ? 'repeating-linear-gradient(45deg,#b91c1c 0 2px,#fee2e2 2px 4px)'
                    : 'radial-gradient(#15803d 1px,#dcfce7 1.2px) 0 0/4px 4px',
            }}
          />
          {STATE_STYLE[s].label}
        </li>
      ))}
      <li>✕ missing (dashed: extraction) · frame: crown · line: root canal / pontic · I: implant</li>
    </ul>
  );
}

// ── adding an item to a tooth ─────────────────────────────────────────────────

const FINDING_ONLY = [
  'CARIES',
  'WEAR',
  'HYPOPLASIA',
  'FLUOROSIS',
  'FRACTURE',
  'MISSING',
  'UNERUPTED',
  'IMPACTED',
  'RETAINED_ROOT',
];
const statesFor = (code: ItemCode): readonly ItemState[] =>
  FINDING_ONLY.includes(code) ? ['EXISTING'] : code === 'EXTRACTION' ? ['PLANNED', 'COMPLETED'] : ITEM_STATES;

function ItemForm({ onAdd }: { onAdd: (i: ChartItem) => void }) {
  const [surface, setSurface] = React.useState<Surface | ''>('O_I');
  const [code, setCode] = React.useState<ItemCode>('CARIES');
  const [state, setState] = React.useState<ItemState>('EXISTING');
  const [d, setD] = React.useState<Partial<ChartItem>>({});
  const codes = surface ? SURFACE_CODES : TOOTH_CODES;
  const item = { ...(surface && { surface }), code, state, ...d } as ChartItem;
  const problem = itemProblem(item);
  const sel = <K extends keyof ChartItem>(k: K, label: string, list: readonly (string | number)[]) => (
    <Field label={label}>
      {(p) => (
        <Select
          {...p}
          value={d[k] === undefined ? '' : String(d[k])}
          onChange={(e) => {
            const v = e.target.value;
            setD((x) => ({ ...x, [k]: v === '' ? undefined : typeof list[0] === 'number' ? Number(v) : v }));
          }}
        >
          <option value="">Choose…</option>
          {list.map((v) => (
            <option key={v} value={v}>
              {typeof v === 'number' ? v : human(v)}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <Field label="Where">
        {(p) => (
          <Select
            {...p}
            value={surface}
            onChange={(e) => {
              const s = e.target.value as Surface | '';
              setSurface(s);
              const list = s ? SURFACE_CODES : TOOTH_CODES;
              if (!list.includes(code)) setCode(list[0] as ItemCode);
            }}
          >
            <option value="">Whole tooth</option>
            {SURFACES.map((s) => (
              <option key={s} value={s}>
                Surface: {SURFACE_LABELS[s]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Finding or treatment">
        {(p) => (
          <Select
            {...p}
            value={code}
            onChange={(e) => {
              const c = e.target.value as ItemCode;
              setCode(c);
              setD({});
              if (!statesFor(c).includes(state)) setState(statesFor(c)[0] as ItemState);
            }}
          >
            {codes.map((c) => (
              <option key={c} value={c}>
                {CODE_LABELS[c]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="State">
        {(p) => (
          <Select {...p} value={state} onChange={(e) => setState(e.target.value as ItemState)}>
            {statesFor(code).map((s) => (
              <option key={s} value={s}>
                {human(s)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {code === 'CARIES' && (
        <>
          {sel('icdas', 'ICDAS code', ICDAS)}
          {sel('depth', 'Depth', CARIES_DEPTH)}
        </>
      )}
      {['RESTORATION', 'CROWN', 'BRIDGE_ABUTMENT', 'BRIDGE_PONTIC', 'VENEER'].includes(code) &&
        sel('material', 'Material', MATERIALS)}
      {code === 'RESTORATION' && state === 'EXISTING' && sel('condition', 'Condition', RESTORATION_CONDITION)}
      {code === 'MISSING' && sel('reason', 'Reason', MISSING_REASONS)}
      {code === 'RCT' && state !== 'PLANNED' && sel('quality', 'Obturation quality', OBTURATION_QUALITY)}
      {code === 'WEAR' && sel('wear', 'Type of wear', WEAR_TYPES)}
      <div className="flex items-end gap-2 sm:col-span-3">
        <Button size="sm" variant="secondary" disabled={!!problem} onClick={() => onAdd(item)}>
          Add to tooth
        </Button>
        {problem && <span className="text-sm text-amber-900">{problem}</span>}
      </div>
    </div>
  );
}

// ── radiographs and photographs of one tooth ─────────────────────────────────

function ToothImages({
  patientId,
  encounterId,
  appointmentId,
  tooth,
  editable,
}: {
  patientId: string;
  encounterId: string;
  appointmentId: string | null;
  tooth: number;
  editable: boolean;
}) {
  const q = usePatientQuery(patientId, '/v1/clinical-images/patient/{patientId}', {
    path: { patientId },
    query: { toothFdi: tooth },
  });
  const [kind, setKind] = React.useState<'RADIOGRAPH' | 'INTRAORAL'>('RADIOGRAPH');
  const [file, setFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<Status>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const images = q.data?.data ?? [];
  const quadrant = Math.floor(tooth / 10);

  async function upload() {
    if (!appointmentId)
      return setStatus({ kind: 'error', text: 'This encounter has no appointment to file images under' });
    if (!file) return setStatus({ kind: 'error', text: 'Choose the image first' });
    const form = new FormData();
    form.append('file', file);
    form.append('region', `Tooth ${tooth} (${toothName(tooth) ?? ''})`);
    form.append('laterality', [1, 4, 5, 8].includes(quadrant) ? 'RIGHT' : 'LEFT');
    form.append('imageType', kind);
    form.append('toothFdi', String(tooth));
    form.append('encounterId', encounterId);
    setBusy(true);
    setStatus(null);
    try {
      await apiClient.post(`/v1/clinical-images/appointments/${appointmentId}`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setStatus({
        kind: 'ok',
        text: `${kind === 'RADIOGRAPH' ? 'Radiograph' : 'Photograph'} saved for tooth ${tooth}.`,
      });
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      await q.refetch();
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The image could not be saved' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-gray-900">Radiographs and photographs of this tooth</p>
      {images.length === 0 ? (
        <p className="text-sm text-gray-700">None yet.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {images.map((i) => {
            const alt = `${human(i.imageType)}, tooth ${tooth}, ${formatDateDMY(String(i.capturedAt))}`;
            return (
              <li key={i.id}>
                <SecureImage id={i.id} alt={alt} className="w-full rounded-lg border border-gray-200" />
                <p className="text-xs text-gray-700">{alt}</p>
              </li>
            );
          })}
        </ul>
      )}
      {editable && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Image">
            {(p) => (
              <Select {...p} className="w-auto" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="RADIOGRAPH">Radiograph</option>
                <option value="INTRAORAL">Intra-oral photograph</option>
              </Select>
            )}
          </Field>
          <Field label="File">
            {(p) => (
              <input
                {...p}
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="block text-sm"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            )}
          </Field>
          <Button size="sm" variant="secondary" onClick={upload} loading={busy}>
            Save image of tooth {tooth}
          </Button>
        </div>
      )}
      <StatusLine status={status} />
    </div>
  );
}

// ── the odontogram editor ─────────────────────────────────────────────────────

export function OdontogramPanel({
  encounterId,
  signed,
  patientId,
  appointmentId,
}: {
  encounterId: string;
  signed: boolean;
  patientId: string;
  appointmentId: string | null;
}) {
  const q = useApiQuery('/v1/dental/encounters/{encounterId}/odontogram', { path: { encounterId } });
  const [notation, setNotation] = useNotation();
  const [work, setWork] = React.useState<OdontogramContent | null>(null);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [showPrevious, setShowPrevious] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<Status>(null);

  if (q.isPending) return <Skeleton lines={8} />;
  if (q.isError)
    return (
      <ErrorState
        message="The odontogram could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const v: OdontogramView = q.data.data;
  const editable = v.editable && !signed;
  const content = work ?? (v.draft?.content as OdontogramContent | undefined) ?? null;
  const dirty = work !== null;
  const tooth = selected !== null ? content?.teeth.find((t) => t.tooth === selected) : undefined;

  const update = (fdi: number, f: (t: ChartTooth) => ChartTooth) => {
    if (!content) return;
    const cur = content.teeth.find((t) => t.tooth === fdi) ?? { tooth: fdi, items: [] };
    const next = f(cur);
    const rest = content.teeth.filter((t) => t.tooth !== fdi);
    const keep = next.items.length || next.mobility !== undefined || next.notes;
    setWork({ ...content, teeth: (keep ? [...rest, next] : rest).sort((a, b) => a.tooth - b.tooth) });
  };

  async function save() {
    if (!content) return;
    setBusy(true);
    setStatus(null);
    try {
      await apiSend('put', '/v1/dental/encounters/{encounterId}/odontogram', {
        path: { encounterId },
        body: { ...(v.draft && { version: v.draft.version }), content } as never,
      });
      setWork(null);
      await q.refetch();
      setStatus({ kind: 'ok', text: 'Odontogram saved.' });
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The odontogram could not be saved' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="odontogram-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="odontogram-title" className="text-base font-semibold text-gray-900">
          Odontogram{v.draft ? ` — version ${v.draft.versionNo}` : ''}
        </h3>
        <NotationPicker notation={notation} onChange={setNotation} />
      </div>
      {!content ? (
        editable ? (
          <div className="flex flex-wrap gap-2">
            {v.suggested && v.previous && (
              <Button onClick={() => setWork(v.suggested as OdontogramContent)}>
                Start from the last chart (version {v.previous.versionNo}, {formatDateDMY(String(v.previous.at))})
              </Button>
            )}
            {(['PERMANENT', 'MIXED', 'PRIMARY'] as const).map((d) => (
              <Button key={d} variant="secondary" onClick={() => setWork({ dentition: d, teeth: [] })}>
                New {d.toLowerCase()} chart
              </Button>
            ))}
          </div>
        ) : (
          <EmptyState title="No odontogram was recorded in this visit." />
        )
      ) : (
        <>
          <Legend />
          <ChartGrid
            content={content}
            notation={notation}
            selected={selected}
            onSelect={editable ? setSelected : undefined}
            label={`Odontogram, ${content.dentition.toLowerCase()} dentition — choose a tooth to record on it`}
          />
          {editable && selected !== null && (
            <div className="space-y-2 rounded-xl border border-teal-700 p-3">
              <p className="text-sm font-semibold text-gray-900">
                Tooth {toothLabel(selected, notation)} — {toothWords(selected)}
              </p>
              {tooth?.items.length ? (
                <ul className="space-y-1 text-sm" aria-label={`Recorded on tooth ${selected}`}>
                  {tooth.items.map((i, k) => (
                    <li key={k} className="flex flex-wrap items-center gap-2">
                      <span>{itemText(i)}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => update(selected, (t) => ({ ...t, items: t.items.filter((_, j) => j !== k) }))}
                      >
                        Remove {CODE_LABELS[i.code].toLowerCase()}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-gray-700">Nothing recorded on this tooth.</p>
              )}
              <ItemForm onAdd={(i) => update(selected, (t) => ({ ...t, items: [...t.items, i] }))} />
              <ToothImages
                patientId={patientId}
                encounterId={encounterId}
                appointmentId={appointmentId}
                tooth={selected}
                editable={editable}
              />
              <Field label="Mobility (Miller)">
                {(p) => (
                  <Select
                    {...p}
                    className="w-auto"
                    value={tooth?.mobility ?? ''}
                    onChange={(e) =>
                      update(selected, (t) => {
                        const rest = Object.fromEntries(
                          Object.entries(t).filter(([k]) => k !== 'mobility'),
                        ) as unknown as ChartTooth;
                        return e.target.value === ''
                          ? rest
                          : { ...rest, mobility: Number(e.target.value) as ChartTooth['mobility'] };
                      })
                    }
                  >
                    <option value="">Not recorded</option>
                    {[0, 1, 2, 3].map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          )}
          {editable && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={save} loading={busy} disabled={!dirty}>
                Save odontogram
              </Button>
              {dirty && (
                <Button variant="ghost" onClick={() => setWork(null)}>
                  Undo unsaved changes
                </Button>
              )}
            </div>
          )}
        </>
      )}
      <StatusLine status={status} />
      {v.problems.length > 0 && <p className="text-sm text-amber-900">{v.problems.join(' · ')}</p>}
      {v.previous && (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold text-gray-900">
            Compared with version {v.previous.versionNo} ({formatDateDMY(String(v.previous.at))})
          </h4>
          {v.diff.length === 0 ? (
            <p className="text-sm text-gray-700">
              {v.draft ? 'No changes.' : 'Save this visit’s chart to see the changes.'}
            </p>
          ) : (
            <ul className="list-disc pl-5 text-sm text-gray-900" aria-label="Changes since the previous version">
              {v.diff.map((c, i) => (
                <li key={i}>
                  Tooth {toothLabel(c.tooth, notation)}:{' '}
                  {c.kind === 'added'
                    ? `added ${c.after}`
                    : c.kind === 'removed'
                      ? `removed ${c.before}`
                      : `${c.before} → ${c.after}`}
                </li>
              ))}
            </ul>
          )}
          <Button size="sm" variant="secondary" aria-pressed={showPrevious} onClick={() => setShowPrevious((x) => !x)}>
            {showPrevious ? 'Hide the previous chart' : 'Show the previous chart side by side'}
          </Button>
          {showPrevious && (
            <div className="grid gap-3 lg:grid-cols-2">
              <ChartGrid
                content={v.previous.content as OdontogramContent}
                notation={notation}
                label={`Previous odontogram, version ${v.previous.versionNo}`}
              />
              {content && <ChartGrid content={content} notation={notation} label="This visit’s odontogram" />}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ── periodontal chart ─────────────────────────────────────────────────────────

const QUADRANTS: Array<{ id: string; label: string; teeth: number[] }> = [
  { id: 'UR', label: 'Upper right', teeth: [18, 17, 16, 15, 14, 13, 12, 11] },
  { id: 'UL', label: 'Upper left', teeth: [21, 22, 23, 24, 25, 26, 27, 28] },
  { id: 'LL', label: 'Lower left', teeth: [31, 32, 33, 34, 35, 36, 37, 38] },
  { id: 'LR', label: 'Lower right', teeth: [41, 42, 43, 44, 45, 46, 47, 48] },
];

function MarginCurves({ teeth, chart }: { teeth: number[]; chart: PerioChart }) {
  const pts: Array<{ rec: number; cal: number }> = [];
  for (const fdi of teeth)
    for (const s of ['DB', 'B', 'MB'] as Site[]) {
      const v = chart.teeth.find((t) => t.tooth === fdi)?.sites?.[s];
      if (typeof v?.pd === 'number' && typeof v.rec === 'number') pts.push({ rec: v.rec, cal: v.pd + v.rec });
    }
  if (pts.length < 2) return null;
  const w = 320;
  const h = 70;
  const max = Math.max(6, ...pts.map((p) => p.cal));
  const x = (i: number) => 6 + (i / (pts.length - 1)) * (w - 12);
  const y = (mm: number) => 8 + ((mm + 3) / (max + 3)) * (h - 16);
  const line = (k: 'rec' | 'cal') =>
    pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="w-full max-w-md"
      role="img"
      aria-label={`Buccal gingival margin and attachment level across ${pts.length} sites; worst attachment loss ${Math.max(...pts.map((p) => p.cal))} mm`}
    >
      <line x1="0" x2={w} y1={y(0)} y2={y(0)} stroke="#94a3b8" strokeDasharray="3 3" />
      <path d={line('rec')} fill="none" stroke="#1d4ed8" strokeWidth="1.5" />
      <path d={line('cal')} fill="none" stroke="#b91c1c" strokeWidth="1.5" strokeDasharray="4 2" />
    </svg>
  );
}

export function PerioPanel({
  encounterId,
  signed,
  values,
  ageYears,
}: {
  encounterId: string;
  signed: boolean;
  /** The encounter's working copy (bone loss, teeth lost, habits, HbA1c) for live suggestions. */
  values: Record<string, unknown>;
  ageYears: number | null;
}) {
  const q = useApiQuery('/v1/dental/encounters/{encounterId}/perio', { path: { encounterId } });
  const [notation] = useNotation();
  const [quadrant, setQuadrant] = React.useState('UR');
  const [work, setWork] = React.useState<PerioChart | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<Status>(null);
  const refs = React.useRef<Map<string, HTMLInputElement>>(new Map());
  // Fast entry: B applies to the site whose depth was just typed (focus has already moved on).
  const lastEntered = React.useRef<{ fdi: number; s: Site } | null>(null);
  const autoAdvanced = React.useRef(false);

  if (q.isPending) return <Skeleton lines={8} />;
  if (q.isError)
    return (
      <ErrorState
        message="The periodontal chart could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const v: PerioView = q.data.data;
  const editable = v.editable && !signed;
  const chart: PerioChart = work ?? (v.chart as PerioChart | null) ?? { teeth: [] };
  const teeth = QUADRANTS.find((x) => x.id === quadrant)?.teeth ?? [];
  const order = teeth.flatMap((t) => SITES.map((s) => `${t}-${s}`));

  const base: PerioChart = (v.chart as PerioChart | null) ?? { teeth: [] };
  // Functional updates: keystrokes in quick succession never work from a stale chart.
  const setTooth = (fdi: number, f: (t: PerioTooth) => PerioTooth) =>
    setWork((w) => {
      const c = w ?? base;
      const cur = c.teeth.find((t) => t.tooth === fdi) ?? { tooth: fdi, sites: {} };
      return { teeth: [...c.teeth.filter((t) => t.tooth !== fdi), f(cur)].sort((a, b) => a.tooth - b.tooth) };
    });
  const setSite = (fdi: number, site: Site, patch: Record<string, unknown>) =>
    setTooth(fdi, (t) => {
      const prev = t.sites[site] ?? {};
      const { toggleBop, ...rest } = patch;
      const next = { ...prev, ...rest, ...(toggleBop === true && { bop: !prev.bop }) };
      const cur = Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined));
      return { ...t, sites: { ...t.sites, [site]: cur } };
    });
  const site = (fdi: number, s: Site) => chart.teeth.find((t) => t.tooth === fdi)?.sites?.[s];
  const focusNext = (key: string) => refs.current.get(order[order.indexOf(key) + 1] ?? '')?.focus();

  /** Fast entry: a digit sets the depth and moves on; B marks bleeding at the site just typed; Backspace clears. */
  const onPdKey = (fdi: number, s: Site) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      setSite(fdi, s, { pd: Number(e.key) });
      lastEntered.current = { fdi, s };
      autoAdvanced.current = true;
      focusNext(`${fdi}-${s}`);
    } else if (e.key === 'b' || e.key === 'B') {
      e.preventDefault();
      const target = lastEntered.current ?? { fdi, s };
      setSite(target.fdi, target.s, { toggleBop: true });
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      setSite(fdi, s, { pd: undefined });
    }
  };

  async function save() {
    setBusy(true);
    setStatus(null);
    try {
      await apiSend('put', '/v1/dental/encounters/{encounterId}/perio', {
        path: { encounterId },
        body: { ...(v.version && { version: v.version }), chart } as never,
      });
      setWork(null);
      await q.refetch();
      setStatus({ kind: 'ok', text: 'Periodontal chart saved.' });
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The periodontal chart could not be saved' });
    } finally {
      setBusy(false);
    }
  }

  // Live: the summary and suggestions follow the chart and the history as they are typed (the
  // same clinical-core functions the API stores at save).
  const s = chart.teeth.length ? perioSummary(chart) : null;
  const suggestion = perioSuggestions(s, values, ageYears);

  return (
    <section aria-labelledby="perio-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="perio-title" className="text-base font-semibold text-gray-900">
        Periodontal chart
      </h3>
      {editable && (
        <p className="text-sm text-gray-700">
          Fast entry: type a probing depth digit and the cursor moves to the next site; press B for bleeding; Backspace
          clears.
        </p>
      )}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Quadrant">
        {QUADRANTS.map((x) => (
          <Button
            key={x.id}
            size="sm"
            variant={x.id === quadrant ? 'primary' : 'secondary'}
            aria-pressed={x.id === quadrant}
            onClick={() => setQuadrant(x.id)}
          >
            {x.label}
          </Button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <caption className="sr-only">
            Probing depth, recession and bleeding per site,{' '}
            {QUADRANTS.find((x) => x.id === quadrant)?.label.toLowerCase()} quadrant
          </caption>
          <thead>
            <tr className="text-left text-xs text-gray-700">
              <th scope="col" className="p-1">
                Tooth
              </th>
              <th scope="col" className="p-1">
                Missing
              </th>
              {SITES.map((st) => (
                <th key={st} scope="col" className="p-1">
                  {st}: PD / REC / BOP
                </th>
              ))}
              <th scope="col" className="p-1">
                Furcation
              </th>
            </tr>
          </thead>
          <tbody>
            {teeth.map((fdi) => {
              const t = chart.teeth.find((x) => x.tooth === fdi);
              return (
                <tr key={fdi} className="border-t border-gray-200">
                  <th scope="row" className="p-1 text-left font-medium">
                    <span aria-hidden="true">{toothLabel(fdi, notation)}</span>
                    <span className="sr-only">{toothWords(fdi)}</span>
                  </th>
                  <td className="p-1">
                    <input
                      type="checkbox"
                      aria-label={`Tooth ${fdi} missing`}
                      disabled={!editable}
                      checked={!!t?.missing}
                      onChange={(e) =>
                        setTooth(fdi, (x) =>
                          e.target.checked ? { tooth: fdi, missing: true, sites: {} } : { ...x, missing: undefined },
                        )
                      }
                      className="h-5 w-5"
                    />
                  </td>
                  {SITES.map((st) => {
                    const v2 = site(fdi, st);
                    const key = `${fdi}-${st}`;
                    return (
                      <td key={st} className="p-1">
                        <div className="flex items-center gap-1">
                          <input
                            ref={(el) => {
                              if (el) refs.current.set(key, el);
                              else refs.current.delete(key);
                            }}
                            aria-label={`Tooth ${fdi} ${st} probing depth (mm)`}
                            inputMode="numeric"
                            disabled={!editable || !!t?.missing}
                            value={v2?.pd ?? ''}
                            onKeyDown={onPdKey(fdi, st)}
                            onFocus={() => {
                              if (autoAdvanced.current) autoAdvanced.current = false;
                              else lastEntered.current = null;
                            }}
                            onChange={(e) => {
                              const n = e.target.value.replace(/\D/g, '');
                              setSite(fdi, st, { pd: n === '' ? undefined : Math.min(15, Number(n)) });
                            }}
                            className={`h-9 w-9 rounded border text-center ${v2?.pd !== undefined && v2.pd >= 4 ? 'border-red-700 font-bold text-red-800' : 'border-gray-400'}`}
                          />
                          <input
                            aria-label={`Tooth ${fdi} ${st} recession (mm, negative for overgrowth)`}
                            inputMode="numeric"
                            disabled={!editable || !!t?.missing}
                            value={v2?.rec ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              setSite(fdi, st, {
                                rec:
                                  raw === '' || raw === '-'
                                    ? undefined
                                    : Number.isNaN(Number(raw))
                                      ? v2?.rec
                                      : Number(raw),
                              });
                            }}
                            className="h-9 w-9 rounded border border-gray-400 text-center"
                          />
                          <button
                            type="button"
                            aria-label={`Tooth ${fdi} ${st} bleeding on probing`}
                            aria-pressed={!!v2?.bop}
                            disabled={!editable || !!t?.missing}
                            onClick={() => setSite(fdi, st, { bop: !v2?.bop })}
                            className={`h-9 w-9 rounded border text-xs font-bold ${v2?.bop ? 'border-red-700 bg-red-700 text-white' : 'border-gray-400 text-gray-700'}`}
                          >
                            B
                          </button>
                        </div>
                      </td>
                    );
                  })}
                  <td className="p-1">
                    {furcationEntrances(fdi).map((ent) => (
                      <label key={ent} className="mr-1 inline-flex items-center gap-1 text-xs">
                        {ent}
                        <select
                          aria-label={`Tooth ${fdi} furcation ${ent} (Glickman)`}
                          disabled={!editable || !!t?.missing}
                          value={t?.furcation?.[ent] ?? ''}
                          onChange={(e) =>
                            setTooth(fdi, (x) => ({
                              ...x,
                              furcation: {
                                ...x.furcation,
                                [ent]: e.target.value === '' ? undefined : Number(e.target.value),
                              },
                            }))
                          }
                          className="rounded border border-gray-400"
                        >
                          <option value="">–</option>
                          {[0, 1, 2, 3, 4].map((g) => (
                            <option key={g} value={g}>
                              {g}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <MarginCurves teeth={teeth} chart={chart} />
      {editable && (
        <Button onClick={save} loading={busy} disabled={!work}>
          Save periodontal chart
        </Button>
      )}
      <StatusLine status={status} />
      {v.problems.length > 0 && <p className="text-sm text-amber-900">{v.problems.join(' · ')}</p>}
      {s && (
        <div className="space-y-2 text-sm">
          <h4 className="font-semibold text-gray-900">Summary (computed as you chart)</h4>
          <p>
            Bleeding on probing {s.bopPct ?? '—'} % · plaque {s.plaquePct ?? '—'} % · sites ≥ 4 mm: {s.sitesPd4Plus} · ≥
            6 mm: {s.sitesPd6Plus} · worst interdental CAL {s.worstInterdentalCalMm ?? '—'} mm
          </p>
          <table className="text-sm">
            <caption className="sr-only">Sextants</caption>
            <thead>
              <tr className="text-left text-xs text-gray-700">
                <th scope="col" className="pr-3">
                  Sextant
                </th>
                <th scope="col" className="pr-3">
                  Worst PD
                </th>
                <th scope="col" className="pr-3">
                  Bleeding
                </th>
                <th scope="col">Furcation</th>
              </tr>
            </thead>
            <tbody>
              {s.sextants
                .filter((x) => x.teeth)
                .map((x) => (
                  <tr key={x.sextant}>
                    <th scope="row" className="pr-3 text-left font-normal">
                      {SEXTANT_LABELS[x.sextant]}
                    </th>
                    <td className="pr-3">{x.worstPdMm ?? '—'} mm</td>
                    <td className="pr-3">{x.bleeding ? 'yes' : 'no'}</td>
                    <td>{x.furcation ? 'yes' : 'no'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          {v.previous && (
            <p className="text-gray-700">
              Previous chart ({formatDateDMY(String(v.previous.at))}): bleeding{' '}
              {String(v.previous.summary.bopPct ?? '—')} %, sites ≥ 4 mm{' '}
              {String(v.previous.summary.sitesPd4Plus ?? '—')}
            </p>
          )}
        </div>
      )}
      <div className="rounded-xl border border-dashed border-gray-400 bg-gray-50 p-3 text-sm">
        <p className="font-medium text-gray-900">Suggested (2017 AAP/EFP) — you record the diagnosis below</p>
        <p>
          Stage: {suggestion.stage.value ?? 'not available'} — {suggestion.stage.reason}
        </p>
        <p>
          Grade: {suggestion.grade.value ?? 'not available'} — {suggestion.grade.reason}
        </p>
      </div>
    </section>
  );
}

// ── procedures ────────────────────────────────────────────────────────────────

type DetailValue = string | number | boolean | string[] | number[];

export function ProceduresPanel({ encounterId, signed }: { encounterId: string; signed: boolean }) {
  const q = useApiQuery('/v1/dental/encounters/{encounterId}/procedures', { path: { encounterId } });
  const [notation] = useNotation();
  const [type, setType] = React.useState<ProcedureType>('RESTORATION');
  const [teeth, setTeeth] = React.useState('');
  const [surfaces, setSurfaces] = React.useState<Surface[]>([]);
  const [detail, setDetail] = React.useState<Record<string, DetailValue>>({});
  const [useLa, setUseLa] = React.useState(false);
  const [la, setLa] = React.useState<{
    agentId: string;
    adrenalineRatio: string;
    cartridges: string;
    cartridgeVolumeMl: string;
    technique: string;
  }>({
    agentId: 'lidocaine_2_adrenaline',
    adrenalineRatio: '1:100,000',
    cartridges: '1',
    cartridgeVolumeMl: '',
    technique: 'INFILTRATION',
  });
  const [rubberDam, setRubberDam] = React.useState(false);
  const [consent, setConsent] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [voiding, setVoiding] = React.useState<{ id: string; reason: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [status, setStatus] = React.useState<Status>(null);

  if (q.isPending) return <Skeleton lines={6} />;
  if (q.isError)
    return (
      <ErrorState
        message="The procedures could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const v: ProceduresView = q.data.data;
  const editable = v.editable && !signed;

  const parsedTeeth = teeth
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((t) => parse(t, notation));
  const teethOk = parsedTeeth.every((t) => t !== null);
  const laRecord: LaRecord | null =
    useLa && Number(la.cartridges) >= 1 && Number(la.cartridgeVolumeMl) > 0
      ? {
          agentId: la.agentId as LaRecord['agentId'],
          cartridges: Number(la.cartridges),
          cartridgeVolumeMl: Number(la.cartridgeVolumeMl),
          technique: la.technique as LaRecord['technique'],
        }
      : null;
  // Preview of the visit total with this procedure (the server decides when saving).
  const existing = v.procedures.filter((p) => !p.voidedAt && p.la).map((p) => p.la as unknown as LaRecord);
  const preview = laRecord && v.weight ? laVisitCheck([...existing, laRecord], v.weight.kg) : null;
  const previewOk = preview && !('error' in preview) ? preview : null;

  async function save() {
    if (!teethOk)
      return setStatus({ kind: 'error', text: `Teeth must be ${notation} tooth numbers separated by commas` });
    if (useLa && !laRecord)
      return setStatus({ kind: 'error', text: 'Give the number of cartridges and the cartridge volume' });
    setBusy(true);
    setStatus(null);
    try {
      await apiSend(
        'post',
        '/v1/dental/encounters/{encounterId}/procedures',
        {
          path: { encounterId },
          body: {
            type,
            teeth: parsedTeeth as number[],
            ...(surfaces.length && { surfaces }),
            ...(laRecord && {
              la: { ...laRecord, ...(la.adrenalineRatio.trim() && { adrenalineRatio: la.adrenalineRatio.trim() }) },
            }),
            rubberDam,
            consentReference: consent.trim(),
            detail,
            ...(notes.trim() && { notes: notes.trim() }),
          } as never,
        },
        { headers: { 'Idempotency-Key': idempotencyKey() } },
      );
      setStatus({ kind: 'ok', text: `${PROCEDURE_LABELS[type]} recorded.` });
      setTeeth('');
      setSurfaces([]);
      setDetail({});
      setNotes('');
      await q.refetch();
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The procedure could not be saved' });
    } finally {
      setBusy(false);
    }
  }

  async function confirmVoid(p: ProceduresView['procedures'][number]) {
    if (!voiding || voiding.reason.trim().length < 5)
      return setStatus({ kind: 'error', text: 'Give the reason (at least 5 characters)' });
    setBusy(true);
    try {
      await apiSend(
        'post',
        '/v1/dental/encounters/{encounterId}/procedures/{procedureId}/void',
        { path: { encounterId, procedureId: p.id }, body: { version: p.version, reason: voiding.reason.trim() } },
        { headers: { 'Idempotency-Key': idempotencyKey() } },
      );
      setVoiding(null);
      setStatus({ kind: 'ok', text: 'Procedure voided (kept with the reason).' });
      await q.refetch();
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The procedure could not be voided' });
    } finally {
      setBusy(false);
    }
  }

  const laTone = (st: string) =>
    st === 'hard_stop'
      ? 'border-red-700 bg-red-50 text-red-900'
      : st === 'warning'
        ? 'border-amber-600 bg-amber-50 text-amber-900'
        : 'border-gray-300 bg-gray-50 text-gray-900';

  return (
    <section aria-labelledby="procedures-title" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="procedures-title" className="text-base font-semibold text-gray-900">
        Procedures
      </h3>
      {v.la && (
        <div
          role={v.la.status === 'ok' ? 'status' : 'alert'}
          className={`rounded-xl border-2 p-3 text-sm ${laTone(v.la.status)}`}
        >
          <p className="font-medium">
            {v.la.status === 'hard_stop' ? 'Local anaesthetic above the maximum' : 'Local anaesthetic this visit'}:{' '}
            {v.la.message}
          </p>
          {v.la.pendingClinicalReview && <p className="text-xs">Limits from §8.4, pending clinical review.</p>}
        </div>
      )}
      {v.procedures.length === 0 ? (
        <p className="text-sm text-gray-700">No procedures recorded in this visit.</p>
      ) : (
        <ul className="space-y-2" aria-label="Procedures in this visit">
          {v.procedures.map((p) => (
            <li key={p.id} className="rounded-xl border border-gray-200 p-2 text-sm">
              <p className={p.voidedAt ? 'text-gray-600 line-through' : 'font-medium text-gray-900'}>
                {p.text}
                {p.laTotalMg !== null && ` · LA ${p.laTotalMg} mg`} · consent {p.consentReference} · {p.operator}
              </p>
              {p.voidedAt ? <p className="text-gray-700">Voided: {p.voidReason}</p> : null}
              {editable && !p.voidedAt && (
                <div className="mt-1 flex flex-wrap items-end gap-2">
                  {voiding?.id === p.id ? (
                    <>
                      <Field label="Why it is voided">
                        {(fp) => (
                          <Input
                            {...fp}
                            value={voiding.reason}
                            maxLength={300}
                            onChange={(e) => setVoiding({ id: p.id, reason: e.target.value })}
                          />
                        )}
                      </Field>
                      <Button size="sm" variant="destructive" loading={busy} onClick={() => void confirmVoid(p)}>
                        Confirm void
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setVoiding(null)}>
                        Keep it
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => setVoiding({ id: p.id, reason: '' })}>
                      Void {PROCEDURE_LABELS[p.type as ProcedureType].toLowerCase()}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <div className="space-y-3 rounded-xl border border-gray-300 p-3">
          <h4 className="text-sm font-semibold text-gray-900">Record a procedure</h4>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Procedure" required>
              {(p) => (
                <Select
                  {...p}
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value as ProcedureType);
                    setDetail({});
                  }}
                >
                  {PROCEDURE_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {PROCEDURE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label={`Teeth (${notation}, comma-separated)`}
              error={teethOk ? null : 'Not a tooth number in this notation'}
            >
              {(p) => <Input {...p} value={teeth} onChange={(e) => setTeeth(e.target.value)} />}
            </Field>
            <Field label="Consent reference" required help="The signed consent form's number">
              {(p) => <Input {...p} value={consent} maxLength={120} onChange={(e) => setConsent(e.target.value)} />}
            </Field>
          </div>
          <fieldset>
            <legend className="mb-1 text-sm font-medium text-gray-900">Surfaces</legend>
            <div className="flex flex-wrap gap-2">
              {SURFACES.map((sf) => (
                <ToggleChip
                  key={sf}
                  pressed={surfaces.includes(sf)}
                  onPressedChange={(on) => setSurfaces((x) => (on ? [...x, sf] : x.filter((y) => y !== sf)))}
                >
                  {SURFACE_LABELS[sf]}
                </ToggleChip>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-3">
            {PROCEDURE_DETAILS[type].map((f) => {
              const val = detail[f.id];
              const set = (x: DetailValue | undefined) =>
                setDetail((d) => {
                  const rest = Object.fromEntries(Object.entries(d).filter(([k]) => k !== f.id));
                  return x === undefined || x === '' || (Array.isArray(x) && !x.length) ? rest : { ...rest, [f.id]: x };
                });
              if (f.kind === 'boolean')
                return (
                  <Field key={f.id} label={f.label}>
                    {(p) => (
                      <ToggleChip id={p.id} pressed={val === true} onPressedChange={(on) => set(on ? true : undefined)}>
                        {val === true ? 'Yes' : 'No'}
                      </ToggleChip>
                    )}
                  </Field>
                );
              if (f.kind === 'multi')
                return (
                  <fieldset key={f.id} className="sm:col-span-3">
                    <legend className="mb-1 text-sm font-medium text-gray-900">
                      {f.label}
                      {f.required && (
                        <span aria-hidden="true" className="text-red-700">
                          {' '}
                          *
                        </span>
                      )}
                    </legend>
                    <div className="flex flex-wrap gap-2">
                      {(f.values ?? []).map((o) => {
                        const list = (Array.isArray(val) ? val : []) as string[];
                        return (
                          <ToggleChip
                            key={o}
                            pressed={list.includes(o)}
                            onPressedChange={(on) => set(on ? [...list, o] : list.filter((y) => y !== o))}
                          >
                            {human(o)}
                          </ToggleChip>
                        );
                      })}
                    </div>
                  </fieldset>
                );
              return (
                <Field key={f.id} label={`${f.label}${f.unit ? ` (${f.unit})` : ''}`} required={f.required}>
                  {(p) =>
                    f.kind === 'enum' ? (
                      <Select
                        {...p}
                        value={typeof val === 'string' ? val : ''}
                        onChange={(e) => set(e.target.value || undefined)}
                      >
                        <option value="">Choose…</option>
                        {(f.values ?? []).map((o) => (
                          <option key={o} value={o}>
                            {human(o)}
                          </option>
                        ))}
                      </Select>
                    ) : f.kind === 'number' ? (
                      <Input
                        {...p}
                        inputMode="decimal"
                        value={typeof val === 'number' ? val : ''}
                        onChange={(e) => set(e.target.value === '' ? undefined : Number(e.target.value))}
                      />
                    ) : f.kind === 'teeth' ? (
                      <Input
                        {...p}
                        value={
                          Array.isArray(val) ? (val as number[]).map((t) => toothLabel(t, notation)).join(', ') : ''
                        }
                        onChange={(e) => {
                          const list = e.target.value
                            .split(/[,\s]+/)
                            .filter(Boolean)
                            .map((t) => parse(t, notation));
                          set(list.every((t) => t !== null) ? (list as number[]) : undefined);
                        }}
                      />
                    ) : (
                      <Input
                        {...p}
                        value={typeof val === 'string' ? val : ''}
                        maxLength={300}
                        onChange={(e) => set(e.target.value || undefined)}
                      />
                    )
                  }
                </Field>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            <ToggleChip pressed={useLa} onPressedChange={setUseLa}>
              Local anaesthetic given
            </ToggleChip>
            <ToggleChip pressed={rubberDam} onPressedChange={setRubberDam}>
              Rubber dam
            </ToggleChip>
          </div>
          {useLa && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Agent" required>
                {(p) => (
                  <Select {...p} value={la.agentId} onChange={(e) => setLa({ ...la, agentId: e.target.value })}>
                    {LA_LIMITS.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Adrenaline ratio" help="As printed, e.g. 1:100,000">
                {(p) => (
                  <Input
                    {...p}
                    value={la.adrenalineRatio}
                    onChange={(e) => setLa({ ...la, adrenalineRatio: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Technique" required>
                {(p) => (
                  <Select {...p} value={la.technique} onChange={(e) => setLa({ ...la, technique: e.target.value })}>
                    {LA_TECHNIQUES.map((t) => (
                      <option key={t} value={t}>
                        {human(t)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Cartridges" required>
                {(p) => (
                  <Input
                    {...p}
                    inputMode="numeric"
                    value={la.cartridges}
                    onChange={(e) => setLa({ ...la, cartridges: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Cartridge volume (mL)" required help="As printed on the cartridge — never assumed">
                {(p) => (
                  <Input
                    {...p}
                    inputMode="decimal"
                    value={la.cartridgeVolumeMl}
                    onChange={(e) => setLa({ ...la, cartridgeVolumeMl: e.target.value })}
                  />
                )}
              </Field>
              <div className="text-sm sm:col-span-3">
                {!v.weight ? (
                  <p role="alert" className="text-red-700">
                    Record the patient’s weight in the medical history first (dose limit).
                  </p>
                ) : previewOk ? (
                  <p className={`rounded-lg border-2 p-2 ${laTone(previewOk.status)}`}>
                    With this procedure: {previewOk.message} ({v.weight.source})
                  </p>
                ) : null}
              </div>
            </div>
          )}
          <Field label="Notes">
            {(p) => (
              <Textarea {...p} rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            )}
          </Field>
          <Button onClick={save} loading={busy} disabled={previewOk?.status === 'hard_stop'}>
            Save procedure
          </Button>
        </div>
      )}
      <StatusLine status={status} />
    </section>
  );
}

// ── banners and progress ──────────────────────────────────────────────────────

export function DentalBanners({ values }: { values: Record<string, unknown> }) {
  // Today in IST, fixed for the life of the screen.
  const [today] = React.useState(() => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10));
  const alerts = dentalAlerts(values, today);
  if (!alerts.length) return null;
  return (
    <div className="space-y-2">
      {alerts.map((a) => (
        <div
          key={a.code}
          role={a.severity === 'info' ? 'status' : 'alert'}
          className={`rounded-xl border-2 p-3 text-sm ${a.severity === 'urgent' ? 'border-red-700 bg-red-50 text-red-900' : a.severity === 'warning' ? 'border-amber-600 bg-amber-50 text-amber-900' : 'border-gray-300 bg-gray-50 text-gray-900'}`}
        >
          <strong>{a.severity === 'urgent' ? 'Escalate: ' : a.severity === 'warning' ? 'Caution: ' : ''}</strong>
          {a.message}
        </div>
      ))}
    </div>
  );
}

export function DentalSummaryCard({ patientId }: { patientId: string }) {
  const q = usePatientQuery(patientId, '/v1/dental/patients/{patientId}/summary', { path: { patientId } });
  const s = q.data?.data;
  if (!s) return null;
  const bop = s.perio.filter((p) => p.bopPct !== null).map((p) => ({ at: p.at, value: p.bopPct as number }));
  return (
    <section
      aria-labelledby="dental-progress"
      className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm"
    >
      <h2 id="dental-progress" className="text-base font-semibold text-gray-900">
        Dental record
      </h2>
      <p>
        {s.visits} signed visit{s.visits === 1 ? '' : 's'}
        {s.odontogram ? ` · odontogram version ${s.odontogram.versionNo}` : ' · no odontogram yet'}
      </p>
      {s.plan.length > 0 && (
        <div>
          <p className="font-medium">Treatment plan</p>
          <ul className="text-gray-800">
            {s.plan.map((p, i) => (
              <li key={i}>
                {p.tooth}: {p.text.replace(' (planned)', '')}
              </li>
            ))}
          </ul>
        </div>
      )}
      {bop.length > 0 && (
        <div>
          <p>
            <span className="font-medium">Bleeding on probing: </span>
            {bop.map((b) => `${b.value} %`).join(' → ')}
          </p>
          <Trend points={bop} label={`Bleeding on probing ${bop.map((b) => `${b.value} %`).join(', ')}`} />
        </div>
      )}
      <p>
        <span className="font-medium">Next follow-up: </span>
        {s.nextFollowUp ? `${formatDateDMY(s.nextFollowUp.dueDate)} — ${s.nextFollowUp.purpose}` : 'none planned'}
      </p>
    </section>
  );
}
