import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { homeFor, useAuth } from '../context/AuthContext';

export const PLATFORM_ROLES = ['platform_admin', 'super_admin'];

/**
 * Sends a signed-in user whose role is not allowed here to their own portal.
 * This is navigation only — the API enforces every permission itself.
 */
export function useRequireRole(roles) {
  const router = useRouter();
  const { user, loading } = useAuth();
  const allowed = !!user && roles.includes(user.role);
  useEffect(() => {
    if (!loading && user && !roles.includes(user.role)) router.replace(homeFor(user.role));
  }, [loading, user, roles, router]);
  return allowed;
}
