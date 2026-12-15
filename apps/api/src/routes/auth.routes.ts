import bcrypt from "bcryptjs";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { pool } from "../../../../packages/db/src/pool";
import { AuthRequest, requireAuth } from "../middleware/auth.middleware";
import { slidingWindowLimiter } from "../middleware/rateLimit.middleware";

export const authRouter = Router();

const signupIpLimit = slidingWindowLimiter({
  namespace: "signup",
  scope: "ip",
  limit: 5,
  windowSeconds: 900,
});

const loginIpLimit = slidingWindowLimiter({
  namespace: "login",
  scope: "ip",
  limit: 10,
  windowSeconds: 60,
});

const meAccountLimit = slidingWindowLimiter({
  namespace: "me",
  scope: "account",
  limit: 60,
  windowSeconds: 60,
});

const signupSchema = z.object({
  email: z.string().email(),
  username: z.string().min(3).max(50).regex(/^[a-zA-Z0-9_]+$/),
  password: z.string().min(8),
  target_goal: z.enum(["INTERVIEWS", "GD_PREP", "IELTS", "GENERAL_FLUENCY"]).optional(),
});

authRouter.post("/signup", signupIpLimit, async (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { email, username, password, target_goal } = parsed.data;
  const passwordHash = await bcrypt.hash(password, 12);

  try {
    const { rows } = await pool.query(
      `INSERT INTO users (email, username, password_hash, auth_provider, target_goal)
       VALUES ($1, $2, $3, 'LOCAL', $4)
       RETURNING id, email, username, elo_rating, peak_elo, target_goal`,
      [email.toLowerCase(), username, passwordHash, target_goal ?? "GENERAL_FLUENCY"]
    );

    const user = rows[0];
    const token = jwt.sign({ sub: user.id }, process.env.JWT_SECRET!, { expiresIn: "7d" });
    res.status(201).json({ token, user });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "Email or username already exists" });
      return;
    }
    throw err;
  }
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post("/login", loginIpLimit, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { rows } = await pool.query(
    `SELECT id, email, username, password_hash, elo_rating, peak_elo, target_goal
     FROM users WHERE email = $1`,
    [parsed.data.email.toLowerCase()]
  );

  const user = rows[0];
  if (!user?.password_hash || !(await bcrypt.compare(parsed.data.password, user.password_hash))) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }

  const token = jwt.sign({ sub: user.id }, process.env.JWT_SECRET!, { expiresIn: "7d" });
  const { password_hash: _, ...safeUser } = user;
  res.json({ token, user: safeUser });
});

authRouter.get("/me", requireAuth, meAccountLimit, async (req: AuthRequest, res) => {
  const { rows } = await pool.query(
    `SELECT id, email, username, elo_rating, peak_elo, total_rated_calls, total_practice_calls, target_goal
     FROM users WHERE id = $1`,
    [req.userId]
  );

  if (!rows[0]) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  res.json({ user: rows[0] });
});