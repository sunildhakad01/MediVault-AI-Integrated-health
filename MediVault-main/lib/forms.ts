import { useQuery } from '@tanstack/react-query';
import type { FormDefinition } from '@medivault/clinical-core/fields';

// Form definitions load per workspace (bundle budget, Phase 8.10): the encounter screen fetches
// only the form its encounter was captured with, not every workspace's form.

const LOADERS: Readonly<Record<string, () => Promise<FormDefinition>>> = {
  'general.encounter': () => import('@medivault/clinical-core/forms/general').then((m) => m.GENERAL_ENCOUNTER),
  'nutrition.encounter': () => import('@medivault/clinical-core/forms/nutrition').then((m) => m.NUTRITION_ENCOUNTER),
  'physio.encounter': () => import('@medivault/clinical-core/forms/physiotherapy').then((m) => m.PHYSIO_ENCOUNTER),
  'psych.encounter': () => import('@medivault/clinical-core/forms/psychology').then((m) => m.PSYCH_ENCOUNTER),
  'derm.encounter': () => import('@medivault/clinical-core/forms/dermatology').then((m) => m.DERM_ENCOUNTER),
  'dental.encounter': () => import('@medivault/clinical-core/forms/dentistry').then((m) => m.DENTAL_ENCOUNTER),
};

/** The form definition `id@version`: undefined while loading, null when this app does not know it. */
export function useFormDefinition(id: string, version: number): FormDefinition | null | undefined {
  const q = useQuery({
    queryKey: ['form-definition', id, version],
    queryFn: async () => {
      const load = LOADERS[id];
      const f = load ? await load() : null;
      return f && f.version === version ? f : null;
    },
    enabled: id !== '',
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 1,
  });
  if (q.isError) return null;
  return q.data;
}
