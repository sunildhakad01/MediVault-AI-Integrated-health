import Link from "next/link";
import { useState, useEffect, useCallback } from "react";
import apiClient, { errorMessage, fetchAllPages, idempotencyKey } from "../../utils/api";
import toast from "react-hot-toast";
import { FiShield, FiUserCheck, FiUserX, FiClock } from "react-icons/fi";
import { Card, Button, Badge, Select } from "../common";
import LoadingSpinner from "../common/LoadingSpinner";

const formatIST = (dateStr) => {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  });
};

export default function PatientConsents() {
  const [consents, setConsents] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [selectedDoctor, setSelectedDoctor] = useState("");
  const [loading, setLoading] = useState(true);
  const [granting, setGranting] = useState(false);
  const [revokingId, setRevokingId] = useState(null);
  // Also cover the doctor's hospital care team (nurses, lab, pharmacy) with a hospital-level grant.
  const [includeCareTeam, setIncludeCareTeam] = useState(false);

  const loadConsents = useCallback(async () => {
    try {
      setConsents(await fetchAllPages("/v1/consents"));
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to load consents");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDoctors = useCallback(async () => {
    try {
      const { data } = await apiClient.get("/v1/doctors", { params: { limit: 100 } });
      setDoctors(data.data || []);
    } catch (_) {
      /* doctor list is optional for the grant form */
    }
  }, []);

  useEffect(() => {
    loadConsents();
    loadDoctors();
  }, [loadConsents, loadDoctors]);

  const handleGrant = async (e) => {
    e.preventDefault();
    if (!selectedDoctor) return toast.error("Select a doctor first");
    setGranting(true);
    try {
      const key = idempotencyKey();
      await apiClient.post("/v1/consents", { doctorId: selectedDoctor }, { headers: { "Idempotency-Key": `${key}-doctor` } });
      const hospitalId = doctors.find((d) => d.id === selectedDoctor)?.hospitalId;
      if (includeCareTeam && hospitalId)
        await apiClient.post("/v1/consents", { hospitalId }, { headers: { "Idempotency-Key": `${key}-team` } });
      toast.success("Access granted. Every access to your records is logged — see “Who accessed my record”.");
      setSelectedDoctor("");
      setIncludeCareTeam(false);
      await loadConsents();
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to grant access");
    } finally {
      setGranting(false);
    }
  };

  const handleRevoke = async (consent) => {
    setRevokingId(consent.id);
    try {
      await apiClient.post(`/v1/consents/${consent.id}/revoke`, {});
      toast.success("Access revoked. The doctor can no longer view your records.");
      await loadConsents();
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to revoke access");
    } finally {
      setRevokingId(null);
    }
  };

  if (loading) return <LoadingSpinner />;

  const active = consents.filter((c) => c.status === "active");
  const revoked = consents.filter((c) => c.status !== "active");
  const granteeName = (c) => c.doctor?.fullName || (c.hospital ? `${c.hospital.name} care team` : (c.doctor?.id ?? c.hospital?.id));
  const scope = (c) =>
    (c.categories || []).length >= 14 ? "All records except psychotherapy notes" : (c.categories || []).map((x) => x.toLowerCase().replace(/_/g, " ")).join(", ");

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
      <div className="flex items-center gap-3">
        <FiShield className="text-3xl text-teal-600" />
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Consent Control</h1>
          <p className="text-sm text-gray-500">
            You decide who can see your medical records, for what and until when. Withdrawing access
            takes effect immediately, and your consent history is kept. Every access is logged —{" "}
            <Link href="/patient/access-log" className="text-teal-700 underline">see who accessed your record</Link>.
          </p>
        </div>
      </div>

      {/* Grant access */}
      <Card>
        <h2 className="font-semibold text-gray-800 mb-3 flex items-center gap-2">
          <FiUserCheck className="text-teal-600" /> Grant access to a doctor
        </h2>
        <form onSubmit={handleGrant} className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1">
            <Select
              value={selectedDoctor}
              onChange={(e) => setSelectedDoctor(e.target.value)}
              options={[
                { value: "", label: "Select a doctor…" },
                ...doctors.map((d) => ({
                  value: d.id,
                  label: `${d.fullName}${d.specialization ? ` — ${d.specialization}` : ""}`,
                })),
              ]}
            />
          </div>
          <Button type="submit" disabled={granting || !selectedDoctor}>
            {granting ? "Granting…" : "Grant access"}
          </Button>
        </form>
        <label className="mt-3 flex items-start gap-2 text-sm text-gray-600">
          <input type="checkbox" className="mt-1" checked={includeCareTeam} onChange={(e) => setIncludeCareTeam(e.target.checked)} />
          <span>Also allow this doctor&apos;s hospital care team (nurses, lab and pharmacy staff) to see my records for treatment.</span>
        </label>
      </Card>

      {/* Active consents */}
      <Card>
        <h2 className="font-semibold text-gray-800 mb-3">
          Active permissions ({active.length})
        </h2>
        {active.length === 0 ? (
          <p className="text-sm text-gray-500 py-4 text-center">
            No doctor currently has access to your records.
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {active.map((c) => (
              <li key={c.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium text-gray-900">{granteeName(c)}</p>
                  <p className="text-xs text-gray-500 flex items-center gap-1">
                    <FiClock />
                    Granted {formatIST(c.grantedAt)}
                    {c.expiresAt ? ` · until ${formatIST(c.expiresAt)}` : ""}
                    {c.doctor?.specialization ? ` · ${c.doctor.specialization}` : ""}
                  </p>
                  <p className="text-xs text-gray-500">{scope(c)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="success">Active</Badge>
                  <Button
                    variant="danger"
                    size="small"
                    onClick={() => handleRevoke(c)}
                    disabled={revokingId === c.id}
                  >
                    <FiUserX className="mr-1" />
                    {revokingId === c.id ? "Revoking…" : "Revoke"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* Revoked history */}
      {revoked.length > 0 && (
        <Card>
          <h2 className="font-semibold text-gray-800 mb-3">
            Ended ({revoked.length})
          </h2>
          <ul className="divide-y divide-gray-100">
            {revoked.map((c) => (
              <li key={c.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium text-gray-700">{granteeName(c)}</p>
                  <p className="text-xs text-gray-500">
                    Granted {formatIST(c.grantedAt)}
                    {c.revokedAt ? ` · Ended ${formatIST(c.revokedAt)}` : c.expiresAt ? ` · Expired ${formatIST(c.expiresAt)}` : ""}
                  </p>
                </div>
                <Badge variant="default">{c.status === "expired" ? "Expired" : "Revoked"}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
