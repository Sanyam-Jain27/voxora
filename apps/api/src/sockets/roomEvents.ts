import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { pool } from '../db/pool';
import { redis } from '../db/redis';
import { AuthUser } from '../utils/token';
import { HttpError } from '../utils/errors';
import { leaveRoom } from '../services/roomLifecycle';
import { checkSocketLimit, SocketLimitKind } from './limit';
import { transcriptKey } from '../utils/redisKeys';

type Ack = (res: Record<string, unknown>) => void;

export const TRANSCRIPT_TTL_SEC = 6 * 60 * 60;
export const TRANSCRIPT_MAX_SEGMENTS = 5000;

const roomName = (roomId: string) => 'room:' + roomId;
const userRoomName = (roomId: string, userId: string) => 'room:' + roomId + ':user:' + userId;

const uuid = z.string().uuid();
const joinSchema = z.object({ roomId: uuid });
const sdpSchema = z.object({
  roomId: uuid,
  to: uuid,
  sdp: z.object({ type: z.string().max(20), sdp: z.string().max(20000) }),
});
const iceSchema = z.object({
  roomId: uuid,
  to: uuid,
  candidate: z
    .record(z.string(), z.unknown())
    .refine((c) => JSON.stringify(c).length <= 4000, 'candidate too large'),
});
const chunkSchema = z.object({
  roomId: uuid,
  text: z.string().trim().min(1).max(2000),
  timestamp: z.union([z.string(), z.number()]).optional(),
  isFinal: z.boolean().default(true),
});

function toIso(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

// Wraps every event: rate limit first, then check the payload, then run the handler.
function on<S extends z.ZodTypeAny>(
  socket: Socket,
  event: string,
  kind: SocketLimitKind,
  schema: S,
  fn: (data: z.infer<S>, reply: Ack) => Promise<void>
): void {
  socket.on(event, async (payload: unknown, ack?: unknown) => {
    const reply: Ack = (res) => {
      if (typeof ack === 'function') (ack as Ack)(res);
    };
    try {
      const limit = await checkSocketLimit(socket, kind);
      if (!limit.allowed) {
        reply({ ok: false, error: 'rate_limited', retryAfterSeconds: limit.retryAfterSec });
        return;
      }
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        reply({ ok: false, error: 'invalid_payload' });
        return;
      }
      await fn(parsed.data, reply);
    } catch (err) {
      console.error('Socket event "' + event + '" failed:', err);
      reply({ ok: false, error: 'server_error' });
    }
  });
}

