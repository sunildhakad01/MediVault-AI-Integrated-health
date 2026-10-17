import AdminSpecialties from '../../components/admin/AdminSpecialties';
import { PLATFORM_ROLES, useRequireRole } from '../../hooks/useRequireRole';

export default function AdminSpecialtiesPage() {
  const allowed = useRequireRole(PLATFORM_ROLES);
  return allowed ? <AdminSpecialties /> : null;
}
