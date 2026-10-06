import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/router";
import {
  FiDollarSign,
  FiTrendingUp,
  FiDownload,
  FiRefreshCw,
  FiArrowLeft,
  FiCheckCircle,
  FiFilter,
  FiPrinter,
  FiArrowRight,
} from "react-icons/fi";
import {
  MdLocalHospital,
  MdAttachMoney,
} from "react-icons/md";
import { FaUserMd, FaHospital, FaStethoscope } from "react-icons/fa";
import { Card, Button, Badge } from "../common";
import LoadingSpinner from "../common/LoadingSpinner";
import apiClient, { errorMessage } from "../../utils/api";
import toast from "react-hot-toast";

// ─── Locale helpers ────────────────────────────────────────────────────────────

const fmtINR = (amount) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount ?? 0);

const fmtDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return "—";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
};

// ISO yyyy-mm-dd → DD/MM/YYYY display
const isoToDdmmyyyy = (str) => {
  if (!str) return "";
  const [yyyy, mm, dd] = str.split("-");
  return `${dd}/${mm}/${yyyy}`;
};

// ─── Summary card ─────────────────────────────────────────────────────────────

const SummaryCard = ({ title, value, icon: Icon, color, sub, onClick }) => (
  <Card
    className={`bg-gradient-to-br from-${color}-50 to-${color}-100 border-2 border-${color}-200 hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1 cursor-default`}
    padding="none"
  >
    <div className="p-6">
      <div className="flex items-center justify-between">
        <div className="flex-1 min-w-0">
          <p className={`text-xs font-bold uppercase tracking-wider text-${color}-700 mb-1`}>
            {title}
          </p>
          <p className={`text-3xl font-bold text-${color}-600 truncate`}>{value}</p>
          {sub && (
            <div className="mt-2">
              {onClick ? (
                <button
                  onClick={onClick}
                  className={`text-xs font-semibold text-${color}-700 underline underline-offset-2 hover:text-${color}-900 transition-colors`}
                >
                  {sub}
                </button>
              ) : (
                <p className={`text-xs font-medium text-${color}-600`}>{sub}</p>
              )}
            </div>
          )}
        </div>
        <div
          className={`ml-4 p-4 rounded-2xl bg-gradient-to-br from-${color}-500 to-${color}-600 text-white shadow-lg flex-shrink-0`}
        >
          <Icon className="h-8 w-8" />
        </div>
      </div>
    </div>
  </Card>
);

// ─── Section heading ──────────────────────────────────────────────────────────

const SectionHeading = ({ icon: Icon, title, color = "teal", badge }) => (
  <div className="flex items-center gap-3 mb-5">
    <div className={`p-2 rounded-xl bg-${color}-100`}>
      <Icon className={`h-5 w-5 text-${color}-600`} />
    </div>
    <h2 className="text-xl font-bold text-gray-900">{title}</h2>
    {badge !== undefined && (
      <Badge variant="danger" size="small">
        {badge}
      </Badge>
    )}
  </div>
);

// ─── Empty state ──────────────────────────────────────────────────────────────

const EmptyState = ({ message }) => (
  <div className="text-center py-12 bg-white rounded-xl border border-gray-200">
    <FiCheckCircle className="h-12 w-12 text-emerald-400 mx-auto mb-3" />
    <p className="text-gray-500 font-medium">{message}</p>
  </div>
);

// ─── Table wrapper ─────────────────────────────────────────────────────────────

