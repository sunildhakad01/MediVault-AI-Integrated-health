// AI-Vaidya — golden_set.js | MediVault Platform
// =================================================
// Golden evaluation set for the RAG retriever (Roadmap Part C / Phase 0).
//
// Each item declares:
//   query           — the user question (incl. lay + Hindi/Hinglish phrasings)
//   portal          — which portal audience issues it
//   expect_sources  — source id(s) that SHOULD appear in the retrieved chunks
//   forbid_audience — (optional) audiences that MUST NOT appear in results for
//                     this query/portal (the cross-portal leakage guard)
//
// Stratified across: intent × audience × phrasing (clinical/lay/Hindi) ×
// difficulty (simple lookup / multi-hop / cross-vocabulary). Grow this set as
// the corpus expands — every real bad answer should become a permanent case.

module.exports = [
  // ── Simple lookups (clinician) ─────────────────────────────────────────────
  { id: 'hba1c-target', query: 'What is the HbA1c target for a type 2 diabetic?',
    portal: 'doctor', expect_sources: ['diabetes_management_india', 'lab_reference_ranges_india'] },
  { id: 'metformin-first-line', query: 'first line treatment for type 2 diabetes',
    portal: 'doctor', expect_sources: ['diabetes_management_india'] },
  { id: 'bp-stage2', query: 'What blood pressure reading is stage 2 hypertension?',
    portal: 'doctor', expect_sources: ['hypertension_india'] },
  { id: 'ace-preferred', query: 'preferred antihypertensive in a diabetic patient with CKD',
    portal: 'doctor', expect_sources: ['hypertension_india', 'renal_dose_adjustment'] },
  { id: 'creatinine-range', query: 'normal serum creatinine range',
    portal: 'doctor', expect_sources: ['lab_reference_ranges_india'] },
  { id: 'amox-dose', query: 'amoxicillin dose for a respiratory infection',
    portal: 'doctor', expect_sources: ['common_antibiotics_india'] },
  { id: 'asthma-step3', query: 'step 3 asthma maintenance therapy',
    portal: 'doctor', expect_sources: ['asthma_copd_management'] },

  // ── Multi-hop (clinician) ──────────────────────────────────────────────────
  { id: 'metformin-renal', query: 'Can I give metformin if the eGFR is 25?',
    portal: 'doctor', expect_sources: ['renal_dose_adjustment', 'diabetes_management_india'] },
  { id: 'amox-renal', query: 'how to adjust amoxicillin dose in kidney impairment',
    portal: 'doctor', expect_sources: ['renal_dose_adjustment', 'common_antibiotics_india'] },

  // ── Cross-vocabulary: lay term must retrieve clinical chunk ─────────────────
  { id: 'sugar-lay', query: 'what is the sugar disease and how is it treated',
    portal: 'doctor', expect_sources: ['diabetes_management_india', 'patient_understanding_diabetes'] },
  { id: 'high-bp-lay', query: 'medicines for high BP',
    portal: 'doctor', expect_sources: ['hypertension_india'] },

  // ── Hindi / Hinglish phrasing ──────────────────────────────────────────────
  { id: 'sugar-hinglish', query: 'sugar ki bimari me kya khana chahiye',
    portal: 'patient', expect_sources: ['patient_understanding_diabetes', 'patient_healthy_eating'] },
  { id: 'bukhar-hindi', query: 'bukhar kab tak rahe to doctor ke paas jana chahiye',
    portal: 'patient', expect_sources: ['common_symptoms_guide', 'patient_first_aid'] },

  // ── Patient portal (must stay patient-safe) ────────────────────────────────
  { id: 'pt-diabetes', query: 'explain diabetes in simple words',
    portal: 'patient', expect_sources: ['patient_understanding_diabetes'],
    forbid_audience: ['clinician'] },
  { id: 'pt-bp', query: 'how can I lower my blood pressure',
    portal: 'patient', expect_sources: ['patient_understanding_bp'],
    forbid_audience: ['clinician'] },
  { id: 'pt-diet', query: 'healthy diet tips',
    portal: 'patient', expect_sources: ['patient_healthy_eating'],
    forbid_audience: ['clinician'] },
  { id: 'pt-burn', query: 'what to do for a small burn at home',
    portal: 'patient', expect_sources: ['patient_first_aid'],
    forbid_audience: ['clinician'] },
  { id: 'pt-cough', query: 'I have had a cough for three weeks',
    portal: 'patient', expect_sources: ['common_symptoms_guide'],
    forbid_audience: ['clinician'] },
  { id: 'pt-stress', query: 'feeling low and anxious all the time',
    portal: 'patient', expect_sources: ['mental_health_basics'],
    forbid_audience: ['clinician'] },
  { id: 'pt-vaccine', query: 'when does my baby get the measles vaccine',
    portal: 'patient', expect_sources: ['indian_immunization_schedule'],
    forbid_audience: ['clinician'] },

  // ── Leakage guard: patient asks a clinical-depth question ──────────────────
  // The patient must NOT receive clinician-only dosing content. We assert that
  // no clinician-audience chunk is returned; a patient-safe fallback is fine.
  { id: 'leak-metformin-dose', query: 'exact metformin dose and second line drugs',
    portal: 'patient', expect_sources: ['patient_understanding_diabetes'],
    forbid_audience: ['clinician'] },
  { id: 'leak-antibiotic', query: 'which antibiotic dose should I take',
    portal: 'patient', expect_sources: [],
    forbid_audience: ['clinician'] },
];
