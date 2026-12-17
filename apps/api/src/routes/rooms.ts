import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { userLimiter } from '../middleware/rateLimit';
import { createRoom, joinRoom, getRoomView } from '../services/rooms';
import { leaveRoom, endRoom } from '../services/roomLifecycle';
import { sendError } from '../utils/errors';

const router = Router();
router.use(authMiddleware);

const createSchema = z.object({
  mode: z.enum(['ONE_ON_ONE', 'GD', 'CUSTOM']),
  isRated: z.boolean().default(false),
  durationMinutes: z.union([z.literal(10), z.literal(20)]),
  topic: z.string().trim().min(3).max(200).optional(),
  maxParticipants: z.number().int().min(2).max(4).optional(),
});

const idSchema = z.string().uuid();

router.post('/', userLimiter('rooms_create'), async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid input', details: parsed.error.issues });
    return;
  }
  try {
    const roomId = await createRoom(req.user!, parsed.data);
    res.status(201).json({ room: await getRoomView(roomId) });
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/:id', userLimiter('rooms_get'), async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: 'Invalid room id' });
    return;
  }
  try {
    res.json({ room: await getRoomView(id.data) });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/:id/join', userLimiter('rooms_join'), async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: 'Invalid room id' });
    return;
  }
  try {
    const { alreadyJoined } = await joinRoom(id.data, req.user!);
    res.json({ alreadyJoined, room: await getRoomView(id.data) });
  } catch (err) {
    sendError(res, err);
  }
});

const endSchema = z.object({
  reason: z.enum(['COMPLETED', 'CANCELLED']).default('COMPLETED'),
});

router.post('/:id/leave', userLimiter('rooms_leave'), async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: 'Invalid room id' });
    return;
  }
  try {
    res.json(await leaveRoom(id.data, req.user!.id));
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/:id/end', userLimiter('rooms_end'), async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: 'Invalid room id' });
    return;
  }
  const body = endSchema.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ error: 'Invalid input', details: body.error.issues });
    return;
  }
  try {
    res.json(await endRoom(id.data, req.user!.id, body.data.reason));
  } catch (err) {
    sendError(res, err);
  }
});

export default router;
