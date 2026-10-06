// Precautions & contraindications (brief §7.5): recorded at the assessment, carried as banners
// to every later session and checked against every exercise. The signed checklist becomes the
// patient's current set at that hospital: precautions no longer listed are ended (with who,
// when and why) and new ones added. Nothing is deleted or rewritten (DB trigger).
import type { Prisma, PrismaClient } from '@prisma/client';
import type { PrecautionRecord } from '@medivault/clinical-core/physio';

type Db = PrismaClient | Prisma.TransactionClient;

interface Row {
  type: string;
  weightBearing?: string;
  weightBearingPct?: number;
  region?: string;
  side?: string;
  details?: string;
  until?: string;
}

const keyOf = (r: Row) =>
  JSON.stringify([
    r.type,
    r.weightBearing ?? null,
    r.weightBearingPct ?? null,
    r.region ?? null,
    r.side ?? null,
    r.details ?? null,
    r.until ?? null,
  ]);

export const precautionSelect = {
  id: true,
  type: true,
  weightBearing: true,
  weightBearingPct: true,
  region: true,
  side: true,
  details: true,
  until: true,
  recordedAt: true,
  sourceEncounterId: true,
} as const satisfies Prisma.PhysioPrecautionSelect;

interface Fields {
  type: string;
  weightBearing?: string | null;
  weightBearingPct?: number | null;
  region?: string | null;
  side?: string | null;
  details?: string | null;
  until?: Date | string | null;
}

/** A stored (or checklist) precaution in the clinical-core shape. */
export const asRecord = (p: Fields): PrecautionRecord => {
  const until = p.until instanceof Date ? p.until.toISOString().slice(0, 10) : (p.until ?? undefined);
  return {
    type: p.type as PrecautionRecord['type'],
    ...(p.weightBearing && { weightBearing: p.weightBearing }),
    ...(p.weightBearingPct && { weightBearingPct: p.weightBearingPct }),
    ...(p.region && { region: p.region }),
    ...(p.side && { side: p.side }),
    ...(p.details && { details: p.details }),
    ...(until && { until }),
  };
};

/** Active (not ended) precautions of a patient at a hospital. Lapsed ones are filtered by date later. */
export const activeStored = (db: Db, patientId: string, hospitalId: string) =>
  db.physioPrecaution.findMany({
    where: { patientId, hospitalId, endedAt: null },
    orderBy: { recordedAt: 'asc' },
    select: precautionSelect,
  });

/** The checklist in a set of form values, or null when the field was not recorded. */
export function checklistOf(values: Readonly<Record<string, unknown>>): Row[] | null {
  const list = values['physio.precautions'];
  if (!Array.isArray(list)) return null;
  return (list as Row[]).filter((r) => r.type !== 'NONE');
}

/** Applies a signed checklist: ends what is no longer listed, adds what is new. */
export async function syncPrecautions(
  db: Db,
  e: { id: string; patientId: string; hospitalId: string },
  values: Readonly<Record<string, unknown>>,
  actorUserId: string,
  signedAt: Date,
) {
  const desired = checklistOf(values);
  if (desired === null) return;
  const active = await activeStored(db, e.patientId, e.hospitalId);
  const wanted = new Set(desired.map(keyOf));
  const have = new Set(active.map((a) => keyOf(asRecord(a) as Row)));
  for (const a of active)
    if (!wanted.has(keyOf(asRecord(a) as Row)))
      await db.physioPrecaution.update({
        where: { id: a.id },
        data: {
          endedAt: signedAt,
          endedBy: actorUserId,
          endReason: `Not listed in the assessment signed on ${signedAt.toISOString().slice(0, 10)}`,
        },
      });
  const added = desired.filter((r) => !have.has(keyOf(r)));
  if (added.length)
    await db.physioPrecaution.createMany({
      data: added.map((r) => ({
        hospitalId: e.hospitalId,
        patientId: e.patientId,
        type: r.type,
        weightBearing: r.weightBearing ?? null,
        weightBearingPct: r.weightBearingPct ?? null,
        region: r.region ?? null,
        side: r.side ?? null,
        details: r.details ?? null,
        until: r.until ? new Date(`${r.until}T00:00:00Z`) : null,
        sourceEncounterId: e.id,
        recordedBy: actorUserId,
        recordedAt: signedAt,
      })),
    });
}
