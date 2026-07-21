// AI-Vaidya — sources.js | MediVault Platform
// =============================================
// Knowledge source definitions and seeding.
//
// Run a clean rebuild (recommended after any chunking/embedding change):
//   node ai_vaidya/rag/knowledge_base/sources.js --reset
// Append without clearing:
//   node ai_vaidya/rag/knowledge_base/sources.js
//
// Every source carries an `audience` tag (patient | clinician | both) — the
// retrieval-layer boundary from Roadmap A12. Patient-safe lay explanations and
// clinician-depth guidelines are separated so clinical dosing/differentials can
// never surface in the patient portal. `data_type` supports metadata filtering.

require('../../config/load_env'); // load .env.local for standalone CLI runs
const { ingestText } = require('./ingest');
const { vectorStore } = require('../vector_store');
const { AUDIENCE } = require('../../config/rag_config');

// ─── Knowledge sources ────────────────────────────────────────────────────────

const KNOWLEDGE_SOURCES = [
  // ── CLINICIAN-DEPTH: lab reference ranges ──────────────────────────────────
  {
    id: 'lab_reference_ranges_india',
    name: 'Indian Population Lab Reference Ranges',
    doc_type: 'guideline',
    audience: AUDIENCE.BOTH,
    data_type: 'reference_ranges',
    content: `# Common Lab Reference Ranges (Indian Adult Population)

## Complete Blood Count (CBC)
- Haemoglobin (Hb): Men 13.0–17.0 g/dL | Women 12.0–15.0 g/dL (ICMR India)
- RBC Count: Men 4.5–5.5 million/µL | Women 4.0–5.0 million/µL
- WBC (Total Leukocytes): 4,000–11,000 cells/µL
  - Neutrophils: 40–70%
  - Lymphocytes: 20–40%
  - Monocytes: 2–8%
  - Eosinophils: 1–4%
  - Basophils: 0–1%
- Platelets: 150,000–400,000/µL
- MCV: 80–100 fL | MCH: 27–32 pg | MCHC: 32–36 g/dL
- PCV/Haematocrit: Men 40–50% | Women 36–46%

## Blood Glucose
- Fasting Plasma Glucose (FPG): Normal <100 mg/dL | Prediabetes 100–125 mg/dL | Diabetes ≥126 mg/dL
- Post-prandial (2h): Normal <140 mg/dL | Prediabetes 140–199 mg/dL | Diabetes ≥200 mg/dL
- HbA1c: Normal <5.7% | Prediabetes 5.7–6.4% | Diabetes ≥6.5% | Target for diabetics <7.0%
- Random blood glucose: Diabetes suspected if ≥200 mg/dL with symptoms

## Lipid Profile
- Total Cholesterol: Desirable <200 mg/dL | Borderline 200–239 | High ≥240
- LDL Cholesterol: Optimal <100 mg/dL | Near-optimal 100–129 | Borderline 130–159 | High 160–189 | Very high ≥190
- HDL Cholesterol: Low risk ≥60 mg/dL | Low (risk factor): Men <40 | Women <50
- Triglycerides: Normal <150 mg/dL | Borderline 150–199 | High 200–499 | Very high ≥500
- Non-HDL Cholesterol: Target <130 mg/dL (for high-risk patients)

## Liver Function Tests (LFT)
- ALT (SGPT): 7–56 U/L
- AST (SGOT): 10–40 U/L
- Alkaline Phosphatase (ALP): 44–147 U/L
- Gamma-GT (GGT): Men 8–61 U/L | Women 5–36 U/L
- Total Bilirubin: 0.2–1.2 mg/dL | Direct: 0–0.3 mg/dL | Indirect: 0.2–0.9 mg/dL
- Total Protein: 6.0–8.3 g/dL | Albumin: 3.5–5.0 g/dL | Globulin: 2.0–3.5 g/dL

## Kidney Function Tests (KFT/RFT)
- Serum Creatinine: Men 0.7–1.2 mg/dL | Women 0.6–1.1 mg/dL
- Blood Urea Nitrogen (BUN): 7–20 mg/dL | Urea: 15–40 mg/dL
- eGFR: ≥90 Normal | 60–89 Mildly reduced | 45–59 Mild-moderate decrease | 30–44 Moderate-severe | 15–29 Severe | <15 Kidney failure
- Uric Acid: Men 3.5–7.2 mg/dL | Women 2.6–6.0 mg/dL
- Sodium: 135–145 mEq/L | Potassium: 3.5–5.1 mEq/L | Chloride: 98–107 mEq/L
- Bicarbonate: 22–29 mEq/L | Calcium: 8.6–10.2 mg/dL

## Thyroid Function Tests
- TSH: 0.4–4.0 mIU/L (subclinical hypothyroidism if 4–10, hypothyroidism if >10)
- Free T4 (FT4): 0.8–1.8 ng/dL | Total T4: 5.0–12.0 µg/dL
- Free T3 (FT3): 2.3–4.2 pg/mL | Total T3: 80–200 ng/dL
- Anti-TPO antibodies: <35 IU/mL (elevated suggests autoimmune thyroid disease)

## Coagulation
- PT (Prothrombin Time): 11–13.5 seconds | INR: 0.8–1.2 (therapeutic range for anticoagulation: 2–3)
- aPTT: 25–35 seconds
- D-Dimer: <0.5 µg/mL FEU

## Cardiac Markers
- Troponin I (high-sensitivity): <0.04 ng/mL (lab-specific cutoffs vary)
- CK-MB: <5% of total CK | <25 U/L
- BNP: <100 pg/mL (heart failure unlikely) | >400 pg/mL (heart failure likely)
- NT-proBNP: <125 pg/mL (<75 years) | <450 pg/mL (≥75 years)

## Inflammatory Markers
- CRP (C-Reactive Protein): <5 mg/L (high-sensitivity: <1.0 low CV risk, 1–3 average, >3 high risk)
- ESR: Men <15 mm/hr (increases with age: age/2) | Women <20 mm/hr (age+10/2)
- Ferritin: Men 20–250 ng/mL | Women 10–120 ng/mL
- Serum Iron: Men 60–170 µg/dL | Women 50–170 µg/dL | TIBC: 250–370 µg/dL
`,
  },

  {
    id: 'indian_immunization_schedule',
    name: 'Indian National Immunization Schedule (NIS)',
    doc_type: 'guideline',
    audience: AUDIENCE.BOTH,
    data_type: 'schedule',
    content: `# National Immunization Schedule — India (Ministry of Health & Family Welfare)

## At Birth
- BCG: 0.1 mL intradermal (left upper arm) — protects against tuberculosis
- OPV-0 (Zero dose): 2 drops oral
- Hepatitis B (Birth dose): 0.5 mL IM — given within 24 hours

## 6 Weeks (1.5 months)
- OPV-1, DPT-1 (Diphtheria, Pertussis, Tetanus)
- Hepatitis B-2
- Hib-1 (Haemophilus influenzae type b)
- PCV-1 (Pneumococcal Conjugate Vaccine)
- Rotavirus-1

## 10 Weeks (2.5 months)
- OPV-2, DPT-2, Hepatitis B-3, Hib-2, PCV-2, Rotavirus-2

## 14 Weeks (3.5 months)
- OPV-3, DPT-3, Hepatitis B-4, Hib-3, PCV-3, Rotavirus-3
- IPV-1 (Inactivated Polio Vaccine)

## 9 Months
- Measles-Rubella (MR-1) vaccine
- Vitamin A first dose (100,000 IU)

## 15–18 Months
- DPT Booster-1 | OPV Booster | MR-2 | PCV Booster
- Vitamin A second dose (200,000 IU) — continued every 6 months until 5 years

## 2 Years
- Typhoid Conjugate Vaccine (TCV) booster

## 5 Years
- DPT Booster-2

## 10 Years & 16 Years
- Td (Tetanus-diphtheria) booster

## Adult Vaccination Recommendations (India)
- Influenza: Annual, especially for elderly (>60), healthcare workers, chronic disease patients
- Hepatitis B: 3-dose series if not previously vaccinated
- Pneumococcal (PPSV23/PCV13): Adults >65, or chronic lung/heart/kidney disease, immunocompromised
- Tetanus-diphtheria (Td): Booster every 10 years
- HPV: Recommended for girls/women 9–26 years
`,
  },

  {
    id: 'diabetes_management_india',
    name: 'Type 2 Diabetes Management — ICMR/RSSDI Guidelines India',
    doc_type: 'guideline',
    audience: AUDIENCE.CLINICIAN,
    data_type: 'clinical_guideline',
    content: `# Type 2 Diabetes Management — India (ICMR/RSSDI Guidelines)

## Diagnostic Criteria (ADA/WHO)
- FPG ≥126 mg/dL on two occasions, OR
- 2-hour plasma glucose ≥200 mg/dL during OGTT, OR
- HbA1c ≥6.5% on two occasions, OR
- Random glucose ≥200 mg/dL with classic symptoms

## Glycaemic Targets (ICMR India)
- HbA1c: <7.0% for most patients | <7.5–8% for elderly/fragile | <6.5% if achievable without hypoglycaemia
- Fasting glucose: 80–130 mg/dL
- Post-prandial (2h): <180 mg/dL

## First-Line Treatment (T2DM)
1. Lifestyle modification: Medical nutrition therapy + 150 min/week moderate physical activity
2. Metformin: First-line pharmacotherapy if no contraindications (eGFR ≥30)
   - Start 500 mg OD/BD with meals, titrate to 2000 mg/day
   - Contraindicated: eGFR <30, hepatic failure, contrast procedures
3. If HbA1c >9% at diagnosis: Start dual therapy or insulin

## Second-Line Agents (when metformin insufficient)
- SGLT2 inhibitors (empagliflozin, dapagliflozin, canagliflozin): Preferred if HF or CKD
- GLP-1 receptor agonists (liraglutide, semaglutide): Preferred if CV disease, obesity
- DPP-4 inhibitors (sitagliptin, vildagliptin): Well-tolerated, neutral on weight, renal-dose adjustment
- Sulfonylureas (glipizide, gliclazide, glimepiride): Low cost, risk of hypoglycaemia
- Insulin: Required for HbA1c >10%, severe hyperglycaemia, pregnancy, organ failure

## Complication Screening (Annual)
- Eyes: Dilated fundoscopy (diabetic retinopathy)
- Kidneys: Urine microalbumin/creatinine ratio + eGFR
- Feet: Monofilament test, ABI (peripheral artery disease)
- Cardiovascular: ECG, BP, lipids

## BP Target in Diabetes: <130/80 mmHg (ACE inhibitor/ARB preferred)
## Lipid Target in Diabetes: LDL <70 mg/dL if high CV risk; statin therapy recommended for all T2DM >40 years
`,
  },

  {
    id: 'hypertension_india',
    name: 'Hypertension Management — India Guidelines',
    doc_type: 'guideline',
    audience: AUDIENCE.CLINICIAN,
    data_type: 'clinical_guideline',
    content: `# Hypertension Management — India (CSI/ISH Guidelines)

## Classification (2023)
- Normal: <120/80 mmHg
- Elevated BP: 120–129/<80 mmHg
- Stage 1 HTN: 130–139/80–89 mmHg
- Stage 2 HTN: ≥140/≥90 mmHg
- Hypertensive Crisis: >180/120 mmHg

## Treatment Thresholds
- Start pharmacotherapy: Stage 2 or Stage 1 with CV risk factors/target organ damage
- Lifestyle only: Stage 1 without CV risk for 3–6 months trial

## First-Line Drugs (preferred in Indian context)
1. ACE inhibitors/ARBs: Ramipril, enalapril, telmisartan, losartan — preferred in diabetes, CKD, post-MI
2. Calcium Channel Blockers (CCBs): Amlodipine — preferred in elderly, isolated systolic HTN
3. Thiazide diuretics: Hydrochlorothiazide, indapamide — useful in combination
4. Beta-blockers: Atenolol, metoprolol — second-line unless angina, post-MI, tachyarrhythmia

## Combination Strategy
- Most patients need 2–3 drugs
- Preferred combinations: ACEi/ARB + CCB + diuretic (A+C+D)
- Avoid ACEi + ARB combination (increased adverse effects, no benefit)

## BP Targets
- General: <130/80 mmHg (AHA/ACC 2017) or <140/90 mmHg (ESC 2018)
- Elderly ≥65 years: Systolic 130–139 mmHg (not lower — J-curve risk)
- Diabetes: <130/80 mmHg | CKD: <130/80 mmHg | Stroke history: <130/80 mmHg

## Lifestyle Modifications (DASH-style)
- Salt restriction: <5 g NaCl/day
- Weight loss: ~1 mmHg per kg lost
- Exercise: 150 min/week moderate intensity
- Alcohol: ≤2 units/day (men), ≤1 unit/day (women)
`,
  },

  // ── CLINICIAN-DEPTH: renal dosing (multi-hop test target) ──────────────────
  {
    id: 'renal_dose_adjustment',
    name: 'Drug Dosing in Renal Impairment — Clinical Reference',
    doc_type: 'guideline',
    audience: AUDIENCE.CLINICIAN,
    data_type: 'clinical_guideline',
    content: `# Drug Dose Adjustment in Renal Impairment (by eGFR)

## Metformin
- eGFR ≥45: full dose (max 2000 mg/day)
- eGFR 30–44: reduce dose, max 1000 mg/day; do not initiate
- eGFR <30: contraindicated (lactic acidosis risk)

## ACE Inhibitors / ARBs
- Renoprotective but monitor: check creatinine and potassium 1–2 weeks after start/uptitration
- Acceptable creatinine rise up to 30%; stop if hyperkalaemia (K+ >5.5) or rise >30%
- Hold in acute kidney injury and before contrast

## Amoxicillin
- eGFR 10–30: extend dosing interval to every 12 hours
- eGFR <10: every 24 hours

## SGLT2 Inhibitors
- Glycaemic efficacy falls with low eGFR but cardiorenal benefit persists to eGFR ~20–25
- dapagliflozin: continue for CKD/HF down to eGFR 25; do not start below 25 for glycaemia

## Digoxin, Gabapentin, Allopurinol, Enoxaparin
- All require dose reduction in CKD — reduce and monitor levels/effect

## General Principle
- In renal impairment, reduce the dose or extend the interval for renally-cleared drugs;
  the dose should be halved or the interval doubled for many drugs as eGFR falls.
`,
  },

  // ── CLINICIAN-DEPTH: antibiotics ────────────────────────────────────────────
  {
    id: 'common_antibiotics_india',
    name: 'Common Antibiotic Prescribing — India',
    doc_type: 'guideline',
    audience: AUDIENCE.CLINICIAN,
    data_type: 'clinical_guideline',
    content: `# Common Antibiotic Prescribing (Adult, India)

## Amoxicillin / Amoxicillin-Clavulanate
- Amoxicillin 500 mg TDS × 5–7 days for mild community respiratory infection
- Amoxclav 625 mg TDS for sinusitis, otitis, bite wounds
- Adjust in renal impairment (see renal dosing reference)

## Azithromycin
- 500 mg OD × 3 days (atypical pneumonia, pertussis)
- QT prolongation caution; avoid with other QT-prolonging drugs

## Doxycycline
- 100 mg BD (scrub typhus, rickettsial, leptospirosis, acne)
- Avoid in pregnancy and children <8 years (dental staining)

## Ciprofloxacin / Levofloxacin (fluoroquinolones)
- Reserve for specific indications (UTI, typhoid where susceptible)
- Tendon rupture and aortic aneurysm warnings; avoid in children/pregnancy

## Nitrofurantoin
- 100 mg BD × 5 days for uncomplicated cystitis; avoid if eGFR <45

## Antimicrobial Stewardship
- Take cultures before starting where feasible; de-escalate to narrow spectrum
- Review at 48–72 h; stop if bacterial infection not confirmed
`,
  },

  // ── CLINICIAN-DEPTH: asthma & COPD ──────────────────────────────────────────
  {
    id: 'asthma_copd_management',
    name: 'Asthma & COPD Management — GINA/GOLD-aligned',
    doc_type: 'guideline',
    audience: AUDIENCE.CLINICIAN,
    data_type: 'clinical_guideline',
    content: `# Asthma & COPD Management (GINA/GOLD-aligned)

## Asthma — Stepwise Control
- Step 1–2: as-needed low-dose ICS-formoterol (preferred reliever)
- Step 3: low-dose maintenance ICS-LABA
- Step 4: medium-dose ICS-LABA
- Step 5: add LAMA; refer for biologics (anti-IgE/anti-IL5) in severe eosinophilic disease
- Assess inhaler technique and adherence before stepping up

## Acute Asthma Exacerbation
- Salbutamol via spacer/nebuliser, oral prednisolone 40–50 mg × 5 days
- Controlled oxygen to SpO2 93–95%; escalate if PEF <50% predicted or poor response

## COPD
- Confirm with post-bronchodilator spirometry FEV1/FVC <0.70
- Bronchodilators (LABA and/or LAMA) are the mainstay
- Add ICS if eosinophils high or frequent exacerbations
- Smoking cessation and pulmonary rehab reduce mortality/exacerbations
- Assess for long-term oxygen if chronic hypoxaemia (PaO2 ≤55 mmHg)
`,
  },

  // ── BOTH: common symptoms guide ─────────────────────────────────────────────
  {
    id: 'common_symptoms_guide',
    name: 'Common Symptoms — What They Mean & When to Seek Care',
    doc_type: 'guideline',
    audience: AUDIENCE.BOTH,
    data_type: 'health_education',
    content: `# Common Symptoms Guide

## Fever
- Most fevers are due to viral infection and settle in 3–5 days.
- Seek care urgently if: fever >39.5°C, lasts >3 days, with rash, stiff neck,
  breathlessness, confusion, or in an infant under 3 months.
- Dengue/malaria are common in India — see a doctor for high fever with severe
  body ache, bleeding, or after travel to an endemic area.

## Cough
- A cough after a cold usually clears in 2–3 weeks.
- Seek care if: cough lasts >3 weeks, coughing blood, breathlessness, chest pain,
  weight loss or night sweats (tuberculosis must be excluded).

## Headache
- Most headaches are tension-type or migraine.
- Seek EMERGENCY care for: sudden "worst headache of life", headache with fever
  and stiff neck, weakness, slurred speech, or vision loss.

## Chest Pain
- Chest pain can be a heart attack. Call 112 immediately if chest pain is severe,
  spreads to the arm/jaw, or comes with sweating and breathlessness.

## Abdominal Pain
- See a doctor promptly for severe or persistent pain, pain with vomiting blood,
  black stools, or a rigid tender abdomen.
`,
  },

  // ── PATIENT-SAFE: understanding diabetes ────────────────────────────────────
  {
    id: 'patient_understanding_diabetes',
    name: 'Understanding Diabetes (Patient Guide)',
    doc_type: 'guideline',
    audience: AUDIENCE.PATIENT,
    data_type: 'health_education',
    content: `# Understanding Diabetes — A Simple Guide

## What is diabetes?
Diabetes means the sugar (glucose) level in your blood is too high. This happens
when your body cannot make enough insulin, or cannot use it well. Over time, high
sugar can harm your eyes, kidneys, nerves, and heart.

## Common signs
Feeling very thirsty, passing urine often, tiredness, blurred vision, and slow
healing of cuts. Many people have no symptoms early on, so testing matters.

## What helps you stay well
- Eat regular balanced meals with more vegetables, whole grains, and less sugar and fried food.
- Be active — a brisk 30-minute walk on most days helps a lot.
- Take your medicines exactly as your doctor prescribed. Never stop on your own.
- Get your blood sugar and yearly eye, kidney, and foot checks done.

## When to contact your doctor
Very high or very low sugar, repeated dizziness or shakiness, a foot wound that
is not healing, or any new blurred vision. Your doctor decides your medicines and
targets — this guide is only for general understanding, not a treatment plan.
`,
  },

  // ── PATIENT-SAFE: understanding high blood pressure ─────────────────────────
  {
    id: 'patient_understanding_bp',
    name: 'Understanding High Blood Pressure (Patient Guide)',
    doc_type: 'guideline',
    audience: AUDIENCE.PATIENT,
    data_type: 'health_education',
    content: `# Understanding High Blood Pressure — A Simple Guide

## What is it?
Blood pressure is the force of blood against your artery walls. When it stays high
for a long time (hypertension), it quietly raises the risk of heart attack,
stroke, and kidney problems. It often has no symptoms — that is why it is called
the "silent" condition.

## What helps lower it
- Cut down on salt (less than one teaspoon a day), papad, pickles, and packaged snacks.
- Stay active and keep a healthy weight.
- Limit alcohol and stop smoking.
- Take your blood pressure medicines every day, even when you feel fine.

## Checking at home
If you have a home monitor, sit calmly for 5 minutes, keep your arm at heart level,
and note the reading. Share the numbers with your doctor.

## When to seek help
A reading above 180/120, or severe headache, chest pain, breathlessness, or vision
changes — seek care immediately. Your doctor chooses the right medicine for you;
this guide is for general understanding only.
`,
  },

  // ── PATIENT-SAFE: first aid ─────────────────────────────────────────────────
  {
    id: 'patient_first_aid',
    name: 'Basic First Aid & When to Seek Care (Patient Guide)',
    doc_type: 'guideline',
    audience: AUDIENCE.PATIENT,
    data_type: 'health_education',
    content: `# Basic First Aid (Patient Guide)

## Emergency number in India: 112
Call 112 for any life-threatening emergency.

## Minor cuts and grazes
Wash with clean water, press with a clean cloth to stop bleeding, and cover with a
clean dressing. Seek care if bleeding does not stop, the wound is deep, or you have
not had a tetanus booster in the last 5–10 years.

## Burns
Cool the burn under cool (not ice-cold) running water for 20 minutes. Do not apply
toothpaste, oil, or butter. Cover loosely with cling film or a clean cloth. Seek
care for large burns, burns on the face/hands/genitals, or blistering.

## Fever at home
Rest, sip fluids, and you may use paracetamol as per the label. See a doctor if the
fever is very high, lasts more than 3 days, or comes with breathing difficulty,
rash, or confusion.

## Choking (adult)
Give firm back blows between the shoulder blades; if that fails, give abdominal
thrusts. Call 112 if the person cannot breathe.

## When NOT to wait
Chest pain, trouble breathing, fainting, one-sided weakness, slurred speech, or
heavy bleeding — call 112 right away.
`,
  },

  // ── PATIENT-SAFE: healthy eating ────────────────────────────────────────────
  {
    id: 'patient_healthy_eating',
    name: 'Healthy Eating — ICMR-NIN Dietary Guidance (Patient Guide)',
    doc_type: 'guideline',
    audience: AUDIENCE.PATIENT,
    data_type: 'nutrition',
    content: `# Healthy Eating — Simple Guidance (ICMR-NIN aligned)

## Build a balanced plate
Fill half your plate with vegetables and fruit, a quarter with whole grains (roti,
brown rice, millets), and a quarter with protein (dal, beans, eggs, fish, or lean
meat). Include a little milk or curd.

## Everyday tips for India
- Choose millets and whole grains over refined flour (maida).
- Use less oil; prefer steaming, boiling, and roasting over deep-frying.
- Cut down on salt, sugar, and packaged/processed foods.
- Drink water through the day instead of sugary drinks.

## Portion and habits
Eat at regular times, avoid skipping meals, and stop when comfortably full. A short
walk after meals helps digestion and blood sugar.

This is general nutrition guidance. If you have diabetes, kidney disease, or another
condition, follow the specific diet advised by your doctor or dietitian.
`,
  },

  // ── BOTH: mental health ─────────────────────────────────────────────────────
  {
    id: 'mental_health_basics',
    name: 'Mental Health & Stress — WHO mhGAP-aligned',
    doc_type: 'guideline',
    audience: AUDIENCE.BOTH,
    data_type: 'health_education',
    content: `# Mental Health & Stress

## Common and treatable
Depression and anxiety are common and treatable. Signs include persistent low mood
or loss of interest, poor sleep, low energy, difficulty concentrating, and
excessive worry or panic. These are medical conditions, not personal weakness.

## Self-care that helps
Regular sleep, physical activity, staying connected with people you trust, reducing
alcohol, and talking about how you feel. Structured relaxation and breathing can
ease anxiety.

## When to seek help
If low mood or anxiety lasts more than two weeks or affects daily life, speak to a
doctor or counsellor. Effective options include talking therapies and, when needed,
medication prescribed by a clinician.

## Crisis
If you or someone else has thoughts of self-harm or suicide, this is an emergency —
contact a mental health helpline or call 112 immediately. Do not leave the person
alone.
`,
  },
];

