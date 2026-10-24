import * as React from 'react';
import { Button } from '../../ui/button';
import { Field, Select, Textarea } from '../../ui/field';
import apiClient, { errorMessage } from '../../../utils/api';

// The clinical boundary (brief Phase 11.11, Build Spec XII): AI-Vaidya may summarise, organise
// and draft, but never writes to the record. Its draft stays in this panel, labelled for review;
// only the clinician's explicit "Insert" puts text into a field, and that field is then marked
// AI-assisted (provenance P6_AI_ASSISTED when the encounter is signed). Nothing is inserted
// automatically, and the panel never offers coded, computed or selected fields.

export interface DraftTarget {
  id: string;
  label: string;
}

interface Draft {
  /** The answer alone (inserted into a field); the disclaimer is shown beside it. */
  draft: string;
  disclaimer: string | null;
  blocked: boolean;
  contextIncluded: string[];
}

const SUGGESTED = "Summarise this patient's relevant history for today's visit.";

export default function AiDraftPanel({
  patientId,
  targets,
  onInsert,
}: {
  patientId: string;
  targets: DraftTarget[];
  onInsert: (fieldId: string, text: string) => void;
}) {
  const [ask, setAsk] = React.useState(SUGGESTED);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [target, setTarget] = React.useState(targets[0]?.id ?? '');
  const [inserted, setInserted] = React.useState<string | null>(null);
  const targetId = targets.some((t) => t.id === target) ? target : (targets[0]?.id ?? '');

  async function generate() {
    if (ask.trim().length < 3) return setError('Say what AI-Vaidya should draft');
    setBusy(true);
    setError(null);
    setInserted(null);
    try {
      const res = await apiClient.post('/v1/ai/query', { query: ask.trim(), patientId }, { timeout: 30_000 });
      const d = res.data.data as Draft;
      setDraft(d);
    } catch (err) {
      setDraft(null);
      setError(errorMessage(err) || 'AI-Vaidya could not prepare a draft. Write the entry yourself.');
    } finally {
      setBusy(false);
    }
  }

  function insert() {
    if (!draft || !targetId) return;
    onInsert(targetId, draft.draft);
    setInserted(targets.find((t) => t.id === targetId)?.label ?? targetId);
  }

  return (
    <section
      aria-labelledby="ai-draft"
      className="space-y-3 rounded-2xl border-2 border-dashed border-violet-500 bg-violet-50 p-4 text-sm"
    >
      <h3 id="ai-draft" className="text-base font-semibold text-violet-950">
        AI draft — review before use
      </h3>
      <p className="text-violet-950">
        AI-Vaidya drafts from this patient&apos;s record as far as their consent allows. Nothing goes into the encounter
        unless you insert it; inserted text is marked AI-assisted, and you remain responsible for it.
      </p>
      <Field label="What should AI-Vaidya draft?">
        {(c) => <Textarea {...c} rows={2} maxLength={2000} value={ask} onChange={(e) => setAsk(e.target.value)} />}
      </Field>
      <Button variant="secondary" loading={busy} onClick={() => void generate()}>
        Draft with AI-Vaidya
      </Button>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      {draft && (
        <div className="space-y-2">
          <div
            role="region"
            aria-label="AI draft"
            className="whitespace-pre-wrap rounded-xl border border-violet-300 bg-white p-3 text-gray-900"
          >
            {draft.draft}
          </div>
          {draft.disclaimer && <p className="text-xs text-gray-700">{draft.disclaimer}</p>}
          {draft.contextIncluded.length > 0 && (
            <p className="text-xs text-gray-700">Drawn from: {draft.contextIncluded.join(', ').toLowerCase()}.</p>
          )}
          {!draft.blocked && targets.length > 0 && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Insert into">
                {(c) => (
                  <Select {...c} className="w-auto" value={targetId} onChange={(e) => setTarget(e.target.value)}>
                    {targets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Button size="sm" onClick={insert}>
                Insert draft
              </Button>
            </div>
          )}
          {inserted && (
            <p role="status" className="text-teal-800">
              Inserted into {inserted} and marked AI-assisted. Review and edit it before signing.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
