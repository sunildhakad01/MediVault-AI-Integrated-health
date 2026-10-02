import AdminAuditLogs from "../../components/admin/AdminAuditLogs";
import { PLATFORM_ROLES, useRequireRole } from "../../hooks/useRequireRole";

export default function AdminAuditLogsPage() {
  const allowed = useRequireRole(PLATFORM_ROLES);
  return allowed ? <AdminAuditLogs /> : null;
}