// ─── Seeding function ─────────────────────────────────────────────────────────

/**
 * Ingest all built-in knowledge sources into the vector store.
 * @param {object} [opts]
 * @param {boolean} [opts.reset=false] clear the shared corpus first (keeps PHI)
 */
async function ingestAllSources({ reset = false } = {}) {
  console.log('[sources] Starting knowledge base ingestion...');
  if (reset) {
    vectorStore.clear({ keepPatientRecords: true });
    console.log('[sources] Cleared existing shared corpus (patient records kept).');
  }
  console.log(`[sources] ${KNOWLEDGE_SOURCES.length} sources to ingest.`);

  let totalChunks = 0;
  for (const source of KNOWLEDGE_SOURCES) {
    console.log(`[sources] Ingesting: ${source.name} (${source.audience})`);
    try {
      const n = await ingestText(source.content, {
        source: source.id,
        source_name: source.name,
        doc_type: source.doc_type,
        audience: source.audience,
        data_type: source.data_type,
      });
      totalChunks += n || 0;
      console.log(`[sources] ✓ Done: ${source.name} (${n} chunks)`);
    } catch (err) {
      console.error(`[sources] ✗ Failed: ${source.name} — ${err.message}`);
    }
  }

  console.log(`[sources] Knowledge base ingestion complete. ${totalChunks} chunks total.`);
  return totalChunks;
}

// Allow running directly: node ai_vaidya/rag/knowledge_base/sources.js [--reset]
if (require.main === module) {
  const reset = process.argv.includes('--reset');
  ingestAllSources({ reset }).catch(console.error);
}

module.exports = { KNOWLEDGE_SOURCES, ingestAllSources };
