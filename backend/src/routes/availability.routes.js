const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma  = require('../config/prisma');
const logger = require('../utils/logger.util');
const {
  DEFAULT_TIME_ZONE, hhmmToMinutes, isCalendarDate, localDayRange, minutesToHhmm, toDateOnly, zonedToInstant, instantToZoned,
} = require('../platform/time/zoned.ts');

// Only the doctor themself edits their schedule and leave (ownership checked by the policy).
const ownSchedule = policy({ action: 'clinician.schedule', resource: ['doctor', 'params.doctorId'] });

// GET /api/availability/:doctorId
router.get('/:doctorId', policy({ public: 'booking page: weekly hours and leave days of a doctor' }), async (req, res) => {
  try {
    const [schedule, leaves] = await Promise.all([
      prisma.doctorAvailability.findMany({ where: { doctorId: req.params.doctorId }, orderBy: { dayOfWeek: 'asc' } }),
      prisma.doctorLeave.findMany({ where: { doctorId: req.params.doctorId }, orderBy: { leaveDate: 'asc' } }),
    ]);
    res.json({ success: true, data: { schedule, leaves } });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch availability' });
  }
});

// PUT /api/availability/:doctorId — replaces the weekly schedule atomically
router.put('/:doctorId', ownSchedule, async (req, res) => {
  try {
    const { doctorId } = req.params;
    const schedule = Array.isArray(req.body.schedule) ? req.body.schedule : [];
    const doctor = await prisma.doctor.findUnique({ where: { id: doctorId } });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });
    if (doctor.userId !== req.user.userId) return res.status(403).json({ success: false, error: 'Forbidden' });

    // Validate everything before touching the stored schedule.
    if (schedule.length > 7) return res.status(400).json({ success: false, error: 'At most one entry per weekday' });
    const rows = [];
    for (const s of schedule) {
      const startMinute = hhmmToMinutes(s.startTime);
      const endMinute = hhmmToMinutes(s.endTime);
      const dur = Number(s.slotDurationMinutes || 30);
      const max = Number(s.maxPatients || 20);
      if (!Number.isInteger(s.dayOfWeek) || s.dayOfWeek < 0 || s.dayOfWeek > 6 || startMinute === null || endMinute === null
          || endMinute <= startMinute || !Number.isInteger(dur) || dur < 5 || dur > 240 || !Number.isInteger(max) || max < 1) {
        return res.status(400).json({ success: false, error: 'Each entry needs dayOfWeek 0-6, HH:MM start before end, 5-240 min slots' });
      }
      rows.push({ doctorId, dayOfWeek: s.dayOfWeek, isActive: s.isActive !== false, startMinute, endMinute, slotDurationMinutes: dur, maxPatients: max });
    }
    if (new Set(rows.map((r) => r.dayOfWeek)).size !== rows.length) {
      return res.status(400).json({ success: false, error: 'Duplicate weekday in schedule' });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.doctorAvailability.deleteMany({ where: { doctorId } });
      if (rows.length) await tx.doctorAvailability.createMany({ data: rows });
      return tx.doctorAvailability.findMany({ where: { doctorId }, orderBy: { dayOfWeek: 'asc' } });
    });
    res.json({ success: true, data: updated, message: 'Schedule saved' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to save schedule' });
  }
});

// POST /api/availability/:doctorId/leave
router.post('/:doctorId/leave', ownSchedule, async (req, res) => {
  try {
    const { leaveDate, reason } = req.body;
    const day = toDateOnly(leaveDate);
    if (!day) return res.status(400).json({ success: false, error: 'leaveDate must be YYYY-MM-DD' });
    const doctor = await prisma.doctor.findUnique({ where: { id: req.params.doctorId } });
    if (!doctor || doctor.userId !== req.user.userId) return res.status(403).json({ success: false, error: 'Forbidden' });
    const leave = await prisma.doctorLeave.create({ data: { doctorId: req.params.doctorId, leaveDate: day, reason } });
    res.status(201).json({ success: true, data: leave });
  } catch (err) {
    if (err.code === 'P2002') return res.status(409).json({ success: false, error: 'Leave already recorded for that date' });
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to add leave' });
  }
});

// DELETE /api/availability/:doctorId/leave/:leaveId
router.delete('/:doctorId/leave/:leaveId', ownSchedule, async (req, res) => {
  try {
    const doctor = await prisma.doctor.findUnique({ where: { id: req.params.doctorId } });
    if (!doctor || doctor.userId !== req.user.userId) return res.status(403).json({ success: false, error: 'Forbidden' });
    await prisma.doctorLeave.deleteMany({ where: { id: req.params.leaveId, doctorId: req.params.doctorId } });
    res.json({ success: true, message: 'Leave removed' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to remove leave' });
  }
});

// GET /api/availability/:doctorId/slots?date=YYYY-MM-DD — free slots in the hospital's time zone
router.get('/:doctorId/slots', policy({ public: 'booking page: free slots (booked times come from a definer function, no patient data)' }), async (req, res) => {
  try {
    const { date } = req.query;
    if (!isCalendarDate(date)) return res.status(400).json({ success: false, error: 'date query param must be YYYY-MM-DD' });
    const doctor = await prisma.doctor.findUnique({
      where: { id: req.params.doctorId }, select: { id: true, hospital: { select: { timeZone: true } } },
    });
    if (!doctor) return res.status(404).json({ success: false, error: 'Doctor not found' });
    const tz = doctor.hospital?.timeZone || DEFAULT_TIME_ZONE;

    const onLeave = await prisma.doctorLeave.findFirst({ where: { doctorId: doctor.id, leaveDate: toDateOnly(date) } });
    if (onLeave) return res.json({ success: true, data: [], message: 'Doctor on leave' });
    const dayOfWeek = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    const daySchedule = await prisma.doctorAvailability.findFirst({ where: { doctorId: doctor.id, dayOfWeek, isActive: true } });
    if (!daySchedule) return res.json({ success: true, data: [], message: 'Not available' });

    // Appointments are tenant data (RLS): only the booked windows are read, through mv_booked_slots.
    const range = localDayRange(date, tz);
    const booked = await prisma.$queryRaw`SELECT starts_at FROM mv_booked_slots(${doctor.id}, ${range.gte}, ${range.lt})`;
    const taken = new Set(booked.map((a) => instantToZoned(a.starts_at, tz).minutes));
    const now = Date.now();

    const slots = [];
    const dur = daySchedule.slotDurationMinutes;
    for (let m = daySchedule.startMinute; m + dur <= daySchedule.endMinute; m += dur) {
      if (taken.has(m) || zonedToInstant(date, m, tz).getTime() <= now) continue;
      slots.push({ slotStart: minutesToHhmm(m), slotEnd: minutesToHhmm(m + dur) });
    }
    res.json({ success: true, data: slots });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch slots' });
  }
});

module.exports = router;
