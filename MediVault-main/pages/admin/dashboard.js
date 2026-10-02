import AdminDashboard from "../../components/admin/AdminDashboard";
import { PLATFORM_ROLES, useRequireRole } from "../../hooks/useRequireRole";

export default function AdminDashboardPage() {
  const allowed = useRequireRole(PLATFORM_ROLES);
  return allowed ? <AdminDashboard /> : null;
}
