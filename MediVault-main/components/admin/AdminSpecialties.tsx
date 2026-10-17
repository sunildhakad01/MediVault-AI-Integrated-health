import * as React from 'react';
import { Button } from '../ui/button';
import { Field, Input, Select } from '../ui/field';
import { ErrorState, Skeleton } from '../ui/states';
import { requestIdOf, useApiQuery } from '../../lib/api/query';
import { apiSend, type Output } from '../../lib/api/typed';
import { errorMessage } from '../../utils/api';

// Specialty → workspace map (brief §7.0.1): the controlled list each doctor's specialty is chosen
// from and the clinical workspace it opens. Seeded with the brief's rules; changes re-authenticate
// (step-up), need a reason and are in the admin audit. Specialties in use that are not mapped open
// the General workspace until mapped, and are listed first.

type MapView = Output<'/v1/platform/specialties', 'get'>['data'];
type Workspace = MapView['mappings'][number]['workspace'];
const WORKSPACES: Array<[Workspace, string]> = [
  ['GENERAL', 'General'],
  ['NUTRITION', 'Nutrition & Dietetics'],
  ['DERMATOLOGY', 'Dermatology'],
  ['DENTISTRY', 'Dentistry'],
  ['PSYCHOLOGY', 'Psychology'],
  ['PHYSIOTHERAPY', 'Physiotherapy'],
];
const LABEL = Object.fromEntries(WORKSPACES) as Record<Workspace, string>;
type Status = { kind: 'ok' | 'error'; text: string } | null;

function WorkspaceSelect({
  id,
  value,
  onChange,
  label,
}: {
  id?: string;
  value: Workspace;
  onChange: (w: Workspace) => void;
  label: string;
}) {
  return (
    <Select
      id={id}
      aria-label={label}
      className="w-auto"
      value={value}
      onChange={(e) => onChange(e.target.value as Workspace)}
    >
      {WORKSPACES.map(([w, l]) => (
        <option key={w} value={w}>
          {l}
        </option>
      ))}
    </Select>
  );
}

