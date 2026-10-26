// Every action a route may declare (brief §3.4). Each maps onto a §8.1
// capability row (permissions.ts) plus the extra facts the engine needs:
// whether it touches clinical PHI (→ consent + access audit), which consent
// purposes cover it, and role narrowing where one matrix row covers several
// different operations (e.g. lab orders vs. lab results).
import type { ConsentCategory, ConsentPurpose, Role, Workspace } from '@prisma/client';

export type Op = 'read' | 'write';

export interface ActionDef {
  /** §8.1 capability id; omitted for own-account actions open to every signed-in user. */
  capability?: string;
  op: Op;
  /** Only these roles, on top of the capability grant. */
  roles?: readonly Role[];
  /** Clinical PHI category: consent (or break-glass) required for clinicians, access audited. */
  phi?: ConsentCategory;
  /** Purposes a consent grant must carry. Default: TREATMENT, CARE_COORDINATION. */
  purposes?: readonly ConsentPurpose[];
  /** Audit even though it is not clinical PHI (patient-identifiable operational data). */
  audit?: boolean;
  /** The hospital may still be pending approval (application status, resubmission). */
  allowPendingHospital?: boolean;
  /** Extra fact the actor must have. */
  requires?: 'canPrescribe';
  /** A doctor must work in this workspace (§7.0.1: specialty endpoints check the workspace). */
  workspace?: Workspace;
  /**
   * The doctor who owns an independent practice may do this for that practice only, with a
   * fresh step-up for changes (decision 2026-10-06). Never set on clinician management.
   */
  practiceOwner?: boolean;
}

const CLINICIANS: readonly Role[] = ['doctor', 'nurse', 'pharmacist', 'lab_technician'];
export const CLINICAL_ROLES = CLINICIANS;

const a = (d: ActionDef) => d;

