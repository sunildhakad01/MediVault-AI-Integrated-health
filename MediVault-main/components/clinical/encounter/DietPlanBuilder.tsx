import * as React from 'react';
import {
  DIET_PATTERNS,
  HOUSEHOLD_UNITS,
  MEAL_SLOTS,
  RULE_KINDS,
  minimumGoalWeight,
  orderedMeals,
  planProblems,
  type DietPlanContent,
  type Meal,
  type MealSlot,
  type PlanTargets,
} from '@medivault/clinical-core/nutrition';
import { NUTRITION_SAFETY } from '@medivault/clinical-core/calc';
import { Button } from '../../ui/button';
import { DateField, Field, Input, Select, Textarea } from '../../ui/field';
import { SegmentedControl } from '../../ui/choice';
import { useApiQuery } from '../../../lib/api/query';
import { apiSend, type Output } from '../../../lib/api/typed';
import { errorMessage, idempotencyKey } from '../../../utils/api';
import { formatDateDMY } from '../../../utils/helpers';
import { human } from '../RecallEditor';

// Diet Plan Builder (brief §7.1): daily schedule in household units with alternatives,
// plan-level targets, instructions, exercise and follow-up. Safety findings come from the
// server's guards (goal below BMI 18.5, energy floors, maximum deficit, eating-concern
// lockout) and block publication; a published plan changes only as a new version with a reason.

type Editor = Output<'/v1/nutrition/encounters/{encounterId}/plan', 'get'>['data'];

const TARGETS: Array<[keyof PlanTargets, string, string]> = [
  ['energyKcal', 'Energy', 'kcal/day'],
  ['proteinG', 'Protein', 'g/day'],
  ['carbsG', 'Carbohydrate', 'g/day'],
  ['fatG', 'Fat', 'g/day'],
  ['fibreG', 'Fibre', 'g/day'],
  ['fluidMl', 'Fluid', 'mL/day'],
  ['goalWeightKg', 'Goal weight', 'kg'],
];

const EMPTY: DietPlanContent = { pattern: 'VEGETARIAN', language: 'en', targets: {}, meals: [], rules: [] };
const num = (s: string) => (s.trim() === '' ? undefined : Number(s));

