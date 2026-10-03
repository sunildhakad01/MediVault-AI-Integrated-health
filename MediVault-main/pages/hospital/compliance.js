import { useState, useEffect } from "react";
import Head from "next/head";
import apiClient, { errorMessage } from "../../utils/api";
import toast from "react-hot-toast";
import { FiShield, FiCheckCircle, FiAlertTriangle, FiClock } from "react-icons/fi";
import { useAuth } from "../../context/AuthContext";

const STATUS_STYLE = {
  active: { icon: FiCheckCircle, cls: "text-emerald-600 bg-emerald-50 border-emerald-200", label: "Active" },
  partial: { icon: FiClock, cls: "text-amber-600 bg-amber-50 border-amber-200", label: "Partial" },
  attention: { icon: FiAlertTriangle, cls: "text-red-600 bg-red-50 border-red-200", label: "Needs attention" },
};

export default function HospitalCompliancePage() {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const { user } = useAuth();
  const sessionHospitalId = user?.hospitalId ?? null;

  useEffect(() => {
    const hospitalId = sessionHospitalId;
    if (!hospitalId) { setLoading(false); return; }
    apiClient.get(`/hospital/${hospitalId}/compliance`)
      .then(({ data }) => setReport(data.data))
      .catch((err) => toast.error(errorMessage(err) || "Failed to load compliance report"))
      .finally(() => setLoading(false));
  }, [sessionHospitalId]);

  return (
    <>
      <Head><title>Compliance — MediVault</title></Head>
      <div className="max-w-4xl mx-auto px-4 py-8">
        <div className="flex items-center gap-3 mb-6">
          <FiShield className="text-3xl text-teal-600" />
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Privacy &amp; security indicators</h1>
            <p className="text-sm text-gray-500">From your hospital&apos;s own access, consent and audit records</p>
          </div>
        </div>

        {loading ? (
          <p className="text-gray-400 py-10 text-center">Loading compliance report…</p>
        ) : !report ? (
          <p className="text-gray-400 py-10 text-center">Sign in as a hospital admin to view compliance status.</p>
        ) : (
          <div className="space-y-3">
            {report.controls.map((c) => {
              const s = STATUS_STYLE[c.status] || STATUS_STYLE.partial;
              const Icon = s.icon;
              return (
                <div key={c.id} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 flex items-start gap-3">
                  <span className={`p-2 rounded-xl border ${s.cls}`}><Icon className="h-4 w-4" /></span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <p className="font-medium text-gray-900">{c.label}</p>
                      <span className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${s.cls}`}>{s.label}</span>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">{c.detail}</p>
                  </div>
                </div>
              );
            })}
            {report.note && <p className="text-xs text-gray-500 bg-gray-50 border rounded-xl px-3 py-2">{report.note}</p>}
            <p className="text-xs text-gray-400 text-right">Generated {new Date(report.generatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</p>
          </div>
        )}
      </div>
    </>
  );
}
