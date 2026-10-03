// /api/v1/ratings — a patient rates a completed appointment once; the public sees
// a doctor's average and anonymous review text (never the reviewer).
import { z } from 'zod';
import { guardedRouter } from '../../platform/http/policy.ts';
import { Id, Iso, route } from '../../platform/http/route.ts';
import { badRequest, conflict, notFound } from '../../platform/http/errors.ts';

export const ratingsRouter = guardedRouter('backend/src/modules/ratings/routes.ts');

const Rating = z.object({
  id: z.string(),
  appointmentId: z.string(),
  doctorId: z.string(),
  stars: z.number().int(),
  review: z.string().nullable(),
  createdAt: Iso,
});

route(ratingsRouter, {
  method: 'POST',
  path: '/',
  summary: 'Rate a completed appointment (once)',
  action: 'self.write',
  resource: ['appointment', 'body.appointmentId'],
  body: z.strictObject({
    appointmentId: Id,
    stars: z.number().int().min(1).max(5),
    review: z.string().trim().max(2000).optional(),
  }),
  response: Rating,
  handler: async ({ db, actor, body }) => {
    const appointment = await db.appointment.findUnique({
      where: { id: body.appointmentId },
      select: { id: true, patientId: true, doctorId: true, hospitalId: true, status: true },
    });
    if (!appointment || appointment.patientId !== actor?.patientId) throw notFound('Appointment');
    if (appointment.status !== 'completed') throw badRequest('You can rate only after the consultation is completed');
    if (await db.rating.findUnique({ where: { appointmentId: appointment.id }, select: { id: true } }))
      throw conflict('ALREADY_RATED', 'You have already rated this appointment');

    const rating = await db.rating.create({
      data: {
        patientId: appointment.patientId,
        doctorId: appointment.doctorId,
        hospitalId: appointment.hospitalId,
        appointmentId: appointment.id,
        stars: body.stars,
        review: body.review || null,
      },
      select: { id: true, appointmentId: true, doctorId: true, stars: true, review: true, createdAt: true },
    });
    // Other patients' ratings are invisible here (RLS), so the average is updated
    // incrementally — in one statement, so concurrent ratings cannot lose an update.
    await db.$executeRaw`
      UPDATE doctors SET
        "averageRating" = ROUND((("averageRating" * "ratingCount" + ${body.stars}) / ("ratingCount" + 1))::numeric, 2),
        "ratingCount" = "ratingCount" + 1
      WHERE id = ${appointment.doctorId}`;
    return rating;
  },
});

route(ratingsRouter, {
  method: 'GET',
  path: '/doctor/:doctorId',
  summary: 'A doctor’s average rating and recent anonymous reviews',
  public: 'doctor profile page: average rating and anonymous review text',
  rateLimit: 'search',
  params: z.strictObject({ doctorId: Id }),
  response: z.object({
    id: z.string(),
    fullName: z.string(),
    averageRating: z.number(),
    ratingCount: z.number().int(),
    reviews: z.array(z.object({ stars: z.number().int(), review: z.string().nullable(), createdAt: Iso })),
  }),
  handler: async ({ db, params }) => {
    const doctor = await db.doctor.findUnique({
      where: { id: params.doctorId },
      select: { id: true, fullName: true, averageRating: true, ratingCount: true },
    });
    if (!doctor) throw notFound('Doctor');
    const reviews = await db.$queryRaw<Array<{ stars: number; review: string | null; createdAt: Date }>>`
      SELECT stars, review, created_at AS "createdAt" FROM mv_public_reviews(${doctor.id}, 20)`;
    return { ...doctor, reviews };
  },
});

route(ratingsRouter, {
  method: 'GET',
  path: '/pending',
  summary: 'The patient’s completed appointments not yet rated',
  action: 'self.read',
  resource: 'self',
  response: z.array(
    z.object({
      id: z.string(),
      startsAt: Iso,
      doctor: z.object({ id: z.string(), fullName: z.string(), specialization: z.string().nullable() }),
    }),
  ),
  handler: ({ db, actor }) =>
    db.appointment.findMany({
      where: { patientId: actor?.patientId as string, status: 'completed', rating: null },
      orderBy: { startsAt: 'desc' },
      take: 10,
      select: { id: true, startsAt: true, doctor: { select: { id: true, fullName: true, specialization: true } } },
    }),
});
