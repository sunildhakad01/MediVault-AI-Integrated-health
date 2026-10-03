import { useCallback, useEffect, useState } from "react";
import { PLATFORM_ROLES, useRequireRole } from "../../hooks/useRequireRole";
import { FiSearch, FiRefreshCw, FiUser } from "react-icons/fi";
import { MdPersonalInjury } from "react-icons/md";
import { Card, Button } from "../../components/common";
import LoadingSpinner from "../../components/common/LoadingSpinner";
import apiClient, { errorMessage } from "../../utils/api";
import { formatDateDMY } from "../../utils/helpers";
import toast from "react-hot-toast";

// Platform administrators manage patient *accounts* (identity and status), never records.
// Deactivation needs a fresh step-up (handled by the sign-in prompt), a reason, and the
// patient's MediVault id typed again.

function StatusModal({ patient, onClose, onDone }) {
  const activate = !patient.isActive;
  const [reason, setReason] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = reason.trim().length >= 10 && confirmId.trim() === patient.uniquePatientId;

  const submit = async () => {
    setSaving(true);
    try {
      const { data } = await apiClient.post(`/v1/platform/patients/${patient.id}/status`, {
        active: activate,
        reason: reason.trim(),
        confirmUniquePatientId: confirmId.trim(),
      });
      toast.success(activate ? "Account reactivated" : "Account deactivated");
      onDone(data.data);
    } catch (err) {
      toast.error(errorMessage(err) || "Nothing was changed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-40 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 space-y-3">
        <h3 className="text-lg font-bold text-gray-900">{activate ? "Reactivate" : "Deactivate"} account</h3>
        <p className="text-sm text-gray-600">
          {patient.fullName} ({patient.uniquePatientId}).{" "}
          {activate ? "They will be able to sign in again." : "They are signed out everywhere and cannot sign in until reactivated."}
        </p>
        <label htmlFor="status-reason" className="block text-sm font-semibold text-gray-700">Reason (recorded in the admin audit)</label>
        <textarea id="status-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm" placeholder="At least 10 characters" />
        <label htmlFor="status-confirm" className="block text-sm font-semibold text-gray-700">Type the MediVault id to confirm</label>
        <input id="status-confirm" value={confirmId} onChange={(e) => setConfirmId(e.target.value)}
          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-mono" placeholder={patient.uniquePatientId} />
        <div className="flex gap-3 pt-2">
          <button onClick={onClose} className="flex-1 px-4 py-2.5 border border-gray-200 text-gray-600 text-sm rounded-xl">Cancel</button>
          <button onClick={submit} disabled={!ready || saving}
            className={`flex-1 px-4 py-2.5 text-white text-sm font-semibold rounded-xl disabled:opacity-50 ${activate ? "bg-emerald-600" : "bg-red-600"}`}>
            {saving ? "Saving…" : activate ? "Reactivate" : "Deactivate"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AdminPatientsPage() {
  const [patients, setPatients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [nextCursor, setNextCursor] = useState(null);
  const [editing, setEditing] = useState(null);

  useRequireRole(PLATFORM_ROLES);

  const fetchPatients = useCallback(async (cursor = null) => {
    setLoading(true);
    try {
      const params = { limit: 25, ...(cursor && { cursor }), ...(search.trim() && { search: search.trim() }) };
      const { data } = await apiClient.get("/v1/platform/patients", { params });
      setPatients((prev) => (cursor ? [...prev, ...data.data] : data.data));
      setNextCursor(data.meta?.nextCursor ?? null);
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to load patients");
    } finally {
      setLoading(false);
    }
  }, [search]);

  // Load on first render only; searches are explicit.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { fetchPatients(null); }, []);

  const handleSearch = (e) => { e.preventDefault(); fetchPatients(null); };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-gradient-to-r from-blue-500 to-indigo-500 rounded-2xl shadow-lg">
            <MdPersonalInjury className="h-7 w-7 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Patient accounts</h1>
            <p className="text-sm text-gray-500">Identity and account status only — no clinical records</p>
          </div>
        </div>
        <Button variant="outline" onClick={() => fetchPatients(null)} className="flex items-center gap-2">
          <FiRefreshCw className="h-4 w-4" /> Refresh
        </Button>
      </div>

      <form onSubmit={handleSearch} className="flex gap-2 max-w-md">
        <div className="relative flex-1">
          <FiSearch className="absolute left-3 top-3 h-4 w-4 text-gray-400" />
          <input aria-label="Search patients" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Name or MediVault id" className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-xl text-sm" />
        </div>
        <Button type="submit">Search</Button>
      </form>

      <Card padding="none">
        {loading && patients.length === 0 ? (
          <div className="flex justify-center py-16"><LoadingSpinner /></div>
        ) : patients.length === 0 ? (
          <p className="py-16 text-center text-gray-400">No patients found.</p>
        ) : (
          <table className="min-w-full divide-y divide-gray-100">
            <thead className="bg-gray-50">
              <tr>{["Patient", "MediVault id", "Location", "Registered", "Status", ""].map((h) => (
                <th key={h} className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase">{h}</th>
              ))}</tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {patients.map((p) => (
                <tr key={p.id}>
                  <td className="px-5 py-3 text-sm font-medium text-gray-900 flex items-center gap-2"><FiUser className="text-gray-400" />{p.fullName}</td>
                  <td className="px-5 py-3 text-sm font-mono text-gray-600">{p.uniquePatientId}</td>
                  <td className="px-5 py-3 text-sm text-gray-600">{[p.city, p.state].filter(Boolean).join(", ") || "—"}</td>
                  <td className="px-5 py-3 text-sm text-gray-600">{formatDateDMY(p.createdAt)}</td>
                  <td className="px-5 py-3">
                    <span className={`text-xs px-2 py-1 rounded-full ${p.isActive ? "bg-emerald-100 text-emerald-700" : "bg-red-100 text-red-700"}`}>
                      {p.isActive ? "Active" : "Deactivated"}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <button onClick={() => setEditing(p)} className="text-xs text-indigo-700 underline">
                      {p.isActive ? "Deactivate" : "Reactivate"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {nextCursor && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => fetchPatients(nextCursor)} disabled={loading}>Load more</Button>
        </div>
      )}

      {editing && (
        <StatusModal
          patient={editing}
          onClose={() => setEditing(null)}
          onDone={(updated) => { setPatients((prev) => prev.map((x) => (x.id === updated.id ? updated : x))); setEditing(null); }}
        />
      )}
    </div>
  );
}
