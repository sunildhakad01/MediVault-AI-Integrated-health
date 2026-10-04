// Role × capability matrix — transcribed from brief §8.1. The Phase 4 policy
// engine evaluates these grants; every clinical grant is additionally subject to
// tenant and consent checks. `npm run docs:gen` renders docs/generated/permissions.md.

export const ROLES = [
  'patient',
  'doctor',
  'nurse',
  'receptionist',
  'billing_staff',
  'pharmacist',
  'lab_technician',
  'hospital_admin',
  'platform_admin',
  'super_admin',
] as const;
export type Role = (typeof ROLES)[number];

/** none < own (actor is the patient / author) < limited (note says how) < read < full */
export type Level = 'none' | 'own' | 'limited' | 'read' | 'full';
export interface Grant {
  level: Level;
  note?: string;
  /** Requires step-up re-authentication (brief §3.3). */
  stepUp?: boolean;
}
export interface Capability {
  id: string;
  label: string;
  grants: Record<Role, Grant>;
}

const N: Grant = { level: 'none' };
const F: Grant = { level: 'full' };
const R: Grant = { level: 'read' };
const O: Grant = { level: 'own' };
const own = (note: string): Grant => ({ level: 'own', note });
const lim = (note: string): Grant => ({ level: 'limited', note });
const full = (note: string, stepUp = false): Grant => ({ level: 'full', note, ...(stepUp && { stepUp }) });

const row = (id: string, label: string, g: Grant[]): Capability => {
  if (g.length !== ROLES.length) throw new Error(`permissions: ${id} has ${g.length} grants, expected ${ROLES.length}`);
  return { id, label, grants: Object.fromEntries(ROLES.map((r, i) => [r, g[i]])) as Record<Role, Grant> };
};

//                                              patient  doctor  nurse  recep.  billing  pharm.  lab  h_admin  p_admin  s_admin
export const CAPABILITIES: readonly Capability[] = [
  row('self.records', 'Own profile / own records / own consents', [O, N, N, N, N, N, N, N, N, N]),
  row('patient.demographics', 'Patient demographics (search, register, edit contact)', [O, F, F, F, R, R, R, F, N, N]),
  row('appointment.manage', 'Appointments (book/reschedule/check-in)', [
    O,
    own('own schedule'),
    F,
    F,
    R,
    N,
    N,
    F,
    N,
    N,
  ]),
  row('vitals.write', 'Vitals entry', [N, F, F, N, N, N, N, N, N, N]),
  row('encounter.read', 'Encounter read (consented)', [
    own('signed only'),
    F,
    lim('summary + vitals'),
    N,
    N,
    lim('Rx only'),
    lim('orders only'),
    N,
    N,
    N,
  ]),
  row('encounter.write', 'Encounter create / sign / amend', [N, own('own workspace'), N, N, N, N, N, N, N, N]),
  row('prescription.issue', 'Prescribe medicines', [N, full('only if canPrescribeMedicines'), N, N, N, N, N, N, N, N]),
  row('pharmacy.dispense', 'Dispense / stock', [N, N, N, N, N, F, N, R, N, N]),
  row('lab.manage', 'Lab orders / results', [
    own('own results'),
    lim('order + review'),
    R,
    N,
    N,
    N,
    lim('enter results'),
    N,
    N,
    N,
  ]),
  row('psychotherapy.notes', 'Psychotherapy process notes', [
    N,
    own('author only (+ granted supervisor)'),
    N,
    N,
    N,
    N,
    N,
    N,
    N,
    N,
  ]),
  row('billing.manage', 'Invoices / payments', [own('own (pay)'), N, N, lim('create'), F, N, N, F, N, N]),
  row('beds.manage', 'Beds / admissions', [N, lim('admit/discharge order'), F, F, R, N, N, F, N, N]),
  row('breakglass.use', 'Break-glass', [N, full('§3.4 rules'), full('§3.4 rules'), N, N, N, N, lim('review'), N, N]),
  row('staff.manage', 'Staff & clinician management (own hospital)', [
    N,
    N,
    N,
    N,
    N,
    N,
    N,
    full('own hospital', true),
    N,
    N,
  ]),
  // Not in the brief's table; needed by every hospital screen (decision 2026-10-04).
  row('hospital.profile', 'Hospital profile, departments and directory (own hospital)', [
    N,
    R,
    R,
    R,
    R,
    R,
    R,
    full('own hospital'),
    N,
    N,
  ]),
  // Not in the brief's table; Phase 6.4 needs a reviewer for erasure requests (decision 2026-10-04).
  row('erasure.review', 'Decide patient erasure requests against legal retention (own hospital)', [
    N,
    N,
    N,
    N,
    N,
    N,
    N,
    full('own hospital'),
    N,
    N,
  ]),
  row('clinician.verify', 'Clinician credential verification', [N, N, N, N, N, N, N, full('own hospital', true), N, N]),
  row('audit.report', 'Hospital audit & compliance reports', [
    own('own access log'),
    N,
    N,
    N,
    N,
    N,
    N,
    own('own hospital'),
    N,
    N,
  ]),
  row('platform.tenants', 'Tenants (approve/suspend hospitals), platform config, announcements', [
    N,
    N,
    N,
    N,
    N,
    N,
    N,
    N,
    full('', true),
    F,
  ]),
  row('platform.registries', 'Specialty→workspace map, instrument registry', [N, N, N, N, N, N, N, N, F, F]),
  row('platform.admins', 'Platform admins management', [N, N, N, N, N, N, N, N, N, full('', true)]),
  row('ai.tier', 'AI-Vaidya tier', [
    full('patient'),
    full('doctor'),
    full('doctor-lite (no dosing advice)'),
    N,
    N,
    full('drug info'),
    N,
    full('hospital ops'),
    full('aggregate'),
    full('aggregate'),
  ]),
  row('phi.any', 'Any clinical PHI', [
    O,
    lim('per row above'),
    lim('per row above'),
    N,
    N,
    lim('per row'),
    lim('per row'),
    N,
    N,
    N,
  ]),
];
