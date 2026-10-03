const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma  = require('../config/prisma');
const logger = require('../utils/logger.util');
const { recordAdmin, adminActorOf } = require('../platform/audit/admin.ts');

// GET /api/admin/announcements
router.get('/', policy({ action: 'account.self', resource: 'none' }), async (req, res) => {
  try {
    const list = await prisma.announcement.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch announcements' });
  }
});

// POST /api/admin/announcements
router.post('/', policy({ action: 'platform.tenants', resource: 'none' }), async (req, res) => {
  try {
    const { title, message, targets, scheduledAt } = req.body;
    if (!title?.trim() || !message?.trim()) return res.status(400).json({ success: false, error: 'Title and message are required' });
    const isScheduled = scheduledAt && new Date(scheduledAt) > new Date();
    const adminId = req.user.userId;
    const announcement = await prisma.announcement.create({
      data: {
        title: title.trim(), message: message.trim(),
        targets: targets || ['all'],
        scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
        sentAt: isScheduled ? null : new Date(),
        status: isScheduled ? 'scheduled' : 'sent',
        createdBy: adminId,
      },
    });
    await recordAdmin(prisma, adminActorOf(req), { action: 'announcement.create', targetType: 'announcement', targetId: announcement.id, after: { title: announcement.title, targets: announcement.targets, status: announcement.status } });
    res.status(201).json({ success: true, data: announcement, message: isScheduled ? 'Announcement scheduled' : 'Announcement sent' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to create announcement' });
  }
});

module.exports = router;
