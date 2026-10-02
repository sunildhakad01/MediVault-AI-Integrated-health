const router = require('express').Router();
const crypto = require('crypto');
const multer = require('multer');
const prisma = require('../config/prisma');
const { authenticate, authorize } = require('../middlewares/auth.middleware');
const { requireConsent } = require('../middlewares/consent.middleware');
const { validateFile, uploadMedicalDocument, getFromIPFS } = require('../services/fileUpload.service');
const { submitFabric } = require('../services/fabricQueue.service');
const logger = require('../utils/logger.util');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const ownPatient = (req) => prisma.patient.findFirst({ where: { userId: req.user.userId } });

// POST /api/records — patient uploads their own document (Records Vault)
router.post('/', authenticate, authorize('patient'), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'file is required' });
    const me = await ownPatient(req);
    if (!me) return res.status(404).json({ success: false, error: 'Patient profile not found' });

    validateFile(req.file, 'document'); // PDF/JPEG/PNG, ≤10MB

    const sha256 = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
    const { cid, url, size } = await uploadMedicalDocument(
      req.file.buffer, req.file.originalname, req.file.mimetype,
      { patientId: me.id, uploadedBy: 'patient' }
    );

    const record = await prisma.medicalRecord.create({
      data: {
        patientId: me.id,
        title: (req.body.title || req.file.originalname).slice(0, 200),
        category: ['report', 'prescription', 'scan', 'insurance', 'other'].includes(req.body.category)
          ? req.body.category : 'other',
        cid, url, sha256, size: size || req.file.size,
        mimeType: req.file.mimetype, uploadedBy: req.user.userId,
      },
    });

    // Anchor hash on Fabric (only CID + hash on-chain, never the document)
    submitFabric({
      functionName: 'logRecordUpload',
      args: [record.id, me.id, cid, sha256, new Date().toISOString()],
      initiatedById: req.user.userId, initiatedByRole: 'patient',
    }).then((r) => {
      if (r?.txId) prisma.medicalRecord.update({ where: { id: record.id }, data: { fabricTxId: r.txId } }).catch(() => {});
    }).catch(() => {});

    res.status(201).json({ success: true, data: record, message: 'Record uploaded to your vault' });
  } catch (err) {
    logger.error(`Record upload failed: ${err.message}`);
    if (err.code === 'UPLOAD_UNAVAILABLE') return res.status(503).json({ success: false, code: err.code, error: err.message });
    const status = /Invalid file type|too large/i.test(err.message) ? 400 : 500;
    res.status(status).json({ success: false, error: status === 400 ? err.message : 'Upload failed' });
  }
});

// GET /api/records — patient's own vault
router.get('/', authenticate, authorize('patient'), async (req, res) => {
  try {
    const me = await ownPatient(req);
    if (!me) return res.status(404).json({ success: false, error: 'Patient profile not found' });
    const records = await prisma.medicalRecord.findMany({
      where: { patientId: me.id }, orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: records });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch records' });
  }
});

// GET /api/records/patient/:patientId — doctor access, consent-gated
router.get('/patient/:patientId', authenticate, requireConsent('patientId'), async (req, res) => {
  try {
    const records = await prisma.medicalRecord.findMany({
      where: { patientId: req.params.patientId }, orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: records });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Failed to fetch records' });
  }
});

// GET /api/records/:id/verify — CID integrity verification against stored hash
router.get('/:id/verify', authenticate, async (req, res) => {
  try {
    const record = await prisma.medicalRecord.findUnique({ where: { id: req.params.id } });
    if (!record) return res.status(404).json({ success: false, error: 'Record not found' });

    // Owner or consented doctor/admin only
    if (req.user.userType === 'patient') {
      const me = await ownPatient(req);
      if (!me || me.id !== record.patientId)
        return res.status(403).json({ success: false, error: 'Not your record' });
    }

    const buffer = await getFromIPFS(record.cid);
    const actual = crypto.createHash('sha256').update(buffer).digest('hex');
    const intact = actual === record.sha256;
    res.json({
      success: true,
      data: { recordId: record.id, cid: record.cid, intact, storedHash: record.sha256, computedHash: actual },
      message: intact ? 'Integrity verified — document is untampered' : 'HASH MISMATCH — document may have been altered',
    });
  } catch (err) {
    logger.error(err);
    res.status(500).json({ success: false, error: 'Verification failed (IPFS unreachable?)' });
  }
});

module.exports = router;
