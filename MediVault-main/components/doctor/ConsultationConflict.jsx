import { useEffect, useState } from "react";
import apiClient, { errorMessage } from "../../utils/api";
import { Button } from "../ui/button";
import { Dialog } from "../ui/overlay";
import { ErrorState, Skeleton } from "../ui/states";
import { dismissConflicts } from "../../lib/offline/queue";

// Merge dialog for a consultation note that changed on the server while this draft was
// being edited or queued (brief §6 Phase 8.7: 409 → show both versions). Nothing is
// overwritten without the doctor choosing.

const FIELDS = [
  ["chiefComplaint", "Chief complaint"],
  ["findings", "Examination findings"],
  ["diagnosis", "Diagnosis"],
  ["treatmentPlan", "Treatment plan"],
  ["followUpDate", "Follow-up date"],
  ["referralNotes", "Referral"],
];

export function ConsultationConflict({ open, appointmentId, formKey, mine, noteToForm, onKeepMine, onUseServer, onClose }) {
  const [server, setServer] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    apiClient
      .get(`/v1/consultations/${appointmentId}`)
      .then((res) => {
        if (!cancelled) setServer(res.data.data.note);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err) || "The saved version could not be loaded.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, appointmentId]);

  const choose = async (which) => {
    setBusy(true);
    setError(null);
    try {
      // The conflicted queued copy is superseded by the doctor's choice.
      await dismissConflicts(formKey);
      if (which === "mine") await onKeepMine(server?.version ?? null);
      else await onUseServer(server);
      setServer(null);
      onClose();
    } catch (err) {
      setError(errorMessage(err) || "That did not work. Your text is still on screen.");
    } finally {
      setBusy(false);
    }
  };

  const theirs = server ? noteToForm(server) : null;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title="This note was changed elsewhere"
      description="Someone saved a different version of this consultation note while you were editing. Choose which version to keep."
      className="max-w-3xl"
    >
      {error && <ErrorState message={error} />}
      {!server && !error && <Skeleton lines={5} />}
      {theirs && (
        <div className="max-h-[50vh] overflow-y-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Your version compared with the saved version</caption>
            <thead>
              <tr className="border-b border-gray-200 text-gray-700">
                <th scope="col" className="py-2 pr-2">Field</th>
                <th scope="col" className="py-2 pr-2">Your version (this device)</th>
                <th scope="col" className="py-2">Saved version (server)</th>
              </tr>
            </thead>
            <tbody>
              {FIELDS.map(([key, label]) => {
                const a = mine[key] || "";
                const b = theirs[key] || "";
                return (
                  <tr key={key} className={a !== b ? "bg-amber-50" : undefined}>
                    <th scope="row" className="py-2 pr-2 align-top font-medium text-gray-900">
                      {label}
                      {a !== b && <span className="sr-only"> (differs)</span>}
                    </th>
                    <td className="whitespace-pre-wrap py-2 pr-2 align-top text-gray-900">{a || "—"}</td>
                    <td className="whitespace-pre-wrap py-2 align-top text-gray-900">{b || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" disabled={!server || busy} onClick={() => choose("server")}>
          Use the saved version
        </Button>
        <Button disabled={!server || busy} loading={busy} onClick={() => choose("mine")}>
          Keep my version
        </Button>
      </div>
    </Dialog>
  );
}
