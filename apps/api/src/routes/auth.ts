import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authMiddleware } from '../middleware/auth';
import { signToken } from '../utils/token';
import { ipLimiter, loginLimiter, userLimiter } from '../middleware/rateLimit';
import { rateLimits } from '../config/rateLimits';

const router = Router();

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(72),
  displayName: z.string().trim().min(2).max(40),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(72),
});

router.post('/register', ipLimiter('register', rateLimits.register), async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid input', details: parsed.error.issues });
    return;
  }
  const { email, password, displayName } = parsed.data;

  try {
    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query(
      'INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3) ' +
        'RETURNING id, email, display_name, elo_rating',
      [email, hash, displayName]
    );
    const user = result.rows[0];
    const token = signToken({ id: user.id, email: user.email, displayName: user.display_name });
    res.status(201).json({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        eloRating: user.elo_rating,
      },
    });
  } catch (err: any) {
    if (err.code === '23505') {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }
    console.error('Register error:', err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

router.post('/login', loginLimiter(), async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid input', details: parsed.error.issues });
    return;
  }
  const { email, password } = parsed.data;

  try {
    const result = await pool.query(
      'SELECT id, email, password_hash, display_name, elo_rating FROM users WHERE LOWER(email) = $1',
      [email]
    );
    const user = result.rows[0];
    const ok = user ? await bcrypt.compare(password, user.password_hash) : false;
    if (!user || !ok) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    const token = signToken({ id: user.id, email: user.email, displayName: user.display_name });
    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        eloRating: user.elo_rating,
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

router.get('/me', authMiddleware, userLimiter('auth_me'), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, email, display_name, elo_rating, total_rated_calls, created_at FROM users WHERE id = $1',
      [req.user!.id]
    );
    const user = result.rows[0];
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      eloRating: user.elo_rating,
      totalRatedCalls: user.total_rated_calls,
      createdAt: user.created_at,
    });
  } catch (err) {
    console.error('Me error:', err);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

export default router;
