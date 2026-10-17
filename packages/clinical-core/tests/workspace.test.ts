import { describe, expect, it } from 'vitest';
import { professionWorkspaceProblem, workspaceForSpecialty } from '../src/workspace/map.ts';

// Brief §7.0.1: the specialty → workspace rule (it seeded `specialty_workspace_map` and suggests a
// workspace for specialties not yet mapped) and the profession consistency check at verification.

describe('specialty → workspace rule (§7.0.1)', () => {
  const cases: Array<[string, string]> = [
    ['Nutrition', 'NUTRITION'],
    ['Dietetics', 'NUTRITION'],
    ['Clinical Nutrition', 'NUTRITION'],
    ['Dietitian', 'NUTRITION'],
    ['Dermatology', 'DERMATOLOGY'],
    ['Venereology & Leprosy', 'DERMATOLOGY'],
    ['Cosmetology', 'DERMATOLOGY'],
    ['Dentistry', 'DENTISTRY'],
    ['Dental Surgery', 'DENTISTRY'],
    ['Oral Medicine and Radiology', 'DENTISTRY'],
    ['Orthodontics', 'DENTISTRY'],
    ['Periodontics', 'DENTISTRY'],
    ['Endodontics', 'DENTISTRY'],
    ['Prosthodontics', 'DENTISTRY'],
    ['Pedodontics', 'DENTISTRY'],
    ['OMFS', 'DENTISTRY'],
    ['Clinical Psychology', 'PSYCHOLOGY'],
    ['Counselling Psychology', 'PSYCHOLOGY'],
    ['Mental Health Counselling', 'PSYCHOLOGY'],
    ['Psychiatry', 'GENERAL'],
    ['Physiotherapy', 'PHYSIOTHERAPY'],
    ['Rehabilitation', 'PHYSIOTHERAPY'],
    ['Sports Physiotherapy', 'PHYSIOTHERAPY'],
    ['Neuro Physiotherapy', 'PHYSIOTHERAPY'],
    ['Ortho Physiotherapy', 'PHYSIOTHERAPY'],
    ['Cardio-pulmonary Physiotherapy', 'PHYSIOTHERAPY'],
    ['Cardiology', 'GENERAL'],
    ['General Medicine', 'GENERAL'],
  ];
  it.each(cases)('%s → %s', (specialty, workspace) => {
    expect(workspaceForSpecialty(specialty)).toBe(workspace);
  });

  it('fails closed to GENERAL when the specialty is empty or unknown', () => {
    expect(workspaceForSpecialty(null)).toBe('GENERAL');
    expect(workspaceForSpecialty('   ')).toBe('GENERAL');
    expect(workspaceForSpecialty('Trichology')).toBe('GENERAL');
  });

  it('psychiatry stays GENERAL even with a rule word in the name', () => {
    expect(workspaceForSpecialty('Psychiatric Rehabilitation')).toBe('GENERAL');
  });
});

describe('profession consistency at verification (§7.0.1)', () => {
  const allowed: Array<[Parameters<typeof professionWorkspaceProblem>[0], string]> = [
    ['DENTISTRY', 'DENTAL_SURGEON'],
    ['PSYCHOLOGY', 'CLINICAL_PSYCHOLOGIST'],
    ['PSYCHOLOGY', 'COUNSELLOR'],
    ['NUTRITION', 'DIETITIAN'],
    ['NUTRITION', 'MEDICAL_PRACTITIONER'],
    ['PHYSIOTHERAPY', 'PHYSIOTHERAPIST'],
    ['PHYSIOTHERAPY', 'MEDICAL_PRACTITIONER'],
    ['DERMATOLOGY', 'MEDICAL_PRACTITIONER'],
    ['GENERAL', 'DENTAL_SURGEON'],
  ];
  it.each(allowed)('%s accepts %s', (workspace, profession) => {
    expect(professionWorkspaceProblem(workspace, profession)).toBeNull();
  });

  it('blocks each mismatch with a clear message', () => {
    expect(professionWorkspaceProblem('DENTISTRY', 'MEDICAL_PRACTITIONER')).toBe(
      'The Dentistry workspace needs a dental surgeon; this clinician is registered as a medical practitioner',
    );
    expect(professionWorkspaceProblem('PSYCHOLOGY', 'MEDICAL_PRACTITIONER')).toBe(
      'The Psychology workspace needs a clinical psychologist or counsellor; this clinician is registered as a medical practitioner',
    );
    expect(professionWorkspaceProblem('NUTRITION', 'PHYSIOTHERAPIST')).toMatch(
      /needs a dietitian or medical practitioner/,
    );
    expect(professionWorkspaceProblem('PHYSIOTHERAPY', 'DIETITIAN')).toMatch(
      /needs a physiotherapist or medical practitioner/,
    );
  });

  it('a missing profession blocks every workspace', () => {
    expect(professionWorkspaceProblem('GENERAL', null)).toBe('Record the registered profession before verifying');
    expect(professionWorkspaceProblem('DENTISTRY', undefined)).toBe(
      'Record the registered profession before verifying',
    );
  });
});
