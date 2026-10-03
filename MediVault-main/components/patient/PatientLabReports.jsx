import { useState, useEffect, useCallback } from 'react';
import { errorMessage, fetchAllPages } from '../../utils/api';
import { LoadingSpinner } from '../common';
import { FaMicroscope } from 'react-icons/fa';
import { FiRefreshCw, FiFile } from 'react-icons/fi';
import { useAuth } from '../../context/AuthContext';

function formatDateIST(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' });
}

function LabReportCard({ report }) {
  return (
    <div className="bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md transition-all duration-200 overflow-hidden">
      <div className="p-5 border-b border-gray-100">
        <div className="flex items-start space-x-3">
          <div className="p-3 bg-gradient-to-r from-purple-500 to-indigo-500 rounded-xl shadow">
            <FaMicroscope className="h-5 w-5 text-white" />
          </div>
          <div>
            <h3 className="font-semibold text-gray-900 text-base">{report.testName || 'Lab Test'}</h3>
            <p className="text-xs text-gray-500 mt-0.5">Report ID: {report.id}</p>
            {report.labOrderId && <p className="text-xs text-gray-400">Order: {report.labOrderId}</p>}
          </div>
        </div>
      </div>
      <div className="p-5 space-y-3">
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide">Report Date</p>
            <p className="font-medium text-gray-800">{formatDateIST(report.reportDate)}</p>
          </div>
          <div>
            <p className="text-gray-500 text-xs uppercase tracking-wide">Uploaded</p>
            <p className="font-medium text-gray-800">{formatDateIST(report.createdAt)}</p>
          </div>
        </div>
        <p className="text-xs text-gray-500">
          {report.hasFile
            ? 'The report file will be downloadable here once the encrypted file store is in place.'
            : 'No file is attached to this report yet.'}
        </p>
      </div>
    </div>
  );
}

export default function PatientLabReports() {
  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const { user } = useAuth();
  const patientId = user?.patientId;

  const fetchReports = useCallback(async () => {
    if (!patientId) return;
    setLoading(true);
    setError(null);
    try {
      setReports(await fetchAllPages(`/v1/lab/reports/patient/${patientId}`));
    } catch (err) {
      setError(errorMessage(err) || 'Failed to load lab reports. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => { fetchReports(); }, [fetchReports]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-64">
        <LoadingSpinner size="large" color="purple" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-12">
        <div className="p-4 bg-red-100 rounded-full w-fit mx-auto mb-4">
          <FaMicroscope className="h-8 w-8 text-red-500" />
        </div>
        <p className="text-red-600 font-medium">{error}</p>
        <button onClick={fetchReports} className="mt-4 px-4 py-2 bg-red-500 text-white rounded-lg text-sm hover:bg-red-600">
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <FaMicroscope className="h-6 w-6 text-purple-600" />
            My Lab Reports
          </h2>
          <p className="text-gray-500 text-sm mt-1">Reports from the hospitals where your tests were done</p>
        </div>
        <button onClick={fetchReports} className="p-2 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors" title="Refresh">
          <FiRefreshCw className="h-5 w-5" />
        </button>
      </div>

      {reports.length === 0 ? (
        <div className="text-center py-16 bg-white rounded-2xl border-2 border-dashed border-gray-200">
          <div className="p-5 bg-purple-100 rounded-full w-fit mx-auto mb-4">
            <FiFile className="h-10 w-10 text-purple-500" />
          </div>
          <h3 className="text-lg font-semibold text-gray-800 mb-2">No Lab Reports Yet</h3>
          <p className="text-gray-500 text-sm max-w-sm mx-auto">
            Your lab reports will appear here once your doctor orders tests and the results are uploaded.
          </p>
        </div>
      ) : (
        <>
          <p className="text-sm text-gray-500">
            {reports.length} report{reports.length !== 1 ? 's' : ''} found
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {reports.map((report) => (
              <LabReportCard key={report.id} report={report} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
