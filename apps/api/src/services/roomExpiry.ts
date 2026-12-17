import { pool } from '../db/pool';
import { triggerTranscriptFinalization } from './finalization';
import { notifyRoomEnded } from '../sockets/registry';
import { expiry as cfg } from '../config/expiry';

export async function sweepExpiredRooms(): Promise<{ finalized: number; failed: number; closedWaiting: number }> {
  let finalized = 0;
  let failed = 0;

  // 1. Calls whose time is up: save the transcript and complete them.
  const due = await pool.query(
    "SELECT id FROM rooms WHERE call_status = 'ACTIVE' AND expires_at IS NOT NULL " +
      'AND expires_at <= NOW() ORDER BY expires_at LIMIT $1',
    [cfg.batch]
  );
  for (const row of due.rows) {
    const result = await triggerTranscriptFinalization(row.id, { reason: 'time_expired' });
    if (result.status === 'finalized') finalized++;
    else if (result.status === 'failed') failed++;
  }

  // 2. Rooms nobody ever joined: close them after a while (no transcript to save).
  const stale = await pool.query(
    "UPDATE rooms SET call_status = 'ENDED', ended_at = NOW() " +
      "WHERE call_status = 'WAITING' AND created_at < NOW() - ($1 * INTERVAL '1 minute') RETURNING id",
    [cfg.waitingRoomTtlMin]
  );
  const staleIds: string[] = stale.rows.map((r) => r.id);
  if (staleIds.length > 0) {
    await pool.query(
      'UPDATE room_participants SET left_at = COALESCE(left_at, NOW()) WHERE room_id = ANY($1::uuid[])',
      [staleIds]
    );
    for (const id of staleIds) await notifyRoomEnded(id, 'cancelled');
  }

  return { finalized, failed, closedWaiting: staleIds.length };
}

export function startExpiryWorker(): void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await sweepExpiredRooms();
    } catch (err) {
      console.error('Expiry sweep error:', err);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, cfg.sweepMs);
  timer.unref();
}
