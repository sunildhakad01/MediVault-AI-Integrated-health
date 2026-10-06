import * as React from 'react';
import { Button } from '../../ui/button';
import { Field, Input } from '../../ui/field';
import { apiSend } from '../../../lib/api/typed';
import { errorMessage } from '../../../utils/api';
import { formatDateDMY } from '../../../utils/helpers';
import { AllergyReviewPrompt } from '../AllergyReviewPrompt';
import type { EncounterContext } from './types';

// Carry-forward confirmations (brief §7.0.6 rule 4): allergies and current medicines are
// confirmed in every encounter — one tap when nothing changed — and sign-off waits for both.

export function AllergiesCard({
  encounterId,
  ctx,
  reviewedAt,
  onChanged,
}: {
  encounterId: string;
  ctx: EncounterContext;
  reviewedAt: string | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);
  const status = ctx.patient.allergyStatus;
  const submit = (body: {
    outcome: 'NO_KNOWN_ALLERGIES' | 'KNOWN_ALLERGIES' | 'CONFIRMED_UNCHANGED';
    add?: unknown[];
  }) => apiSend('post', '/v1/encounters/{id}/allergy-review', { path: { id: encounterId }, body: body as never });

  async function unchanged() {
    setBusy(true);
    setError(null);
    try {
      await submit({ outcome: 'CONFIRMED_UNCHANGED' });
      onChanged();
    } catch (err) {
      setError(errorMessage(err) || 'Could not record the confirmation');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="allergies-title" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="allergies-title" className="text-base font-semibold text-gray-900">
        Allergies
      </h3>
      {status === 'NOT_YET_ASSESSED' || editing ? (
        <AllergyReviewPrompt
          patientName={ctx.patient.fullName}
          submit={(review) => submit(review)}
          onDone={() => {
            setEditing(false);
            onChanged();
          }}
        />
      ) : (
        <>
          {status === 'NO_KNOWN_ALLERGIES' ? (
            <p className="text-sm text-gray-900">
              No known allergies (recorded{' '}
              {ctx.patient.allergyStatusRecordedAt ? formatDateDMY(String(ctx.patient.allergyStatusRecordedAt)) : ''})
            </p>
          ) : (
            <ul className="space-y-1 text-sm text-gray-900">
              {ctx.allergies.map((a) => (
                <li key={a.id}>
                  <strong>{a.substanceText}</strong>
                  {a.reaction ? ` — ${a.reaction}` : ''} · {a.severity.toLowerCase()} · {a.certainty.toLowerCase()}
                </li>
              ))}
            </ul>
          )}
          {reviewedAt ? (
            <p className="text-sm text-teal-800">
              Confirmed in this encounter at{' '}
              {new Date(String(reviewedAt)).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button onClick={unchanged} loading={busy}>
                Confirmed unchanged
              </Button>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Update allergies
              </Button>
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}

export function MedicinesCard({
  encounterId,
  ctx,
  reviewedAt,
  onChanged,
}: {
  encounterId: string;
  ctx: EncounterContext;
  reviewedAt: string | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [drug, setDrug] = React.useState('');
  const [dose, setDose] = React.useState('');
  const meds = ctx.medications;

  async function review(body: { add?: Array<{ drugText: string; dose?: string }>; stop?: string[] }) {
    setBusy(true);
    setError(null);
    try {
      await apiSend('post', '/v1/encounters/{id}/medication-review', {
        path: { id: encounterId },
        body: body as never,
      });
      setDrug('');
      setDose('');
      onChanged();
    } catch (err) {
      setError(errorMessage(err) || 'Could not record the medication review');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="meds-title" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4">
      <h3 id="meds-title" className="text-base font-semibold text-gray-900">
        Current medicines
      </h3>
      {meds.history === 'INSUFFICIENT_HISTORY' && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Insufficient medication history — ask the patient and reconcile below.
        </p>
      )}
      {meds.platform.length + meds.external.length === 0 ? (
        <p className="text-sm text-gray-700">No current medicines on record.</p>
      ) : (
        <ul className="space-y-1 text-sm text-gray-900">
          {meds.platform.map((m, i) => (
            <li key={`p${i}`}>
              {m.drugText}
              {m.dose ? ` · ${m.dose}` : ''} ·{' '}
              {m.endsOn
                ? `until ${formatDateDMY(m.endsOn)}`
                : m.status === 'LEGACY_UNSTRUCTURED'
                  ? 'earlier prescription (free text)'
                  : 'duration not recorded'}
            </li>
          ))}
          {meds.external.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-2">
              <span>
                {m.drugText}
                {m.dose ? ` · ${m.dose}` : ''} · from elsewhere
              </span>
              <Button variant="ghost" size="sm" onClick={() => review({ stop: [m.id] })} disabled={busy}>
                Mark stopped: {m.drugText}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {meds.patientReported && (
        <p className="text-xs text-gray-700">Patient-reported (unverified): {meds.patientReported}</p>
      )}
      <div className="grid gap-2 sm:grid-cols-[2fr_1fr_auto] sm:items-end">
        <Field label="Medicine taken from elsewhere">
          {(p) => <Input {...p} value={drug} maxLength={200} onChange={(e) => setDrug(e.target.value)} />}
        </Field>
        <Field label="Dose">
          {(p) => <Input {...p} value={dose} maxLength={100} onChange={(e) => setDose(e.target.value)} />}
        </Field>
        <Button
          variant="secondary"
          disabled={!drug.trim() || busy}
          onClick={() => review({ add: [{ drugText: drug.trim(), ...(dose.trim() && { dose: dose.trim() }) }] })}
        >
          Add medicine
        </Button>
      </div>
      {reviewedAt ? (
        <p className="text-sm text-teal-800">Confirmed in this encounter</p>
      ) : (
        <Button onClick={() => review({})} loading={busy}>
          Confirm current medicines
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}
