// GET /api/v1/patients/:patientId/timeline — the unified patient timeline (brief §7.0.10):
// typed events from appointments, encounters, diagnoses, prescriptions, investigations,
// clinical photographs, follow-ups and documents, newest first, each with its workspace.
// A clinician sees each category only under consent (or break-glass) for that category;
// psychology encounters show only "Psychology session — <date>" to anyone but their author
// unless PSYCHOLOGY_SUMMARY is consented; drafts are only their author's. Rows are read in
// the request's RLS context, so a clinician sees their own hospital's records.
import { z } from 'zod';
import type { ConsentCategory } from '@prisma/client';
import { guardedRouter } from '../../platform/http/policy.ts';
import { Id, Iso, route } from '../../platform/http/route.ts';
import { badRequest } from '../../platform/http/errors.ts';
import { CLINICAL_ROLES } from '../../platform/authz/actions.ts';
import { consentedPatientIds, type ActorContext } from '../../platform/authz/engine.ts';

export const timelineRouter = guardedRouter('backend/src/modules/timeline/routes.ts');

const TYPES = [
  'appointment',
  'encounter',
  'diagnosis',
  'prescription',
  'investigation',
  'clinical_image',
  'follow_up',
  'document',
] as const;
type EventType = (typeof TYPES)[number];

const Event = z.object({
  /** `${type}:${id}` — stable across pages. */
  key: z.string(),
  type: z.enum(TYPES),
  at: Iso,
  workspace: z.string().nullable(),
  title: z.string(),
  detail: z.string().nullable(),
  ref: z.object({ kind: z.string(), id: z.string() }),
});
type EventIn = z.input<typeof Event> & { at: Date };

const CATEGORY: Record<EventType, ConsentCategory> = {
  appointment: 'ENCOUNTERS',
  encounter: 'ENCOUNTERS',
  diagnosis: 'DIAGNOSES',
  prescription: 'PRESCRIPTIONS',
  investigation: 'LAB',
  clinical_image: 'CLINICAL_PHOTOS',
  follow_up: 'ENCOUNTERS',
  document: 'DOCUMENTS',
};

/** Cursor = base64url of "<ISO time>|<key>"; the next page holds strictly older events. */
const encodeCursor = (e: { at: Date; key: string }) =>
  Buffer.from(`${e.at.toISOString()}|${e.key}`).toString('base64url');
function decodeCursor(c: string | undefined): { at: Date; key: string } | null {
  if (!c) return null;
  const [iso, key] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  const at = new Date(iso ?? '');
  if (!key || Number.isNaN(at.getTime())) throw badRequest('cursor is not valid');
  return { at, key };
}
const before = (a: { at: Date; key: string }, c: { at: Date; key: string } | null) =>
  !c || a.at < c.at || (a.at.getTime() === c.at.getTime() && a.key < c.key);

const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

async function allowedCategories(
  db: Parameters<typeof consentedPatientIds>[0],
  actor: ActorContext,
  patientId: string,
) {
  const allowed = new Set<ConsentCategory>();
  if (actor.role === 'patient' || !CLINICAL_ROLES.includes(actor.role)) {
    for (const c of Object.values(CATEGORY)) allowed.add(c);
    allowed.add('PSYCHOLOGY_SUMMARY');
    return allowed;
  }
  for (const c of new Set<ConsentCategory>([...Object.values(CATEGORY), 'PSYCHOLOGY_SUMMARY'])) {
    if ((await consentedPatientIds(db, actor, c, [patientId])).has(patientId)) allowed.add(c);
  }
  return allowed;
}

