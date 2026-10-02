import AdminProfile from "../../components/admin/AdminProfile";
import { PLATFORM_ROLES, useRequireRole } from "../../hooks/useRequireRole";

export default function AdminProfilePage() {
  const allowed = useRequireRole(PLATFORM_ROLES);
  return allowed ? <AdminProfile /> : null;
}
