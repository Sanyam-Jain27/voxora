import { PoolClient } from 'pg';
import { withTransaction, getRoomView } from './rooms';
import { HttpError } from '../utils/errors';
import { triggerTranscriptFinalization } from './finalization';
import { notifyRoomEnded } from '../sockets/registry';

export type EndReason = 'COMPLETED' | 'CANCELLED';

// Locks the room row and checks that this user was part of the room.
async function lockRoomForMember(client: PoolClient, roomId: string, userId: string) {
  const roomRes = await client.query(
    'SELECT id, call_status FROM rooms WHERE id = $1 FOR UPDATE',
    [roomId]
  );
  if (roomRes.rowCount === 0) throw new HttpError(404, 'Room not found');

  const member = await client.query(
    'SELECT 1 FROM room_participants WHERE room_id = $1 AND user_id = $2 LIMIT 1',
    [roomId, userId]
  );
  if (member.rowCount === 0) throw new HttpError(403, 'You are not part of this room');

  return roomRes.rows[0] as { id: string; call_status: string };
}

export async function leaveRoom(roomId: string, userId: string) {
  const outcome = await withTransaction(async (client) => {
    const room = await lockRoomForMember(client, roomId, userId);

    await client.query(
      'UPDATE room_participants SET left_at = NOW() ' +
        'WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL',
      [roomId, userId]
    );
    const countRes = await client.query(
      'SELECT COUNT(*)::int AS n FROM room_participants WHERE room_id = $1 AND left_at IS NULL',
      [roomId]
    );
    const remaining: number = countRes.rows[0].n;

    let shouldFinalize = false;
    if (room.call_status === 'ACTIVE' && remaining <= 1) {
      shouldFinalize = true;
    } else if (room.call_status === 'WAITING' && remaining === 0) {
      await client.query(
        "UPDATE rooms SET call_status = 'ENDED', ended_at = NOW() WHERE id = $1",
        [roomId]
      );
    }
    return { remaining, shouldFinalize };
  });

  // Runs after the transaction is saved, because it takes its own locks.
  if (outcome.shouldFinalize) await triggerTranscriptFinalization(roomId);

  return { remaining: outcome.remaining, room: await getRoomView(roomId) };
}

export async function endRoom(roomId: string, userId: string, reason: EndReason) {
  const outcome = await withTransaction(async (client) => {
    const room = await lockRoomForMember(client, roomId, userId);

    if (room.call_status === 'COMPLETED' || room.call_status === 'ENDED') {
      return { alreadyEnded: true, shouldFinalize: false };
    }

    if (reason === 'COMPLETED') {
      if (room.call_status !== 'ACTIVE') {
        throw new HttpError(409, 'This room has not started yet, so it can only be cancelled');
      }
      return { alreadyEnded: false, shouldFinalize: true };
    }

    // CANCELLED: close the room without a transcript.
    await client.query(
      "UPDATE rooms SET call_status = 'ENDED', ended_at = NOW() WHERE id = $1",
      [roomId]
    );
    await client.query(
      'UPDATE room_participants SET left_at = COALESCE(left_at, NOW()) WHERE room_id = $1',
      [roomId]
    );
    return { alreadyEnded: false, shouldFinalize: false };
  });

  if (outcome.shouldFinalize) await triggerTranscriptFinalization(roomId);

  if (reason === 'CANCELLED' && !outcome.alreadyEnded) await notifyRoomEnded(roomId, 'cancelled');

  return { alreadyEnded: outcome.alreadyEnded, room: await getRoomView(roomId) };
}
