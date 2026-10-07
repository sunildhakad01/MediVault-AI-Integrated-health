// Central authorization (brief §3.4): authenticate → load actor → resolve
// resource → owning tenant + patient from the DB (never client input) → role
// permission (§8.1) → tenant → consent (clinical PHI) → decision + RLS context.
import type { ConsentCategory, ConsentPurpose, PrismaClient, Role, Workspace } from '@prisma/client';
import type { DbContext } from '../db/rls.ts';
import { PLATFORM_ROLES } from '../auth/policy.ts';
import { CAPABILITIES, type Level } from './permissions.ts';
import { ACTIONS, CLINICAL_ROLES, type Action } from './actions.ts';
import { resolveWorkspace } from './workspace.ts';

// ── actor ────────────────────────────────────────────────────────────────────

export interface ActorContext {
  userId: string;
  role: Role;
  sessionId: string;
  activeHospitalId: string | null;
  memberships: string[];
  patientId: string | null;
  doctorId: string | null;
  canPrescribe: boolean;
  /** The independent practice this doctor owns (approved or not), if any. */
  ownedPracticeId: string | null;
  /** Re-authenticated within the step-up window (§3.3). */
  stepUpFresh: boolean;
  /** A doctor's workspace from their specialty (§7.0.1); null for other roles. */
  workspace: Workspace | null;
  /** A doctor whose credentials were verified (status approved): clinical work is allowed. */
  clinicianVerified: boolean;
}

const PRESCRIBERS = new Set(['MEDICAL_PRACTITIONER', 'DENTAL_SURGEON']);
/** Whether a registered profession may prescribe medicines (§3.7). */
export const isPrescriber = (professionType: string | null | undefined) =>
  !!professionType && PRESCRIBERS.has(professionType);

export async function loadActor(
  db: PrismaClient,
  s: { userId: string; role: Role; sessionId: string; activeHospitalId: string | null; stepUpFresh?: boolean },
): Promise<ActorContext> {
  const [patient, doctor, memberships] = await Promise.all([
    db.patient.findUnique({ where: { userId: s.userId }, select: { id: true } }),
    db.doctor.findUnique({
      where: { userId: s.userId },
      select: {
        id: true,
        professionType: true,
        specialization: true,
        status: true,
        ownedPractice: { select: { id: true } },
      },
    }),
    db.hospitalMembership.findMany({ where: { userId: s.userId, status: 'ACTIVE' }, select: { hospitalId: true } }),
  ]);
  const hospitalIds = memberships.map((m) => m.hospitalId);
  const workspace =
    s.role === 'doctor' && doctor ? (await resolveWorkspace(db, doctor.specialization)).workspace : null;
  const active = s.activeHospitalId ?? (hospitalIds.length === 1 ? (hospitalIds[0] ?? null) : null);
  return {
    userId: s.userId,
    role: s.role,
    sessionId: s.sessionId,
    activeHospitalId: active && hospitalIds.includes(active) ? active : null,
    memberships: hospitalIds,
    patientId: patient?.id ?? null,
    doctorId: doctor?.id ?? null,
    canPrescribe: !!doctor?.professionType && PRESCRIBERS.has(doctor.professionType),
    ownedPracticeId: s.role === 'doctor' ? (doctor?.ownedPractice?.id ?? null) : null,
    stepUpFresh: s.stepUpFresh === true,
    workspace,
    clinicianVerified: doctor?.status === 'approved',
  };
}

// ── resource ─────────────────────────────────────────────────────────────────

export const RESOLVABLE = [
  'appointment',
  'prescription',
  'consultation_note',
  'invoice',
  'lab_order',
  'lab_report',
  'bed_admission',
  'medical_record',
  'medication_reminder',
  'rating',
  'break_glass',
  'consent_grant',
  'bed',
  'ward',
  'pharmacy_item',
  'insurance_claim',
  'department',
  'doctor_invite',
  'staff',
  'clinical_document',
  'clinical_image',
  'erasure_request',
  'encounter',
  'follow_up',
  'patient_allergy',
  'diet_plan',
  'rehab_plan',
  'psych_treatment_plan',
  'psych_safety_plan',
  'derm_lesion',
] as const;
export type ResourceKind = 'self' | 'hospital' | 'patient' | 'doctor' | 'user' | 'none' | (typeof RESOLVABLE)[number];

