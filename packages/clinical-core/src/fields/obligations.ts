import { evaluate, present, type RuleContext } from './rules.ts';
import type { FieldDefinition, FormDefinition } from './types.ts';

// Obligation evaluator (brief §7.0.3): the API rejects sign-off when any M or active-C field
// is missing (422 with the field ids); R fields are a soft "recommended" indicator; O fields
// never block. Identical in the UI and the API (shared package).

export interface ObligationReport {
  /** M fields, and C fields whose condition holds, that have no value — sign-off is blocked. */
  missing: string[];
  /** Recommended fields with no value (shown, never blocking). */
  recommended: string[];
  /** Fields hidden by their visibility rule (not evaluated). */
  hidden: string[];
}

export function definitionProblems(form: FormDefinition): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const f of form.fields) {
    if (seen.has(f.id)) problems.push(`${f.id}: duplicate field id`);
    seen.add(f.id);
    if (f.obligation === 'C' && !f.condition) problems.push(`${f.id}: conditional field without a condition`);
    if (['P1_INHERITED', 'P2_COMPUTED', 'P3_DEVICE'].includes(f.provenance) && !f.provenanceSource) {
      problems.push(`${f.id}: ${f.provenance} needs a provenance source`);
    }
    if (f.provenance === 'P2_COMPUTED' && (f.editable || !f.computed))
      problems.push(`${f.id}: computed fields name their calculator and are never editable`);
  }
  return problems;
}

const isRequired = (f: FieldDefinition, ctx: RuleContext): boolean =>
  f.obligation === 'M' || (f.obligation === 'C' && f.condition !== undefined && evaluate(f.condition, ctx));

export function evaluateObligations(form: FormDefinition, ctx: RuleContext): ObligationReport {
  const report: ObligationReport = { missing: [], recommended: [], hidden: [] };
  for (const f of form.fields) {
    if (f.visibility && !evaluate(f.visibility, ctx)) {
      report.hidden.push(f.id);
      continue;
    }
    if (present(ctx.fields[f.id])) continue;
    if (isRequired(f, ctx)) report.missing.push(f.id);
    else if (f.obligation === 'R') report.recommended.push(f.id);
  }
  return report;
}
