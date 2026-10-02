const { Server } = require('socket.io');
const prisma = require('../config/prisma');
const { verifyToken } = require('../utils/jwt.util');
const { isTokenBlacklisted } = require('../utils/tokenBlacklist.util');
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
  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      patient: { select: { userId: true, fullName: true } },
      doctor: { select: { userId: true, fullName: true } },
    },
  });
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
  }).catch(() => {});
};

const initTelemedicine = (httpServer) => {
  const io = new Server(httpServer, {
    path: '/telemed',
    cors: { origin: process.env.FRONTEND_URL || 'http://localhost:3000', credentials: true },
  });

  // JWT handshake auth (same revocation rules as HTTP routes)
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Authentication required'));
      const decoded = verifyToken(token);
      if (await isTokenBlacklisted(decoded, token)) return next(new Error('Token revoked'));
      socket.user = decoded;
      next();
    } catch (_) {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    let joinedAppointment = null;
    let myRole = null;

    socket.on('join', async ({ appointmentId }, ack) => {
      try {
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
