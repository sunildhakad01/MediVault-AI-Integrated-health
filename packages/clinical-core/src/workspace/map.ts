import type { Workspace } from '../fields/types.ts';

// Specialty → workspace (brief §7.0.1). The rule set is the brief's; an unmapped or empty
// specialty fails closed to GENERAL. Psychiatry is GENERAL (psychiatrists prescribe).
// Phase 10f adds the seeded, admin-editable `specialty_workspace_map` table built from these.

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
