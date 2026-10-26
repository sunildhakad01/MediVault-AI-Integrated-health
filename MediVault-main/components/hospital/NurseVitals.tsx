import * as React from 'react';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/field';
import { EmptyState, ErrorState, Skeleton } from '../ui/states';
import { useApiQuery } from '../../lib/api/query';
import { apiSend, apiGet, type Output } from '../../lib/api/typed';
import { errorMessage } from '../../utils/api';

// Vitals outside an encounter (brief §8.1 "Vitals entry"): a nurse or doctor finds the patient in
// their hospital, records the readings the GENERAL form defines (its units and valid ranges), and
// sees the recent ones. Recording needs the patient's ENCOUNTERS consent (or break-glass); the
// server checks every value, and nothing is shown as saved before it confirms.

type Hit = Output<'/v1/search', 'get'>['data'][number];
type VitalField = Output<'/v1/vitals/fields', 'get'>['data'][number];

export default function NurseVitals() {
  const [q, setQ] = React.useState('');
  const [hits, setHits] = React.useState<Hit[] | null>(null);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [patient, setPatient] = React.useState<Hit | null>(null);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    setSearchError(null);
    setHits(null);
    try {
      const res = await apiGet('/v1/search', { query: { q: q.trim(), limit: 10 } });
      setHits(res.data);
    } catch (err) {
      setSearchError(errorMessage(err) || 'The search did not complete');
    }
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="vitals-find" className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4">
        <h2 id="vitals-find" className="text-base font-semibold text-gray-900">
          Find the patient
        </h2>
        <form onSubmit={(e) => void search(e)} className="flex flex-wrap items-end gap-2">
          <Field label="MediVault ID, phone or name">
            {(c) => <Input {...c} value={q} onChange={(e) => setQ(e.target.value)} placeholder="MV-XXXXXXXXXX" />}
          </Field>
          <Button type="submit" disabled={q.trim().length < 3}>
            Search
          </Button>
        </form>
        {searchError && (
          <p role="alert" className="text-sm text-red-700">
            {searchError}
          </p>
        )}
        {hits && hits.length === 0 && <EmptyState title="No patient found at your hospital" />}
        {hits && hits.length > 0 && (
          <ul aria-label="Patients found" className="divide-y divide-gray-100">
            {hits.map((h) => (
              <li key={h.patientId} className="flex items-center justify-between py-2 text-sm">
                <span>
                  {h.fullName} · {h.uniquePatientId}
                  {h.ageYears !== null && ` · ${h.ageYears} y`}
                </span>
                <Button size="sm" variant="secondary" onClick={() => setPatient(h)}>
                  Record vitals for {h.fullName}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {patient && <VitalsForm key={patient.patientId} patient={patient} />}
    </div>
  );
}

function VitalsForm({ patient }: { patient: Hit }) {
  const fields = useApiQuery('/v1/vitals/fields');
  const recent = useApiQuery(
    '/v1/vitals/patients/{patientId}',
    { path: { patientId: patient.patientId } },
    { retry: false },
  );
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError(null);
    setSaved(null);
    const readings: Record<string, number> = {};
    for (const [id, v] of Object.entries(values)) if (v.trim() !== '') readings[id] = Number(v);
    if (!Object.keys(readings).length) return setFormError('Enter at least one reading');
    setBusy(true);
    try {
      const res = await apiSend('post', '/v1/vitals/patients/{patientId}', {
        path: { patientId: patient.patientId },
        body: { readings },
      });
      setSaved(`${res.data.length} reading${res.data.length === 1 ? '' : 's'} recorded for ${patient.fullName}`);
      setValues({});
      await recent.refetch();
    } catch (err) {
      const details = (err as { response?: { data?: { error?: { details?: { fields?: Record<string, string> } } } } })
        .response?.data?.error?.details?.fields;
      if (details) setErrors(details);
      setFormError(errorMessage(err) || 'The vitals were not recorded');
    } finally {
      setBusy(false);
    }
  }

  if (fields.isLoading) return <Skeleton lines={4} />;
  if (fields.isError) return <ErrorState title="The vitals form could not be loaded" />;
  const list: VitalField[] = fields.data?.data ?? [];

  return (
    <section aria-labelledby="vitals-form" className="space-y-4 rounded-2xl border border-gray-200 bg-white p-4">
      <h2 id="vitals-form" className="text-base font-semibold text-gray-900">
        Vitals for {patient.fullName} ({patient.uniquePatientId})
      </h2>
      <form onSubmit={(e) => void save(e)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((f) => (
            <Field
              key={f.id}
              label={`${f.label}${f.unit ? ` (${displayUnit(f.unit)})` : ''}`}
              help={f.min !== null && f.max !== null ? `${f.min}–${f.max}` : undefined}
              error={errors[f.id]}
            >
              {(c) => (
                <Input
                  {...c}
                  type="number"
                  inputMode="decimal"
                  step={f.integer ? 1 : 0.1}
                  value={values[f.id] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.id]: e.target.value }))}
                />
              )}
            </Field>
          ))}
        </div>
        {formError && (
          <p role="alert" className="text-sm text-red-700">
            {formError}
          </p>
        )}
        {saved && (
          <p role="status" className="text-sm text-teal-800">
            {saved}
          </p>
        )}
        <Button type="submit" loading={busy}>
          Record vitals
        </Button>
      </form>

      <div>
        <h3 className="text-sm font-semibold text-gray-900">Recent readings</h3>
        {recent.isLoading && <Skeleton lines={2} />}
        {recent.isError && (
          <p className="text-sm text-gray-700">{errorMessage(recent.error) || 'Recent readings are not available'}</p>
        )}
        {recent.data && recent.data.data.length === 0 && <p className="text-sm text-gray-700">None yet.</p>}
        {recent.data && recent.data.data.length > 0 && (
          <table className="mt-2 w-full text-left text-sm">
            <caption className="sr-only">Recent vitals for {patient.fullName}</caption>
            <thead>
              <tr className="text-gray-700">
                <th scope="col">Vital</th>
                <th scope="col">Value</th>
                <th scope="col">Taken</th>
              </tr>
            </thead>
            <tbody>
              {recent.data.data.map((r) => (
                <tr key={r.id} className="border-t border-gray-100">
                  <td>{r.label}</td>
                  <td>
                    {r.value} {r.unit ? displayUnit(r.unit) : ''}
                  </td>
                  <td>{new Date(String(r.effectiveAt)).toLocaleString('en-IN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

/** UCUM units as people read them. */
function displayUnit(u: string) {
  return ({ 'mm[Hg]': 'mmHg', '/min': '/min', Cel: '°C', '%': '%', '{score}': '' } as Record<string, string>)[u] ?? u;
}
