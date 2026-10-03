const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);
const prisma = require('../config/prisma');
const logger = require('../utils/logger.util');

const CLAIM_STATUSES = ['draft', 'submitted', 'in_review', 'approved', 'partially_approved', 'rejected', 'settled'];
const { rupeesToPaise } = require('../platform/money/paise.ts');

// Tenant-bound: only staff/admins of :hospitalId (was role-only, N-17).

// ── Insurance / TPA claims ────────────────────────────────────────────────────

// GET /api/claims/:hospitalId
router.get('/claims/:hospitalId', policy({ action: 'billing.read', resource: ['hospital', 'params.hospitalId'] }), async (req, res) => {
  try {
    const where = { hospitalId: req.params.hospitalId };
    if (req.query.status && CLAIM_STATUSES.includes(req.query.status)) where.status = req.query.status;
    const claims = await prisma.insuranceClaim.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 });
    res.json({ success: true, data: claims });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch claims' });
  }
});

// POST /api/claims/:hospitalId
router.post('/claims/:hospitalId', policy({ action: 'billing.write', resource: ['hospital', 'params.hospitalId'] }), async (req, res) => {
  try {
    const { tpaName, policyNumber, claimAmount, patientId, invoiceId, remarks } = req.body;
    const claimAmountPaise = rupeesToPaise(claimAmount);
    if (!tpaName || !policyNumber || !claimAmountPaise)
      return res.status(400).json({ success: false, error: 'tpaName, policyNumber and a positive claimAmount are required' });

    const claim = await prisma.insuranceClaim.create({
      data: {
        hospitalId: req.params.hospitalId,
        tpaName: String(tpaName).slice(0, 120), policyNumber: String(policyNumber).slice(0, 60),
        claimAmountPaise,
        patientId: patientId || null, invoiceId: invoiceId || null,
        remarks: remarks ? String(remarks).slice(0, 1000) : null,
      },
    });
    res.status(201).json({ success: true, data: claim });
  } catch (err) {
    logger.error(err);
    const msg = err.code === 'P2002' ? 'A claim already exists for this invoice' : 'Failed to create claim';
    res.status(err.code === 'P2002' ? 409 : 500).json({ success: false, error: msg });
  }
});

// PUT /api/claims/:hospitalId/:id — status transitions + amounts
router.put('/claims/:hospitalId/:id', policy({ action: 'billing.write', resource: ['insurance_claim', 'params.id'] }), async (req, res) => {
  try {
    const claim = await prisma.insuranceClaim.findUnique({ where: { id: req.params.id } });
    if (!claim || claim.hospitalId !== req.params.hospitalId)
      return res.status(404).json({ success: false, error: 'Claim not found' });

    const { status, approvedAmount, remarks } = req.body;
    if (status && !CLAIM_STATUSES.includes(status))
      return res.status(400).json({ success: false, error: `status must be one of: ${CLAIM_STATUSES.join(', ')}` });

    const data = {};
    if (status) {
      data.status = status;
      if (status === 'submitted' && !claim.submittedAt) data.submittedAt = new Date();
      if (status === 'settled') data.settledAt = new Date();
    }
    if (approvedAmount !== undefined) {
      data.approvedAmountPaise = rupeesToPaise(approvedAmount);
      if (data.approvedAmountPaise === null) return res.status(400).json({ success: false, error: 'approvedAmount must be a non-negative amount' });
    }
    if (remarks !== undefined) data.remarks = String(remarks).slice(0, 1000);

    const updated = await prisma.insuranceClaim.update({ where: { id: claim.id }, data });
    res.json({ success: true, data: updated });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to update claim' });
  }
});

// ── Pharmacy inventory ────────────────────────────────────────────────────────