export const ACTIONS = {
  // Own account (any signed-in user; resource is always the actor)
  'account.self': a({ op: 'write' }),

  // Patients' own data (§8.1 row 1)
  'self.read': a({ capability: 'self.records', op: 'read' }),
  'self.write': a({ capability: 'self.records', op: 'write' }),

  // Demographics
  'patient.read': a({ capability: 'patient.demographics', op: 'read', audit: true }),
  'patient.write': a({ capability: 'patient.demographics', op: 'write', audit: true }),
  // Search (§7.0.11): patients the actor's hospital has a relationship with; clinicians also
  // need DEMOGRAPHICS consent per result. One access-audit row per search with the count.
  'patient.search': a({
    capability: 'patient.demographics',
    op: 'read',
    audit: true,
    roles: ['doctor', 'nurse', 'receptionist', 'billing_staff', 'pharmacist', 'lab_technician', 'hospital_admin'],
  }),

  // Appointments
  'appointment.read': a({ capability: 'appointment.manage', op: 'read', audit: true }),
  'appointment.write': a({ capability: 'appointment.manage', op: 'write', audit: true }),

  // Clinical
  'encounter.read': a({ capability: 'encounter.read', op: 'read', phi: 'ENCOUNTERS' }),
  'encounter.write': a({ capability: 'encounter.write', op: 'write', phi: 'ENCOUNTERS' }),
  // Vitals outside an encounter (nurse / doctor; §8.1 "Vitals entry"): clinical, ENCOUNTERS consent.
  'vitals.write': a({ capability: 'vitals.write', op: 'write', phi: 'ENCOUNTERS' }),
  // The full encounter (fields, diagnoses, versions): its doctors and the patient (signed only).
  // Nurses, pharmacists and lab staff have limited grants and read through their own endpoints.
  'encounter.detail': a({ capability: 'encounter.read', op: 'read', phi: 'ENCOUNTERS', roles: ['doctor', 'patient'] }),
  // The unified timeline (§7.0.10): entry under ENCOUNTERS consent, then each category filtered
  // by its own consent.
  // Nutrition workspace (§7.1): plans are written inside the author's encounter; reading a
  // patient's plans and trends needs NUTRITION consent; templates stay in the hospital.
  'nutrition.plan.write': a({
    capability: 'encounter.write',
    op: 'write',
    phi: 'NUTRITION',
    roles: ['doctor'],
    workspace: 'NUTRITION',
  }),
  'nutrition.read': a({ capability: 'encounter.read', op: 'read', phi: 'NUTRITION', roles: ['doctor', 'patient'] }),
  'nutrition.templates': a({ capability: 'encounter.write', op: 'write', roles: ['doctor'], workspace: 'NUTRITION' }),
  // Physiotherapy (§7.5): plans inside the author's encounter; reads with PHYSIOTHERAPY consent.
  'physio.plan.write': a({
    capability: 'encounter.write',
    op: 'write',
    phi: 'PHYSIOTHERAPY',
    roles: ['doctor'],
    workspace: 'PHYSIOTHERAPY',
  }),
  'physio.read': a({ capability: 'encounter.read', op: 'read', phi: 'PHYSIOTHERAPY', roles: ['doctor', 'patient'] }),
  'physio.exercises': a({ capability: 'encounter.write', op: 'write', roles: ['doctor'], workspace: 'PHYSIOTHERAPY' }),
  // Psychology (§7.4): records under PSYCHOLOGY_SUMMARY consent; process notes need the separate
  // PSYCHOTHERAPY_NOTES grant (never part of default grants) and row-level author-only access.
  'psych.write': a({
    capability: 'encounter.write',
    op: 'write',
    phi: 'PSYCHOLOGY_SUMMARY',
    roles: ['doctor'],
    workspace: 'PSYCHOLOGY',
  }),
  'psych.read': a({
    capability: 'encounter.read',
    op: 'read',
    phi: 'PSYCHOLOGY_SUMMARY',
    roles: ['doctor', 'patient'],
  }),
  'psych.notes.read': a({
    capability: 'encounter.read',
    op: 'read',
    phi: 'PSYCHOTHERAPY_NOTES',
    roles: ['doctor'],
    workspace: 'PSYCHOLOGY',
  }),
  'psych.notes.write': a({
    capability: 'encounter.write',
    op: 'write',
    phi: 'PSYCHOTHERAPY_NOTES',
    roles: ['doctor'],
    workspace: 'PSYCHOLOGY',
  }),
  'psych.supervision': a({ capability: 'encounter.write', op: 'write', roles: ['doctor'], workspace: 'PSYCHOLOGY' }),
  'psych.instruments': a({ capability: 'encounter.read', op: 'read', roles: ['doctor'], workspace: 'PSYCHOLOGY' }),
  // Dermatology (§7.2): lesions are written inside the author's encounter; reads (lesion history,
  // scores, the patient's plan) need DERMATOLOGY consent; photographs stay under CLINICAL_PHOTOS.
  'derm.write': a({
    capability: 'encounter.write',
    op: 'write',
    phi: 'DERMATOLOGY',
    roles: ['doctor'],
    workspace: 'DERMATOLOGY',
  }),
  'derm.read': a({ capability: 'encounter.read', op: 'read', phi: 'DERMATOLOGY', roles: ['doctor', 'patient'] }),
  // Dentistry (§7.3): odontogram, periodontal chart and procedures are written inside the
  // author's encounter; reads (versions, summary) need DENTAL consent.
  'dental.write': a({
    capability: 'encounter.write',
    op: 'write',
    phi: 'DENTAL',
    roles: ['doctor'],
    workspace: 'DENTISTRY',
  }),
  'dental.read': a({ capability: 'encounter.read', op: 'read', phi: 'DENTAL', roles: ['doctor', 'patient'] }),
  'patient.timeline': a({ capability: 'encounter.read', op: 'read', phi: 'ENCOUNTERS', roles: ['doctor', 'patient'] }),
  'prescription.read': a({ capability: 'encounter.read', op: 'read', phi: 'PRESCRIPTIONS' }),
  'prescription.issue': a({
    capability: 'prescription.issue',
    op: 'write',
    phi: 'PRESCRIPTIONS',
    requires: 'canPrescribe',
  }),
  'lab.read': a({ capability: 'lab.manage', op: 'read', phi: 'LAB' }),
  'lab.order': a({ capability: 'lab.manage', op: 'write', phi: 'LAB', roles: ['doctor'] }),
  'lab.result': a({ capability: 'lab.manage', op: 'write', phi: 'LAB', roles: ['lab_technician'] }),
  'documents.read': a({ capability: 'encounter.read', op: 'read', phi: 'DOCUMENTS' }),
  // Identity banner on clinical screens (Phase 8.4): carries allergy information, so unlike
  // plain demographics it needs consent (or break-glass) and is clinician-only.
  'patient.banner': a({ capability: 'encounter.read', op: 'read', phi: 'DEMOGRAPHICS', roles: ['doctor', 'nurse'] }),
  // Clinical photographs (§7.2): taken by the appointment's doctor; patients see those marked for them.
  'photos.read': a({ capability: 'encounter.read', op: 'read', phi: 'CLINICAL_PHOTOS', roles: ['doctor', 'patient'] }),
  'photos.write': a({ capability: 'encounter.write', op: 'write', phi: 'CLINICAL_PHOTOS', roles: ['doctor'] }),
  // Erasure requests (Phase 6.4): decided by the hospital's admin against legal retention.
  'erasure.review': a({ capability: 'erasure.review', op: 'write', audit: true }),
  'erasure.list': a({ capability: 'erasure.review', op: 'read', audit: true }),
  'consent.check': a({ capability: 'encounter.read', op: 'read', roles: ['doctor'] }),
  // Imported code systems (reference data, no patient data): clinicians coding entries.
  'terminology.read': a({ op: 'read', roles: ['doctor', 'nurse', 'pharmacist', 'lab_technician'] }),

  // AI-Vaidya (Phase 11, §8.1 "AI-Vaidya tier"): the tier is the role's; the API decides scope
  // and consent before the AI service is asked (it trusts only the API's signed token).
  // audit: a refusal by the engine (no AI tier for the role) lands in access_audit too.
  'ai.query': a({ capability: 'ai.tier', op: 'read', audit: true }),
  // A doctor's question about one patient: DEMOGRAPHICS consent (or break-glass) to start;
  // every further section of the context needs its own category (modules/ai/context.ts).
  'ai.patient': a({ capability: 'ai.tier', op: 'read', phi: 'DEMOGRAPHICS', roles: ['doctor'] }),
  // Operational questions over the aggregate AIKosh tables (no patient data).
  'ai.analytics': a({ capability: 'ai.tier', op: 'read', roles: ['hospital_admin', 'platform_admin', 'super_admin'] }),
  // The assistant's operational metrics (latency, cache, errors; no patient data).
  'ai.stats': a({ capability: 'ai.tier', op: 'read', roles: ['platform_admin', 'super_admin'] }),

  // Operations
  'billing.read': a({ capability: 'billing.manage', op: 'read', audit: true }),
  'billing.write': a({ capability: 'billing.manage', op: 'write', audit: true }),
  // Recording an offline payment settles money: billing staff and the hospital admin only (B-04).
  'billing.collect': a({
    capability: 'billing.manage',
    op: 'write',
    audit: true,
    roles: ['billing_staff', 'hospital_admin'],
  }),
  // A patient paying their own invoice online.
  'billing.pay': a({ capability: 'billing.manage', op: 'write', audit: true, roles: ['patient'] }),
  'beds.read': a({ capability: 'beds.manage', op: 'read', audit: true }),
  'beds.write': a({ capability: 'beds.manage', op: 'write', audit: true }),
  'pharmacy.read': a({ capability: 'pharmacy.dispense', op: 'read' }),
  'pharmacy.write': a({ capability: 'pharmacy.dispense', op: 'write' }),

  // Hospital administration
  'hospital.read': a({ capability: 'hospital.profile', op: 'read', allowPendingHospital: true }),
  'hospital.write': a({ capability: 'hospital.profile', op: 'write', practiceOwner: true }),
  'hospital.resubmit': a({
    capability: 'hospital.profile',
    op: 'write',
    allowPendingHospital: true,
    practiceOwner: true,
  }),
  // Non-clinician staff (nurses, reception, billing, pharmacy, lab).
  'staff.read': a({ capability: 'staff.manage', op: 'read', practiceOwner: true }),
  'staff.manage': a({ capability: 'staff.manage', op: 'write', practiceOwner: true }),
  // Doctors of the hospital: registering, inviting, settings (incl. profession type), status.
  // Same grant as staff.manage but never extended to a practice owner, who could otherwise
  // change their own profession type.
  'clinician.manage': a({ capability: 'staff.manage', op: 'write' }),
  'clinician.verify': a({ capability: 'clinician.verify', op: 'write' }),
  // Reading a clinician's onboarding (profile, documents) before verifying it.
  'clinician.review': a({ capability: 'clinician.verify', op: 'read', audit: true }),
  'audit.report': a({ capability: 'audit.report', op: 'read' }),

  // Clinicians' own practice
  'clinician.profile': a({ op: 'write', roles: ['doctor'] }),
  // A doctor's own work lists (their prescriptions, appointments, patients): ownership checked.
  'clinician.records': a({ op: 'read', roles: ['doctor'], audit: true }),
  'clinician.schedule': a({ op: 'write', roles: ['doctor', 'hospital_admin'] }),

  // Break-glass (§3.4)
  'breakglass.use': a({ capability: 'breakglass.use', op: 'write', roles: ['doctor', 'nurse'] }),
  'breakglass.review': a({ capability: 'breakglass.use', op: 'read', roles: ['hospital_admin'] }),

  // Platform
  'platform.read': a({ capability: 'platform.tenants', op: 'read' }),
  'platform.tenants': a({ capability: 'platform.tenants', op: 'write' }),
  'platform.registries': a({ capability: 'platform.registries', op: 'write' }),
  'platform.admins': a({ capability: 'platform.admins', op: 'write' }),
} as const satisfies Record<string, ActionDef>;

export type Action = keyof typeof ACTIONS;

export const isAction = (s: string): s is Action => Object.hasOwn(ACTIONS, s);
