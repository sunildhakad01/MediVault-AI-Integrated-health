const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma = require('../config/prisma');
const logger = require('../utils/logger.util');

// POST /api/ratings — patient rates a completed appointment (one rating per appointment)
router.post('/', policy({ action: 'self.write', resource: ['appointment', 'body.appointmentId'] }), async (req, res) => {
  try {
    const { appointmentId, stars, review } = req.body;
    const starsNum = parseInt(stars, 10);
    if (!appointmentId || !starsNum || starsNum < 1 || starsNum > 5)
      return res.status(400).json({ success: false, error: 'appointmentId and stars (1-5) required' });

    const me = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!me) return res.status(404).json({ success: false, error: 'Patient profile not found' });

    const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId } });
    if (!appointment || appointment.patientId !== me.id)
      return res.status(404).json({ success: false, error: 'Appointment not found' });
    if (appointment.status !== 'completed')
      return res.status(400).json({ success: false, error: 'You can rate only after the consultation is completed' });

    const existing = await prisma.rating.findUnique({ where: { appointmentId } });
    if (existing) return res.status(409).json({ success: false, error: 'You have already rated this appointment' });

    const rating = await prisma.$transaction(async (tx) => {
      const created = await tx.rating.create({
        data: {
          patientId: me.id, doctorId: appointment.doctorId, appointmentId, hospitalId: appointment.hospitalId,
          stars: starsNum, review: review ? String(review).slice(0, 2000) : null,
        },
      });
      // Other patients' ratings are not visible here (RLS), so the doctor's
      // average is updated incrementally from the doctor row.
      const doctor = await tx.doctor.findUnique({ where: { id: appointment.doctorId }, select: { averageRating: true, ratingCount: true } });
      const count = (doctor?.ratingCount || 0) + 1;
      const average = ((doctor?.averageRating || 0) * (count - 1) + starsNum) / count;
      await tx.doctor.update({
        where: { id: appointment.doctorId },
        data: { averageRating: Math.round(average * 10) / 10, ratingCount: count },
      });
      return created;
    });

    res.status(201).json({ success: true, data: rating, message: 'Thank you for your feedback' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to submit rating' });
  }
});

// GET /api/ratings/doctor/:doctorId — public aggregate + recent reviews
router.get('/doctor/:doctorId', policy({ public: 'doctor profile page: average rating and anonymous review text' }), async (req, res) => {
  try {
    const doctor = await prisma.doctor.findUnique({
      where: { id: req.params.doctorId },
      select: { id: true, fullName: true, averageRating: true, ratingCount: true },
    });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });

    // Review text only, never the reviewer (definer function; ratings are RLS-protected).
    const rows = await prisma.$queryRaw`SELECT stars, review, created_at AS "createdAt" FROM mv_public_reviews(${doctor.id}, 20)`;
    const reviews = rows.map((r, i) => ({ id: `review-${i + 1}`, ...r }));
    res.json({ success: true, data: { ...doctor, reviews } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch ratings' });
  }
});

// GET /api/ratings/pending — patient's completed-but-unrated appointments (for rating prompts)
router.get('/pending', policy({ action: 'self.read', resource: 'self' }), async (req, res) => {
  try {
    const me = await prisma.patient.findFirst({ where: { userId: req.user.userId } });
    if (!me) return res.status(404).json({ success: false, error: 'Patient profile not found' });

    const appointments = await prisma.appointment.findMany({
      where: { patientId: me.id, status: 'completed', rating: null },
      orderBy: { updatedAt: 'desc' },
      take: 10,
      include: { doctor: { select: { id: true, fullName: true, specialization: true } } },
    });
    res.json({ success: true, data: appointments });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch pending ratings' });
  }
});

module.exports = router;
