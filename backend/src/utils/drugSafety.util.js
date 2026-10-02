/**
 * Lightweight prescribe-time safety checks: patient allergies and a curated
 * list of well-known dangerous drug pairs. Not a substitute for openFDA — a
 * deterministic first line of defence that works offline.
 */

// Each entry: [drugA-substring, drugB-substring, risk]
const KNOWN_INTERACTIONS = [
  ['warfarin', 'aspirin', 'Major bleeding risk'],
  ['warfarin', 'ibuprofen', 'Major bleeding risk (NSAID + anticoagulant)'],
  ['warfarin', 'metronidazole', 'Potentiates anticoagulation — INR spike'],
  ['methotrexate', 'trimethoprim', 'Severe myelosuppression'],
  ['sildenafil', 'nitroglycerin', 'Life-threatening hypotension'],
  ['sildenafil', 'isosorbide', 'Life-threatening hypotension'],
  ['tramadol', 'sertraline', 'Serotonin syndrome risk'],
  ['tramadol', 'fluoxetine', 'Serotonin syndrome risk'],
  ['lisinopril', 'spironolactone', 'Hyperkalaemia risk'],
  ['digoxin', 'amiodarone', 'Digoxin toxicity'],
  ['simvastatin', 'clarithromycin', 'Rhabdomyolysis risk'],
  ['atorvastatin', 'clarithromycin', 'Increased statin toxicity'],
  ['metformin', 'contrast', 'Lactic acidosis around contrast imaging'],
  ['clopidogrel', 'omeprazole', 'Reduced antiplatelet effect'],
  ['ciprofloxacin', 'tizanidine', 'Severe hypotension/sedation'],
];

const norm = (s) => String(s || '').toLowerCase().trim();

/**
 * @param {Array<{name: string}>} medicines prescribed now
 * @param {string[]} allergies patient's declared allergies
 * @param {string[]} currentMedications patient's declared current meds
 * @returns {{warnings: Array<{type, severity, message}>}}
 */
const checkPrescriptionSafety = (medicines = [], allergies = [], currentMedications = []) => {
  const warnings = [];
  const names = medicines.map((m) => norm(m.name)).filter(Boolean);
  const allergyList = allergies.map(norm).filter(Boolean);
  const currentList = currentMedications.map(norm).filter(Boolean);

  // Allergy hits
  for (const med of names) {
    for (const allergy of allergyList) {
      if (allergy.length >= 3 && (med.includes(allergy) || allergy.includes(med))) {
        warnings.push({
          type: 'allergy', severity: 'critical',
          message: `Patient has a declared allergy matching "${med}" (allergy: ${allergy})`,
        });
      }
    }
  }

  // Interactions: prescribed-vs-prescribed and prescribed-vs-current
  const pool = [...names.map(n => ({ n, src: 'prescribed' })), ...currentList.map(n => ({ n, src: 'current' }))];
  for (const [a, b, risk] of KNOWN_INTERACTIONS) {
    const hitA = pool.find(p => p.n.includes(a));
    const hitB = pool.find(p => p.n.includes(b));
    if (hitA && hitB && (hitA.src === 'prescribed' || hitB.src === 'prescribed')) {
      warnings.push({
        type: 'interaction', severity: 'major',
        message: `${a} + ${b}: ${risk}${hitA.src === 'current' || hitB.src === 'current' ? ' (patient already takes one of these)' : ''}`,
      });
    }
  }

  return { warnings };
};

module.exports = { checkPrescriptionSafety, KNOWN_INTERACTIONS };
