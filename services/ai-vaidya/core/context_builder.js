// @ts-check
// AI-Vaidya — context_builder.js | MediVault Platform
// =====================================================
// The patient context comes from the API (backend/src/modules/ai/context.ts): built under
// its authorization, consent and row-level security, one section per consent category the
// asker holds, without the patient's name or identifiers. This service never reads patient
// data itself, so there is nothing to fetch here — only the shape the agents expect.

/**
 * @param {{ patient_id?: string | null, patient_context?: import('../api/types').PatientContextIn | null, doctor_speciality?: string | null, ward?: string | null }} portalContext
 * @returns {Record<string, unknown> | null} patientContext for the agents, or null without a patient
 */
function buildContext(portalContext) {
  const pc = portalContext?.patient_context;
  if (!pc || !portalContext.patient_id || pc.patient_id !== portalContext.patient_id) return null;
  return {
    patient_id: pc.patient_id,
    patient_name: null,
    patient_age: pc.patient_age ?? null,
    patient_gender: pc.patient_gender ?? null,
    allergy_status: pc.allergy_status ?? null,
    active_conditions: Array.isArray(pc.active_conditions) ? pc.active_conditions : [],
    current_medications: Array.isArray(pc.current_medications) ? pc.current_medications : [],
    allergies: Array.isArray(pc.allergies) ? pc.allergies : [],
    recent_labs: null,
    vitals: pc.vitals ?? null,
    baseline_stats: null,
    trend_data: {},
    available_records: Array.isArray(pc.available_records) ? pc.available_records : [],
    renal_function: pc.renal_function ?? null,
    hepatic_function: null,
    included_sections: Array.isArray(pc.included) ? pc.included : [],
    doctor_speciality: portalContext.doctor_speciality || null,
    ward: portalContext.ward || null,
  };
}

module.exports = { buildContext };
