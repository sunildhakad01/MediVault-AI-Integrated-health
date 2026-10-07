import type { FormDefinition, Workspace } from '../fields/types.ts';
import { GENERAL_ENCOUNTER } from './general.ts';
import { NUTRITION_ENCOUNTER } from './nutrition.ts';
import { PHYSIO_ENCOUNTER } from './physiotherapy.ts';
import { PSYCH_ENCOUNTER } from './psychology.ts';
import { DERM_ENCOUNTER } from './dermatology.ts';
import { DENTAL_ENCOUNTER } from './dentistry.ts';

/** Every form the API accepts, by id and version (old versions stay readable). */
export const FORMS: Readonly<Record<string, Readonly<Record<number, FormDefinition>>>> = {
  [GENERAL_ENCOUNTER.id]: { [GENERAL_ENCOUNTER.version]: GENERAL_ENCOUNTER },
  [NUTRITION_ENCOUNTER.id]: { [NUTRITION_ENCOUNTER.version]: NUTRITION_ENCOUNTER },
  [PHYSIO_ENCOUNTER.id]: { [PHYSIO_ENCOUNTER.version]: PHYSIO_ENCOUNTER },
  [PSYCH_ENCOUNTER.id]: { [PSYCH_ENCOUNTER.version]: PSYCH_ENCOUNTER },
  [DERM_ENCOUNTER.id]: { [DERM_ENCOUNTER.version]: DERM_ENCOUNTER },
  [DENTAL_ENCOUNTER.id]: { [DENTAL_ENCOUNTER.version]: DENTAL_ENCOUNTER },
};

const CURRENT: Partial<Record<Workspace, FormDefinition>> = {
  GENERAL: GENERAL_ENCOUNTER,
  NUTRITION: NUTRITION_ENCOUNTER,
  PHYSIOTHERAPY: PHYSIO_ENCOUNTER,
  PSYCHOLOGY: PSYCH_ENCOUNTER,
  DERMATOLOGY: DERM_ENCOUNTER,
  DENTISTRY: DENTAL_ENCOUNTER,
};

/** The current form of a workspace, or null while that workspace is not built yet. */
export const currentForm = (workspace: Workspace | 'CORE'): FormDefinition | null =>
  workspace === 'CORE' ? null : (CURRENT[workspace] ?? null);

export const formById = (id: string, version: number): FormDefinition | null => FORMS[id]?.[version] ?? null;
