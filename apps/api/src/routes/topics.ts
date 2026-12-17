import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authMiddleware } from '../middleware/auth';
import { ipLimiter, userLimiter } from '../middleware/rateLimit';
import { findBestTopic } from '../services/topicMatcher';

const router = Router();

const matchSchema = z.object({
  topic: z.string().trim().min(3).max(200),
});

// Public: list of curated topics (limited by IP).
router.get('/', ipLimiter('topics_list'), async (req, res) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : null;
    const result = await pool.query(
      'SELECT id, title, slug, category, keywords FROM topics ' +
        'WHERE is_active = TRUE AND ($1::text IS NULL OR LOWER(category) = LOWER($1)) ' +
        'ORDER BY category, title',
      [category]
    );
    res.json({ count: result.rowCount, topics: result.rows });
  } catch (err) {
    console.error('Topics list error:', err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Logged in: find the closest curated topic for what the user typed.
router.post('/match', authMiddleware, userLimiter('topics_match'), async (req, res) => {
  const parsed = matchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid input', details: parsed.error.issues });
    return;
  }
  try {
    const result = await findBestTopic(parsed.data.topic);
    res.json({
      input: parsed.data.topic,
      normalizedInput: result.normalizedInput,
      isExactMatch: result.isExactMatch,
      matchScore: result.matchScore,
      matchedTopic: result.matchedTopic,
      alternatives: result.alternatives.map((a) => ({
        title: a.topic.title,
        category: a.topic.category,
        score: a.score,
      })),
    });
  } catch (err) {
    console.error('Topic match error:', err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

export default router;
