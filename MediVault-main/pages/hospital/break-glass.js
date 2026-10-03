import { useCallback, useEffect, useState } from "react";
import Head from "next/head";
import toast from "react-hot-toast";
import { FiAlertOctagon, FiCheckCircle } from "react-icons/fi";
import apiClient from "../../utils/api";
import { useAuth } from "../../context/AuthContext";

// Emergency (break-glass) access, brief §3.4.
//  • doctors / nurses: open access to one patient for 60 minutes with a reason
//  • hospital admins: review every emergency access within 72 hours

const REASONS = [
  ["EMERGENCY_TREATMENT", "Emergency treatment"],
  ["PATIENT_UNCONSCIOUS", "Patient unconscious / cannot consent"],
  ["IMMINENT_RISK_TO_LIFE", "Imminent risk to life"],
  ["OTHER", "Other (explain below)"],
];
const OUTCOMES = [
  ["JUSTIFIED", "Justified"],
  ["NOT_JUSTIFIED", "Not justified"],
  ["ESCALATED", "Escalate"],
];
const input = "w-full border border-gray-300 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-300";
const errorText = (err) => err?.response?.data?.error?.message || err?.response?.data?.message || "Something went wrong";

function OpenEmergencyAccess() {
  const [patientId, setPatientId] = useState("");
  const [reasonCode, setReasonCode] = useState("EMERGENCY_TREATMENT");
  const [reasonText, setReasonText] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiClient.post("/v1/break-glass", { patientId: patientId.trim(), reasonCode, reasonText: reasonText.trim() });
      toast.success("Emergency access opened for 60 minutes. Hospital administrators have been alerted.");
      setPatientId("");
      setReasonText("");
      window.dispatchEvent(new Event("mv:break-glass-changed"));
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4 bg-white border-2 border-red-200 rounded-2xl p-6">
      <div className="flex items-start gap-3 text-red-800">
        <FiAlertOctagon className="text-2xl mt-0.5" />
        <p className="text-sm">
          Use only in an emergency when the patient cannot give consent. Access lasts 60 minutes, every record you open is logged,
          your hospital administrators are alerted now and must review it, and the patient is told.
        </p>
      </div>
      <label className="block text-sm font-medium text-gray-700">
        Patient ID or MRN
        <input className={`${input} mt-1`} value={patientId} onChange={(e) => setPatientId(e.target.value)} />
      </label>
      <label className="block text-sm font-medium text-gray-700">
        Reason
        <select className={`${input} mt-1`} value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
          {REASONS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium text-gray-700">
        What is the emergency? (at least 20 characters)
        <textarea className={`${input} mt-1`} rows={3} value={reasonText} onChange={(e) => setReasonText(e.target.value)} />
      </label>
      <button
        type="submit"
        disabled={busy || !patientId.trim() || reasonText.trim().length < 20}
        className="w-full bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold py-3 rounded-xl"
      >
        {busy ? "Opening…" : "Open emergency access"}
      </button>
    </form>
  );
}

function ReviewQueue() {
  const [rows, setRows] = useState(null);
  const [notes, setNotes] = useState({});
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(() => {
    apiClient
      .get("/v1/break-glass/reviews")
      .then((res) => setRows(res.data.data || []))
      .catch((err) => toast.error(errorText(err)));
  }, []);
  useEffect(load, [load]);

  const review = async (id, outcome) => {
    setBusyId(id);
    try {
      await apiClient.post(`/v1/break-glass/${id}/review`, { outcome, notes: (notes[id] || "").trim() });
      toast.success("Review recorded");
      load();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  if (!rows) return <p className="text-sm text-gray-500">Loading…</p>;
  if (!rows.length) return <p className="text-sm text-gray-500 bg-gray-50 border rounded-xl px-4 py-6 text-center">No emergency access is waiting for review.</p>;
  return (
    <ul className="space-y-3">
      {rows.map((s) => (
        <li key={s.id} className={`bg-white border rounded-2xl p-4 space-y-2 ${s.overdue ? "border-red-400" : "border-gray-200"}`}>
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <span className="font-semibold text-gray-900">
              {[s.actor?.firstName, s.actor?.lastName].filter(Boolean).join(" ") || s.actorUserId} ({s.actor?.role}) → {s.patient?.fullName} ({s.patient?.uniquePatientId})
            </span>
            <span className={s.overdue ? "text-red-700 font-semibold" : "text-gray-500"}>
              review due {new Date(s.reviewDueAt).toLocaleString("en-IN")}{s.overdue ? " — OVERDUE" : ""}
            </span>
          </div>
          <p className="text-sm text-gray-700">
            <strong>{s.reasonCode.replace(/_/g, " ").toLowerCase()}</strong>: {s.reasonText}
          </p>
          <p className="text-xs text-gray-500">Opened {new Date(s.startedAt).toLocaleString("en-IN")}</p>
          <textarea
            className={input}
            rows={2}
            placeholder="Review notes (required)"
            value={notes[s.id] || ""}
            onChange={(e) => setNotes({ ...notes, [s.id]: e.target.value })}
          />
          <div className="flex gap-2">
            {OUTCOMES.map(([v, l]) => (
              <button
                key={v}
                type="button"
                disabled={busyId === s.id || (notes[s.id] || "").trim().length < 5}
                onClick={() => review(s.id, v)}
                className="px-3 py-1.5 text-sm rounded-lg border border-gray-300 hover:bg-gray-50 disabled:opacity-50"
              >
                {l}
              </button>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function BreakGlassPage() {
  const { user } = useAuth();
  const role = user?.role;
  return (
    <>
      <Head>
        <title>Emergency access – MediVault</title>
      </Head>
      <div className="max-w-3xl mx-auto px-4 py-8 space-y-6">
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          {role === "hospital_admin" ? <FiCheckCircle className="text-teal-600" /> : <FiAlertOctagon className="text-red-600" />}
          {role === "hospital_admin" ? "Emergency access reviews" : "Emergency (break-glass) access"}
        </h1>
        {(role === "doctor" || role === "nurse") && <OpenEmergencyAccess />}
        {role === "hospital_admin" && <ReviewQueue />}
        {role && !["doctor", "nurse", "hospital_admin"].includes(role) && (
          <p className="text-sm text-gray-500">Emergency access is only available to doctors and nurses.</p>
        )}
      </div>
    </>
  );
}
