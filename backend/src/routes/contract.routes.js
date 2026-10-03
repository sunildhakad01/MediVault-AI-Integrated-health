const { guardedRouter, policy } = require('../platform/http/policy.ts');
const router = guardedRouter(__filename);

const contractController = require('../controllers/contract.controller');
const { apiLimiter } = require('../middlewares/rateLimit.middleware');

// Retired Hyperledger Fabric gateway (removed in Phase 6). Until then only
// platform administrators may call it: it exposes ledger records directly.
const fabric = policy({ action: 'platform.registries', resource: 'none' });

router.post('/register-doctor', fabric, apiLimiter, contractController.registerDoctor);
router.get('/doctor/:doctorID', fabric, apiLimiter, contractController.getDoctor);
router.post('/register-patient', fabric, apiLimiter, contractController.registerPatient);
router.get('/patient/:patientID', fabric, apiLimiter, contractController.getPatient);
router.get('/patient/:patientID/history', fabric, apiLimiter, contractController.getPatientHistory);
router.post('/prescriptions', fabric, apiLimiter, contractController.issuePrescription);
router.post('/appointments', fabric, apiLimiter, contractController.bookAppointment);
router.get('/get-user-data', fabric, apiLimiter, contractController.getUserData);

module.exports = router;
