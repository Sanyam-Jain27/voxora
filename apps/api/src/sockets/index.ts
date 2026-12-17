import { Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { env } from '../config/env';
import { AuthUser, verifyToken } from '../utils/token';
import { registerRoomEvents } from './roomEvents';
import { setIo } from './registry';

export function initSocket(httpServer: HttpServer): Server {
  const io = new Server(httpServer, { cors: { origin: env.corsOrigin } });
  setIo(io);

  // Login check: runs once when a socket tries to connect.
  io.use((socket, next) => {
    const authToken = socket.handshake.auth && socket.handshake.auth.token;
    const header = socket.handshake.headers.authorization;
    let token: string | null = null;

    if (typeof authToken === 'string' && authToken.length > 0) {
      token = authToken;
    } else if (typeof header === 'string' && header.startsWith('Bearer ')) {
      token = header.slice(7);
    }

    if (!token) {
      next(new Error('Authentication required'));
      return;
    }
    try {
      socket.data.user = verifyToken(token);
      next();
    } catch {
      next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as AuthUser;
    registerRoomEvents(io, socket);
    console.log('Socket connected: ' + user.displayName + ' (' + socket.id + ')');


    socket.on('disconnect', () => {
      console.log('Socket disconnected: ' + user.displayName + ' (' + socket.id + ')');
    });
  });

  return io;
}
