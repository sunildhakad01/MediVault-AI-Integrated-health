import type { Workspace } from '../fields/types.ts';

// Specialty → workspace (brief §7.0.1). The rule set is the brief's; an unmapped or empty
// specialty fails closed to GENERAL. Psychiatry is GENERAL (psychiatrists prescribe).
// Since Phase 10f the seeded, admin-editable `specialty_workspace_map` table is authoritative;
// these rules seeded it and suggest a workspace for specialties not yet in it.

const RULES: ReadonlyArray<[Workspace, RegExp]> = [
  ['GENERAL', /\bpsychiatr/i],
  ['NUTRITION', /\b(nutrition|dietetics?|dietitian|dietician)\b/i],
  ['DERMATOLOGY', /\b(dermatolog|venereolog|leprosy|cosmetolog)/i],
  ['DENTISTRY', /\b(dentist|dental|oral|orthodont|periodont|endodont|prosthodont|pedodont|omfs|maxillofacial)/i],
  ['PSYCHOLOGY', /\b(clinical psycholog|counselling psycholog|counseling psycholog|mental health counsel)/i],
  ['PHYSIOTHERAPY', /\b(physiotherap|rehabilitation)/i],
];

export function workspaceForSpecialty(specialty: string | null | undefined): Workspace {
  const s = (specialty ?? '').trim();
  if (!s) return 'GENERAL';
  for (const [ws, re] of RULES) if (re.test(s)) return ws;
  return 'GENERAL';
}

export const WORKSPACE_LABELS: Record<Workspace, string> = {
  GENERAL: 'General',
  NUTRITION: 'Nutrition & Dietetics',
  DERMATOLOGY: 'Dermatology',
  DENTISTRY: 'Dentistry',
  PSYCHOLOGY: 'Psychology',
  PHYSIOTHERAPY: 'Physiotherapy',
};

/** Registered professions each specialty workspace accepts (§7.0.1); GENERAL takes any. */
const PROFESSIONS: Partial<Record<Workspace, readonly string[]>> = {
  DENTISTRY: ['DENTAL_SURGEON'],
  PSYCHOLOGY: ['CLINICAL_PSYCHOLOGIST', 'COUNSELLOR'],
  NUTRITION: ['DIETITIAN', 'MEDICAL_PRACTITIONER'],
  PHYSIOTHERAPY: ['PHYSIOTHERAPIST', 'MEDICAL_PRACTITIONER'],
};
const PROFESSION_LABELS: Record<string, string> = {
  MEDICAL_PRACTITIONER: 'medical practitioner',
  DENTAL_SURGEON: 'dental surgeon',
  CLINICAL_PSYCHOLOGIST: 'clinical psychologist',
  COUNSELLOR: 'counsellor',
  DIETITIAN: 'dietitian',
  PHYSIOTHERAPIST: 'physiotherapist',
};

/**
 * Why a profession cannot work in a workspace (verification blocks activation), or null.
 * A missing profession is a problem everywhere: it must be recorded before activation.
 */
export function professionWorkspaceProblem(
  workspace: Workspace,
  professionType: string | null | undefined,
): string | null {
  if (!professionType) return 'Record the registered profession before verifying';
  const allowed = PROFESSIONS[workspace];
  if (!allowed || allowed.includes(professionType)) return null;
  return `The ${WORKSPACE_LABELS[workspace]} workspace needs a ${allowed.map((p) => PROFESSION_LABELS[p] ?? p).join(' or ')}; this clinician is registered as a ${PROFESSION_LABELS[professionType] ?? professionType}`;
}
