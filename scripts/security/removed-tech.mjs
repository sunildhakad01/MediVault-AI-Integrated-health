#!/usr/bin/env node
// Gate 6 (brief §6 Phase 6): no trace of the removed storage and ledger stack outside
// archive/. Scans every tracked or new (not ignored) file of the gate's types for
//   ipfs | pinata | cid (word) | fabric (not "fabricate…") | couchdb | submitFabric
// Usage: npm run removed-tech [-- --only fabric|ipfs]   Exit 1 when anything is found.
//
// The allowlist holds files that must name the retired technology because they are the
// record of its removal or the rules against it; each entry says why.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const TERMS = {
  fabric: /fabric(?!at)|couchdb|submitFabric/i,
  ipfs: /ipfs|pinata|\bcid\b/i,
};
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const patterns = Object.entries(TERMS).filter(([k]) => !only || k === only);

const TYPES = /\.(ts|tsx|js|jsx|mjs|cjs|json|ya?ml|md|prisma)$|(^|\/)\.env[^/]*$/;

const ALLOW = [
  [/^archive\//, 'archive: read-only history'],
  [/^docs\/agent\/IMPLEMENTATION_BRIEF\.md$/, 'the governing brief (defines the removal)'],
  [/^docs\/(DECISIONS|status\/FINDINGS|status\/PROGRESS)\.md$/, 'programme record'],
  [/^docs\/validation\/reports\//, 'gate evidence (historical)'],
  [/^docs\/audit\//, 'baseline audit (historical)'],
  [/^docs\/archive\//, 'archived documents'],
  [/^AGENTS\.md$/, 'the "never reintroduce" rule'],
  [/^scripts\/docs\/check\.mjs$/, 'docs checker: lists removed technology'],
  [/^scripts\/security\/removed-tech\.mjs$/, 'this check'],
  [/^scripts\/security\/purge-history\.md$/, 'runbook for purging leaked key material from history'],
  [/^docs\/runbooks\/secrets-rotation\.md$/, 'runbook: credentials exposed in history'],
  [/^docs\/runbooks\/fabric-retirement\.md$/, 'runbook: exporting and dropping the retired data per environment'],
  [/^MEDIVAULT_SYSTEM_SPECIFICATION\.md$/, "owner's working document (superseded by the brief), not product docs"],
  [/^MediVault-main\/ai_vaidya\/services\/finetune\/models\/.*\/tokenizer\.json$/, 'model vocabulary (ordinary words)'],
  [/^MediVault-main\/ai_vaidya\/vector_store\/store\.json$/, 'medical corpus text (ordinary words)'],
  [/^backend\/scripts\/legacy-export-fabric\.mts$/, 'exports the retired tables before the drop migration'],
  [/^backend\/scripts\/legacy-export-ipfs\.mts$/, 'exports (and re-links) the retired gateway pointers before the drop migration'],
  [/^backend\/tests\/integration\/legacy-retirement\.test\.ts$/, 'tests the export-before-drop of the retired data'],
  [/^docs\/runbooks\/legacy-documents\.md$/, 'runbook: exporting and re-linking legacy document pointers'],
];
// Single lines allowed in otherwise-scanned files: [file, line pattern, reason].
const ALLOW_LINES = [
  [/^backend\/package\.json$/, /"legacy:export-fabric":/, 'npm name of the export the drop migration asks for'],
  [/^backend\/package\.json$/, /"legacy:export-ipfs":/, 'npm name of the export the drop migration asks for'],
];

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f && TYPES.test(f));

const hits = [];
for (const file of files) {
  if (ALLOW.some(([re]) => re.test(file))) continue;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue; // listed by git but deleted in the working tree
  }
  text.split('\n').forEach((line, i) => {
    if (ALLOW_LINES.some(([f, l]) => f.test(file) && l.test(line))) return;
    for (const [name, re] of patterns) if (re.test(line)) hits.push(`${file}:${i + 1} [${name}] ${line.trim().slice(0, 120)}`);
  });
}

console.log(`removed-tech: ${files.length} files scanned, ${hits.length} finding(s)${only ? ` (${only} only)` : ''}`);
for (const h of hits) console.log(`  ${h}`);
process.exit(hits.length ? 1 : 0);
