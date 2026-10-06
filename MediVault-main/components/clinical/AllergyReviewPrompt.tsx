import * as React from 'react';
import { Button } from '../ui/button';
import { Field, Input, Select } from '../ui/field';
import { SegmentedControl } from '../ui/choice';
import { errorMessage } from '../../utils/api';

// The allergy review a prescriber completes before the first prescription (brief §7.0.2):
// "no known allergies" is an explicit statement, never the default for an empty list.
// `submit` posts to the encounter's or the drawer's review endpoint; the server enforces
// that the outcome matches the recorded list.

type Outcome = 'NO_KNOWN_ALLERGIES' | 'KNOWN_ALLERGIES';
type Severity = 'MILD' | 'MODERATE' | 'SEVERE' | 'UNKNOWN';
export interface AllergyReviewPayload {
  outcome: Outcome;
  add: Array<{ substanceText: string; reaction?: string; severity: Severity }>;
}

export function AllergyReviewPrompt({
  patientName,
  submit,
  onDone,
}: {
  patientName: string;
  submit: (payload: AllergyReviewPayload) => Promise<unknown>;
  onDone: () => void;
}) {
  const [outcome, setOutcome] = React.useState<Outcome | null>(null);
  const [substance, setSubstance] = React.useState('');
  const [reaction, setReaction] = React.useState('');
  const [severity, setSeverity] = React.useState<Severity>('UNKNOWN');
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  async function save() {
    if (!outcome) return setError('Choose an outcome');
    if (outcome === 'KNOWN_ALLERGIES' && !substance.trim())
      return setError('Name the substance the patient is allergic to');
    setError(null);
    setSaving(true);
    try {
      await submit({
        outcome,
        add:
          outcome === 'KNOWN_ALLERGIES'
            ? [{ substanceText: substance.trim(), ...(reaction.trim() && { reaction: reaction.trim() }), severity }]
            : [],
      });
      onDone();
    } catch (err) {
      setError(errorMessage(err) || 'Could not record the allergy review');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="allergy-review-title"
      className="space-y-3 rounded-xl border-2 border-red-700 bg-red-50 p-4"
    >
      <h3 id="allergy-review-title" className="font-semibold text-red-900">
        Allergies not yet assessed for {patientName}
      </h3>
      <p className="text-sm text-red-900">Ask the patient and record the outcome before prescribing.</p>
      <SegmentedControl<Outcome>
        label="Allergy review outcome"
        options={[
          { value: 'NO_KNOWN_ALLERGIES', label: 'No known allergies' },
          { value: 'KNOWN_ALLERGIES', label: 'Has allergies' },
        ]}
        value={outcome}
        onChange={setOutcome}
      />
      {outcome === 'KNOWN_ALLERGIES' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Substance" required>
            {(p) => <Input {...p} value={substance} maxLength={200} onChange={(e) => setSubstance(e.target.value)} />}
          </Field>
          <Field label="Reaction">
            {(p) => <Input {...p} value={reaction} maxLength={500} onChange={(e) => setReaction(e.target.value)} />}
          </Field>
          <Field label="Severity">
            {(p) => (
              <Select {...p} value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
                <option value="UNKNOWN">Not known</option>
                <option value="MILD">Mild</option>
                <option value="MODERATE">Moderate</option>
                <option value="SEVERE">Severe</option>
              </Select>
            )}
          </Field>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-800">
          {error}
        </p>
      )}
      <Button variant="primary" onClick={save} loading={saving}>
        Record allergy review
      </Button>
    </section>
  );
}
