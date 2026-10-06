import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import toast from "react-hot-toast";
import apiClient, { errorMessage, fetchAllPages, idempotencyKey } from "../../utils/api";
import { Button } from "../ui/button";
import { EmptyState, ErrorState, Skeleton } from "../ui/states";
import { Field, Select, Textarea } from "../ui/field";
import { useConfirmAction } from "../ui/confirm";

// Patient asks a hospital to erase data it holds (Phase 6.4 API; screen Phase 8). The hospital
// decides against legal retention rules; nothing is deleted automatically. Patient-facing:
// translated (Phase 8.11).

const STATUS_STYLE = {
  SUBMITTED: "bg-amber-100 text-amber-950",
  ACCEPTED: "bg-green-100 text-green-950",
  PARTIALLY_ACCEPTED: "bg-sky-100 text-sky-950",
  REJECTED: "bg-red-100 text-red-950",
  WITHDRAWN: "bg-gray-100 text-gray-900",
};

export default function PatientErasureRequests() {
  const t = useTranslations("erasure");
  const locale = useLocale();
  const date = (d) => (d ? new Date(d).toLocaleDateString(locale === "hi" ? "hi-IN" : "en-IN", { timeZone: "Asia/Kolkata" }) : "—");
  const [ask, confirmDialog] = useConfirmAction();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ hospitalId: "", scope: "", reason: "" });
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);

  const mine = useQuery({ queryKey: ["erasure", "mine"], queryFn: () => fetchAllPages("/v1/erasure-requests/mine") });
  const appts = useQuery({ queryKey: ["appointments", "mine", "all"], queryFn: () => fetchAllPages("/v1/appointments/mine") });
  const requests = mine.data ?? null;
  const loadError = mine.error || appts.error ? errorMessage(mine.error || appts.error) || t("loadFailed") : null;
  // Hospitals the patient has been seen at (they hold data about them).
  const hospitals = useMemo(() => {
    const seen = new Map();
    for (const a of appts.data ?? []) if (!seen.has(a.hospital.id)) seen.set(a.hospital.id, a.hospital.name);
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [appts.data]);
  const load = () => queryClient.invalidateQueries({ queryKey: ["erasure", "mine"] });

  const pendingAt = useMemo(() => new Set((requests ?? []).filter((r) => r.status === "SUBMITTED").map((r) => r.hospital.id)), [requests]);

  const submit = async (e) => {
    e.preventDefault();
    const next = {};
    if (!form.hospitalId) next.hospitalId = t("hospitalRequired");
    if (form.scope.trim().length < 10) next.scope = t("scopeTooShort");
    if (form.reason.trim().length < 10) next.reason = t("reasonTooShort");
    setErrors(next);
    if (Object.keys(next).length) return;
    setSending(true);
    try {
      await apiClient.post(
        "/v1/erasure-requests",
        { hospitalId: form.hospitalId, scope: form.scope.trim(), reason: form.reason.trim() },
        { headers: { "Idempotency-Key": idempotencyKey() } },
      );
      toast.success(t("sent"));
      setForm({ hospitalId: "", scope: "", reason: "" });
      await load();
    } catch (err) {
      toast.error(errorMessage(err) || t("sendFailed"));
    } finally {
      setSending(false);
    }
  };

  const withdraw = (r) =>
    ask({
      title: t("withdrawTitle"),
      description: t("withdrawBody", { hospital: r.hospital.name }),
      confirmLabel: t("withdrawConfirm", { hospital: r.hospital.name }),
      action: async () => {
        try {
          await apiClient.post(`/v1/erasure-requests/${r.id}/withdraw`, {});
        } catch (err) {
          throw new Error(errorMessage(err) || t("withdrawFailed"));
        }
        toast.success(t("withdrawn"));
        await load();
      },
    });

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      {confirmDialog}
      <div>
        <h1 className="text-2xl font-bold text-gray-900">{t("title")}</h1>
        <p className="mt-1 text-sm text-gray-700">{t("intro")}</p>
      </div>

      <form onSubmit={submit} noValidate className="space-y-4 rounded-2xl border border-gray-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-gray-900">{t("newHeading")}</h2>
        <Field label={t("hospital")} required error={errors.hospitalId}>
          {(c) => (
            <Select {...c} value={form.hospitalId} onChange={(e) => setForm({ ...form, hospitalId: e.target.value })}>
              <option value="">{t("chooseHospital")}</option>
              {hospitals.map((h) => (
                <option key={h.id} value={h.id} disabled={pendingAt.has(h.id)}>
                  {pendingAt.has(h.id) ? t("alreadyPending", { hospital: h.name }) : h.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t("scope")} help={t("scopeHelp")} required error={errors.scope}>
          {(c) => <Textarea {...c} value={form.scope} maxLength={2000} onChange={(e) => setForm({ ...form, scope: e.target.value })} />}
        </Field>
        <Field label={t("reason")} required error={errors.reason}>
          {(c) => <Textarea {...c} value={form.reason} maxLength={2000} onChange={(e) => setForm({ ...form, reason: e.target.value })} />}
        </Field>
        <Button type="submit" loading={sending}>
          {sending ? t("sending") : t("send")}
        </Button>
      </form>

      <section aria-labelledby="erasure-mine" className="space-y-3">
        <h2 id="erasure-mine" className="text-lg font-semibold text-gray-900">
          {t("mineHeading")}
        </h2>
        {loadError && <ErrorState message={loadError} onRetry={load} />}
        {!loadError && requests === null && <Skeleton lines={3} />}
        {requests?.length === 0 && <EmptyState title={t("none")} />}
        {requests?.length > 0 && (
          <ul className="space-y-3">
            {requests.map((r) => (
              <li key={r.id} className="rounded-2xl border border-gray-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-gray-900">{r.hospital.name}</p>
                  <span className={`rounded-full px-3 py-1 text-xs font-semibold ${STATUS_STYLE[r.status]}`}>{t(`status.${r.status}`)}</span>
                </div>
                <p className="mt-1 text-sm text-gray-700">{t("askedOn", { when: date(r.createdAt) })}</p>
                <p className="mt-2 text-sm text-gray-900">
                  <span className="font-medium">{t("scope")}: </span>
                  {r.scope}
                </p>
                {r.outcome && (
                  <p className="mt-2 text-sm text-gray-900">
                    <span className="font-medium">{t("outcome", { when: date(r.decidedAt) })}: </span>
                    {r.outcome}
                    {r.retentionBasis ? ` (${t("retention")}: ${r.retentionBasis})` : ""}
                  </p>
                )}
                {r.status === "SUBMITTED" && (
                  <Button variant="secondary" size="sm" className="mt-3" onClick={() => withdraw(r)}>
                    {t("withdraw")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
