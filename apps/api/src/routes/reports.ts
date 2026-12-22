import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { userLimiter } from '../middleware/rateLimit';
import { getMcqs, getReport, listRevisionNotes } from '../services/reports';
import { sendError } from '../utils/errors';

const idSchema = z.string().uuid();
const mcqQuery = z.object({ answers: z.enum(['true', 'false']).default('true') });
const notesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});

// /api/rooms/:id/report and /api/rooms/:id/mcqs
export const roomReportRoutes = Router();
roomReportRoutes.use(authMiddleware);

roomReportRoutes.get('/:id/report', userLimiter('reports_get'), async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ error: 'Invalid room id' });
    return;
  }
  try {
    res.json(await getReport(id.data, req.user!.id));
  } catch (err) {
    sendError(res, err);
  }
});

roomReportRoutes.get('/:id/mcqs', userLimiter('mcqs_get'), async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  const q = mcqQuery.safeParse(req.query);
  if (!id.success || !q.success) {
    res.status(400).json({ error: 'Invalid input' });
    return;
  }
  try {
    res.json(await getMcqs(id.data, req.user!.id, q.data.answers === 'true'));
  } catch (err) {
    sendError(res, err);
  }
});

// /api/me/...
export const meRoutes = Router();
meRoutes.use(authMiddleware);

meRoutes.get('/revision-notes', userLimiter('notes_list'), async (req, res) => {
  const q = notesQuery.safeParse(req.query);
  if (!q.success) {
    res.status(400).json({ error: 'Invalid input', details: q.error.issues });
    return;
  }
  try {
    res.json(await listRevisionNotes(req.user!.id, q.data.limit, q.data.cursor));
  } catch (err) {
    sendError(res, err);
  }
});