export interface Resource {
  kind: ResourceKind;
  id: string | null;
  hospitalId: string | null;
  hospitalStatus: string | null;
  patientId: string | null;
  doctorId: string | null;
  /** The account that owns it (patient's or doctor's user), when known. */
  ownerUserId: string | null;
  extra: string | null;
}

const empty = (kind: ResourceKind, id: string | null = null): Resource => ({
  kind,
  id,
  hospitalId: null,
  hospitalStatus: null,
  patientId: null,
  doctorId: null,
  ownerUserId: null,
  extra: null,
});

/** Loads routing facts for a resource. Returns null when it does not exist. */
export async function resolveResource(
  db: PrismaClient,
  kind: ResourceKind,
  id: string | null,
  actor: ActorContext | null,
): Promise<Resource | null> {
  if (kind === 'none') return empty('none');
  if (kind === 'self')
    return {
      ...empty('self', actor?.patientId ?? null),
      patientId: actor?.patientId ?? null,
      ownerUserId: actor?.userId ?? null,
    };
  if (!id || id.length > 100) return null;
  let r: Resource | null = null;
  if (kind === 'hospital') {
    const h = await db.hospital.findUnique({ where: { id }, select: { id: true, status: true } });
    r = h ? { ...empty(kind, id), hospitalId: h.id, hospitalStatus: h.status } : null;
  } else if (kind === 'patient') {
    const p = await db.patient.findFirst({
      where: { OR: [{ id }, { uniquePatientId: id }] },
      select: { id: true, userId: true },
    });
    r = p ? { ...empty(kind, p.id), patientId: p.id, ownerUserId: p.userId } : null;
  } else if (kind === 'doctor') {
    const d = await db.doctor.findUnique({ where: { id }, select: { id: true, hospitalId: true, userId: true } });
    r = d ? { ...empty(kind, id), doctorId: d.id, hospitalId: d.hospitalId, ownerUserId: d.userId } : null;
  } else if (kind === 'user') {
    const u = await db.user.findUnique({ where: { userId: id }, select: { userId: true } });
    r = u ? { ...empty(kind, id), ownerUserId: u.userId } : null;
  } else {
    const rows = await db.$queryRaw<
      Array<{ hospital_id: string | null; patient_id: string | null; doctor_id: string | null; extra: string | null }>
    >`
      SELECT * FROM mv_resolve(${kind}, ${id})`;
    const row = rows[0];
    r = row
      ? {
          ...empty(kind, id),
          hospitalId: row.hospital_id,
          patientId: row.patient_id,
          doctorId: row.doctor_id,
          extra: row.extra,
        }
      : null;
  }
  if (r && r.hospitalId && r.hospitalStatus === null) {
    const h = await db.hospital.findUnique({ where: { id: r.hospitalId }, select: { status: true } });
    r.hospitalStatus = h?.status ?? null;
  }
  return r;
}

// ── decision ─────────────────────────────────────────────────────────────────

export type Basis = 'SELF' | 'CONSENT' | 'BREAK_GLASS' | 'NONE';

export type Decision =
  | {
      allow: true;
      basis: Basis;
      consentGrantId: string | null;
      breakGlassId: string | null;
      purpose: ConsentPurpose | null;
      context: DbContext;
    }
  | { allow: false; status: number; code: string; message: string; basis: Basis };

const deny = (status: number, code: string, message: string, basis: Basis = 'NONE'): Decision => ({
  allow: false,
  status,
  code,
  message,
  basis,
});

const DEFAULT_PURPOSES: readonly ConsentPurpose[] = ['TREATMENT', 'CARE_COORDINATION'];

function grantFor(role: Role, capability: string | undefined): { level: Level; stepUp: boolean } {
  if (!capability) return { level: 'own', stepUp: false };
  const cap = CAPABILITIES.find((c) => c.id === capability);
  if (!cap) throw new Error(`authz: unknown capability ${capability}`);
  return { level: cap.grants[role].level, stepUp: cap.grants[role].stepUp === true };
}

