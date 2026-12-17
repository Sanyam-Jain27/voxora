# Voxora API

Backend for Voxora: real-time audio/video calls and structured discussions
(1-on-1, Group Discussion, Custom rooms) with live transcripts saved to S3/R2.

## Run locally

1. Start services from the repo root: docker compose up -d
2. Copy env: cp .env.example .env and set JWT_SECRET
3. Install and build: npm install && npm run build
4. Start: npm start (or npm run dev for auto-reload)

Local storage is SeaweedFS (S3 API) at http://localhost:8333. Postgres runs on port 5432 and Redis on port 6380.

## Deploy with Cloudflare R2

Only the environment variables change, no code changes:

    S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
    S3_REGION=auto
    S3_BUCKET=<your-r2-bucket>
    S3_ACCESS_KEY_ID=<r2-access-key>
    S3_SECRET_ACCESS_KEY=<r2-secret>
    S3_FORCE_PATH_STYLE=true
    S3_AUTO_CREATE_BUCKET=false

Create the bucket and an API token (Object Read & Write) in the Cloudflare
dashboard first. Also set a production DATABASE_URL, REDIS_URL and JWT_SECRET.

## First-time setup

From apps/api, after docker compose is up and .env exists:

    npm run db:migrate    (creates the tables)
    npm run db:seed       (adds 40 topics and 5 test users)
    npm run check:connections

Test users: alice, bob, carol, dave, erin at voxora.test. Password for all: Test@1234

## What the API does

Auth: POST /api/auth/register, POST /api/auth/login, GET /api/auth/me
Topics: GET /api/topics (public), POST /api/topics/match
Rooms: POST /api/rooms, GET /api/rooms/:id, POST /api/rooms/:id/join,
       POST /api/rooms/:id/leave, POST /api/rooms/:id/end
Random matching (Redis queue, ELO window): POST /api/rooms/match,
       GET /api/rooms/match/status, DELETE /api/rooms/match

Modes: ONE_ON_ONE (2 people), GD (up to 4), CUSTOM (2 to 4, default 4).
Duration is 10 or 20 minutes. A room can be rated or casual.

Socket.IO (login token required): join-room, leave-room, offer, answer,
ice-candidate, transcript-chunk. The server sends peer-joined, peer-left, room-ended.

When a call finishes (end, leave, disconnect or time up) the transcript is
saved once to S3 or R2 as transcripts/<roomId>/transcript.json, guarded by a
Redis lock, and the room is marked COMPLETED. ELO is never changed in part 1.

Rate limiting: every route is limited in Redis by IP and, when logged in or
logging in, also by user or account. Over the limit you get 429 with Retry-After.
