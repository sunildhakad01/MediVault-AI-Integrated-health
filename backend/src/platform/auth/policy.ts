// Who authenticates how, and for how long (brief §3.3).
import type { Role } from '@prisma/client';

export const STAFF_ROLES: readonly Role[] = [
  'doctor',
  'nurse',
  'receptionist',
  'billing_staff',
  'pharmacist',
  'lab_technician',
];
export const ADMIN_ROLES: readonly Role[] = ['hospital_admin', 'platform_admin', 'super_admin'];
export const PLATFORM_ROLES: readonly Role[] = ['platform_admin', 'super_admin'];

export const isPatient = (role: Role) => role === 'patient';
export const usesPassword = (role: Role) => role !== 'patient';

/** TOTP is mandatory for admins and for doctors (they prescribe and sign). */
export const mfaMandatory = (role: Role) => role === 'doctor' || ADMIN_ROLES.includes(role);

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export interface Timeouts {
  idleMs: number;
  absoluteMs: number;
  /** Staff only: the UI locks and the API refuses work until the session PIN is entered. */
  lockMs: number | null;
}

export function timeoutsFor(role: Role): Timeouts {
  if (isPatient(role)) {
    return {
      idleMs: num('AUTH_PATIENT_IDLE_MINUTES', 30) * 60_000,
      absoluteMs: num('AUTH_PATIENT_ABSOLUTE_DAYS', 7) * 86_400_000,
      lockMs: null,
    };
  }
  return {
    idleMs: num('AUTH_STAFF_IDLE_MINUTES', 15) * 60_000,
    absoluteMs: num('AUTH_STAFF_ABSOLUTE_HOURS', 12) * 3_600_000,
    lockMs: num('AUTH_STAFF_LOCK_MINUTES', 5) * 60_000,
  };
}

export const stepUpMs = () => num('AUTH_STEP_UP_MINUTES', 5) * 60_000;

/**
 * TEMPORARY: the coarse role names legacy routes check (`authorize('admin')`,
 * `userType === 'staff'`). Removed when routes move to the Phase 4 policy engine.
 */
export function legacyUserType(role: Role): 'patient' | 'doctor' | 'hospital_admin' | 'admin' | 'staff' {
  if (role === 'patient' || role === 'doctor' || role === 'hospital_admin') return role;
  if (PLATFORM_ROLES.includes(role)) return 'admin';
  return 'staff';
}

/** Roles a given actor may invite (brief §3.3: privileged roles are provisioned, never self-registered). */
export function invitableRoles(actor: Role): readonly Role[] {
  if (actor === 'super_admin') return ['hospital_admin', 'platform_admin', 'super_admin'];
  if (actor === 'platform_admin') return ['hospital_admin'];
  if (actor === 'hospital_admin') return [...STAFF_ROLES, 'hospital_admin'];
  return [];
}