async function consentGrant(
  db: PrismaClient,
  patientId: string,
  actor: ActorContext,
  category: ConsentCategory,
  purposes: readonly ConsentPurpose[],
) {
  const rows = await db.$queryRaw<Array<{ id: string | null }>>`
    SELECT mv_consent_lookup(${patientId}, ${actor.userId}, ${actor.activeHospitalId},
                             ${category}::"ConsentCategory", ${purposes as ConsentPurpose[]}::"ConsentPurpose"[]) AS id`;
  return rows[0]?.id ?? null;
}

/**
 * Row-level filter for hospital-wide clinical lists: of `patientIds`, those this
 * clinician may see for `category` — the same consent / break-glass rules as a
 * single-record read. Non-clinical roles are not filtered here (their access is
 * decided by the action's grant and tenancy).
 */
export async function consentedPatientIds(
  db: PrismaClient,
  actor: ActorContext,
  category: ConsentCategory,
  patientIds: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(patientIds)];
  if (!CLINICAL_ROLES.includes(actor.role)) return new Set(unique);
  const allowed = new Set<string>();
  for (const id of unique) {
    if ((await consentGrant(db, id, actor, category, DEFAULT_PURPOSES)) || (await breakGlass(db, id, actor)))
      allowed.add(id);
  }
  return allowed;
}

async function breakGlass(db: PrismaClient, patientId: string, actor: ActorContext) {
  if (!actor.activeHospitalId || (actor.role !== 'doctor' && actor.role !== 'nurse')) return null;
  const rows = await db.$queryRaw<Array<{ id: string | null }>>`
    SELECT mv_active_break_glass(${actor.userId}, ${patientId}, ${actor.activeHospitalId}) AS id`;
  return rows[0]?.id ?? null;
}

async function relatedToHospital(db: PrismaClient, patientId: string, hospitalId: string) {
  const rows = await db.$queryRaw<
    Array<{ ok: boolean }>
  >`SELECT mv_patient_at_hospital(${patientId}, ${hospitalId}) AS ok`;
  return rows[0]?.ok === true;
}

/** Capabilities that are clinical work even without PHI in the action (writes, prescribing). */
const CLINICAL_CAPABILITIES = new Set(['encounter.write', 'prescription.issue', 'lab.manage']);
const WORKSPACE_NAMES: Record<Workspace, string> = {
  GENERAL: 'General',
  NUTRITION: 'Nutrition & Dietetics',
  DERMATOLOGY: 'Dermatology',
  DENTISTRY: 'Dentistry',
  PSYCHOLOGY: 'Psychology',
  PHYSIOTHERAPY: 'Physiotherapy',
};