// GET /api/pharmacy/:hospitalId — list, low-stock flag included
router.get('/pharmacy/:hospitalId', policy({ action: 'pharmacy.read', resource: ['hospital', 'params.hospitalId'] }), async (req, res) => {
  try {
    const items = await prisma.pharmacyItem.findMany({
      where: { hospitalId: req.params.hospitalId, deletedAt: null }, orderBy: { name: 'asc' }, take: 500,
    });
    const data = items.map((i) => ({
      ...i,
      lowStock: i.quantity <= i.reorderLevel,
      expiringSoon: i.expiryDate ? new Date(i.expiryDate) < new Date(Date.now() + 60 * 24 * 3600 * 1000) : false,
    }));
    res.json({ success: true, data });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch inventory' });
  }
});

// POST /api/pharmacy/:hospitalId
router.post('/pharmacy/:hospitalId', policy({ action: 'pharmacy.write', resource: ['hospital', 'params.hospitalId'] }), async (req, res) => {
  try {
    const { name, category, batchNumber, expiryDate, quantity, reorderLevel, unitPrice } = req.body;
    if (!name) return res.status(400).json({ success: false, error: 'name is required' });
    const item = await prisma.pharmacyItem.create({
      data: {
        hospitalId: req.params.hospitalId, name: String(name).slice(0, 200),
        category: ['medicine', 'consumable', 'equipment'].includes(category) ? category : 'medicine',
        batchNumber: batchNumber || null,
        expiryDate: expiryDate ? new Date(expiryDate) : null,
        quantity: parseInt(quantity) || 0,
        reorderLevel: parseInt(reorderLevel) || 10,
        unitPricePaise: rupeesToPaise(unitPrice ?? 0) ?? 0,
      },
    });
    res.status(201).json({ success: true, data: item });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to add item' });
  }
});

// PUT /api/pharmacy/:hospitalId/:id — update stock/details
router.put('/pharmacy/:hospitalId/:id', policy({ action: 'pharmacy.write', resource: ['pharmacy_item', 'params.id'] }), async (req, res) => {
  try {
    const item = await prisma.pharmacyItem.findUnique({ where: { id: req.params.id } });
    if (!item || item.hospitalId !== req.params.hospitalId)
      return res.status(404).json({ success: false, error: 'Item not found' });

    const allowed = ['name', 'category', 'batchNumber', 'quantity', 'reorderLevel'];
    const data = {};
    for (const f of allowed) if (req.body[f] !== undefined) data[f] = req.body[f];
    if (data.quantity !== undefined) data.quantity = parseInt(data.quantity) || 0;
    if (data.reorderLevel !== undefined) data.reorderLevel = parseInt(data.reorderLevel) || 0;
    if (req.body.unitPrice !== undefined) {
      data.unitPricePaise = rupeesToPaise(req.body.unitPrice);
      if (data.unitPricePaise === null) return res.status(400).json({ success: false, error: 'unitPrice must be a non-negative amount' });
    }
    if (req.body.expiryDate !== undefined) data.expiryDate = req.body.expiryDate ? new Date(req.body.expiryDate) : null;

    const updated = await prisma.pharmacyItem.update({ where: { id: item.id }, data });
    res.json({ success: true, data: updated });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to update item' });
  }
});

// DELETE /api/pharmacy/:hospitalId/:id
router.delete('/pharmacy/:hospitalId/:id', policy({ action: 'pharmacy.write', resource: ['pharmacy_item', 'params.id'] }), async (req, res) => {
  try {
    const item = await prisma.pharmacyItem.findUnique({ where: { id: req.params.id } });
    if (!item || item.hospitalId !== req.params.hospitalId)
      return res.status(404).json({ success: false, error: 'Item not found' });
    // Inventory history is kept (stock reconciliation): soft delete only.
    await prisma.pharmacyItem.update({
      where: { id: item.id },
      data: { deletedAt: new Date(), deletedBy: req.user.userId, deleteReason: String(req.body?.reason || 'Removed from inventory').slice(0, 500), version: { increment: 1 } },
    });
    res.json({ success: true, message: 'Item removed' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to delete item' });
  }
});

module.exports = router;
