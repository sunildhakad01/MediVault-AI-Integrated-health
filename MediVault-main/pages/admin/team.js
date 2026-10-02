import AdminTeam from "../../components/admin/AdminTeam";
import { PLATFORM_ROLES, useRequireRole } from "../../hooks/useRequireRole";

export default function AdminTeamPage() {
  const allowed = useRequireRole(PLATFORM_ROLES);
  return allowed ? <AdminTeam /> : null;
}
