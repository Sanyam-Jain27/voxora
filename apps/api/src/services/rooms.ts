import { PoolClient } from 'pg';
import { pool } from '../db/pool';
import { AuthUser } from '../utils/token';
import { HttpError } from '../utils/errors';
import { findBestTopic } from './topicMatcher';

export type RoomMode = 'ONE_ON_ONE' | 'GD' | 'CUSTOM';

export interface CreateRoomInput {
  mode: RoomMode;
  isRated: boolean;
  durationMinutes: 10 | 20;
  topic?: string;
  maxParticipants?: number;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function capFor(input: CreateRoomInput): number {
  if (input.mode === 'ONE_ON_ONE') {
    if (input.maxParticipants !== undefined && input.maxParticipants !== 2) {
      throw new HttpError(400, 'A 1-on-1 room always has exactly 2 participants');
    }
    return 2;
  }
  if (input.mode === 'GD') {
    if (input.maxParticipants !== undefined && input.maxParticipants !== 4) {
      throw new HttpError(400, 'A GD room always has a cap of 4 participants');
    }
    return 4;
  }
  return input.maxParticipants ?? 4;
}

// Adds one person to a room. Must run inside a transaction.
// The row lock on the room makes "is there space?" and "add me" one atomic step,
// so two people can never grab the last seat at the same time.
export async function addParticipant(
  client: PoolClient,
  roomId: string,
  userId: string
): Promise<{ alreadyJoined: boolean }> {
  const roomRes = await client.query(
    'SELECT id, call_status, max_participants, duration_minutes, expires_at ' +
      'FROM rooms WHERE id = $1 FOR UPDATE',
    [roomId]
  );
  if (roomRes.rowCount === 0) throw new HttpError(404, 'Room not found');
  const room = roomRes.rows[0];

  if (room.call_status === 'COMPLETED' || room.call_status === 'ENDED') {
    throw new HttpError(409, 'This room has already ended');
  }
  if (room.call_status === 'ACTIVE' && room.expires_at && new Date(room.expires_at) <= new Date()) {
    throw new HttpError(409, 'This room has run out of time');
  }

  const already = await client.query(
    'SELECT 1 FROM room_participants WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL',
    [roomId, userId]
  );
  if (already.rowCount) return { alreadyJoined: true };

  const countRes = await client.query(
    'SELECT COUNT(*)::int AS n FROM room_participants WHERE room_id = $1 AND left_at IS NULL',
    [roomId]
  );
  const current: number = countRes.rows[0].n;
  if (current >= room.max_participants) throw new HttpError(409, 'This room is full');

  const eloRes = await client.query('SELECT elo_rating FROM users WHERE id = $1', [userId]);
  if (eloRes.rowCount === 0) throw new HttpError(404, 'User not found');

  await client.query(
    'INSERT INTO room_participants (room_id, user_id, elo_before) VALUES ($1, $2, $3)',
    [roomId, userId, eloRes.rows[0].elo_rating]
  );

  // The call starts when the second person arrives.
  if (room.call_status === 'WAITING' && current + 1 >= 2) {
    await client.query(
      "UPDATE rooms SET call_status = 'ACTIVE', started_at = NOW(), " +
        "expires_at = NOW() + (duration_minutes * INTERVAL '1 minute') WHERE id = $1",
      [roomId]
    );
  }
  return { alreadyJoined: false };
}

export async function createRoom(user: AuthUser, input: CreateRoomInput): Promise<string> {
  const maxParticipants = capFor(input);

  let topic: string | null = null;
  let matchedTopicId: string | null = null;
  let matchScore: number | null = null;
  if (input.topic) {
    topic = input.topic;
    const match = await findBestTopic(input.topic);
    if (match.matchedTopic) {
      matchedTopicId = match.matchedTopic.id;
      matchScore = match.matchScore;
    }
  }

  return withTransaction(async (client) => {
    const ins = await client.query(
      'INSERT INTO rooms (host_user_id, mode, max_participants, duration_minutes, is_rated, ' +
        'topic, matched_topic_id, topic_match_score) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
      [user.id, input.mode, maxParticipants, input.durationMinutes, input.isRated, topic, matchedTopicId, matchScore]
    );
    const roomId: string = ins.rows[0].id;
    await addParticipant(client, roomId, user.id);
    return roomId;
  });
}

export async function joinRoom(roomId: string, user: AuthUser): Promise<{ alreadyJoined: boolean }> {
  return withTransaction((client) => addParticipant(client, roomId, user.id));
}

export async function getRoomView(roomId: string) {
  const r = await pool.query(
    'SELECT r.*, t.title AS matched_title, t.category AS matched_category ' +
      'FROM rooms r LEFT JOIN topics t ON t.id = r.matched_topic_id WHERE r.id = $1',
    [roomId]
  );
  if (r.rowCount === 0) throw new HttpError(404, 'Room not found');
  const row = r.rows[0];

  const p = await pool.query(
    'SELECT rp.user_id, u.display_name, rp.elo_before, rp.joined_at ' +
      'FROM room_participants rp JOIN users u ON u.id = rp.user_id ' +
      'WHERE rp.room_id = $1 AND rp.left_at IS NULL ORDER BY rp.joined_at',
    [roomId]
  );

  const score = row.topic_match_score === null ? null : Number(row.topic_match_score);
  return {
    id: row.id,
    hostUserId: row.host_user_id,
    mode: row.mode,
    maxParticipants: row.max_participants,
    durationMinutes: row.duration_minutes,
    isRated: row.is_rated,
    topic: row.topic,
    matchedTopic: row.matched_topic_id
      ? { id: row.matched_topic_id, title: row.matched_title, category: row.matched_category }
      : null,
    topicMatchScore: score,
    isExactTopicMatch: score === 1,
    callStatus: row.call_status,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    participantCount: p.rowCount,
    participants: p.rows.map((x) => ({
      userId: x.user_id,
      displayName: x.display_name,
      eloBefore: x.elo_before,
      joinedAt: x.joined_at,
    })),
  };
}