export async function authorize(
  db: PrismaClient,
  actor: ActorContext,
  action: Action,
  resource: Resource,
): Promise<Decision> {
  const def = ACTIONS[action];
  const base: DbContext = { userId: actor.userId, role: actor.role };

  // 1. role permission (§8.1); an independent practice's owner administers that practice only
  const owner =
    'practiceOwner' in def &&
    def.practiceOwner === true &&
    actor.role === 'doctor' &&
    actor.ownedPracticeId !== null &&
    resource.hospitalId === actor.ownedPracticeId;
  if (!owner && def.roles && !def.roles.includes(actor.role)) return deny(403, 'FORBIDDEN', 'Your role cannot do this');
  const { level, stepUp } = owner ? { level: 'full' as const, stepUp: true } : grantFor(actor.role, def.capability);
  if (level === 'none') return deny(403, 'FORBIDDEN', 'Your role cannot do this');
  if (def.op === 'write' && level === 'read') return deny(403, 'FORBIDDEN', 'Your role has read-only access here');
  // §8.1 marks some grants "(step-up)": changes need a fresh re-authentication.
  if (stepUp && def.op === 'write' && !actor.stepUpFresh)
    return deny(403, 'STEP_UP_REQUIRED', 'Confirm your identity to continue');
  if (def.requires === 'canPrescribe' && !actor.canPrescribe) {
    return deny(403, 'NOT_A_PRESCRIBER', 'Your registered profession does not permit prescribing medicines');
  }

  // 2. patients: their own data only (other people's records are reported as missing)
  if (actor.role === 'patient') {
    if (resource.patientId && resource.patientId !== actor.patientId) return deny(404, 'NOT_FOUND', 'Not found');
    if (resource.kind === 'user' && resource.ownerUserId !== actor.userId) return deny(404, 'NOT_FOUND', 'Not found');
    return {
      allow: true,
      basis: resource.patientId ? 'SELF' : 'NONE',
      consentGrantId: null,
      breakGlassId: null,
      purpose: null,
      context: { ...base, patientId: actor.patientId },
    };
  }

  // 3. platform administrators administer tenants, never clinical data
  if (PLATFORM_ROLES.includes(actor.role)) {
    if (def.phi) return deny(403, 'FORBIDDEN', 'Platform administrators have no access to clinical records');
    return { allow: true, basis: 'NONE', consentGrantId: null, breakGlassId: null, purpose: null, context: base };
  }

  // 4. hospital staff and clinicians: tenant first
  if (resource.hospitalId) {
    if (!actor.memberships.includes(resource.hospitalId)) return deny(404, 'NOT_FOUND', 'Not found');
    if (actor.activeHospitalId !== resource.hospitalId) {
      return deny(409, 'HOSPITAL_NOT_ACTIVE', 'Switch to this hospital to continue');
    }
    if (resource.hospitalStatus !== 'approved' && !def.allowPendingHospital) {
      return deny(403, 'HOSPITAL_NOT_APPROVED', 'The hospital is not approved yet');
    }
  }
  // Clinicians: verified credentials before clinical work, and only their own workspace (§7.0.1).
  if (actor.role === 'doctor') {
    const clinical = !!def.phi || CLINICAL_CAPABILITIES.has(def.capability ?? '');
    if (clinical && !actor.clinicianVerified)
      return deny(403, 'DOCTOR_NOT_VERIFIED', 'Your credentials are awaiting verification by your hospital');
    if (def.workspace && actor.workspace !== def.workspace)
      return deny(403, 'WORKSPACE_MISMATCH', `This is done in the ${WORKSPACE_NAMES[def.workspace]} workspace`);
  }
  const hospitalCtx: DbContext = { ...base, hospitalId: actor.activeHospitalId };

  // own-level grants: the doctor's own records / schedule / profile. For a hospital
  // resource "own hospital" is the tenant check above (member + active hospital).
  if (level === 'own' && resource.id && resource.kind !== 'self' && resource.kind !== 'hospital') {
    const mine = (resource.doctorId && resource.doctorId === actor.doctorId) || resource.ownerUserId === actor.userId;
    if (!mine) return deny(404, 'NOT_FOUND', 'Not found');
  }

  if (!resource.patientId) {
    return {
      allow: true,
      basis: 'NONE',
      consentGrantId: null,
      breakGlassId: null,
      purpose: null,
      context: hospitalCtx,
    };
  }

  // 5. patient-linked resources
  const patientId = resource.patientId;
  if (def.phi && CLINICAL_ROLES.includes(actor.role)) {
    const purposes = def.purposes ?? DEFAULT_PURPOSES;
    const grantId = await consentGrant(db, patientId, actor, def.phi, purposes);
    if (grantId) {
      return {
        allow: true,
        basis: 'CONSENT',
        consentGrantId: grantId,
        breakGlassId: null,
        purpose: purposes[0] ?? null,
        context: { ...hospitalCtx, authorizedPatientId: patientId },
      };
    }
    const bg = await breakGlass(db, patientId, actor);
    if (bg) {
      return {
        allow: true,
        basis: 'BREAK_GLASS',
        consentGrantId: null,
        breakGlassId: bg,
        purpose: 'TREATMENT',
        context: { ...hospitalCtx, authorizedPatientId: patientId },
      };
    }
    return deny(403, 'CONSENT_REQUIRED', 'The patient has not granted you access to this record');
  }

  // Non-clinical patient data (demographics, appointments, billing): only
  // patients with a care relationship to the actor's hospital.
  if (!resource.hospitalId) {
    if (!actor.activeHospitalId || !(await relatedToHospital(db, patientId, actor.activeHospitalId))) {
      return deny(404, 'NOT_FOUND', 'Not found');
    }
  }
  return {
    allow: true,
    basis: 'NONE',
    consentGrantId: null,
    breakGlassId: null,
    purpose: null,
    context: { ...hospitalCtx, authorizedPatientId: patientId },
  };
}
