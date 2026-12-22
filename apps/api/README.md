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

## Part 2: AI analysis after a call

What happens when a call ends
  1. The call ends (end, leave, disconnect or time up). The transcript is saved to S3 or R2,
     the room becomes COMPLETED and, in the SAME database transaction, a row is written to
     ai_outbox (the transactional outbox pattern, so "call finished" and "AI job exists" can
     never disagree).
  2. A relay inside the API process publishes pending outbox rows to the Kafka topic
     voxora.transcript.finalized (message key = room id, so one room stays in order).
  3. A separate worker process (a Kafka consumer group) claims the job with one atomic
     database statement, downloads the transcript and loads each person's learner memory.
  4. Calls without enough speech (fewer than 6 sentences, or someone spoke fewer than 2 times)
     skip the AI and are saved as "not enough speech".
  5. Otherwise a LangGraph pipeline runs: Communication Coach and Domain Reviewer in
     parallel, then the Synthesizer (feedback, revision notes, questions, memory update),
     then the Critic, with at most ONE retry. Code checks (coverage, counts, questions tied
     to real transcript segments) run before the AI critic.
  6. In ONE transaction the worker saves the report, feedback, revision notes, questions and
     learner memory, settles ELO (rated rooms only) and marks the job COMPLETED.

Retries and failures
  Temporary errors (timeouts, 429, 5xx) put the job back in the outbox with a growing wait
  (30 s, 2 min, 10 min, 30 min), up to 5 attempts. Permanent errors (bad key, blocked prompt)
  or running out of attempts mark the job DEAD, the room FAILED with a short ai_error_message,
  and add a message to the dead-letter topic voxora.transcript.dlq. Jobs stuck in PROCESSING
  (a crashed worker) are recovered automatically. Duplicate Kafka messages are harmless.

ELO (computed in code, never by the AI)
  Overall score = 50% communication + 50% content. K = 24. For every pair of players the win
  fraction is 1 / (1 + 10^(-lead / 20)), so a small lead moves ratings a little and a big lead
  moves them a lot. With 3 or 4 players every pair counts, weighted by 1 / (n - 1). The change
  is added to the current rating (never below 100). Casual rooms and calls without enough
  speech never change ratings: elo_after stays equal to elo_before.

AI providers (free tiers)
  Gemini is tried first (GEMINI_MODEL, default gemini-3.5-flash-lite), then Groq
  (GROQ_MODEL, default openai/gpt-oss-120b). Set GEMINI_API_KEY and GROQ_API_KEY in .env.
  Everything the AI writes is marked aiGenerated: true with a notice that it can contain mistakes.

Run it
  docker compose up -d                  (Postgres, Redis, SeaweedFS S3, Kafka)
  npm run db:migrate && npm run db:seed
  npm run dev                           (API, outbox relay, matchmaking)
  npm run worker:dev                    (AI worker)
  Production build: npm run build, then npm start and npm run worker:start

Read APIs (login required, only people who were in the room)
  GET /api/rooms/:id/report            status, summary, your scores and ELO change, scoreboard
  GET /api/rooms/:id/mcqs              shared questions plus your own (?answers=false hides answers)
  GET /api/me/revision-notes           your notes (newest first, ?limit and ?cursor) and learner profile

Tests (they delete rooms and reset seed-user ratings, so they only run on a local database)
  npm run check:connections   Postgres, Redis and storage reachable
  npm run check:kafka         Kafka topics and a send/receive round trip
  npm run check:llm           both AI providers, JSON checking, fallback and error rules
  npm run check:persist       ELO maths and the one-transaction save (no servers needed)
  npm run check:pipeline      pipeline with fake agents (retry cap, parallel run) plus one real run
  npm run check:agents        the individual agents and the code checks
  npm run check:reads         the three read APIs (API running)
  npm run check:outbox        outbox and relay (API running, worker NOT running)
  npm run check:worker        worker retries, DLQ, recovery (API running, worker started with
                              AI_TEST_HOOKS=1 WORKER_BACKOFF_SECONDS=1,1,1,1 WORKER_REAP_EVERY_MS=2000)
  npm run check:part2         final end-to-end run (API and worker running)
                              npm run check:part2 -- --broken needs a worker started with invalid
                              keys: GEMINI_API_KEY=x GROQ_API_KEY=x npm run worker:start