function MapRow({ m, onDone }: { m: MapView['mappings'][number]; onDone: (s: Status) => Promise<unknown> }) {
  const [editing, setEditing] = React.useState(false);
  const [ws, setWs] = React.useState<Workspace>(m.workspace);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  async function save() {
    if (reason.trim().length < 5)
      return onDone({ kind: 'error', text: 'Give the reason for the change (at least 5 characters)' });
    setBusy(true);
    try {
      await apiSend('put', '/v1/platform/specialties/{id}', {
        path: { id: m.id },
        body: { version: m.version, workspace: ws, reason: reason.trim() },
      });
      setEditing(false);
      setReason('');
      await onDone({ kind: 'ok', text: `${m.specialty} now opens ${LABEL[ws]}.` });
    } catch (err) {
      await onDone({ kind: 'error', text: errorMessage(err) || 'The mapping was not changed' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <tr className="border-t border-gray-200 align-top">
      <th scope="row" className="py-2 pr-3 text-left font-medium text-gray-900">
        {m.specialty}
        {!m.seeded && <span className="ml-1 text-xs font-normal text-gray-600">(added)</span>}
      </th>
      <td className="py-2 pr-3">{LABEL[m.workspace]}</td>
      <td className="py-2 pr-3">{m.doctors}</td>
      <td className="py-2">
        {editing ? (
          <div className="flex flex-wrap items-end gap-2">
            <WorkspaceSelect value={ws} onChange={setWs} label={`New workspace for ${m.specialty}`} />
            <Field label="Reason">
              {(c) => <Input {...c} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
            </Field>
            <Button size="sm" loading={busy} disabled={ws === m.workspace} onClick={() => void save()}>
              Save {m.specialty}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            Change {m.specialty}
          </Button>
        )}
      </td>
    </tr>
  );
}

function UnmappedRow({ u, onDone }: { u: MapView['unmapped'][number]; onDone: (s: Status) => Promise<unknown> }) {
  const [ws, setWs] = React.useState<Workspace>(u.suggested);
  const [busy, setBusy] = React.useState(false);
  async function add() {
    setBusy(true);
    try {
      await apiSend('post', '/v1/platform/specialties', { body: { specialty: u.specialty, workspace: ws } });
      await onDone({ kind: 'ok', text: `${u.specialty} added to the list, opening ${LABEL[ws]}.` });
    } catch (err) {
      await onDone({ kind: 'error', text: errorMessage(err) || 'The specialty was not added' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="flex flex-wrap items-center gap-2 py-1">
      <span className="font-medium text-gray-900">{u.specialty}</span>
      <span className="text-gray-700">
        ({u.doctors} doctor{u.doctors === 1 ? '' : 's'}; suggested {LABEL[u.suggested]})
      </span>
      <WorkspaceSelect value={ws} onChange={setWs} label={`Workspace for ${u.specialty}`} />
      <Button size="sm" loading={busy} onClick={() => void add()}>
        Map {u.specialty}
      </Button>
    </li>
  );
}

export default function AdminSpecialties() {
  const q = useApiQuery('/v1/platform/specialties');
  const [status, setStatus] = React.useState<Status>(null);
  const [name, setName] = React.useState('');
  const [ws, setWs] = React.useState<Workspace>('GENERAL');
  const [busy, setBusy] = React.useState(false);
  if (q.isPending) return <Skeleton lines={10} />;
  if (q.isError)
    return (
      <ErrorState
        message="The specialty map could not be loaded."
        requestId={requestIdOf(q.error)}
        onRetry={() => q.refetch()}
      />
    );
  const v: MapView = q.data.data;
  const done = async (s: Status) => {
    setStatus(s);
    await q.refetch();
  };
  async function addNew() {
    if (name.trim().length < 2) return setStatus({ kind: 'error', text: 'Give the specialty’s name' });
    setBusy(true);
    try {
      await apiSend('post', '/v1/platform/specialties', { body: { specialty: name.trim(), workspace: ws } });
      setName('');
      await done({ kind: 'ok', text: `${name.trim()} added.` });
    } catch (err) {
      setStatus({ kind: 'error', text: errorMessage(err) || 'The specialty was not added' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold text-gray-900">Specialties and workspaces</h1>
      <p className="text-sm text-gray-700">
        A doctor’s specialty decides the clinical workspace they use. Changes take effect at once for every doctor with
        that specialty, need your password and authenticator again, and are recorded in the audit log.
      </p>
      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={status.kind === 'error' ? 'text-sm text-red-700' : 'text-sm text-teal-800'}
        >
          {status.text}
        </p>
      )}
      <section
        aria-labelledby="unmapped"
        className="space-y-2 rounded-2xl border-2 border-amber-600 bg-amber-50 p-4 text-sm"
      >
        <h2 id="unmapped" className="text-lg font-semibold text-amber-900">
          Specialties in use that are not mapped ({v.unmapped.length})
        </h2>
        {v.unmapped.length === 0 ? (
          <p>None — every doctor’s specialty is in the list.</p>
        ) : (
          <>
            <p>These doctors use the General workspace until their specialty is mapped.</p>
            <ul>
              {v.unmapped.map((u) => (
                <UnmappedRow key={u.specialty} u={u} onDone={done} />
              ))}
            </ul>
          </>
        )}
      </section>
      <section aria-labelledby="add" className="space-y-2 rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="add" className="text-lg font-semibold text-gray-900">
          Add a specialty
        </h2>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Specialty">
            {(c) => <Input {...c} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="Workspace">
            {(c) => <WorkspaceSelect id={c.id} value={ws} onChange={setWs} label="Workspace" />}
          </Field>
          <Button loading={busy} onClick={() => void addNew()}>
            Add specialty
          </Button>
        </div>
      </section>
      <section aria-labelledby="map" className="rounded-2xl border border-gray-200 bg-white p-4 text-sm">
        <h2 id="map" className="mb-2 text-lg font-semibold text-gray-900">
          The map ({v.mappings.length})
        </h2>
        <div className="overflow-x-auto">
          <table className="min-w-full">
            <caption className="sr-only">Specialty, workspace and the number of doctors</caption>
            <thead>
              <tr className="text-left text-xs text-gray-700">
                <th scope="col" className="pr-3">
                  Specialty
                </th>
                <th scope="col" className="pr-3">
                  Workspace
                </th>
                <th scope="col" className="pr-3">
                  Doctors
                </th>
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              {v.mappings.map((m) => (
                <MapRow key={`${m.id}-${m.version}`} m={m} onDone={done} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
