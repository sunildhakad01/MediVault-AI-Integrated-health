// Dependency-free so the encounter screen can compute the rule fact without the derm model.

// ── diagnosis contexts: which scores a visit offers ─────────────────────────

/**
 * ICD-10 categories that open a score (§7.2 "each score requires the diagnosis context it
 * belongs to"). Matched on the code's category prefix; pending terminology review.
 */
export const SCORE_CONTEXTS = {
  PSORIASIS: ['L40'],
  ATOPIC_DERMATITIS: ['L20'],
  HIDRADENITIS: ['L73.2'],
  ALOPECIA_AREATA: ['L63'],
  VITILIGO: ['L80'],
  MELASMA: ['L81.1'],
  URTICARIA: ['L50'],
} as const;
export type ScoreContext = keyof typeof SCORE_CONTEXTS;

/** Contexts present among a visit's diagnoses (primary, secondary or differential). */
export function dermContexts(diagnoses: unknown): ScoreContext[] {
  if (!Array.isArray(diagnoses)) return [];
  const codes = diagnoses
    .map((d) => (d && typeof d === 'object' ? (d as { icd10Code?: unknown }).icd10Code : undefined))
    .filter((c): c is string => typeof c === 'string');
  return (Object.keys(SCORE_CONTEXTS) as ScoreContext[]).filter((k) =>
    // A category matches itself and its subdivisions (L40 → L40, L40.0 …; L73.2 → L73.2).
    SCORE_CONTEXTS[k].some((prefix) =>
      codes.some((c) => c === prefix || c.startsWith(prefix.includes('.') ? prefix : `${prefix}.`)),
    ),
  );
}
