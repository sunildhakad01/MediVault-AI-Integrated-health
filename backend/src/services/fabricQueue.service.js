const cron = require('node-cron');
const { randomUUID } = require('crypto');
const prisma = require('../config/prisma');
const { submitTransactionTo } = require('../config/fabric');
const logger = require('../utils/logger.util');

const FABRIC_USER = () => process.env.FABRIC_USER_ID || 'admin@hospital1.medivault.local';

const MAX_RETRIES = 5;
// Seconds to wait before attempt N+1 (spec: 30 → 60 → 120 → 240 → 480)
const BACKOFF_SECONDS = [30, 60, 120, 240, 480];

/**
 * Translate a logical event (what routes/services emit) into the concrete
 * chaincode call that is actually deployed on medicalrecords-channel:
 *   consent    → GrantConsent / RevokeConsent / CheckConsent / QueryConsent
 *   audit      → LogAction / QueryAudit
 *   healthcare → AddDoctor / RegisterPatient / IssuePrescription / BookAppointment / …
 * Anything without a first-class mapping is recorded as a generic audit
 * LogAction — these events ARE audit entries semantically.
 */
const adaptCall = ({ functionName, args = [], initiatedById = 'system' }) => {
  const a = args.map(String);

  switch (functionName) {
    case 'recordConsent': {
      // [patientId, consentType, grantedTo, timestamp, revoked]
      const [patientId, consentType, grantedTo, , revoked] = a;
      const consentId = `${patientId}_${grantedTo}_${consentType}`;
      return revoked === 'true'
        ? { chaincode: 'consent', fn: 'RevokeConsent', args: [consentId] }
        : { chaincode: 'consent', fn: 'GrantConsent', args: [consentId, patientId, grantedTo, consentType, '3650'] };
    }
    // Already using real contract names — pass straight through
    case 'GrantConsent': case 'RevokeConsent':
      return { chaincode: 'consent', fn: functionName, args: a };
    case 'LogAction':
      return { chaincode: 'audit', fn: 'LogAction', args: a.slice(0, 6) };
    case 'IssuePrescription': case 'BookAppointment': case 'UpdateAppointmentStatus':
    case 'AddDoctor': case 'ApproveDoctor': case 'RegisterPatient':
      return { chaincode: 'healthcare', fn: functionName, args: a };
    default:
      // Generic audit record: LogAction(auditID, actorID, action, resourceID, resourceType, details)
      return {
        chaincode: 'audit', fn: 'LogAction',
        args: [randomUUID(), String(initiatedById), functionName, a[0] || '', 'event', JSON.stringify(a).slice(0, 2000)],
      };
  }
};

const submitFabric = async ({ functionName, args = [], initiatedById, initiatedByRole, channel, chaincode }) => {
  const channelName   = channel   || process.env.FABRIC_CHANNEL_NAME   || 'medicalrecords-channel';
  const chaincodeName = chaincode || process.env.FABRIC_CHAINCODE_NAME || 'healthcare';

  try {
    const call = adaptCall({ functionName, args, initiatedById });
    const result = await submitTransactionTo(FABRIC_USER(), call.chaincode, call.fn, ...call.args);
    logger.info(`Fabric TX success: ${functionName} → ${call.chaincode}.${call.fn}`);
    return { success: true, txId: result };
  } catch (err) {
    logger.error(`Fabric TX failed (${functionName}): ${err.message} — queuing for retry`);
    try {
      await prisma.fabricPendingQueue.create({
        data: {
          channel: channelName, chaincode: chaincodeName,
          functionName, args,
          initiatedById: initiatedById || 'system',
          initiatedByRole: initiatedByRole || 'system',
          lastError: err.message, lastAttemptedAt: new Date(),
        },
      });
    } catch (qErr) {
      logger.error(`Failed to queue Fabric TX: ${qErr.message}`);
    }
    return { success: false, error: err.message };
  }
};

/** Alert every Super Admin that a queued Fabric write permanently failed. */
const alertAdminsOfFinalFailure = async (item, lastError) => {
  try {
    const { notify } = require('./notification.service');
    const admins = await prisma.user.findMany({ where: { role: { in: ['platform_admin', 'super_admin'] }, isActive: true } });
    for (const admin of admins) {
      await notify({
        userId: admin.userId, userType: 'admin', type: 'fabric_failure',
        title: 'Blockchain write permanently failed',
        message: `Fabric TX ${item.functionName} (queue id ${item.id}) failed after ${MAX_RETRIES} retries: ${lastError}`,
        metadata: { queueId: item.id, functionName: item.functionName, channel: item.channel },
        email: admin.email, sendEmailFlag: !!admin.email,
        emailSubject: '[MediVault ALERT] Fabric transaction permanently failed',
      });
    }
    logger.error(`Fabric queue item ${item.id} (${item.functionName}) permanently failed — ${admins.length} admin(s) alerted`);
  } catch (err) {
    logger.error(`Failed to alert admins of Fabric failure: ${err.message}`);
  }
};

const retryPending = async () => {
  try {
    const pending = await prisma.fabricPendingQueue.findMany({ where: { status: 'pending' }, take: 50 });
    const now = Date.now();

    for (const item of pending) {
      // Exponential backoff: wait BACKOFF_SECONDS[retryCount] since last attempt
      const waitSec = BACKOFF_SECONDS[Math.min(item.retryCount, BACKOFF_SECONDS.length - 1)];
      if (item.lastAttemptedAt && now - new Date(item.lastAttemptedAt).getTime() < waitSec * 1000) continue;

      try {
        const call = adaptCall(item);
        await submitTransactionTo(FABRIC_USER(), call.chaincode, call.fn, ...call.args);
        await prisma.fabricPendingQueue.update({ where: { id: item.id }, data: { status: 'completed' } });
        logger.info(`Fabric retry success: ${item.functionName} → ${call.chaincode}.${call.fn} (id: ${item.id})`);
      } catch (err) {
        const newCount = item.retryCount + 1;
        const failed = newCount >= MAX_RETRIES;
        await prisma.fabricPendingQueue.update({
          where: { id: item.id },
          data: {
            retryCount: newCount, lastError: err.message, lastAttemptedAt: new Date(),
            ...(failed ? { status: 'failed' } : {}),
          },
        });
        if (failed) await alertAdminsOfFinalFailure(item, err.message);
      }
    }
  } catch (err) {
    logger.error(`Fabric retry batch failed: ${err.message}`);
  }
};

/** Drain the queue every 30s; backoff gating above spaces individual items. */
const startFabricQueueWorker = () => {
  cron.schedule('*/30 * * * * *', () => retryPending());
  logger.info('[FabricQueue] Retry worker started (every 30s, backoff 30→480s, max 5 retries)');
};

module.exports = { submitFabric, retryPending, startFabricQueueWorker };
