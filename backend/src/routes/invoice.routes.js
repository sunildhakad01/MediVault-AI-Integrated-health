const router = require('express').Router();
const prisma = require('../config/prisma');
const { authenticate, authorize } = require('../middlewares/auth.middleware');
const { notify } = require('../services/notification.service');
const logger = require('../utils/logger.util');
const { formatInr, gstPaise, paiseToRupees, rupeesToPaise } = require('../platform/money/paise.ts');

// POST /api/invoices — totals in integer paise; GST serial per hospital per financial year
router.post('/', authenticate, async (req, res) => {
  try {
    const { patientId, doctorId, appointmentId, lineItems, gstPercent } = req.body;
    if (!patientId || !doctorId || !Array.isArray(lineItems) || !lineItems.length || lineItems.length > 200) {
      return res.status(400).json({ success: false, error: 'patientId, doctorId and 1-200 lineItems are required' });
    }
    const gstRateBp = rupeesToPaise(gstPercent ?? 18); // 18 -> 1800 basis points
    if (gstRateBp === null || gstRateBp > 10000) return res.status(400).json({ success: false, error: 'gstPercent must be 0-100' });
    const items = [];
    for (const item of lineItems) {
      const amountPaise = rupeesToPaise(item?.amount);
      if (amountPaise === null || typeof item.service !== 'string' || !item.service.trim()) {
        return res.status(400).json({ success: false, error: 'Each line item needs a service name and a non-negative amount' });
      }
      items.push({ service: item.service.trim().slice(0, 200), qty: Number(item.qty) || 1, amountPaise });
    }
    const subtotalPaise = items.reduce((sum, i) => sum + i.amountPaise, 0);
    const gstAmountPaise = gstPaise(subtotalPaise, gstRateBp);
    const totalPaise = subtotalPaise + gstAmountPaise;

    // The tenant comes from the doctor, never from the request.
    const doctor = await prisma.doctor.findUnique({ where: { id: doctorId }, select: { hospitalId: true, hospital: { select: { gstin: true } } } });
    if (!doctor?.hospitalId) return res.status(409).json({ success: false, error: 'Doctor is not attached to a hospital' });

    const invoice = await prisma.$transaction(async (tx) => {
      const [{ invoiceNumber, financialYear }] = await tx.$queryRaw`
        SELECT mv_next_invoice_number(${doctor.hospitalId}, now()) AS "invoiceNumber",
               mv_financial_year(now(), (SELECT "timeZone" FROM "hospitals" WHERE "id" = ${doctor.hospitalId})) AS "financialYear"`;
      return tx.invoice.create({
        data: {
          patientId, doctorId, hospitalId: doctor.hospitalId, appointmentId: appointmentId || null,
          invoiceNumber, financialYear, lineItems: items, subtotalPaise, gstRateBp, gstAmountPaise, totalPaise,
          currency: 'INR', status: 'sent', gstin: doctor.hospital?.gstin || null,
        },
      });
    });

    const patient = await prisma.patient.findUnique({ where: { id: patientId } });
    if (patient?.userId) {
      notify({
        userId: patient.userId, userType: 'patient', type: 'payment',
        title: 'Invoice Generated',
        message: `Invoice ${invoice.invoiceNumber} for ${formatInr(totalPaise)} is ready. Please complete payment.`,
      }).catch((e) => logger.warn(`Invoice notification failed: ${e.message}`));
    }

    res.status(201).json({ success: true, data: invoice });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to create invoice' });
  }
});

// GET /api/invoices/admin/revenue — must be before /:id
router.get('/admin/revenue', authenticate, authorize('admin'), async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - 7);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

    const [todayAgg, weekAgg, monthAgg, failedPayments] = await Promise.all([
      prisma.invoice.aggregate({ _sum: { totalPaise: true }, where: { status: 'paid', paidAt: { gte: today } } }),
      prisma.invoice.aggregate({ _sum: { totalPaise: true }, where: { status: 'paid', paidAt: { gte: weekStart } } }),
      prisma.invoice.aggregate({ _sum: { totalPaise: true }, where: { status: 'paid', paidAt: { gte: monthStart } } }),
      prisma.invoice.findMany({
        where: { status: 'failed' },
        select: { id: true, invoiceNumber: true, patientId: true, totalPaise: true, createdAt: true },
        take: 20,
      }),
    ]);

    res.json({
      success: true,
      data: {
        todayRevenue:  paiseToRupees(todayAgg._sum.totalPaise || 0),
        weekRevenue:   paiseToRupees(weekAgg._sum.totalPaise || 0),
        monthRevenue:  paiseToRupees(monthAgg._sum.totalPaise || 0),
        failedPayments,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch revenue data' });
  }
});

// GET /api/invoices/:id
router.get('/:id', authenticate, async (req, res) => {
  try {
    const invoice = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!invoice) return res.status(404).json({ success: false, error: 'Invoice not found' });
    res.json({ success: true, data: invoice });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch invoice' });
  }
});

// PUT /api/invoices/:id/pay
router.put('/:id/pay', authenticate, async (req, res) => {
  try {
    const { paymentMethod, paymentReference, upiRef } = req.body;
    const existing = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, error: 'Invoice not found' });
    if (existing.status === 'paid') return res.status(400).json({ success: false, error: 'Invoice already paid' });

    const paidAt = new Date();
    const invoice = await prisma.invoice.update({
      where: { id: req.params.id },
      data: { status: 'paid', paymentMethod: paymentMethod || 'unknown', paymentReference: paymentReference || null, upiRef: upiRef || null, paidAt },
    });

    const patient = await prisma.patient.findUnique({ where: { id: invoice.patientId } });
    if (patient) {
      const istTime = paidAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
      notify({
        userId: patient.userId, userType: 'patient', type: 'payment',
        title: 'Payment Confirmed',
        message: `Payment of ₹${parseFloat(invoice.totalAmount).toLocaleString('en-IN')} confirmed. Ref: ${paymentReference || invoice.id}. ${istTime} IST`,
        sendEmailFlag: true, email: patient.email,
        emailSubject: 'Payment Confirmation – MediVault',
      }).catch(() => {});
    }

    res.json({ success: true, data: invoice, message: 'Payment recorded' });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to record payment' });
  }
});

module.exports = router;
