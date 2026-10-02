const router = require('express').Router();
const prisma = require('../config/prisma');
const { authenticate, authorize } = require('../middlewares/auth.middleware');
const logger = require('../utils/logger.util');

// POST /api/ratings — patient rates a completed appointment (one rating per appointment)
router.post('/', authenticate, authorize('patient'), async (req, res) => {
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
      const agg = await tx.rating.aggregate({
        where: { doctorId: appointment.doctorId },
        _avg: { stars: true }, _count: true,
      });
      await tx.doctor.update({
        where: { id: appointment.doctorId },
        data: { averageRating: Math.round((agg._avg.stars || 0) * 10) / 10, ratingCount: agg._count },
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
router.get('/doctor/:doctorId', async (req, res) => {
  try {
    const doctor = await prisma.doctor.findUnique({
      where: { id: req.params.doctorId },
      select: { id: true, fullName: true, averageRating: true, ratingCount: true },
    });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });

    const reviews = await prisma.rating.findMany({
      where: { doctorId: doctor.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, stars: true, review: true, createdAt: true },
    });
    res.json({ success: true, data: { ...doctor, reviews } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch ratings' });
  }
});

// GET /api/ratings/pending — patient's completed-but-unrated appointments (for rating prompts)
router.get('/pending', authenticate, authorize('patient'), async (req, res) => {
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
