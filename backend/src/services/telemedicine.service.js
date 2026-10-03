const { Server } = require('socket.io');
const prisma = require('../config/prisma');
const { SESSION_COOKIE, readCookie } = require('../platform/auth/http.ts');
const { legacyUserType } = require('../platform/auth/policy.ts');
const { resolveSession } = require('../platform/auth/sessions.ts');
const { submitFabric } = require('./fabricQueue.service');
const logger = require('../utils/logger.util');

// In-memory session state per appointment room (single-node deployment).
// { [appointmentId]: { patientSocketId, doctorSocketId, admitted, startedAt } }
const rooms = new Map();

const room = (appointmentId) => {
  if (!rooms.has(appointmentId)) rooms.set(appointmentId, { admitted: false });
  return rooms.get(appointmentId);
};

/**
 * Resolve the caller's role for this appointment: 'doctor' | 'patient' | null.
 */
const resolveParticipant = async (user, appointmentId) => {
  if (typeof appointmentId !== 'string' || appointmentId.length > 100) return { appointment: null, role: null };
  // Appointments are RLS-protected: read with the caller's own context (their
  // patient row, or their active hospital), exactly as an HTTP request would.
  const patient = await prisma.patient.findUnique({ where: { userId: user.userId }, select: { id: true } });
  const ctx = { userId: user.userId, role: user.role, patientId: patient?.id ?? null, hospitalId: user.activeHospitalId ?? null };
  const appointment = await prisma.$withContext(ctx, (tx) => tx.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      patient: { select: { userId: true, fullName: true } },
      doctor: { select: { userId: true, fullName: true } },
    },
  }));
  if (!appointment) return { appointment: null, role: null };
  if (appointment.doctor?.userId === user.userId) return { appointment, role: 'doctor' };
  if (appointment.patient?.userId === user.userId) return { appointment, role: 'patient' };
  return { appointment, role: null };
};

const auditSession = (appointmentId, appointment, action, userId) => {
  submitFabric({
    channel: 'audit', chaincode: 'audit', functionName: 'logAccess',
    args: [userId, appointment?.patientId || '', `telemedicine_${action}`, appointmentId, new Date().toISOString()],
    initiatedById: userId, initiatedByRole: 'system',
  }).catch((err) => logger.warn(`telemedicine audit not queued: ${err.message}`));
};

const sessionUser = async (socket) => {
  const token = readCookie({ headers: socket.handshake.headers }, SESSION_COOKIE);
  const result = await resolveSession(prisma, token, true);
  if (!result.ok || result.session.stage !== 'ACTIVE' || result.locked) return null;
  const { userId, role, id, activeHospitalId } = result.session;
  return { userId, role, userType: legacyUserType(role), sessionId: id, activeHospitalId };
};

const initTelemedicine = (httpServer) => {
  const io = new Server(httpServer, {
    path: '/telemed',
    cors: { origin: process.env.FRONTEND_URL || 'http://localhost:3000', credentials: true },
  });

  // Same session cookie as HTTP (brief §3.3), checked at the handshake and
  // again on every room join so a revoked or expired session cannot keep using
  // an open socket.
  io.use(async (socket, next) => {
    try {
      const allowed = process.env.FRONTEND_URL || 'http://localhost:3000';
      if (socket.handshake.headers.origin && socket.handshake.headers.origin !== allowed) return next(new Error('Origin not allowed'));
      const user = await sessionUser(socket);
      if (!user) return next(new Error('Authentication required'));
      socket.user = user;
      next();
    } catch (err) {
      logger.error(`telemed handshake failed: ${err.message}`);
      next(new Error('Authentication unavailable'));
    }
  });

  io.on('connection', (socket) => {
    let joinedAppointment = null;
    let myRole = null;

    socket.on('join', async ({ appointmentId }, ack) => {
      try {
        const current = await sessionUser(socket);
        if (!current || current.sessionId !== socket.user.sessionId) {
          ack?.({ error: 'Session expired' });
          return socket.disconnect(true);
        }
        const { appointment, role } = await resolveParticipant(socket.user, appointmentId);
        if (!appointment) return ack?.({ error: 'Appointment not found' });
        if (!role) return ack?.({ error: 'You are not a participant of this consultation' });
        if (appointment.consultationType !== 'online')
          return ack?.({ error: 'This appointment is not an online consultation' });
        if (['cancelled', 'completed'].includes(appointment.status))
          return ack?.({ error: `This appointment is ${appointment.status}` });

        joinedAppointment = appointmentId;
        myRole = role;
        const r = room(appointmentId);
        r[`${role}SocketId`] = socket.id;
        socket.join(appointmentId);

        auditSession(appointmentId, appointment, `${role}_joined`, socket.user.userId);

        if (role === 'doctor') {
          // Tell the doctor whether the patient is already waiting
          ack?.({ ok: true, role, patientWaiting: !!r.patientSocketId, admitted: r.admitted });
        } else {
          ack?.({ ok: true, role, admitted: r.admitted });
          // Notify doctor a patient entered the waiting room
          if (r.doctorSocketId) io.to(r.doctorSocketId).emit('patient-waiting', {
            patientName: appointment.patient?.fullName || 'Patient',
          });
        }
      } catch (err) {
        logger.error(`telemed join failed: ${err.message}`);
        ack?.({ error: 'Failed to join session' });
      }
    });

    // Doctor admits the patient from the waiting room → both proceed to WebRTC
    socket.on('admit', () => {
      if (myRole !== 'doctor' || !joinedAppointment) return;
      const r = room(joinedAppointment);
      r.admitted = true;
      r.startedAt = new Date();
      io.to(joinedAppointment).emit('admitted');
      auditSession(joinedAppointment, {}, 'session_started', socket.user.userId);
    });

    // WebRTC signaling relay (opaque payloads; media never touches the server)
    const relay = (event) => (payload) => {
      if (!joinedAppointment) return;
      const r = room(joinedAppointment);
      if (!r.admitted) return; // no signaling before the doctor admits
      socket.to(joinedAppointment).emit(event, payload);
    };
    socket.on('webrtc-offer', relay('webrtc-offer'));
    socket.on('webrtc-answer', relay('webrtc-answer'));
    socket.on('webrtc-ice', relay('webrtc-ice'));

    // In-call chat (relayed, not stored — PHI stays off the server)
    socket.on('chat-message', ({ text }) => {
      if (!joinedAppointment || !text) return;
      socket.to(joinedAppointment).emit('chat-message', {
        from: myRole, text: String(text).slice(0, 2000), at: new Date().toISOString(),
      });
    });

    socket.on('end-call', () => {
      if (!joinedAppointment) return;
      socket.to(joinedAppointment).emit('call-ended', { by: myRole });
      auditSession(joinedAppointment, {}, 'session_ended', socket.user.userId);
      rooms.delete(joinedAppointment);
    });

    socket.on('disconnect', () => {
      if (!joinedAppointment) return;
      const r = rooms.get(joinedAppointment);
      if (r) {
        if (r[`${myRole}SocketId`] === socket.id) delete r[`${myRole}SocketId`];
        socket.to(joinedAppointment).emit('peer-left', { role: myRole });
        if (!r.patientSocketId && !r.doctorSocketId) rooms.delete(joinedAppointment);
      }
    });
  });

  logger.info('[Telemedicine] Socket.IO signaling server attached at /telemed');
  return io;
};

module.exports = { initTelemedicine };
