import { useState, useEffect, useCallback } from "react";
import Head from "next/head";
import apiClient, { errorMessage, fetchAllPages, idempotencyKey } from "../../utils/api";
import { formatPaise, rupeesToPaise } from "../../utils/money";
import toast from "react-hot-toast";
import { FiFileText, FiPlus } from "react-icons/fi";

// Mirrors the server's state machine (modules/claims/routes.ts); the server decides.
const NEXT = {
  draft: ["submitted"],
  submitted: ["in_review", "rejected"],
  in_review: ["approved", "partially_approved", "rejected"],
  approved: ["settled"],
  partially_approved: ["settled"],
  rejected: [],
  settled: [],
};
const STATUS_CLS = {
  draft: "bg-gray-100 text-gray-600", submitted: "bg-blue-50 text-blue-600",
  in_review: "bg-amber-50 text-amber-600", approved: "bg-emerald-50 text-emerald-600",
  partially_approved: "bg-teal-50 text-teal-600", rejected: "bg-red-50 text-red-600",
  settled: "bg-indigo-50 text-indigo-600",
};
const label = (s) => s.replace(/_/g, " ");
const EMPTY = { tpaName: "", policyNumber: "", claimAmount: "", invoiceId: "", remarks: "" };

export default function HospitalClaimsPage() {
  const [claims, setClaims] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [createKey, setCreateKey] = useState(idempotencyKey);
  // Pending transition awaiting confirmation: { claim, to, reason, approved }
  const [pending, setPending] = useState(null);

  const load = useCallback(async () => {
    try {
      setClaims(await fetchAllPages("/v1/claims"));
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to load claims");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const createClaim = async (e) => {
    e.preventDefault();
    const claimAmountPaise = rupeesToPaise(form.claimAmount);
    if (!form.tpaName.trim() || !form.policyNumber.trim() || !claimAmountPaise)
      return toast.error("TPA name, policy number and a positive amount are required");
    setSaving(true);
    try {
      await apiClient.post(
        "/v1/claims",
        {
          tpaName: form.tpaName.trim(),
          policyNumber: form.policyNumber.trim(),
          claimAmountPaise,
          invoiceId: form.invoiceId.trim() || undefined,
          remarks: form.remarks.trim() || undefined,
        },
        { headers: { "Idempotency-Key": createKey } },
      );
      toast.success("Claim created (draft)");
      setForm(EMPTY);
      setCreateKey(idempotencyKey());
      setShowForm(false);
      await load();
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to create claim");
    } finally {
      setSaving(false);
    }
  };

  const confirmTransition = async () => {
    const { claim, to, reason, approved } = pending;
    const body = { from: claim.status, to };
    if (reason.trim()) body.reason = reason.trim();
    if (to === "approved" || to === "partially_approved") {
      const paise = approved ? rupeesToPaise(approved) : null;
      if (to === "partially_approved" && paise === null) return toast.error("Enter the approved amount");
      if (paise !== null) body.approvedAmountPaise = paise;
    }
    try {
      await apiClient.post(`/v1/claims/${claim.id}/transition`, body);
      toast.success(`Claim ${label(to)}`);
      setPending(null);
      await load();
    } catch (err) {
      toast.error(errorMessage(err) || "The claim was not changed");
    }
  };

  const input = "w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:ring-1 focus:ring-teal-500";
  const needsReason = pending && (pending.to === "rejected" || pending.to === "partially_approved");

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
          <button onClick={() => setShowForm((s) => !s)} className="flex items-center gap-2 px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium">
            <FiPlus /> New claim
          </button>
        </div>

        {showForm && (
          <form onSubmit={createClaim} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 mb-6 grid sm:grid-cols-2 gap-3">
            <input aria-label="TPA or insurer" className={input} placeholder="TPA / insurer name *" value={form.tpaName} onChange={(e) => setForm({ ...form, tpaName: e.target.value })} />
            <input aria-label="Policy number" className={input} placeholder="Policy number *" value={form.policyNumber} onChange={(e) => setForm({ ...form, policyNumber: e.target.value })} />
            <input aria-label="Claim amount" className={input} type="text" inputMode="decimal" placeholder="Claim amount (₹) *" value={form.claimAmount} onChange={(e) => setForm({ ...form, claimAmount: e.target.value })} />
            <input aria-label="Invoice ID" className={input} placeholder="Invoice ID (optional)" value={form.invoiceId} onChange={(e) => setForm({ ...form, invoiceId: e.target.value })} />
            <input aria-label="Remarks" className={`${input} sm:col-span-2`} placeholder="Remarks" value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
            <button type="submit" disabled={saving} className="sm:col-span-2 px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium disabled:opacity-50">
              {saving ? "Creating…" : "Create claim"}
            </button>
          </form>
        )}

        {loading ? (
          <p className="text-gray-400 py-10 text-center">Loading claims…</p>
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
                      {formatPaise(c.claimAmountPaise)}
                      {c.approvedAmountPaise != null && ` · approved ${formatPaise(c.approvedAmountPaise)}`}
                      {c.patient && ` · ${c.patient.fullName}`}
                      {c.invoiceId && ` · invoice ${c.invoiceId}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${STATUS_CLS[c.status]}`}>{label(c.status)}</span>
                    {NEXT[c.status].map((to) => (
                      <button key={to} onClick={() => setPending({ claim: c, to, reason: "", approved: "" })}
                        className="text-xs border border-gray-200 rounded-lg px-2 py-1.5 text-gray-700 hover:bg-gray-50">
                        Mark {label(to)}
                      </button>
                    ))}
                  </div>
                </div>
                {c.remarks && <p className="text-xs text-gray-400 mt-2 italic">{c.remarks}</p>}
                {pending?.claim.id === c.id && (
                  <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
                    <p className="text-sm text-amber-900">
                      Move this claim from <strong>{label(c.status)}</strong> to <strong>{label(pending.to)}</strong>?
                    </p>
                    {(pending.to === "approved" || pending.to === "partially_approved") && (
                      <input aria-label="Approved amount" className={input} type="text" inputMode="decimal"
                        placeholder={pending.to === "approved" ? "Approved amount (₹) — blank = full claim" : "Approved amount (₹) *"}
                        value={pending.approved} onChange={(e) => setPending({ ...pending, approved: e.target.value })} />
                    )}
                    <input aria-label="Reason" className={input} placeholder={needsReason ? "Reason (required)" : "Note (optional)"}
                      value={pending.reason} onChange={(e) => setPending({ ...pending, reason: e.target.value })} />
                    <div className="flex gap-2">
                      <button onClick={confirmTransition} disabled={needsReason && pending.reason.trim().length < 5}
                        className="px-3 py-1.5 text-sm bg-amber-600 text-white rounded-lg disabled:opacity-50">Confirm</button>
                      <button onClick={() => setPending(null)} className="px-3 py-1.5 text-sm text-gray-600">Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