function MealEditor({ meal, onChange, onRemove }: { meal: Meal; onChange: (m: Meal) => void; onRemove: () => void }) {
  const id = `meal-${meal.slot}`;
  const setItem = (i: number, patch: Partial<Meal['items'][number]>) =>
    onChange({
      ...meal,
      items: meal.items.map((it, j) =>
        j === i
          ? (Object.fromEntries(
              Object.entries({ ...it, ...patch }).filter(([, v]) => v !== undefined),
            ) as unknown as Meal['items'][number])
          : it,
      ),
    });
  return (
    <fieldset className="space-y-2 rounded-xl border border-gray-300 p-3">
      <legend className="px-1 text-sm font-medium text-gray-900">{human(meal.slot)}</legend>
      <label className="flex items-center gap-2 text-sm" htmlFor={`${id}-time`}>
        Time
        <Input
          id={`${id}-time`}
          type="time"
          className="max-w-[9rem]"
          value={meal.time ?? ''}
          onChange={(e) => onChange({ ...meal, time: e.target.value || undefined })}
        />
      </label>
      {meal.items.map((it, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[2fr_0.7fr_1fr_0.8fr_2fr_auto] sm:items-end">
          <label className="text-sm" htmlFor={`${id}-${i}-food`}>
            Food
            <Input
              id={`${id}-${i}-food`}
              value={it.food}
              maxLength={200}
              onChange={(e) => setItem(i, { food: e.target.value })}
            />
          </label>
          <label className="text-sm" htmlFor={`${id}-${i}-portion`}>
            Portion
            <Input
              id={`${id}-${i}-portion`}
              inputMode="decimal"
              value={Number.isFinite(it.portion) ? it.portion : ''}
              onChange={(e) => setItem(i, { portion: Number(e.target.value) })}
            />
          </label>
          <label className="text-sm" htmlFor={`${id}-${i}-unit`}>
            Household unit
            <Select
              id={`${id}-${i}-unit`}
              value={it.unit}
              onChange={(e) => setItem(i, { unit: e.target.value as Meal['items'][number]['unit'] })}
            >
              {HOUSEHOLD_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </Select>
          </label>
          <label className="text-sm" htmlFor={`${id}-${i}-grams`}>
            Grams (optional)
            <Input
              id={`${id}-${i}-grams`}
              inputMode="decimal"
              value={it.gramsEquivalent ?? ''}
              onChange={(e) => setItem(i, { gramsEquivalent: num(e.target.value) })}
            />
          </label>
          <label className="text-sm" htmlFor={`${id}-${i}-alt`}>
            Alternatives (comma-separated)
            <Input
              id={`${id}-${i}-alt`}
              value={(it.alternatives ?? []).join(', ')}
              onChange={(e) => {
                const alts = e.target.value
                  .split(',')
                  .map((a) => a.trim())
                  .filter(Boolean);
                setItem(i, { alternatives: alts.length ? alts : undefined });
              }}
            />
          </label>
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              meal.items.length > 1 ? onChange({ ...meal, items: meal.items.filter((_, j) => j !== i) }) : onRemove()
            }
          >
            Remove {it.food || `food ${i + 1}`}
          </Button>
        </div>
      ))}
      <Button
        variant="secondary"
        size="sm"
        onClick={() => onChange({ ...meal, items: [...meal.items, { food: '', portion: 1, unit: 'katori' }] })}
      >
        Add food to {human(meal.slot).toLowerCase()}
      </Button>
    </fieldset>
  );
}

