import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { userLimiter } from '../middleware/rateLimit';
import { startSearch, getMatchStatus, cancelSearch } from '../services/matchmaking';
import { sendError } from '../utils/errors';

const router = Router();
router.use(authMiddleware);

const searchSchema = z.object({
  mode: z.enum(['ONE_ON_ONE', 'GD']),
  isRated: z.boolean().default(false),
  durationMinutes: z.union([z.literal(10), z.literal(20)]),
  topic: z.string().trim().min(3).max(200).optional(),
});

router.post('/', userLimiter('rooms_match'), async (req, res) => {
  const parsed = searchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid input', details: parsed.error.issues });
    return;
  }
  try {
    res.json(await startSearch(req.user!, parsed.data));
  } catch (err) {
    sendError(res, err);
  }
});

// The app asks this every couple of seconds while searching.
router.get(
  '/status',
  userLimiter('rooms_match_status', { limit: 120, windowSec: 60 }, { limit: 300, windowSec: 60 }),
  async (req, res) => {
    try {
      res.json(await getMatchStatus(req.user!.id));
    } catch (err) {
      sendError(res, err);
    }
  }
);

router.delete('/', userLimiter('rooms_match_cancel'), async (req, res) => {
  try {
    res.json(await cancelSearch(req.user!.id));
  } catch (err) {
    sendError(res, err);
  }
});

export default router;
