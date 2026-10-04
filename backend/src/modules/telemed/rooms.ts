// Teleconsult room state, shared by every API replica (brief Phase 7.3, B-36 #3).
// One Valkey hash per appointment: which socket is the doctor's, which the patient's,
// whether the doctor has admitted the patient. Socket ids are routable from any replica
// through the Socket.IO adapter. Without Valkey (single-replica dev) a Map stands in.
import type { Redis } from 'ioredis';

export interface RoomState {
  doctorSocketId?: string;
  patientSocketId?: string;
  admitted?: boolean;
  startedAt?: string;
}
export type Role = 'doctor' | 'patient';

export interface RoomStore {
  get(appointmentId: string): Promise<RoomState>;
  /** Records this socket as the role's; returns the socket it replaced, if any. */
  claim(appointmentId: string, role: Role, socketId: string): Promise<string | null>;
  admit(appointmentId: string): Promise<void>;
  /** Clears the role only if it still points at this socket (a newer tab may own it). */
  release(appointmentId: string, role: Role, socketId: string): Promise<RoomState>;
  remove(appointmentId: string): Promise<void>;
}

const TTL_S = 6 * 3600;
const key = (id: string) => `telemed:room:${id}`;

// Atomic: swap the role's socket id and return the previous one.
const CLAIM = `local old = redis.call('HGET', KEYS[1], ARGV[1])
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return old`;
// Atomic: delete the role's field only if it still holds this socket id.
const RELEASE = `if redis.call('HGET', KEYS[1], ARGV[1]) == ARGV[2] then redis.call('HDEL', KEYS[1], ARGV[1]) end
return redis.call('HGETALL', KEYS[1])`;

const parse = (h: Record<string, string>): RoomState => ({
  ...(h.doctorSocketId && { doctorSocketId: h.doctorSocketId }),
  ...(h.patientSocketId && { patientSocketId: h.patientSocketId }),
  admitted: h.admitted === '1',
  ...(h.startedAt && { startedAt: h.startedAt }),
});

export function valkeyRooms(redis: Redis): RoomStore {
  return {
    get: async (id) => parse(await redis.hgetall(key(id))),
    claim: async (id, role, socketId) =>
      ((await redis.eval(CLAIM, 1, key(id), `${role}SocketId`, socketId, String(TTL_S))) as string | null) ?? null,
    admit: async (id) => {
      await redis.hset(key(id), 'admitted', '1', 'startedAt', new Date().toISOString());
      await redis.expire(key(id), TTL_S);
    },
    release: async (id, role, socketId) => {
      const flat = (await redis.eval(RELEASE, 1, key(id), `${role}SocketId`, socketId)) as string[];
      const h: Record<string, string> = {};
      for (let i = 0; i + 1 < flat.length; i += 2) h[flat[i] as string] = flat[i + 1] as string;
      return parse(h);
    },
    remove: async (id) => {
      await redis.del(key(id));
    },
  };
}

export function memoryRooms(): RoomStore {
  const rooms = new Map<string, Record<string, string>>();
  const of = (id: string) => {
    let r = rooms.get(id);
    if (!r) {
      r = {};
      rooms.set(id, r);
    }
    return r;
  };
  return {
    get: async (id) => parse(rooms.get(id) ?? {}),
    claim: async (id, role, socketId) => {
      const r = of(id);
      const old = r[`${role}SocketId`] ?? null;
      r[`${role}SocketId`] = socketId;
      return old;
    },
    admit: async (id) => {
      Object.assign(of(id), { admitted: '1', startedAt: new Date().toISOString() });
    },
    release: async (id, role, socketId) => {
      const r = of(id);
      // An empty string reads as "no socket" (parse ignores it).
      if (r[`${role}SocketId`] === socketId) r[`${role}SocketId`] = '';
      return parse(r);
    },
    remove: async (id) => {
      rooms.delete(id);
    },
  };
}
