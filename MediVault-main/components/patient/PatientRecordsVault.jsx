import { useState, useEffect, useCallback, useRef } from "react";
import apiClient from "../../utils/api";
import toast from "react-hot-toast";
import { FiUpload, FiFile, FiShield, FiCheckCircle, FiAlertTriangle, FiExternalLink } from "react-icons/fi";
import LoadingSpinner from "../common/LoadingSpinner";
import { UPLOADS_UNAVAILABLE_MESSAGE } from "../../utils/legacyGateway";

// Uploads are paused until the encrypted document store ships (Phase 6).
const UPLOADS_ENABLED = false;

const CATEGORIES = [
  { value: "report", label: "Medical report" },
  { value: "prescription", label: "Old prescription" },
  { value: "scan", label: "Scan / imaging" },
  { value: "insurance", label: "Insurance document" },
  { value: "other", label: "Other" },
];

const fmtDate = (d) =>
  new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });

export default function PatientRecordsVault() {
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [verifyingId, setVerifyingId] = useState(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("report");
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const { data } = await apiClient.get("/records");
      setRecords(data.data || []);
    } catch (err) {
      toast.error(err.response?.data?.error || "Failed to load your vault");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleUpload = async (e) => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return toast.error("Choose a file first (PDF, JPEG or PNG, max 10MB)");
    if (file.size > 10 * 1024 * 1024) return toast.error("File exceeds the 10MB limit");

    const form = new FormData();
    form.append("file", file);
    form.append("title", title || file.name);
    form.append("category", category);

    setUploading(true);
    try {
      await apiClient.post("/records", form, { headers: { "Content-Type": "multipart/form-data" } });
      toast.success("Uploaded to IPFS and anchored to the blockchain");
      setTitle("");
      if (fileRef.current) fileRef.current.value = "";
      await load();
    } catch (err) {
      toast.error(err.response?.data?.error || "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleVerify = async (rec) => {
    setVerifyingId(rec.id);
    try {
      const { data } = await apiClient.get(`/records/${rec.id}/verify`);
      if (data.data?.intact) toast.success("Integrity verified — document untampered ✅");
      else toast.error("HASH MISMATCH — document may have been altered!");
    } catch (err) {
      toast.error(err.response?.data?.error || "Verification failed");
    } finally {
      setVerifyingId(null);
    }
  };

  if (loading) return <LoadingSpinner />;

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
      <div className="flex items-center gap-3">
        <FiShield className="text-3xl text-teal-600" />
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Records Vault</h1>
          <p className="text-sm text-gray-500">
            Your documents are stored on IPFS; only the content hash is anchored on-chain.
            Doctors see them only with your consent.
          </p>
        </div>
      </div>

      {/* Upload */}
      <form onSubmit={handleUpload} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 space-y-3">
        <h2 className="font-semibold text-gray-800 flex items-center gap-2">
          <FiUpload className="text-teal-600" /> Upload a record
        </h2>
        {!UPLOADS_ENABLED && (
          <p role="status" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
            {UPLOADS_UNAVAILABLE_MESSAGE} Your existing records below are still available.
          </p>
        )}
        <div className="grid sm:grid-cols-3 gap-3">
          <input
            type="text" value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (e.g. Blood test — June 2026)"
            className="sm:col-span-2 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:ring-1 focus:ring-teal-500"
          />
          <select
            value={category} onChange={(e) => setCategory(e.target.value)}
            className="border border-gray-200 rounded-xl px-3 py-2 text-sm"
          >
            {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <input
            ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png" disabled={!UPLOADS_ENABLED}
            aria-label="Record file"
            className="flex-1 text-sm text-gray-600 file:mr-3 file:px-4 file:py-2 file:rounded-xl file:border-0 file:bg-teal-50 file:text-teal-700 file:font-medium"
          />
          <button
            type="submit" disabled={uploading || !UPLOADS_ENABLED}
            className="px-6 py-2 bg-teal-600 text-white rounded-xl font-medium text-sm disabled:opacity-50"
          >
            {uploading ? "Uploading…" : "Upload"}
          </button>
        </div>
        <p className="text-xs text-gray-400">PDF, JPEG or PNG · max 10MB</p>
      </form>

      {/* List */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
        <h2 className="font-semibold text-gray-800 mb-3">Your records ({records.length})</h2>
        {records.length === 0 ? (
          <p className="text-sm text-gray-500 py-6 text-center">Nothing in your vault yet. Upload your first record above.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {records.map((r) => (
              <li key={r.id} className="py-3 flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3 min-w-0">
                  <FiFile className="text-teal-500 flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="font-medium text-gray-900 truncate">{r.title}</p>
                    <p className="text-xs text-gray-500">
                      {CATEGORIES.find((c) => c.value === r.category)?.label || r.category} · {fmtDate(r.createdAt)}
                      {r.fabricTxId ? " · ⛓ anchored" : " · anchoring…"}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={r.url} target="_blank" rel="noreferrer"
                    className="px-3 py-1.5 text-xs font-medium border border-gray-200 rounded-lg text-gray-600 hover:border-teal-300 inline-flex items-center gap-1"
                  >
                    <FiExternalLink /> View
                  </a>
                  <button
                    onClick={() => handleVerify(r)}
                    disabled={verifyingId === r.id}
                    className="px-3 py-1.5 text-xs font-medium bg-teal-50 text-teal-700 rounded-lg hover:bg-teal-100 disabled:opacity-50 inline-flex items-center gap-1"
                  >
                    {verifyingId === r.id ? "Checking…" : <><FiCheckCircle /> Verify integrity</>}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
