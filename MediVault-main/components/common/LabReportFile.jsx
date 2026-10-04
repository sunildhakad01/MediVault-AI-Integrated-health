import { useState } from "react";
import toast from "react-hot-toast";
import { FiDownload } from "react-icons/fi";
import { errorMessage } from "../../utils/api";
import { downloadFile } from "../../utils/files";

/** The file behind a lab report: download it, or say why there is none. */
export default function LabReportFile({ report }) {
  const [busy, setBusy] = useState(false);

  if (report.hasFile) {
    const open = async () => {
      setBusy(true);
      try {
        await downloadFile(`/v1/lab/reports/${encodeURIComponent(report.id)}/file`, "lab-report");
      } catch (err) {
        toast.error(errorMessage(err) || "Could not open the report");
      } finally {
        setBusy(false);
      }
    };
    return (
      <button
        onClick={open} disabled={busy}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-blue-500 to-indigo-500 text-white text-xs font-medium rounded-lg disabled:opacity-50 shadow-sm"
      >
        <FiDownload className="h-3.5 w-3.5" /> {busy ? "Opening…" : "Download report"}
      </button>
    );
  }
  if (report.legacyDocumentUnavailable) {
    return (
      <p className="text-xs text-amber-700">Original document is being migrated — contact the clinic.</p>
    );
  }
  return <p className="text-xs text-gray-500">No file is attached to this report yet.</p>;
}
