import apiClient from './api';

/**
 * v1 appointment (see backend modules/appointments) -> the field names the
 * existing screens render. Dates and times are already in the hospital's zone.
 */
export const toApptRow = (a) => ({
  ...a,
  _id: a.id,
  appointmentDate: a.date,
  patientId: a.patient.id,
  uniquePatientId: a.patient.uniquePatientId,
  patientName: a.patient.fullName,
  doctorId: a.doctor.id,
  doctorName: a.doctor.fullName,
  specialization: a.doctor.specialization,
  hospitalName: a.hospital.name,
});

/** Moves an appointment from its current status (compare-and-set on the server). */
export async function setAppointmentStatus(appt, to) {
  const { data } = await apiClient.post(`/v1/appointments/${appt.id}/status`, { from: appt.status, to });
  return toApptRow(data.data);
}
