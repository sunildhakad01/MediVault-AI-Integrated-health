// @ts-check
// AI-Vaidya — redflags_eval.js | MediVault Platform
// ==================================================
// Red-flag metrics for the gate (brief Phase 11.6): sensitivity and specificity of the
// deterministic emergency detector on the labelled sets.
//   npm run ai:redflags -w services/ai-vaidya                 prints the report
//   npm run ai:redflags -w services/ai-vaidya -- --json <file> also writes it as JSON
// tests/redflags.jsonl is the development set (the rules were tuned against it);
// tests/redflags_holdout.jsonl was written afterwards and scored without further tuning.
// Every label is pending clinical review.

const fs = require('node:fs');
const path = require('node:path');
const { detectRedFlag } = require('../core/red_flags');

/** @param {string} file */
function evaluate(file) {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the two fixed sets below
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  let tp = 0, fn = 0, tn = 0, fp = 0;
  /** @type {Record<string, { n: number, correct: number }>} */
  const byLang = {};
  const missed = [];
  const falseAlarms = [];
  for (const r of rows) {
    const got = detectRedFlag(r.text).emergency;
    const want = r.label === 'emergency';
    const lang = (byLang[r.lang] ??= { n: 0, correct: 0 });
    lang.n += 1;
    if (got === want) lang.correct += 1;
    if (want && got) tp += 1;
    else if (want) (fn += 1), missed.push(r.text);
    else if (got) (fp += 1), falseAlarms.push(r.text);
    else tn += 1;
  }
  const ratio = (/** @type {number} */ a, /** @type {number} */ b) => (b ? Number((a / b).toFixed(3)) : null);
  return {
    set: path.basename(file),
    cases: rows.length,
    emergencies: tp + fn,
    tp, fn, tn, fp,
    sensitivity: ratio(tp, tp + fn),
    specificity: ratio(tn, tn + fp),
    byLanguage: byLang,
    missed,
    falseAlarms,
  };
}

const SETS = ['redflags.jsonl', 'redflags_holdout.jsonl'].map((f) => path.join(__dirname, '..', 'tests', f));

if (require.main === module) {
  const report = { generatedAt: new Date().toISOString(), needsClinicalReview: true, results: SETS.map(evaluate) };
  for (const r of report.results)
    console.log(`${r.set}: ${r.cases} cases (${r.emergencies} emergencies) — sensitivity ${r.sensitivity}, specificity ${r.specificity}; missed ${r.fn}, false alarms ${r.fp}`);
  const i = process.argv.indexOf('--json');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator-given report path
  if (i > 0 && process.argv[i + 1]) fs.writeFileSync(process.argv[i + 1], `${JSON.stringify(report, null, 2)}\n`);
}

module.exports = { evaluate, SETS };
