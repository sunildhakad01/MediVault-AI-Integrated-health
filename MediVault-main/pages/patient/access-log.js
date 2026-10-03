import { useEffect, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { FiEye, FiAlertTriangle, FiShield } from "react-icons/fi";
import apiClient, { errorMessage } from "../../utils/api";
// "Who accessed my record" (brief §6 Phase 4.9): every access to the patient's
// records by someone else, one line per person per day, with how access was
// granted. Read from the tamper-evident access audit.

const HOW_STYLE = {
  "your consent": "bg-emerald-50 text-emerald-700 border-emerald-200",
  "emergency access": "bg-red-50 text-red-700 border-red-200",
  "care relationship": "bg-sky-50 text-sky-700 border-sky-200",
};

export default function AccessLogPage() {
  const [rows, setRows] = useState(null);
  const [days, setDays] = useState(90);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    apiClient
      .get("/v1/me/access-log", { params: { days } })
      .then((res) => alive && (setRows(res.data.data || []), setError("")))
      .catch((err) => alive && setError(err.response?.data?.error?.message || errorMessage(err) || "Could not load the access log"));
    return () => {
      alive = false;
    };
  }, [days]);

  return (
    <>
      <Head>
        <title>Who accessed my record – MediVault</title>
      </Head>
      <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
        <div className="flex items-start gap-3">
          <FiEye className="text-3xl text-teal-600 mt-1" />
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Who accessed my record</h1>
            <p className="text-sm text-gray-500">
              Every time someone other than you opens or changes your records it is logged. Refused attempts are shown too.
              If something looks wrong, withdraw access under <Link className="underline text-teal-700" href="/patient/consents">Consent Control</Link>.
            </p>
          </div>
        </div>

        <label className="text-sm text-gray-600 flex items-center gap-2">
          Show the last
          <select className="border rounded-lg px-2 py-1" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[30, 90, 180, 365].map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>

        {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2">{error}</p>}
        {!rows && !error && <p className="text-sm text-gray-500">Loading…</p>}
        {rows && rows.length === 0 && (
          <p className="text-sm text-gray-500 bg-gray-50 border rounded-xl px-4 py-6 text-center">Nobody else has accessed your records in this period.</p>
        )}

        {rows && rows.length > 0 && (
          <ul className="divide-y border rounded-xl bg-white">
            {rows.map((r, i) => (
              <li key={`${r.day}-${r.who}-${r.how}-${i}`} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <p className="font-medium text-gray-900">
                    {r.who} <span className="text-xs text-gray-500 font-normal">({r.role.replace(/_/g, " ")}{r.specialization ? ` · ${r.specialization}` : ""})</span>
                  </p>
                  <p className="text-xs text-gray-500">
                    {r.day}
                    {r.hospital ? ` · ${r.hospital}` : ""} · {r.accesses} time{r.accesses === 1 ? "" : "s"} · {r.records.join(", ").replace(/_/g, " ")}
                  </p>
                </div>
                {r.refused ? (
                  <span className="inline-flex items-center gap-1 text-xs border rounded-full px-2 py-1 bg-amber-50 text-amber-800 border-amber-200">
                    <FiAlertTriangle /> refused
                  </span>
                ) : (
                  <span className={`inline-flex items-center gap-1 text-xs border rounded-full px-2 py-1 ${HOW_STYLE[r.how] || ""}`}>
                    <FiShield /> {r.how}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