export function registerRoomEvents(io: Server, socket: Socket): void {
  const user = socket.data.user as AuthUser;
  const joined = new Set<string>();

  // ---- join-room ----
  on(socket, 'join-room', 'signal', joinSchema, async ({ roomId }, reply) => {
    const r = await pool.query(
      'SELECT r.call_status, r.expires_at FROM rooms r ' +
        'JOIN room_participants rp ON rp.room_id = r.id ' +
        'WHERE r.id = $1 AND rp.user_id = $2 AND rp.left_at IS NULL',
      [roomId, user.id]
    );
    if (r.rowCount === 0) {
      reply({ ok: false, error: 'not_a_participant' });
      return;
    }
    const room = r.rows[0];
    const timedOut = room.expires_at && new Date(room.expires_at) <= new Date();
    if (room.call_status === 'COMPLETED' || room.call_status === 'ENDED' || timedOut) {
      reply({ ok: false, error: 'room_closed' });
      return;
    }

    const before = await io.in(roomName(roomId)).fetchSockets();
    const otherTabOfMe = before.some((s) => (s.data.user as AuthUser).id === user.id);

    await socket.join([roomName(roomId), userRoomName(roomId, user.id)]);
    joined.add(roomId);

    const peers = new Map<string, string>();
    for (const s of before) {
      const u = s.data.user as AuthUser;
      if (u.id !== user.id) peers.set(u.id, u.displayName);
    }
    if (!otherTabOfMe) {
      socket.to(roomName(roomId)).emit('peer-joined', {
        roomId,
        userId: user.id,
        displayName: user.displayName,
      });
    }
    reply({
      ok: true,
      roomId,
      peers: [...peers.entries()].map(([userId, displayName]) => ({ userId, displayName })),
    });
  });

  // ---- offer / answer / ice-candidate: passed on to one person in the same room ----
  async function relay(
    event: 'offer' | 'answer' | 'ice-candidate',
    roomId: string,
    to: string,
    body: Record<string, unknown>,
    reply: Ack
  ): Promise<void> {
    if (!socket.rooms.has(roomName(roomId))) {
      reply({ ok: false, error: 'not_in_room' });
      return;
    }
    if (to === user.id) {
      reply({ ok: false, error: 'invalid_target' });
      return;
    }
    const targets = await io.in(userRoomName(roomId, to)).fetchSockets();
    if (targets.length === 0) {
      reply({ ok: false, error: 'peer_not_connected' });
      return;
    }
    socket.to(userRoomName(roomId, to)).emit(event, {
      roomId,
      from: user.id,
      fromName: user.displayName,
      ...body,
    });
    reply({ ok: true });
  }

  on(socket, 'offer', 'signal', sdpSchema, async (d, reply) => {
    await relay('offer', d.roomId, d.to, { sdp: d.sdp }, reply);
  });
  on(socket, 'answer', 'signal', sdpSchema, async (d, reply) => {
    await relay('answer', d.roomId, d.to, { sdp: d.sdp }, reply);
  });
  on(socket, 'ice-candidate', 'signal', iceSchema, async (d, reply) => {
    await relay('ice-candidate', d.roomId, d.to, { candidate: d.candidate }, reply);
  });

  // ---- leaving: explicit leave-room, or the connection closing ----
  async function leaveSocketRoom(roomId: string): Promise<void> {
    joined.delete(roomId);
    await socket.leave(roomName(roomId));
    await socket.leave(userRoomName(roomId, user.id));

    // Still connected from another tab? Then the person has not really left.
    const sameUser = await io.in(userRoomName(roomId, user.id)).fetchSockets();
    if (sameUser.length > 0) return;

    io.to(roomName(roomId)).emit('peer-left', {
      roomId,
      userId: user.id,
      displayName: user.displayName,
    });
    try {
      await leaveRoom(roomId, user.id);
    } catch (err) {
      if (!(err instanceof HttpError)) console.error('leaveRoom from socket failed:', err);
    }
  }

  on(socket, 'leave-room', 'signal', joinSchema, async ({ roomId }, reply) => {
    await leaveSocketRoom(roomId);
    reply({ ok: true });
  });

  socket.on('disconnect', async () => {
    for (const roomId of [...joined]) {
      try {
        await leaveSocketRoom(roomId);
      } catch (err) {
        console.error('Cleanup after disconnect failed:', err);
      }
    }
  });

  // ---- transcript-chunk: one spoken sentence, saved in Redis & broadcast for live captions ----
  on(socket, 'transcript-chunk', 'transcript', chunkSchema, async (d, reply) => {
    if (!socket.rooms.has(roomName(d.roomId))) {
      reply({ ok: false, error: 'not_in_room' });
      return;
    }
    const segment = {
      userId: user.id,
      displayName: user.displayName,
      text: d.text,
      timestamp: toIso(d.timestamp),
      isFinal: d.isFinal,
    };
    socket.to(roomName(d.roomId)).emit('transcript-chunk', { roomId: d.roomId, ...segment });
    if (!d.isFinal) {
      reply({ ok: true, stored: false });
      return;
    }
    const key = transcriptKey(d.roomId);
    await redis
      .multi()
      .rpush(key, JSON.stringify(segment))
      .ltrim(key, -TRANSCRIPT_MAX_SEGMENTS, -1)
      .expire(key, TRANSCRIPT_TTL_SEC)
      .exec();
    reply({ ok: true, stored: true });
  });
}