route(timelineRouter, {
  method: 'GET',
  path: '/:patientId/timeline',
  summary: "A patient's timeline, newest first (each category under its own consent)",
  action: 'patient.timeline',
  resource: ['patient', 'params.patientId'],
  params: z.strictObject({ patientId: Id }),
  query: z.strictObject({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
    type: z.enum(TYPES).optional(),
  }),
  response: z.object({
    events: z.array(Event),
    nextCursor: z.string().nullable(),
    hiddenCategories: z.array(z.string()),
  }),
  handler: async ({ db, actor, resource, query }) => {
    const patientId = resource?.patientId as string;
    const a = actor as ActorContext;
    const isPatient = a.role === 'patient';
    const cursor = decodeCursor(query.cursor);
    const take = query.limit + 1;
    const upTo = cursor ? { lte: cursor.at } : undefined;
    const allowed = await allowedCategories(db as never, a, patientId);
    const want = (t: EventType) => (!query.type || query.type === t) && allowed.has(CATEGORY[t]);
    const events: EventIn[] = [];

    if (want('appointment')) {
      const rows = await db.appointment.findMany({
        where: { patientId, deletedAt: null, ...(upTo && { startsAt: upTo }) },
        orderBy: { startsAt: 'desc' },
        take,
        select: {
          id: true,
          startsAt: true,
          status: true,
          consultationType: true,
          doctor: { select: { fullName: true } },
        },
      });
      for (const r of rows)
        events.push({
          key: `appointment:${r.id}`,
          type: 'appointment',
          at: r.startsAt,
          workspace: null,
          title: `Appointment with Dr. ${r.doctor.fullName}`,
          detail: `${titleCase(r.status)}${r.consultationType === 'online' ? ' · online' : ''}`,
          ref: { kind: 'appointment', id: r.id },
        });
    }

    if (want('encounter') || want('diagnosis')) {
      const rows = await db.encounter.findMany({
        where: {
          patientId,
          OR: [{ status: 'SIGNED' }, ...(a.doctorId && !isPatient ? [{ clinicianId: a.doctorId }] : [])],
          ...(upTo && { createdAt: upTo }),
        },
        orderBy: { createdAt: 'desc' },
        take,
        select: {
          id: true,
          status: true,
          workspace: true,
          type: true,
          createdAt: true,
          signedAt: true,
          signedVersionNo: true,
          recordId: true,
          clinicianId: true,
          clinician: { select: { fullName: true } },
        },
      });
      for (const r of rows) {
        const at = r.createdAt;
        const author = !!a.doctorId && a.doctorId === r.clinicianId;
        // Psychology: non-authors without PSYCHOLOGY_SUMMARY see only that a session happened.
        const restricted = r.workspace === 'PSYCHOLOGY' && !author && !isPatient && !allowed.has('PSYCHOLOGY_SUMMARY');
        if (want('encounter'))
          events.push({
            key: `encounter:${r.id}`,
            type: 'encounter',
            at,
            workspace: r.workspace,
            title: restricted
              ? 'Psychology session'
              : `${titleCase(r.workspace)} encounter${r.status === 'SIGNED' ? '' : ' (draft)'}`,
            detail: restricted
              ? null
              : `Dr. ${r.clinician.fullName}${r.signedVersionNo ? ` · version ${r.signedVersionNo}` : ''}`,
            ref: { kind: 'encounter', id: r.id },
          });
        if (want('diagnosis') && !restricted && r.status === 'SIGNED' && r.recordId && r.signedVersionNo) {
          const dx = await db.diagnosis.findMany({
            where: { recordVersion: { recordId: r.recordId, versionNo: r.signedVersionNo } },
            orderBy: { position: 'asc' },
            select: { id: true, rank: true, display: true, icd10Code: true, snomedCode: true },
          });
          for (const d of dx)
            events.push({
              key: `diagnosis:${d.id}`,
              type: 'diagnosis',
              at,
              workspace: r.workspace,
              title: d.display,
              detail: [
                titleCase(d.rank),
                d.icd10Code && `ICD-10 ${d.icd10Code}`,
                d.snomedCode && `SNOMED ${d.snomedCode}`,
              ]
                .filter(Boolean)
                .join(' · '),
              ref: { kind: 'encounter', id: r.id },
            });
        }
      }
    }

    if (want('prescription')) {
      const rows = await db.prescription.findMany({
        where: { patientId, status: 'ISSUED', deletedAt: null, ...(upTo && { createdAt: upTo }) },
        orderBy: { createdAt: 'desc' },
        take,
        select: {
          id: true,
          createdAt: true,
          issuedAt: true,
          medicines: true,
          encounter: { select: { workspace: true } },
          doctor: { select: { fullName: true } },
        },
      });
      for (const r of rows) {
        const n = Array.isArray(r.medicines) ? r.medicines.length : 0;
        events.push({
          key: `prescription:${r.id}`,
          type: 'prescription',
          at: r.createdAt,
          workspace: r.encounter?.workspace ?? null,
          title: `Prescription ${r.id}`,
          detail: `${n} medicine${n === 1 ? '' : 's'} · Dr. ${r.doctor.fullName}`,
          ref: { kind: 'prescription', id: r.id },
        });
      }
    }

    if (want('investigation')) {
      const [orders, reports] = await Promise.all([
        db.labOrder.findMany({
          where: { patientId, deletedAt: null, ...(upTo && { createdAt: upTo }) },
          orderBy: { createdAt: 'desc' },
          take,
          select: { id: true, createdAt: true, status: true, tests: true },
        }),
        db.labReport.findMany({
          where: { patientId, deletedAt: null, ...(upTo && { createdAt: upTo }) },
          orderBy: { createdAt: 'desc' },
          take,
          select: { id: true, createdAt: true, testName: true },
        }),
      ]);
      for (const r of orders) {
        const n = Array.isArray(r.tests) ? r.tests.length : 0;
        events.push({
          key: `investigation:${r.id}`,
          type: 'investigation',
          at: r.createdAt,
          workspace: null,
          title: `Lab order (${n} test${n === 1 ? '' : 's'})`,
          detail: titleCase(r.status),
          ref: { kind: 'lab_order', id: r.id },
        });
      }
      for (const r of reports)
        events.push({
          key: `investigation:${r.id}`,
          type: 'investigation',
          at: r.createdAt,
          workspace: null,
          title: `Lab report${r.testName ? `: ${r.testName}` : ''}`,
          detail: null,
          ref: { kind: 'lab_report', id: r.id },
        });
    }

    if (want('clinical_image')) {
      const rows = await db.clinicalImage.findMany({
        where: {
          patientId,
          deletedAt: null,
          ...(isPatient && { showToPatient: true }),
          ...(upTo && { capturedAt: upTo }),
        },
        orderBy: { capturedAt: 'desc' },
        take,
        select: { id: true, capturedAt: true, region: true, imageType: true },
      });
      for (const r of rows)
        events.push({
          key: `clinical_image:${r.id}`,
          type: 'clinical_image',
          at: r.capturedAt,
          workspace: null,
          title: `Clinical photograph: ${r.region}`,
          detail: titleCase(r.imageType),
          ref: { kind: 'clinical_image', id: r.id },
        });
    }

    if (want('follow_up')) {
      const rows = await db.followUp.findMany({
        where: { patientId, status: { not: 'CANCELLED' }, ...(upTo && { createdAt: upTo }) },
        orderBy: { createdAt: 'desc' },
        take,
        select: { id: true, dueDate: true, createdAt: true, purpose: true, status: true, workspace: true },
      });
      for (const r of rows)
        events.push({
          key: `follow_up:${r.id}`,
          type: 'follow_up',
          at: r.createdAt,
          workspace: r.workspace,
          title: `Follow-up due ${r.dueDate.toISOString().slice(0, 10)}`,
          detail: `${r.purpose} · ${titleCase(r.status)}`,
          ref: { kind: 'follow_up', id: r.id },
        });
    }

    if (want('document')) {
      const rows = await db.clinicalDocument.findMany({
        where: { patientId, deletedAt: null, ...(upTo && { createdAt: upTo }) },
        orderBy: { createdAt: 'desc' },
        take,
        select: { id: true, createdAt: true, title: true, source: true },
      });
      for (const r of rows)
        events.push({
          key: `document:${r.id}`,
          type: 'document',
          at: r.createdAt,
          workspace: null,
          title: r.title,
          detail: titleCase(r.source),
          ref: { kind: 'clinical_document', id: r.id },
        });
    }

    const sorted = events
      .filter((e) => before(e, cursor))
      .sort((x, y) => y.at.getTime() - x.at.getTime() || (x.key < y.key ? 1 : x.key > y.key ? -1 : 0));
    const pageItems = sorted.slice(0, query.limit);
    const last = pageItems[pageItems.length - 1];
    return {
      events: pageItems,
      nextCursor: sorted.length > query.limit && last ? encodeCursor(last) : null,
      hiddenCategories: [...new Set(Object.values(CATEGORY))].filter((c) => !allowed.has(c)),
    };
  },
});
