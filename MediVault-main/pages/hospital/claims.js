import { useState, useEffect, useCallback } from "react";
import Head from "next/head";
import apiClient from "../../utils/api";
import toast from "react-hot-toast";
import { FiFileText, FiPlus } from "react-icons/fi";
import { useAuth } from "../../context/AuthContext";

const STATUSES = ["draft", "submitted", "in_review", "approved", "partially_approved", "rejected", "settled"];
const STATUS_CLS = {
  draft: "bg-gray-100 text-gray-600", submitted: "bg-blue-50 text-blue-600",
  in_review: "bg-amber-50 text-amber-600", approved: "bg-emerald-50 text-emerald-600",
  partially_approved: "bg-teal-50 text-teal-600", rejected: "bg-red-50 text-red-600",
  settled: "bg-indigo-50 text-indigo-600",
};

export default function HospitalClaimsPage() {
  const [hospitalId, setHospitalId] = useState(null);
  const [claims, setClaims] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ tpaName: "", policyNumber: "", claimAmount: "", invoiceId: "", remarks: "" });
  const [saving, setSaving] = useState(false);

  const { user } = useAuth();
  useEffect(() => { setHospitalId(user?.hospitalId ?? null); }, [user?.hospitalId]);

  const load = useCallback(async (hid) => {
    if (!hid) { setLoading(false); return; }
    try {
      const { data } = await apiClient.get(`/claims/${hid}`);
      setClaims(data.data || []);
    } catch (err) {
      toast.error(err.response?.data?.error || "Failed to load claims");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (hospitalId) load(hospitalId); }, [hospitalId, load]);

  const createClaim = async (e) => {
    e.preventDefault();
    if (!form.tpaName || !form.policyNumber || !form.claimAmount)
      return toast.error("TPA name, policy number and amount are required");
    setSaving(true);
    try {
      await apiClient.post(`/claims/${hospitalId}`, { ...form, invoiceId: form.invoiceId || undefined });
      toast.success("Claim created");
      setForm({ tpaName: "", policyNumber: "", claimAmount: "", invoiceId: "", remarks: "" });
      setShowForm(false);
      await load(hospitalId);
    } catch (err) {
      toast.error(err.response?.data?.error || "Failed to create claim");
    } finally {
      setSaving(false);
    }
  };

  const setStatus = async (claim, status) => {
    try {
      await apiClient.put(`/claims/${hospitalId}/${claim.id}`, { status });
      await load(hospitalId);
      toast.success(`Claim ${status.replace(/_/g, " ")}`);
    } catch (err) {
      toast.error(err.response?.data?.error || "Failed to update claim");
    }
  };

  const input = "w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:ring-1 focus:ring-teal-500";

  return (
    <>
      <Head><title>Insurance Claims — MediVault</title></Head>
      <div className="max-w-5xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <FiFileText className="text-3xl text-teal-600" />
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Insurance / TPA Claims</h1>
              <p className="text-sm text-gray-500">Track cashless and reimbursement claims end-to-end</p>
            </div>
          </div>
          <button onClick={() => setShowForm((s) => !s)}
            className="flex items-center gap-2 px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium">
            <FiPlus /> New claim
          </button>
        </div>

        {showForm && (
          <form onSubmit={createClaim} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 mb-6 grid sm:grid-cols-2 gap-3">
            <input className={input} placeholder="TPA / insurer name *" value={form.tpaName}
              onChange={(e) => setForm({ ...form, tpaName: e.target.value })} />
            <input className={input} placeholder="Policy number *" value={form.policyNumber}
              onChange={(e) => setForm({ ...form, policyNumber: e.target.value })} />
            <input className={input} type="number" min="1" placeholder="Claim amount (₹) *" value={form.claimAmount}
              onChange={(e) => setForm({ ...form, claimAmount: e.target.value })} />
            <input className={input} placeholder="Invoice ID (optional)" value={form.invoiceId}
              onChange={(e) => setForm({ ...form, invoiceId: e.target.value })} />
            <input className={`${input} sm:col-span-2`} placeholder="Remarks" value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
            <button type="submit" disabled={saving}
              className="sm:col-span-2 px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium disabled:opacity-50">
              {saving ? "Creating…" : "Create claim"}
            </button>
          </form>
        )}

        {loading ? (
          <p className="text-gray-400 py-10 text-center">Loading claims…</p>
        ) : !hospitalId ? (
          <p className="text-gray-400 py-10 text-center">Sign in as a hospital admin to manage claims.</p>
        ) : claims.length === 0 ? (
          <p className="text-gray-400 py-10 text-center">No claims yet.</p>
        ) : (
          <div className="space-y-3">
            {claims.map((c) => (
              <div key={c.id} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <p className="font-medium text-gray-900">{c.tpaName} · <span className="font-mono text-sm">{c.policyNumber}</span></p>
                    <p className="text-xs text-gray-500">
                      ₹{c.claimAmount.toLocaleString("en-IN")}
                      {c.approvedAmount != null && ` · approved ₹${c.approvedAmount.toLocaleString("en-IN")}`}
                      {c.invoiceId && ` · invoice ${c.invoiceId}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${STATUS_CLS[c.status]}`}>
                      {c.status.replace(/_/g, " ")}
                    </span>
                    <select
                      value="" onChange={(e) => e.target.value && setStatus(c, e.target.value)}
                      className="text-xs border border-gray-200 rounded-lg px-2 py-1.5 text-gray-600"
                    >
                      <option value="">Move to…</option>
                      {STATUSES.filter((s) => s !== c.status).map((s) => (
                        <option key={s} value={s}>{s.replace(/_/g, " ")}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {c.remarks && <p className="text-xs text-gray-400 mt-2 italic">{c.remarks}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
