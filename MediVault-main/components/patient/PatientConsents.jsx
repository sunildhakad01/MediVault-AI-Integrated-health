import Link from "next/link";
import { useState, useEffect, useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import apiClient, { errorMessage, fetchAllPages, idempotencyKey } from "../../utils/api";
import toast from "react-hot-toast";
import { FiShield, FiUserCheck, FiUserX, FiClock } from "react-icons/fi";
import { Card, Button, Badge, Select } from "../common";
import LoadingSpinner from "../common/LoadingSpinner";
import { useConfirmAction } from "../ui/confirm";

// Patient-facing: every string comes from messages/<locale>.json (Phase 8.11).

const formatIST = (dateStr, locale) => {
  if (!dateStr) return "—";
  return new Date(dateStr).toLocaleString(locale === "hi" ? "hi-IN" : "en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  });
};

export default function PatientConsents() {
  const t = useTranslations("consents");
  const locale = useLocale();
  const when = (d) => formatIST(d, locale);
  const [consents, setConsents] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [selectedDoctor, setSelectedDoctor] = useState("");
  const [loading, setLoading] = useState(true);
  const [granting, setGranting] = useState(false);
  const [ask, confirmDialog] = useConfirmAction();
  const [doctorsError, setDoctorsError] = useState(null);
  // Also cover the doctor's hospital care team (nurses, lab, pharmacy) with a hospital-level grant.
  const [includeCareTeam, setIncludeCareTeam] = useState(false);

  const loadConsents = useCallback(async () => {
    try {
      setConsents(await fetchAllPages("/v1/consents"));
    } catch (err) {
      toast.error(errorMessage(err) || t("loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadDoctors = useCallback(async () => {
    try {
      const { data } = await apiClient.get("/v1/doctors", { params: { limit: 100 } });
      setDoctors(data.data || []);
      setDoctorsError(null);
    } catch (err) {
      // The grant form needs the list; existing consents still load and can be revoked.
      setDoctorsError(errorMessage(err) || "The list of doctors could not be loaded.");
    }
  }, []);

  useEffect(() => {
    loadConsents();
    loadDoctors();
  }, [loadConsents, loadDoctors]);

  const handleGrant = async (e) => {
    e.preventDefault();
    if (!selectedDoctor) return toast.error(t("pickDoctorFirst"));
    setGranting(true);
    try {
      const key = idempotencyKey();
      await apiClient.post("/v1/consents", { doctorId: selectedDoctor }, { headers: { "Idempotency-Key": `${key}-doctor` } });
      const hospitalId = doctors.find((d) => d.id === selectedDoctor)?.hospitalId;
      if (includeCareTeam && hospitalId)
        await apiClient.post("/v1/consents", { hospitalId }, { headers: { "Idempotency-Key": `${key}-team` } });
      toast.success(t("granted"));
      setSelectedDoctor("");
      setIncludeCareTeam(false);
      await loadConsents();
    } catch (err) {
      toast.error(errorMessage(err) || t("grantFailed"));
    } finally {
      setGranting(false);
    }
  };

  const granteeName = (c) =>
    c.doctor?.fullName || (c.hospital ? t("careTeamOf", { hospital: c.hospital.name }) : (c.doctor?.id ?? c.hospital?.id));

  // Revoking is confirmed in-app, naming who loses access (brief §6 Phase 8.9).
  const handleRevoke = (consent) => {
    const who = granteeName(consent);
    ask({
      title: t("revokeTitle"),
      description: t("revokeBody", { who }),
      confirmLabel: t("revokeConfirm", { who }),
      action: async () => {
        try {
          await apiClient.post(`/v1/consents/${consent.id}/revoke`, {});
        } catch (err) {
          throw new Error(errorMessage(err) || t("revokeFailed"));
        }
        toast.success(t("revokeDone", { who }));
        await loadConsents();
      },
    });
  };

  if (loading) return <LoadingSpinner />;

  const active = consents.filter((c) => c.status === "active");
  const revoked = consents.filter((c) => c.status !== "active");
  const scope = (c) =>
    (c.categories || []).length >= 14 ? t("allExceptNotes") : (c.categories || []).map((x) => x.toLowerCase().replace(/_/g, " ")).join(", ");

  return (
    <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
      {confirmDialog}
      {doctorsError && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          {doctorsError} {t("doctorsUnavailable")}
        </p>
      )}
      <div className="flex items-center gap-3">
        <FiShield className="text-3xl text-teal-600" aria-hidden="true" />
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{t("title")}</h1>
          <p className="text-sm text-gray-600">
            {t("intro")}{" "}
            <Link href="/patient/access-log" className="text-teal-700 underline">{t("introLink")}</Link>.
          </p>
        </div>
      </div>

      {/* Grant access */}
      <Card>
        <h2 className="font-semibold text-gray-800 mb-3 flex items-center gap-2">
          <FiUserCheck className="text-teal-600" aria-hidden="true" /> {t("grantHeading")}
        </h2>
        <form onSubmit={handleGrant} className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1">
            <Select aria-label={t("doctorLabel")} value={selectedDoctor} onChange={(e) => setSelectedDoctor(e.target.value)}>
              <option value="">{t("selectDoctor")}</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {`${d.fullName}${d.specialization ? ` — ${d.specialization}` : ""}`}
                </option>
              ))}
            </Select>
          </div>
          <Button type="submit" disabled={granting || !selectedDoctor}>
            {granting ? t("granting") : t("grant")}
          </Button>
        </form>
        <label className="mt-3 flex items-start gap-2 text-sm text-gray-700">
          <input type="checkbox" className="mt-1" checked={includeCareTeam} onChange={(e) => setIncludeCareTeam(e.target.checked)} />
          <span>{t("careTeam")}</span>
        </label>
      </Card>

      {/* Active consents */}
      <Card>
        <h2 className="font-semibold text-gray-800 mb-3">{t("activeHeading", { count: active.length })}</h2>
        {active.length === 0 ? (
          <p className="text-sm text-gray-600 py-4 text-center">{t("noneActive")}</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {active.map((c) => (
              <li key={c.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium text-gray-900">{granteeName(c)}</p>
                  <p className="text-xs text-gray-600 flex items-center gap-1">
                    <FiClock aria-hidden="true" />
                    {t("grantedAt", { when: when(c.grantedAt) })}
                    {c.expiresAt ? ` · ${t("until", { when: when(c.expiresAt) })}` : ""}
                    {c.doctor?.specialization ? ` · ${c.doctor.specialization}` : ""}
                  </p>
                  <p className="text-xs text-gray-600">{scope(c)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="success">{t("active")}</Badge>
                  <Button variant="danger" size="small" onClick={() => handleRevoke(c)}>
                    <FiUserX className="mr-1" aria-hidden="true" />
                    {t("revoke")}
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
          <h2 className="font-semibold text-gray-800 mb-3">{t("endedHeading", { count: revoked.length })}</h2>
          <ul className="divide-y divide-gray-100">
            {revoked.map((c) => (
              <li key={c.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium text-gray-700">{granteeName(c)}</p>
                  <p className="text-xs text-gray-600">
                    {t("grantedAt", { when: when(c.grantedAt) })}
                    {c.revokedAt
                      ? ` · ${t("endedAt", { when: when(c.revokedAt) })}`
                      : c.expiresAt
                        ? ` · ${t("expiredAt", { when: when(c.expiresAt) })}`
                        : ""}
                  </p>
                </div>
                <Badge variant="default">{c.status === "expired" ? t("expired") : t("revoked")}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
