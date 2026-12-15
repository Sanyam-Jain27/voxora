import "dotenv/config";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pool } from "../../../packages/db/src/pool";
import { authRouter } from "./routes/auth.routes";
import { redis } from "./services/redis.client";

const app = express();
app.set("trust proxy", 1);
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1");
  const pong = await redis.ping();
  res.json({ status: "ok", postgres: "up", redis: pong });
});

app.use("/api/auth", authRouter);

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`Voxora API running on http://localhost:${port}`);
});