const ResponsiveTable = ({ headers, children, empty }) => (
  <div className="overflow-x-auto rounded-xl border border-gray-200 shadow-sm">
    <table className="min-w-full divide-y divide-gray-200 text-sm">
      <thead className="bg-gradient-to-r from-teal-600 to-emerald-600">
        <tr>
          {headers.map((h) => (
            <th
              key={h}
              className="px-5 py-3 text-left text-xs font-bold uppercase tracking-wider text-white whitespace-nowrap"
            >
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="bg-white divide-y divide-gray-100">{children}</tbody>
    </table>
    {empty}
  </div>
);

// ─── Quick-filter pill ────────────────────────────────────────────────────────

const QuickPill = ({ label, active, onClick }) => (
  <button
    onClick={onClick}
    className={`px-4 py-1.5 rounded-full text-sm font-semibold border transition-all duration-150 ${
      active
        ? "bg-teal-600 text-white border-teal-600 shadow-md"
        : "bg-white text-teal-700 border-teal-300 hover:bg-teal-50"
    }`}
  >
    {label}
  </button>
);

// ─── CSV export helper ────────────────────────────────────────────────────────

function buildCSV(stats, hospitals, doctors, dateRange) {
  const rows = [];

  rows.push(["MediVault Revenue Export"]);
  rows.push([`Generated`, new Date().toLocaleString("en-IN")]);
  if (dateRange.from || dateRange.to) {
    rows.push([`Date Range`, `${dateRange.from || "—"} to ${dateRange.to || "—"}`]);
  }
  rows.push([]);

  // Summary
  rows.push(["Summary"]);
  rows.push(["Period", "Revenue (INR)"]);
  rows.push(["Today", stats?.revenueToday ?? stats?.revenue?.today ?? 0]);
  rows.push(["This Week", stats?.revenueWeek ?? stats?.revenue?.thisWeek ?? 0]);
  rows.push(["This Month", stats?.revenueMonth ?? stats?.revenue?.thisMonth ?? 0]);
  rows.push([]);

  // Hospitals
  rows.push(["Hospital Revenue Breakdown"]);
  rows.push(["Hospital Name", "City", "Total Appointments", "Total Revenue (INR)", "Last Transaction"]);
  hospitals.forEach((h) => {
    rows.push([
      h.name ?? h.hospitalName ?? "—",
      h.city ?? "—",
      h.totalAppointments ?? 0,
      h.totalRevenue ?? h.revenue ?? 0,
      fmtDate(h.lastTransactionDate ?? h.lastTransaction),
    ]);
  });
  rows.push([]);

  // Doctors
  rows.push(["Individual Doctor Revenue Breakdown"]);
  rows.push(["Doctor Name", "Specialization", "Total Consultations", "Total Revenue (INR)"]);
  doctors.forEach((d) => {
    rows.push([
      d.name ?? d.doctorName ?? "—",
      d.specialization ?? d.specialty ?? "—",
      d.totalConsultations ?? d.consultations ?? 0,
      d.totalRevenue ?? d.revenue ?? 0,
    ]);
  });
  rows.push([]);


  return rows
    .map((r) =>
      r
        .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
        .join(",")
    )
    .join("\n");
}

// ─── Main component ────────────────────────────────────────────────────────────

export default function AdminRevenue() {
  const router = useRouter();

  // Data state
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState(null);
  const [hospitals, setHospitals] = useState([]);
  const [doctors, setDoctors] = useState([]);

  // Filter state
  const [quickFilter, setQuickFilter] = useState(""); // "week" | "month" | "quarter"
  const [dateFrom, setDateFrom] = useState(""); // yyyy-mm-dd (input native)
  const [dateTo, setDateTo] = useState("");

  // ── Fetch helpers ──────────────────────────────────────────────────────────

  const buildQueryParams = useCallback(() => {
    const params = new URLSearchParams();
    const from = dateFrom || null;
    const to = dateTo || null;
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return params.toString() ? `?${params}` : "";
  }, [dateFrom, dateTo]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    const qs = buildQueryParams();
    try {
      // Platform administrators see aggregates only: revenue per hospital / doctor from the
      // platform report, joined with names from the registries.
      const params = new URLSearchParams(qs.replace(/^\?/, ""));
      const range = { ...(params.get("from") && { from: params.get("from") }), ...(params.get("to") && { to: params.get("to") }) };
      const [statsRes, revRes, hospitalsRes, doctorsRes] = await Promise.all([
        apiClient.get("/v1/platform/stats"),
        apiClient.get("/v1/platform/revenue", { params: range }),
        apiClient.get("/v1/platform/hospitals", { params: { status: "approved", limit: 100 } }),
        apiClient.get("/v1/platform/doctors", { params: { status: "approved", limit: 100 } }),
      ]);
      const r = revRes.data.data;
      setStats({
        ...statsRes.data.data,
        _revenue: { today: r.todayPaise / 100, thisWeek: r.last7DaysPaise / 100, thisMonth: r.monthPaise / 100 },
      });
      const hospitalById = new Map(hospitalsRes.data.data.map((h) => [h.id, h]));
      setHospitals(
        r.range.byHospital.map((g) => ({
          id: g.hospitalId,
          name: hospitalById.get(g.hospitalId)?.name ?? g.hospitalId,
          city: hospitalById.get(g.hospitalId)?.city ?? "",
          totalRevenue: g.paidPaise / 100,
          totalAppointments: g.invoices,
        })),
      );
      const doctorById = new Map(doctorsRes.data.data.map((d) => [d.id, d]));
      setDoctors(
        r.range.byDoctor.filter((g) => g.doctorId).map((g) => ({
          id: g.doctorId,
          name: doctorById.get(g.doctorId)?.fullName ?? g.doctorId,
          specialization: doctorById.get(g.doctorId)?.specialization ?? "",
          totalRevenue: g.paidPaise / 100,
          totalConsultations: g.invoices,
        })),
      );
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to load revenue data");
    } finally {
      setLoading(false);
    }
  }, [buildQueryParams]);

  useEffect(() => {
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Quick filter logic ─────────────────────────────────────────────────────

  const applyQuickFilter = (filter) => {
    const today = new Date();
    let from = new Date();

    if (filter === "week") {
      from.setDate(today.getDate() - 6);
    } else if (filter === "month") {
      from = new Date(today.getFullYear(), today.getMonth(), 1);
    } else if (filter === "quarter") {
      const qStartMonth = Math.floor(today.getMonth() / 3) * 3;
      from = new Date(today.getFullYear(), qStartMonth, 1);
    }

    const toStr = today.toISOString().split("T")[0];
    const fromStr = from.toISOString().split("T")[0];

    setQuickFilter(filter);
    setDateFrom(fromStr);
    setDateTo(toStr);
  };

  const clearFilters = () => {
    setQuickFilter("");
    setDateFrom("");
    setDateTo("");
  };

  // Apply date filters on change (after initial mount)
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (!mounted) { setMounted(true); return; }
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo]);

  // ── Export CSV ─────────────────────────────────────────────────────────────

  const handleExportCSV = () => {
    const csv = buildCSV(stats, hospitals, doctors, {
      from: dateFrom ? isoToDdmmyyyy(dateFrom) : "",
      to: dateTo ? isoToDdmmyyyy(dateTo) : "",
    });
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `medivault-revenue-${new Date().toISOString().split("T")[0]}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success("CSV exported with ₹ amounts");
  };

  // ── Export PDF ─────────────────────────────────────────────────────────────

  const handleExportPDF = () => {
    window.print();
    toast.success("Print dialog opened");
  };

  // ── Derive display values ──────────────────────────────────────────────────

  const revenueToday =
    stats?.revenueToday ??
    stats?.revenue?.today ??
    stats?._revenue?.today ??
    stats?._revenue?.revenueToday ??
    0;

  const revenueWeek =
    stats?.revenueWeek ??
    stats?.revenue?.thisWeek ??
    stats?._revenue?.thisWeek ??
    stats?._revenue?.revenueWeek ??
    0;

  const revenueMonth =
    stats?.revenueMonth ??
    stats?.revenue?.thisMonth ??
    stats?._revenue?.thisMonth ??
    stats?._revenue?.revenueMonth ??
    0;


  // ── Loading state ──────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gradient-to-br from-teal-50 via-emerald-50 to-cyan-50">
        <div className="text-center">
          <div className="p-6 bg-gradient-to-r from-teal-500 to-emerald-500 rounded-full shadow-2xl inline-block mb-6">
            <MdAttachMoney className="h-12 w-12 text-white animate-pulse" />
          </div>
          <LoadingSpinner size="large" color="teal" />
          <p className="mt-4 text-gray-600 font-semibold">Loading revenue dashboard…</p>
          <p className="text-sm text-gray-400">Fetching financial data from MediVault</p>
        </div>
      </div>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-8 print:space-y-4">

      {/* ── Page Header ── */}
      <div className="bg-gradient-to-br from-teal-600 via-emerald-600 to-cyan-600 rounded-2xl p-8 text-white shadow-2xl relative overflow-hidden print:hidden">
        <div className="absolute top-0 right-0 w-40 h-40 bg-white opacity-10 rounded-full translate-x-20 -translate-y-20 pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-28 h-28 bg-white opacity-10 rounded-full -translate-x-14 translate-y-14 pointer-events-none" />

        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-5">
            <div className="p-4 bg-white bg-opacity-20 rounded-2xl backdrop-blur-sm border border-white border-opacity-30 shadow-lg">
              <MdAttachMoney className="h-10 w-10" />
            </div>
            <div>
              <h1 className="text-3xl font-bold mb-1">Revenue Overview</h1>
              <p className="text-teal-100 text-sm">
                All amounts in <span className="font-bold">₹ (Indian Rupees)</span> &nbsp;·&nbsp; IST
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <Button
              variant="outline"
              onClick={() => router.push("/admin/dashboard")}
              className="border-white border-opacity-40 text-white hover:bg-white hover:bg-opacity-20"
            >
              <FiArrowLeft className="h-4 w-4 mr-2" />
              Dashboard
            </Button>
            <Button
              variant="outline"
              onClick={fetchData}
              className="border-white border-opacity-40 text-white hover:bg-white hover:bg-opacity-20"
            >
              <FiRefreshCw className="h-4 w-4 mr-2" />
              Refresh
            </Button>
            <Button
              variant="outline"
              onClick={handleExportCSV}
              className="border-white border-opacity-40 text-white hover:bg-white hover:bg-opacity-20"
            >
              <FiDownload className="h-4 w-4 mr-2" />
              Export CSV
            </Button>
            <Button
              variant="outline"
              onClick={handleExportPDF}
              className="border-white border-opacity-40 text-white hover:bg-white hover:bg-opacity-20"
            >
              <FiPrinter className="h-4 w-4 mr-2" />
              Export PDF
            </Button>
          </div>
        </div>
      </div>

      {/* ── Date Range Filter ── */}
      <Card className="border-2 border-teal-100 print:hidden" padding="none">
        <div className="p-5">
          <div className="flex items-center gap-2 mb-4">
            <FiFilter className="h-5 w-5 text-teal-600" />
            <h3 className="font-bold text-gray-800">Filter by Date Range</h3>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-4 flex-wrap">
            {/* Quick pills */}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-semibold text-gray-600 whitespace-nowrap">Quick:</span>
              <QuickPill
                label="This Week"
                active={quickFilter === "week"}
                onClick={() => applyQuickFilter("week")}
              />
              <QuickPill
                label="This Month"
                active={quickFilter === "month"}
                onClick={() => applyQuickFilter("month")}
              />
              <QuickPill
                label="This Quarter"
                active={quickFilter === "quarter"}
                onClick={() => applyQuickFilter("quarter")}
              />
              {(dateFrom || dateTo) && (
                <button
                  onClick={clearFilters}
                  className="px-3 py-1.5 rounded-full text-sm font-semibold border border-gray-300 text-gray-500 hover:bg-gray-100 transition-all"
                >
                  Clear
                </button>
              )}
            </div>

            {/* Date pickers */}
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex flex-col gap-1">
                <label htmlFor="revenue-from" className="text-xs font-semibold text-gray-600">From (DD/MM/YYYY)</label>
                <div className="relative">
                  <input
                    id="revenue-from"
                    type="date"
                    value={dateFrom}
                    onChange={(e) => {
                      setDateFrom(e.target.value);
                      setQuickFilter("");
                    }}
                    max={dateTo || undefined}
                    className="border border-gray-300 rounded-xl px-3 py-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                  />
                  {dateFrom && (
                    <p className="text-xs text-teal-600 font-medium mt-0.5">
                      {isoToDdmmyyyy(dateFrom)}
                    </p>
                  )}
                </div>
              </div>

              <FiArrowRight className="h-4 w-4 text-gray-400 mt-4 flex-shrink-0" />

              <div className="flex flex-col gap-1">
                <label htmlFor="revenue-to" className="text-xs font-semibold text-gray-600">To (DD/MM/YYYY)</label>
                <div>
                  <input
                    id="revenue-to"
                    type="date"
                    value={dateTo}
                    onChange={(e) => {
                      setDateTo(e.target.value);
                      setQuickFilter("");
                    }}
                    min={dateFrom || undefined}
                    max={new Date().toISOString().split("T")[0]}
                    className="border border-gray-300 rounded-xl px-3 py-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
                  />
                  {dateTo && (
                    <p className="text-xs text-teal-600 font-medium mt-0.5">
                      {isoToDdmmyyyy(dateTo)}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* ── Summary Cards ── */}
      <div>
        <SectionHeading icon={FiTrendingUp} title="Revenue Summary" color="emerald" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6">
          <SummaryCard
            title="Revenue Today"
            value={fmtINR(revenueToday)}
            icon={FiDollarSign}
            color="emerald"
            sub="Live — refreshed now"
          />
          <SummaryCard
            title="Revenue This Week"
            value={fmtINR(revenueWeek)}
            icon={FiTrendingUp}
            color="teal"
            sub="Mon – today"
          />
          <SummaryCard
            title="Revenue This Month"
            value={fmtINR(revenueMonth)}
            icon={MdAttachMoney}
            color="cyan"
            sub="Calendar month to date"
          />
        </div>
      </div>

      {/* ── Hospital Breakdown ── */}
      <div>
        <SectionHeading icon={FaHospital} title="Per-Hospital Revenue Breakdown" color="blue" />
        <Card padding="none" className="border-2 border-blue-100">
          {hospitals.length === 0 ? (
            <div className="p-6">
              <EmptyState message="No hospital revenue data available for the selected period." />
            </div>
          ) : (
            <ResponsiveTable
              headers={[
                "Hospital Name",
                "City",
                "Total Appointments",
                "Total Revenue",
                "Last Transaction",
              ]}
            >
              {hospitals.map((h, idx) => (
                <tr
                  key={h._id ?? h.id ?? idx}
                  className="hover:bg-blue-50 transition-colors duration-150"
                >
                  <td className="px-5 py-4 font-semibold text-gray-900 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <MdLocalHospital className="h-4 w-4 text-blue-500 flex-shrink-0" />
                      {h.name ?? h.hospitalName ?? "—"}
                    </div>
                  </td>
                  <td className="px-5 py-4 text-gray-600 whitespace-nowrap">
                    {h.city ?? "—"}
                  </td>
                  <td className="px-5 py-4 text-gray-800 font-medium text-center">
                    {(h.totalAppointments ?? h.appointments ?? 0).toLocaleString("en-IN")}
                  </td>
                  <td className="px-5 py-4 font-bold text-emerald-700 whitespace-nowrap">
                    {fmtINR(h.totalRevenue ?? h.revenue ?? 0)}
                  </td>
                  <td className="px-5 py-4 text-gray-500 whitespace-nowrap">
                    {fmtDate(h.lastTransactionDate ?? h.lastTransaction ?? h.updatedAt)}
                  </td>
                </tr>
              ))}
            </ResponsiveTable>
          )}
        </Card>
      </div>

      {/* ── Individual Doctor Breakdown ── */}
      <div>
        <SectionHeading icon={FaUserMd} title="Per-Doctor Revenue Breakdown" color="purple" />
        <Card padding="none" className="border-2 border-purple-100">
          {doctors.length === 0 ? (
            <div className="p-6">
              <EmptyState message="No individual doctor revenue data available for the selected period." />
            </div>
          ) : (
            <ResponsiveTable
              headers={[
                "Doctor Name",
                "Specialization",
                "Total Consultations",
                "Total Revenue",
              ]}
            >
              {doctors.map((d, idx) => (
                <tr
                  key={d._id ?? d.id ?? idx}
                  className="hover:bg-purple-50 transition-colors duration-150"
                >
                  <td className="px-5 py-4 font-semibold text-gray-900 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <FaStethoscope className="h-4 w-4 text-purple-500 flex-shrink-0" />
                      {d.name ?? d.doctorName ?? d.fullName ?? "—"}
                    </div>
                  </td>
                  <td className="px-5 py-4 text-gray-600 whitespace-nowrap">
                    <Badge variant="teal" size="small">
                      {d.specialization ?? d.specialty ?? "General"}
                    </Badge>
                  </td>
                  <td className="px-5 py-4 text-gray-800 font-medium text-center">
                    {(d.totalConsultations ?? d.consultations ?? 0).toLocaleString("en-IN")}
                  </td>
                  <td className="px-5 py-4 font-bold text-emerald-700 whitespace-nowrap">
                    {fmtINR(d.totalRevenue ?? d.revenue ?? 0)}
                  </td>
                </tr>
              ))}
            </ResponsiveTable>
          )}
        </Card>
      </div>

      {/* ── Export Actions ── (bottom, always visible) */}
      <Card className="border-2 border-teal-100 print:hidden" padding="none">
        <div className="p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div>
            <p className="font-bold text-gray-800">Export Revenue Report</p>
            <p className="text-sm text-gray-500">
              All amounts in ₹ (INR) &nbsp;·&nbsp; Includes hospitals and doctors
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="outline" onClick={handleExportCSV}>
              <FiDownload className="h-4 w-4 mr-2" />
              Export CSV
            </Button>
            <Button variant="primary" onClick={handleExportPDF}>
              <FiPrinter className="h-4 w-4 mr-2" />
              Export PDF
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
