import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { env } from './config/env';
import authRoutes from './routes/auth';
import topicRoutes from './routes/topics';
import roomRoutes from './routes/rooms';
import { roomReportRoutes, meRoutes } from './routes/reports';
import matchmakingRoutes from './routes/matchmaking';

export const app = express();

app.set('trust proxy', 1);
app.use(cors({ origin: env.corsOrigin }));
app.use(express.json({ limit: '100kb' }));

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api/topics', topicRoutes);
app.use('/api/rooms/match', matchmakingRoutes);
app.use('/api/rooms', roomReportRoutes);
app.use('/api/rooms', roomRoutes);
app.use('/api/me', meRoutes);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong' });
});
