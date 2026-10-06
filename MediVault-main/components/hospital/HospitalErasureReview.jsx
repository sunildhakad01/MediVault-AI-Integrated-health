import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import apiClient, { errorMessage, fetchAllPages } from "../../utils/api";
import { Button } from "../ui/button";
import { Dialog } from "../ui/overlay";
import { EmptyState, ErrorState, Skeleton } from "../ui/states";
import { Field, Input, Textarea } from "../ui/field";
import { SegmentedControl } from "../ui/choice";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";

// Hospital admin decides patients' erasure requests (Phase 6.4 API; screen Phase 8). The
// decision is recorded with an explanation; a refusal or partial acceptance must name the
// legal retention rule. Clinical records are never deleted automatically — accepting records
// the decision; the hospital carries it out under its retention policy.

const DECISIONS = [
  { value: "ACCEPTED", label: "Accept" },
  { value: "PARTIALLY_ACCEPTED", label: "Accept in part" },
  { value: "REJECTED", label: "Refuse" },
];
const date = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) : "—");

function DecisionDialog({ request, onClose, onDecided }) {
  const [decision, setDecision] = useState(null);
  const [outcome, setOutcome] = useState("");
  const [retentionBasis, setRetentionBasis] = useState("");
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState(null);
  const needsBasis = decision && decision !== "ACCEPTED";

  const submit = async (e) => {
    e.preventDefault();
    const next = {};
    if (!decision) next.decision = "Choose a decision";
    if (outcome.trim().length < 10) next.outcome = "Explain the outcome to the patient (at least 10 characters)";
    if (needsBasis && retentionBasis.trim().length < 5) next.retentionBasis = "Name the legal retention rule that applies";
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    setServerError(null);
    try {
      const { data } = await apiClient.post(`/v1/erasure-requests/${request.id}/decision`, {
        decision,
        outcome: outcome.trim(),
        ...(needsBasis && { retentionBasis: retentionBasis.trim() }),
      });
      toast.success("Decision recorded; the patient is notified");
      onDecided(data.data);
    } catch (err) {
      setServerError(errorMessage(err) || "The decision was not saved");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()} title="Decide erasure request" description={`Requested ${date(request.createdAt)}`}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <div className="rounded-xl bg-gray-50 p-3 text-sm text-gray-900">
          <p>
            <span className="font-medium">Data: </span>
            {request.scope}
          </p>
          <p className="mt-1">
            <span className="font-medium">Reason: </span>
            {request.reason}
          </p>
        </div>
        <div>
          <SegmentedControl label="Decision" options={DECISIONS} value={decision} onChange={setDecision} />
          {errors.decision && (
            <p role="alert" className="mt-1 text-sm text-red-700">
              {errors.decision}
            </p>
          )}
        </div>
        <Field label="Outcome, as the patient will read it" required error={errors.outcome}>
          {(c) => <Textarea {...c} value={outcome} maxLength={2000} onChange={(e) => setOutcome(e.target.value)} />}
        </Field>
        {needsBasis && (
          <Field label="Retention rule that applies" help="e.g. the statutory period for which clinical records must be kept" required error={errors.retentionBasis}>
            {(c) => <Input {...c} value={retentionBasis} maxLength={500} onChange={(e) => setRetentionBasis(e.target.value)} />}
          </Field>
        )}
        {serverError && <ErrorState message={serverError} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" loading={saving} variant={decision === "REJECTED" ? "destructive" : "primary"}>
            Record decision
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export default function HospitalErasureReview() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ["erasure", "hospital"], queryFn: () => fetchAllPages("/v1/erasure-requests") });
  const rows = q.data ?? null;
  const error = q.error ? errorMessage(q.error) || "Could not load erasure requests" : null;
  const load = () => q.refetch();
  const [deciding, setDeciding] = useState(null);

  const list = (items) =>
    items.length === 0 ? (
      <EmptyState title="Nothing here" />
    ) : (
      <ul className="space-y-3">
        {items.map((r) => (
          <li key={r.id} className="rounded-2xl border border-gray-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-gray-700">Requested {date(r.createdAt)}</p>
              <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-900">{r.status.replace(/_/g, " ").toLowerCase()}</span>
            </div>
            <p className="mt-2 text-sm text-gray-900">
              <span className="font-medium">Data: </span>
              {r.scope}
            </p>
            <p className="mt-1 text-sm text-gray-900">
              <span className="font-medium">Reason: </span>
              {r.reason}
            </p>
            {r.outcome && (
              <p className="mt-1 text-sm text-gray-900">
                <span className="font-medium">Outcome ({date(r.decidedAt)}): </span>
                {r.outcome}
                {r.retentionBasis ? ` — retention: ${r.retentionBasis}` : ""}
              </p>
            )}
            {r.status === "SUBMITTED" && (
              <Button size="sm" className="mt-3" onClick={() => setDeciding(r)}>
                Decide
              </Button>
            )}
          </li>
        ))}
      </ul>
    );

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Erasure requests</h1>
        <p className="mt-1 text-sm text-gray-700">
          Patients can ask the hospital to erase data it holds about them. Decide each request against the legal retention rules; nothing is
          deleted automatically.
        </p>
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!error && rows === null && <Skeleton lines={4} />}
      {rows && (
        <Tabs defaultValue="open">
          <TabsList aria-label="Erasure requests">
            <TabsTrigger value="open">Waiting ({rows.filter((r) => r.status === "SUBMITTED").length})</TabsTrigger>
            <TabsTrigger value="done">Decided or withdrawn</TabsTrigger>
          </TabsList>
          <TabsContent value="open">{list(rows.filter((r) => r.status === "SUBMITTED"))}</TabsContent>
          <TabsContent value="done">{list(rows.filter((r) => r.status !== "SUBMITTED"))}</TabsContent>
        </Tabs>
      )}
      {deciding && (
        <DecisionDialog
          request={deciding}
          onClose={() => setDeciding(null)}
          onDecided={(updated) => {
            queryClient.setQueryData(["erasure", "hospital"], (prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
            setDeciding(null);
          }}
        />
      )}
    </div>
  );
}