function PlanVersions({ planId, currentVersionNo }: { planId: string; currentVersionNo: number | null }) {
  const list = useApiQuery('/v1/nutrition/plans/{planId}/versions', { path: { planId } });
  // Publishing adds a version: reload the list.
  const { refetch } = list;
  React.useEffect(() => {
    void refetch();
  }, [currentVersionNo, refetch]);
  const [open, setOpen] = React.useState<number | null>(null);
  const detail = useApiQuery(
    '/v1/nutrition/plans/{planId}/versions/{versionNo}',
    { path: { planId, versionNo: open ?? 0 } },
    { enabled: open !== null },
  );
  const versions = list.data?.data ?? [];
  if (!versions.length) return null;
  const changes = detail.data?.data.changes ?? [];
  return (
    <section aria-labelledby="plan-versions" className="space-y-2">
      <h4 id="plan-versions" className="text-sm font-semibold text-gray-900">
        Plan versions
      </h4>
      <ul className="space-y-1 text-sm">
        {versions.map((v) => (
          <li key={v.versionNo} className="flex flex-wrap items-center gap-2">
            <span>
              Version {v.versionNo} · {v.status.toLowerCase()} ·{' '}
              {v.publishedAt ? formatDateDMY(String(v.publishedAt)) : ''}
              {v.reasonForChange ? ` · ${v.reasonForChange}` : ''}
            </span>
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={open === v.versionNo}
              onClick={() => setOpen(open === v.versionNo ? null : v.versionNo)}
            >
              {open === v.versionNo ? `Hide plan version ${v.versionNo}` : `Changes in plan version ${v.versionNo}`}
            </Button>
          </li>
        ))}
      </ul>
      {open !== null && (
        <ul className="list-disc pl-5 text-sm text-gray-800">
          {changes.length === 0 && <li>First version</li>}
          {changes.map((c) => (
            <li key={c.path}>
              {c.path.replace('targets.', '').replace('meal.', '')}: {c.kind}
              {c.kind === 'changed' && typeof c.before !== 'object'
                ? ` (${String(c.before)} → ${String(c.after)})`
                : ''}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function DietPlanBuilder({ encounterId, patientName }: { encounterId: string; patientName: string }) {
  // Always fresh on mount: the guards read the encounter as just saved.
  const q = useApiQuery(
    '/v1/nutrition/encounters/{encounterId}/plan',
    { path: { encounterId } },
    { refetchOnMount: 'always', staleTime: 0 },
  );
  const templates = useApiQuery('/v1/nutrition/templates');
  const [editor, setEditor] = React.useState<Editor | null>(null);
  const [content, setContent] = React.useState<DietPlanContent>(EMPTY);
  const [reason, setReason] = React.useState('');
  const [templateName, setTemplateName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [publishKey, setPublishKey] = React.useState(idempotencyKey);

  // Take the server's state once when it first arrives; later updates come from save/publish.
  if (!editor && q.data && !q.isFetching) {
    const d = q.data.data;
    setEditor(d);
    setContent((d.draft?.content ?? d.current?.content ?? EMPTY) as DietPlanContent);
  }
  if (!editor) return <p className="text-sm text-gray-700">Loading the diet plan…</p>;

  const apply = (d: Editor) => {
    setEditor(d);
    setContent((d.draft?.content ?? d.current?.content ?? EMPTY) as DietPlanContent);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      const d = (
        err as {
          response?: {
            data?: { error?: { details?: { findings?: Array<{ message: string }>; problems?: string[] } } };
          };
        }
      ).response?.data?.error?.details;
      setMessage({
        kind: 'error',
        text: [errorMessage(err) || 'That did not work', ...(d?.problems ?? []).slice(1)].join(' · '),
      });
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const res = await apiSend('put', '/v1/nutrition/encounters/{encounterId}/plan', {
        path: { encounterId },
        body: { ...(editor.draft && { version: editor.draft.version }), content } as never,
      });
      apply(res.data);
      setMessage({ kind: 'ok', text: 'Draft saved' });
    });
  const publish = () =>
    run(async () => {
      if (!editor.draft) throw new Error('Save the draft first');
      const res = await apiSend(
        'post',
        '/v1/nutrition/encounters/{encounterId}/plan/publish',
        {
          path: { encounterId },
          body: {
            version: editor.draft.version,
            ...(editor.draft.versionNo > 1 && { reasonForChange: reason.trim() }),
          },
        },
        { headers: { 'Idempotency-Key': publishKey } },
      );
      apply(res.data);
      setReason('');
      setPublishKey(idempotencyKey());
      setMessage({
        kind: 'ok',
        text: `Version ${res.data.current?.versionNo ?? ''} published — ${patientName} can now see it`,
      });
    });
  const fromTemplate = (templateId: string) =>
    run(async () => {
      const res = await apiSend('post', '/v1/nutrition/encounters/{encounterId}/plan/from-template', {
        path: { encounterId },
        body: { templateId, ...(editor.draft && { version: editor.draft.version }) },
      });
      apply(res.data);
    });
  const saveTemplate = () =>
    run(async () => {
      await apiSend('post', '/v1/nutrition/templates', { body: { name: templateName.trim(), content } as never });
      setTemplateName('');
      await templates.refetch();
      setMessage({ kind: 'ok', text: 'Saved as a template for your hospital' });
    });

  const b = editor.basis;
  const setTarget = (k: keyof PlanTargets, v: number | undefined) =>
    setContent((c) => ({
      ...c,
      targets: Object.fromEntries(
        Object.entries({ ...c.targets, [k]: v }).filter(([, x]) => x !== undefined),
      ) as PlanTargets,
    }));
  const setMeal = (slot: MealSlot, m: Meal | null) =>
    setContent((c) => ({ ...c, meals: orderedMeals([...c.meals.filter((x) => x.slot !== slot), ...(m ? [m] : [])]) }));
  const floor = b.sex === 'female' || b.sex === 'male' ? NUTRITION_SAFETY.energyFloorKcal[b.sex] : null;
  const belowFloor =
    floor !== null &&
    content.targets.energyKcal !== undefined &&
    content.targets.energyKcal < floor &&
    (b.ageYears ?? 0) >= 18;
  const localProblems = planProblems(content);
  const blocks = editor.findings.filter((f) => f.severity === 'block');
  const dirty = JSON.stringify(content) !== JSON.stringify(editor.draft?.content ?? null);
  const nextVersion = editor.draft?.versionNo ?? (editor.current ? editor.current.versionNo + 1 : 1);

  return (
    <section aria-labelledby="diet-plan-title" className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="diet-plan-title" className="text-base font-semibold text-gray-900">
        Diet plan for {patientName}
      </h3>
      <p className="text-sm text-gray-800">
        {editor.current ? `Current plan: version ${editor.current.versionNo}.` : 'No plan published yet.'}{' '}
        {editor.draft ? `Editing version ${editor.draft.versionNo} (draft).` : `Changes become version ${nextVersion}.`}
      </p>
      <p className="text-xs text-gray-700">
        TDEE{' '}
        {b.tdeeKcal !== null
          ? `${b.tdeeKcal} kcal/day`
          : 'not available (needs weight, height, age, sex and activity level)'}
        {b.heightCm !== null ? ` · lowest goal weight ${minimumGoalWeight(b.heightCm)} kg (BMI 18.5)` : ''}
        {b.eatingConcern
          ? ` · eating-disorder concern recorded (${b.eatingConcernDecision ? human(b.eatingConcernDecision) : 'decision needed'})`
          : ''}
      </p>

      {(templates.data?.data.length ?? 0) > 0 && (
        <Field label="Start from a template">
          {(p) => (
            <Select {...p} value="" onChange={(e) => e.target.value && void fromTemplate(e.target.value)}>
              <option value="">Choose a template…</option>
              {templates.data?.data.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}

      <div className="flex flex-wrap gap-4">
        <SegmentedControl
          label="Dietary pattern"
          options={DIET_PATTERNS.map((v) => ({ value: v, label: human(v) }))}
          value={content.pattern}
          onChange={(pattern) => setContent((c) => ({ ...c, pattern }))}
        />
        <SegmentedControl
          label="Plan language"
          options={[
            { value: 'en', label: 'English' },
            { value: 'hi', label: 'हिन्दी' },
          ]}
          value={content.language}
          onChange={(language) => setContent((c) => ({ ...c, language }))}
        />
      </div>

      <fieldset className="grid gap-3 sm:grid-cols-4">
        <legend className="mb-1 text-sm font-medium text-gray-900">Targets</legend>
        {TARGETS.map(([k, label, unit]) => (
          <Field key={k} label={`${label} (${unit})`}>
            {(p) => (
              <Input
                {...p}
                inputMode="decimal"
                value={content.targets[k] ?? ''}
                onChange={(e) => setTarget(k, num(e.target.value))}
              />
            )}
          </Field>
        ))}
      </fieldset>
      {belowFloor && (
        <Field
          label={`Reason for a target below ${floor} kcal/day`}
          help="Only for a medically supervised programme (at least 15 characters)"
        >
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              maxLength={500}
              value={content.floorOverrideReason ?? ''}
              onChange={(e) => setContent((c) => ({ ...c, floorOverrideReason: e.target.value || undefined }))}
            />
          )}
        </Field>
      )}

      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-gray-900">Daily schedule</h4>
        {MEAL_SLOTS.map((slot) => {
          const m = content.meals.find((x) => x.slot === slot);
          return m ? (
            <MealEditor
              key={slot}
              meal={m}
              onChange={(next) => setMeal(slot, next)}
              onRemove={() => setMeal(slot, null)}
            />
          ) : (
            <Button
              key={slot}
              variant="secondary"
              size="sm"
              onClick={() => setMeal(slot, { slot, items: [{ food: '', portion: 1, unit: 'katori' }] })}
            >
              Add {human(slot).toLowerCase()}
            </Button>
          );
        })}
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-gray-900">Instructions</legend>
        {content.rules.map((r, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
            <label className="text-sm" htmlFor={`rule-${i}-kind`}>
              Kind
              <Select
                id={`rule-${i}-kind`}
                value={r.kind}
                onChange={(e) =>
                  setContent((c) => ({
                    ...c,
                    rules: c.rules.map((x, j) => (j === i ? { ...x, kind: e.target.value as typeof r.kind } : x)),
                  }))
                }
              >
                {RULE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {human(k)}
                  </option>
                ))}
              </Select>
            </label>
            <label className="text-sm" htmlFor={`rule-${i}-text`}>
              Instruction
              <Input
                id={`rule-${i}-text`}
                value={r.text}
                maxLength={500}
                onChange={(e) =>
                  setContent((c) => ({
                    ...c,
                    rules: c.rules.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)),
                  }))
                }
              />
            </label>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setContent((c) => ({ ...c, rules: c.rules.filter((_, j) => j !== i) }))}
            >
              Remove instruction {i + 1}
            </Button>
          </div>
        ))}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setContent((c) => ({ ...c, rules: [...c.rules, { kind: 'RESTRICTION', text: '' }] }))}
        >
          Add instruction
        </Button>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Exercise recommendation">
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              maxLength={1000}
              value={content.exercise ?? ''}
              onChange={(e) => setContent((c) => ({ ...c, exercise: e.target.value || undefined }))}
            />
          )}
        </Field>
        <Field label="Follow-up date">
          {(p) => (
            <DateField
              {...p}
              value={content.followUpDate ?? ''}
              onChange={(e) => setContent((c) => ({ ...c, followUpDate: e.target.value || undefined }))}
            />
          )}
        </Field>
      </div>

      {(blocks.length > 0 || editor.findings.length > 0) && (
        <div className="space-y-2" aria-live="polite">
          {editor.findings.map((f) => (
            <p
              key={f.rule}
              role={f.severity === 'block' ? 'alert' : undefined}
              className={`rounded-lg border-2 px-3 py-2 text-sm ${f.severity === 'block' ? 'border-red-700 bg-red-50 text-red-900' : 'border-amber-600 bg-amber-50 text-amber-900'}`}
            >
              <strong>{f.severity === 'block' ? 'Cannot publish' : 'Check'}</strong> — {f.message}
            </p>
          ))}
        </div>
      )}
      {dirty && localProblems.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-red-800">
          {localProblems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <Button variant="secondary" onClick={save} loading={busy} disabled={localProblems.length > 0}>
          Save draft
        </Button>
        {editor.draft && editor.draft.versionNo > 1 && (
          <Field
            label="Why the plan changed"
            help="Required for a new version (at least 10 characters)"
            className="min-w-[18rem] flex-1"
          >
            {(p) => <Input {...p} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        )}
        <Button
          onClick={publish}
          loading={busy}
          disabled={
            !editor.draft || dirty || blocks.length > 0 || (editor.draft.versionNo > 1 && reason.trim().length < 10)
          }
        >
          Publish plan for {patientName}
        </Button>
      </div>
      {dirty && editor.draft && <p className="text-xs text-gray-700">Save the draft to check it before publishing.</p>}
      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`text-sm ${message.kind === 'error' ? 'text-red-700' : 'text-teal-800'}`}
        >
          {message.text}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-2 border-t border-gray-200 pt-3">
        <Field label="Template name" className="min-w-[16rem]">
          {(p) => (
            <Input {...p} value={templateName} maxLength={120} onChange={(e) => setTemplateName(e.target.value)} />
          )}
        </Field>
        <Button
          variant="secondary"
          onClick={saveTemplate}
          disabled={templateName.trim().length < 3 || localProblems.length > 0}
          loading={busy}
        >
          Save as template
        </Button>
      </div>
      {editor.planId && <PlanVersions planId={editor.planId} currentVersionNo={editor.current?.versionNo ?? null} />}
    </section>
  );
}
