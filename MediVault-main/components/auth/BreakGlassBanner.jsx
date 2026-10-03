import { useEffect, useState } from "react";
import apiClient from "../../utils/api";
import { useAuth } from "../../context/AuthContext";

// Red banner with a countdown while a clinician holds emergency (break-glass)
// access (brief §3.4). Polling is marked as background activity, so it never
// keeps an idle session alive.
export default function BreakGlassBanner() {
  const { user } = useAuth();
  const clinician = user && (user.role === "doctor" || user.role === "nurse");
  const [sessions, setSessions] = useState([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!clinician) return undefined;
    let alive = true;
    const load = () =>
      apiClient
        .get("/v1/break-glass/active", { headers: { "X-Activity": "background" } })
        .then((res) => alive && setSessions(res.data.data || []))
        .catch(() => alive && setSessions([]));
    load();
    const poll = setInterval(load, 60_000);
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    window.addEventListener("mv:break-glass-changed", load);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(tick);
      window.removeEventListener("mv:break-glass-changed", load);
    };
  }, [clinician]);

  const live = sessions.filter((s) => new Date(s.expiresAt).getTime() > now);
  if (!clinician || !live.length) return null;

  const end = async (id) => {
    await apiClient.post(`/v1/break-glass/${id}/end`, {});
    setSessions((list) => list.filter((s) => s.id !== id));
  };

  return (
    <div role="alert" className="fixed top-0 inset-x-0 z-[900] bg-red-700 text-white text-sm shadow-lg">
      {live.map((s) => {
        const left = Math.max(0, Math.floor((new Date(s.expiresAt).getTime() - now) / 1000));
        return (
          <div key={s.id} className="max-w-6xl mx-auto px-4 py-2 flex items-center justify-between gap-3">
            <span>
              <strong>EMERGENCY ACCESS</strong> to patient {s.patientId} — every record you open is logged and reviewed.{" "}
              {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} left
            </span>
            <button type="button" className="px-3 py-1 rounded bg-white text-red-700 font-semibold" onClick={() => end(s.id)}>
              End now
            </button>
          </div>
        );
      })}
    </div>
  );
}
