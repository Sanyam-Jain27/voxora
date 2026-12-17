import { Server } from 'socket.io';
import { AuthUser } from '../utils/token';

export type EndReason = 'completed' | 'time_expired' | 'cancelled';

let ioInstance: Server | null = null;

export function setIo(io: Server): void {
  ioInstance = io;
}

// Tells everyone still connected that the room is over, then takes them out of
// the room's socket channel so they can no longer send signals or transcript text.
export async function notifyRoomEnded(roomId: string, reason: EndReason): Promise<void> {
  if (!ioInstance) return;
  const io = ioInstance;
  const room = 'room:' + roomId;
  try {
    io.to(room).emit('room-ended', { roomId, reason, endedAt: new Date().toISOString() });
    const sockets = await io.in(room).fetchSockets();
    for (const s of sockets) {
      const u = s.data.user as AuthUser;
      s.leave(room);
      s.leave(room + ':user:' + u.id);
    }
  } catch (err) {
    console.error('Could not notify room ' + roomId + ' that it ended:', err);
  }
}
