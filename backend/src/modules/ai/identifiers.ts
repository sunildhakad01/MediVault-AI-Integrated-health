// What the AI service must strip before anything leaves it (brief Phase 11.2, B-14): the
// identifiers this request could expose — the patient in scope (name, phones, e-mail, MRN,
// ABHA, address, emergency contact), the asker, their hospital and its clinicians (for a
// patient: the doctors and hospitals of their own appointments). They travel to the AI
// service inside the signed request on the internal network and are never sent onwards;
// the service replaces them with placeholders and puts them back only in the answer.
import type { Prisma } from '@prisma/client';
import type { ActorContext } from '../../platform/authz/engine.ts';

type Tx = Prisma.TransactionClient;

export interface Identifiers {
  patient: string[];
  people: string[];
  hospitals: string[];
  phones: string[];
  emails: string[];
  ids: string[];
  addresses: string[];
}

const CLINICIAN_LIMIT = 300;

const clean = (values: Array<string | null | undefined>) => [
  ...new Set(values.map((v) => (v ?? '').trim()).filter((v) => v.length >= 3)),
];

/** Names and phone numbers inside the free-form emergency-contact JSON. */
function contactParts(value: unknown): { names: string[]; phones: string[] } {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
  const names: string[] = [];
  const phones: string[] = [];
  for (const c of list as Array<Record<string, unknown>>) {
    if (typeof c?.name === 'string') names.push(c.name);
    for (const k of ['phone', 'mobile', 'number']) if (typeof c?.[k] === 'string') phones.push(c[k] as string);
  }
  return { names, phones };
}

export async function collectIdentifiers(tx: Tx, actor: ActorContext, patientId: string | null): Promise<Identifiers> {
  const out: Identifiers = { patient: [], people: [], hospitals: [], phones: [], emails: [], ids: [], addresses: [] };

  if (patientId) {
    const p = await tx.patient.findUniqueOrThrow({
      where: { id: patientId },
      select: {
        fullName: true,
        phone: true,
        alternatePhone: true,
        email: true,
        uniquePatientId: true,
        abhaNumber: true,
        abhaAddress: true,
        address: true,
        pincode: true,
        emergencyContact: true,
      },
    });
    const contact = contactParts(p.emergencyContact);
    out.patient.push(p.fullName);
    out.people.push(...contact.names);
    out.phones.push(p.phone ?? '', p.alternatePhone ?? '', ...contact.phones);
    out.emails.push(p.email ?? '');
    out.ids.push(p.uniquePatientId, p.abhaNumber ?? '', p.abhaAddress ?? '');
    out.addresses.push(p.address ?? '', p.pincode ?? '');
  }

  const me = await tx.user.findUnique({
    where: { userId: actor.userId },
    select: { firstName: true, lastName: true, email: true, mobile: true },
  });
  out.people.push([me?.firstName, me?.lastName].filter(Boolean).join(' '));
  out.emails.push(me?.email ?? '');
  out.phones.push(me?.mobile ?? '');

  if (actor.role === 'patient' && actor.patientId) {
    const visits = await tx.appointment.findMany({
      where: { patientId: actor.patientId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { doctor: { select: { fullName: true } }, hospital: { select: { name: true } } },
    });
    out.people.push(...visits.map((v) => v.doctor.fullName));
    out.hospitals.push(...visits.map((v) => v.hospital.name));
  } else if (actor.activeHospitalId) {
    const [hospital, doctors] = await Promise.all([
      tx.hospital.findUnique({ where: { id: actor.activeHospitalId }, select: { name: true } }),
      tx.doctor.findMany({
        where: { hospitalId: actor.activeHospitalId },
        take: CLINICIAN_LIMIT,
        select: { fullName: true },
      }),
    ]);
    out.hospitals.push(hospital?.name ?? '');
    out.people.push(...doctors.map((d) => d.fullName));
  }

  return {
    patient: clean(out.patient),
    people: clean(out.people),
    hospitals: clean(out.hospitals),
    phones: clean(out.phones),
    emails: clean(out.emails),
    ids: clean(out.ids),
    addresses: clean(out.addresses),
  };
}
