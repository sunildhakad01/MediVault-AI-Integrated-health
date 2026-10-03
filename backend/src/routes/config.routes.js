const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma  = require('../config/prisma');

// Reference lists are public (registration and booking forms); changing them is platform administration.
const registries = policy({ action: 'platform.registries', resource: 'none' });
const reference = (what) => policy({ public: `reference data for forms: ${what}` });

// Default specializations and system settings are seeded by prisma/seed.js (npm run prisma:seed).

// ── Specializations ───────────────────────────────────────────────────────────
router.get('/specializations', reference('specializations'), async (req, res) => {
  try {
    const list = await prisma.specialization.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
    res.json({ success: true, data: list });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to fetch' }); }
});

router.post('/specializations', registries, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Name required' });
    const existing = await prisma.specialization.findFirst({ where: { name: name.trim() } });
    if (existing) return res.status(409).json({ success: false, error: 'Already exists' });
    const item = await prisma.specialization.create({ data: { name: name.trim() } });
    res.status(201).json({ success: true, data: item });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to create' }); }
});

router.put('/specializations/:id', registries, async (req, res) => {
  try {
    const data = {};
    if (req.body.name !== undefined) data.name = req.body.name;
    if (req.body.isActive !== undefined) data.isActive = req.body.isActive;
    const item = await prisma.specialization.update({ where: { id: req.params.id }, data });
    res.json({ success: true, data: item });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to update' }); }
});

router.delete('/specializations/:id', registries, async (req, res) => {
  try {
    await prisma.specialization.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ success: true, message: 'Deactivated' });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to deactivate' }); }
});

// ── Departments ───────────────────────────────────────────────────────────────
router.get('/departments', reference('department names'), async (req, res) => {
  try {
    const { hospitalId } = req.query;
    const where = { isActive: true };
    if (hospitalId) where.OR = [{ hospitalId }, { hospitalId: null }];
    const list = await prisma.configDepartment.findMany({ where, orderBy: { name: 'asc' } });
    res.json({ success: true, data: list });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to fetch' }); }
});

router.post('/departments', registries, async (req, res) => {
  try {
    const { name, hospitalId } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Name required' });
    const dept = await prisma.configDepartment.create({ data: { name: name.trim(), hospitalId: hospitalId || null } });
    res.status(201).json({ success: true, data: dept });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to create' }); }
});

router.delete('/departments/:id', registries, async (req, res) => {
  try {
    await prisma.configDepartment.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed' }); }
});

// ── Insurance Providers ───────────────────────────────────────────────────────
router.get('/insurance-providers', reference('insurance providers'), async (req, res) => {
  try {
    const list = await prisma.insuranceProvider.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
    res.json({ success: true, data: list });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to fetch' }); }
});

router.post('/insurance-providers', registries, async (req, res) => {
  try {
    const { name, contactEmail } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Name required' });
    const item = await prisma.insuranceProvider.create({ data: { name: name.trim(), contactEmail } });
    res.status(201).json({ success: true, data: item });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to create' }); }
});

router.delete('/insurance-providers/:id', registries, async (req, res) => {
  try {
    await prisma.insuranceProvider.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed' }); }
});

// ── System Config ─────────────────────────────────────────────────────────────
router.get('/system', policy({ action: 'platform.read', resource: 'none' }), async (req, res) => {
  try {
    const configs = await prisma.systemConfig.findMany();
    const obj = {};
    configs.forEach(c => { obj[c.key] = c.value; });
    res.json({ success: true, data: obj });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to fetch' }); }
});

router.put('/system', policy({ action: 'platform.tenants', resource: 'none' }), async (req, res) => {
  try {
    const { key, value } = req.body;
    if (!key || value === undefined) return res.status(400).json({ success: false, error: 'key and value required' });
    // The editor is the signed-in actor, never a client-supplied name.
    await prisma.systemConfig.upsert({ where: { key }, create: { key, value: String(value), updatedBy: req.user.userId }, update: { value: String(value), updatedBy: req.user.userId } });
    res.json({ success: true, message: 'Config updated' });
  } catch (err) { res.status(500).json({ success: false, error: 'Failed to update' }); }
});

module.exports = router;
