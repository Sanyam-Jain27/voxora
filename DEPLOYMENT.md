# Voxora Free-Tier Production Deployment Guide

This guide deploys **Voxora** publicly on **$0/month free tiers** so recruiters and real users can open it from any laptop or phone over HTTPS.

## Recommended Free Architecture ($0/month)

| Component | Free Provider | Notes |
|-----------|---------------|-------|
| Frontend (`apps/web`) | **Vercel** | Free forever, instant HTTPS, SPA routing via `apps/web/vercel.json` |
| Part 1 API (`apps/api`) | **Render** (Docker Free) | Node/Express + Socket.IO signaling (`apps/api/Dockerfile`) |
| Part 2 FastAPI (`apps/api-py`) | **Render** (Docker Free) | FastAPI + embedded AI worker (`WORKER_MODE=outbox`, `EMBED_AI_WORKER=true`) |
| PostgreSQL | **Neon** | Free forever (1 GB, no credit card, never expires) |
| Redis | **Upstash** | Free forever (`rediss://...` TLS URL) |
| S3 Object Storage | **Cloudflare R2** | Free forever (10 GB storage, 1M writes/mo, 0 egress fees) |
| AI + Live Captions | **Gemini + Groq** | Free tiers (verbatim Hindi/Hinglish/English Whisper + LangGraph coaching) |

> **About Kafka in production:** Aiven's free Kafka tier is being retired on Jan 16, 2027, and Confluent/Redpanda only offer time-limited trial credits.
> - For **$0 forever with zero VM ops**, `WORKER_MODE=outbox` uses PostgreSQL `ai_outbox` with atomic `FOR UPDATE SKIP LOCKED` (same retry, backoff, reaper, and idempotency guarantees!).
> - To run **real Kafka in production at $0**, deploy `docker-compose.yml` on an **Oracle Cloud Always Free ARM VM** (4 OCPUs / 24 GB RAM) and keep `WORKER_MODE=kafka` (also supports cloud Kafka via `KAFKA_SECURITY_PROTOCOL=SASL_SSL`, `KAFKA_SASL_USERNAME`, `KAFKA_SASL_PASSWORD`).

---

## Step 1 — Push Clean Code to GitHub

`.gitignore` already excludes `.env`, `node_modules/`, `.venv/`, `__pycache__/`, and `dist/`.

```bash
git status
git add .
git commit -m "Add FastAPI AI pipeline, React frontend, video call captions, and deploy configs"
git push origin main
```

---

## Step 2 — Create Free Cloud Databases & Storage

1. **Neon (Postgres)**: https://neon.tech → Create project `voxora` → copy the `DATABASE_URL` (`postgresql://...?sslmode=require`).
   Run your migrations once from your laptop:
   ```bash
   cd apps/api
   DATABASE_URL="<YOUR_NEON_URL>" npm run db:migrate
   DATABASE_URL="<YOUR_NEON_URL>" npm run db:seed
   ```
   (The `user_personal_notes` table is auto-created by FastAPI on startup, or run `003_personal_notes.sql` too.)
2. **Upstash (Redis)**: https://upstash.com → Create Redis DB → copy the `rediss://...` URL.
3. **Cloudflare R2 (S3)**: https://dash.cloudflare.com → R2 → Create bucket `voxora-transcripts` → Create API token (Object Read & Write) → copy `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
4. Generate one strong shared `JWT_SECRET`:
   ```bash
   openssl rand -hex 32
   ```

---

## Step 3 — Deploy Both Backends on Render (Free)

1. Go to https://render.com → **New → Blueprint** → connect your GitHub repo (`render.yaml` is already in the root!).
2. Fill in the prompted env vars (make sure `JWT_SECRET`, `DATABASE_URL`, `REDIS_URL`, and `S3_*` match across **both** services).
3. Wait for both to go live and copy their URLs:
   - `https://voxora-core-api.onrender.com`
   - `https://voxora-ai-api.onrender.com`
4. Verify:
   - `https://voxora-core-api.onrender.com/health` → `{"status":"ok"}`
   - `https://voxora-ai-api.onrender.com/ready` → `{"status":"ready",...}`

---

## Step 4 — Deploy Frontend on Vercel (Free)

1. Go to https://vercel.com → **Add New → Project** → select your GitHub repo.
2. Set **Root Directory** to `apps/web`.
3. Add **Environment Variables**:
   - `VITE_API_URL` = `https://voxora-core-api.onrender.com`
   - `VITE_AI_API_URL` = `https://voxora-ai-api.onrender.com`
   - `VITE_SOCKET_URL` = `https://voxora-core-api.onrender.com`
4. Click **Deploy** → copy your live URL (e.g. `https://voxora.vercel.app`).

---

## Step 5 — Set CORS on Render & Verify Live

Update these env vars on Render to match your exact Vercel URL:
- `voxora-core-api`: `CORS_ORIGIN=https://voxora.vercel.app`
- `voxora-ai-api`: `CORS_ORIGINS=https://voxora.vercel.app`

Render auto-redeploys. Open your Vercel URL on both laptop and phone — you're live!
