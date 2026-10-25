// Teleconsult signaling over Socket.IO (path /telemed), on any number of API replicas
// (brief Phase 7.3, B-36 #3, Audit §14.3):
//   • the Valkey adapter routes events between replicas; room state lives in Valkey
//     (rooms.ts), so doctor and patient may be connected to different replicas;
//   • the same session cookie as HTTP, checked at the handshake and on every join;
//   • the server decides who starts WebRTC (the doctor, once the patient is admitted) and
//     says so in the join ack and the `admitted` event — no client-side race;
//   • a second tab for the same role replaces the first (the old socket is disconnected);
//   • media never touches the server; chat is relayed, not stored.
import { Server, type Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server as HttpServer } from 'node:http';
import type { DbContext } from '../../platform/db/rls.ts';
import prismaProxy from '../../config/prisma.js';
import { logger } from '../../platform/log/logger.ts';
import { readCookie, SESSION_COOKIE } from '../../platform/auth/http.ts';
import { resolveSession } from '../../platform/auth/sessions.ts';
import { recordAccess } from '../../platform/audit/access.ts';
import type { Role as StaffRole } from '@prisma/client';
import { memoryRooms, valkeyRooms, type Role, type RoomStore } from './rooms.ts';

type Tx = Parameters<typeof recordAccess>[0];
interface Ctxable {
  $withContext<T>(ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
  patient: { findUnique(a: unknown): Promise<{ id: string } | null> };
}
const prisma = prismaProxy as unknown as Ctxable;

interface SocketUser {
  userId: string;
  role: StaffRole;
  sessionId: string;
  activeHospitalId: string | null;
}
interface Appointment {
  id: string;
  patientId: string;
  status: string;
  consultationType: string | null;
  patient: { userId: string | null; fullName: string } | null;
  doctor: { userId: string | null; fullName: string } | null;
}
interface Joined {
  appointment: Appointment;
  role: Role;
  ctx: DbContext;
}

async function sessionUser(socket: Socket): Promise<SocketUser | null> {
  const token = readCookie({ headers: socket.handshake.headers } as never, SESSION_COOKIE);
  const result = await resolveSession(prismaProxy as never, token, true);
  if (!result.ok || result.session.stage !== 'ACTIVE' || result.locked) return null;
  const { userId, role, id, activeHospitalId } = result.session;
  return { userId, role, sessionId: id, activeHospitalId };
}

/** The caller's role in this appointment, read with the caller's own RLS context. */
async function resolveParticipant(user: SocketUser, appointmentId: unknown): Promise<Joined | { error: string }> {
  if (typeof appointmentId !== 'string' || appointmentId.length > 100) return { error: 'Appointment not found' };
  const patient = await prisma.patient.findUnique({ where: { userId: user.userId }, select: { id: true } });
  const ctx: DbContext = {
    userId: user.userId,
    role: user.role,
    patientId: patient?.id ?? null,
    hospitalId: user.activeHospitalId ?? null,
  };
  const appointment = (await prisma.$withContext(ctx, (tx) =>
    (tx as unknown as { appointment: { findUnique(a: unknown): Promise<Appointment | null> } }).appointment.findUnique({
      where: { id: appointmentId },
      include: {
        patient: { select: { userId: true, fullName: true } },
        doctor: { select: { userId: true, fullName: true } },
      },
    }),
  )) as Appointment | null;
  if (!appointment) return { error: 'Appointment not found' };
  const role: Role | null =
    appointment.doctor?.userId === user.userId
      ? 'doctor'
      : appointment.patient?.userId === user.userId
        ? 'patient'
        : null;
  if (!role) return { error: 'You are not a participant of this consultation' };
  if (appointment.consultationType !== 'online') return { error: 'This appointment is not an online consultation' };
  if (['cancelled', 'completed'].includes(appointment.status))
    return { error: `This appointment is ${appointment.status}` };
  return { appointment, role, ctx };
}

/**
 * Teleconsult events go to the hash-chained access audit (join = READ, admit/end = UPDATE)
 * in the participant's own context. A failed write is logged, never fatal: the call is
 * already under way.
 */
function audit(user: SocketUser, j: Joined, action: 'joined' | 'started' | 'ended') {
  prisma
    .$withContext(j.ctx, async (tx) => {
      const grant =
        j.role === 'patient'
          ? null
          : await (
              tx as unknown as { consentGrant: { findFirst(a: unknown): Promise<{ id: string } | null> } }
            ).consentGrant.findFirst({
              where: { sourceAppointmentId: j.appointment.id, granteeUserId: user.userId, revokedAt: null },
              select: { id: true },
            });
      await recordAccess(tx, {
        requestId: null,
        actor: { userId: user.userId, role: user.role, activeHospitalId: user.activeHospitalId },
        patientId: j.appointment.patientId,
        resourceType: 'teleconsult',
        resourceId: j.appointment.id,
        action: action === 'joined' ? 'READ' : 'UPDATE',
        purpose: 'TREATMENT',
        basis: j.role === 'patient' ? 'SELF' : grant ? 'CONSENT' : 'NONE',
        consentGrantId: grant?.id ?? null,
        breakGlassId: null,
        decision: 'ALLOW',
        ip: null,
        userAgent: null,
      });
    })
    .catch((err: Error) => logger.warn(`teleconsult ${action} not audited: ${err.message}`));
}

export interface Telemed {
  io: Server;
  close: () => Promise<void>;
}

export async function initTelemedicine(httpServer: HttpServer): Promise<Telemed> {
  const origin = process.env.FRONTEND_URL || 'http://localhost:3000';
  const io = new Server(httpServer, { path: '/telemed', cors: { origin, credentials: true } });

  let rooms: RoomStore;
  const clients: Redis[] = [];
  if (process.env.REDIS_URL) {
    const pub = new Redis(process.env.REDIS_URL, { lazyConnect: false });
    const sub = pub.duplicate();
    clients.push(pub, sub);
    pub.on('error', (e) => logger.warn(`telemed valkey (pub): ${e.message}`));
    sub.on('error', (e) => logger.warn(`telemed valkey (sub): ${e.message}`));
    io.adapter(createAdapter(pub, sub));
    rooms = valkeyRooms(pub);
  } else {
    logger.warn('[Telemedicine] REDIS_URL not set: rooms are in memory (single replica only)');
    rooms = memoryRooms();
  }

  io.use(async (socket, next) => {
    try {
      const o = socket.handshake.headers.origin;
      if (o && o !== origin) return next(new Error('Origin not allowed'));
      const user = await sessionUser(socket);
      if (!user) return next(new Error('Authentication required'));
      socket.data.user = user;
      next();
    } catch (err) {
      logger.error(`telemed handshake failed: ${(err as Error).message}`);
      next(new Error('Authentication unavailable'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as SocketUser;
    let joined: Joined | null = null;

    const admitted = async () => (joined ? (await rooms.get(joined.appointment.id)).admitted === true : false);

    socket.on('join', async ({ appointmentId }: { appointmentId?: unknown } = {}, ack?: (r: unknown) => void) => {
      try {
        const current = await sessionUser(socket);
        if (!current || current.sessionId !== user.sessionId) {
          ack?.({ error: 'Session expired' });
          socket.disconnect(true);
          return;
        }
        const r = await resolveParticipant(user, appointmentId);
        if ('error' in r) return ack?.({ error: r.error });
        joined = r;
        const id = r.appointment.id;
        const replaced = await rooms.claim(id, r.role, socket.id);
        if (replaced && replaced !== socket.id) {
          io.to(replaced).emit('replaced');
          io.in(replaced).disconnectSockets(true);
        }
        await socket.join(id);
        audit(user, r, 'joined');
        const state = await rooms.get(id);
        ack?.({
          ok: true,
          role: r.role,
          admitted: state.admitted === true,
          // The doctor sends the WebRTC offer; the patient answers (decided here, not by timing).
          initiator: r.role === 'doctor',
          // The doctor's screen pins this patient (identity banner, in-page Rx drawer); the
          // banner fetch itself is consent-checked.
          ...(r.role === 'doctor' && { patientWaiting: !!state.patientSocketId, patientId: r.appointment.patientId }),
        });
        if (r.role === 'patient' && state.doctorSocketId) {
          io.to(state.doctorSocketId).emit('patient-waiting', {
            patientName: r.appointment.patient?.fullName || 'Patient',
          });
        }
      } catch (err) {
        logger.error(`telemed join failed: ${(err as Error).message}`);
        ack?.({ error: 'Failed to join session' });
      }
    });

    // The doctor admits the patient from the waiting room → both proceed to WebRTC.
    socket.on('admit', async () => {
      if (!joined || joined.role !== 'doctor') return;
      await rooms.admit(joined.appointment.id);
      io.to(joined.appointment.id).emit('admitted', { initiator: 'doctor' });
      audit(user, joined, 'started');
    });

    // WebRTC signaling relay (opaque payloads); nothing before the doctor admits.
    const relay = (event: string) => async (payload: unknown) => {
      if (!joined || !(await admitted())) return;
      socket.to(joined.appointment.id).emit(event, payload);
    };
    socket.on('webrtc-offer', relay('webrtc-offer'));
    socket.on('webrtc-answer', relay('webrtc-answer'));
    socket.on('webrtc-ice', relay('webrtc-ice'));
    // A participant who reconnected asks the other side to restart negotiation.
    socket.on('renegotiate', relay('renegotiate'));

    socket.on('chat-message', ({ text }: { text?: unknown } = {}) => {
      if (!joined || !text) return;
      socket
        .to(joined.appointment.id)
        .emit('chat-message', { from: joined.role, text: String(text).slice(0, 2000), at: new Date().toISOString() });
    });

    socket.on('end-call', async () => {
      if (!joined) return;
      const id = joined.appointment.id;
      socket.to(id).emit('call-ended', { by: joined.role });
      audit(user, joined, 'ended');
      await rooms.remove(id);
      io.in(id).socketsLeave(id);
    });

    socket.on('disconnect', async () => {
      if (!joined) return;
      try {
        await rooms.release(joined.appointment.id, joined.role, socket.id);
        socket.to(joined.appointment.id).emit('peer-left', { role: joined.role });
      } catch (err) {
        logger.warn(`telemed release failed: ${(err as Error).message}`);
      }
    });
  });

  logger.info('[Telemedicine] Socket.IO signaling server attached at /telemed');
  return {
    io,
    close: async () => {
      // Disconnect this replica's sockets (clients reconnect to another replica), then the adapter.
      io.local.disconnectSockets(true);
      await Promise.allSettled(clients.map((c) => c.quit()));
    },
  };
}
