CREATE TABLE users (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email             TEXT NOT NULL,
  password_hash     TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  elo_rating        INTEGER NOT NULL DEFAULT 1200,
  total_rated_calls INTEGER NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX users_email_unique ON users (LOWER(email));

CREATE TABLE topics (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title      TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  category   TEXT NOT NULL,
  keywords   TEXT[] NOT NULL DEFAULT '{}',
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX topics_title_unique ON topics (LOWER(title));

CREATE TABLE rooms (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  mode              TEXT NOT NULL CHECK (mode IN ('ONE_ON_ONE', 'GD', 'CUSTOM')),
  max_participants  INTEGER NOT NULL CHECK (max_participants BETWEEN 2 AND 4),
  duration_minutes  INTEGER NOT NULL CHECK (duration_minutes IN (10, 20)),
  is_rated          BOOLEAN NOT NULL DEFAULT FALSE,
  topic             TEXT,
  matched_topic_id  UUID REFERENCES topics(id) ON DELETE SET NULL,
  topic_match_score NUMERIC(4,3),
  call_status       TEXT NOT NULL DEFAULT 'WAITING'
                    CHECK (call_status IN ('WAITING', 'ACTIVE', 'COMPLETED', 'ENDED')),
  started_at        TIMESTAMPTZ,
  expires_at        TIMESTAMPTZ,
  ended_at          TIMESTAMPTZ,
  transcript_r2_key TEXT,
  ai_status         TEXT NOT NULL DEFAULT 'PENDING'
                    CHECK (ai_status IN ('PENDING', 'COMPLETED', 'FAILED')),
  ai_error_message  TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT rooms_mode_cap CHECK (
    (mode = 'ONE_ON_ONE' AND max_participants = 2)
    OR (mode = 'GD' AND max_participants = 4)
    OR mode = 'CUSTOM'
  )
);
CREATE INDEX rooms_open_idx
  ON rooms (mode, is_rated, duration_minutes, created_at)
  WHERE call_status IN ('WAITING', 'ACTIVE');
CREATE INDEX rooms_expiry_idx
  ON rooms (expires_at)
  WHERE call_status = 'ACTIVE';

CREATE TABLE room_participants (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id    UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  elo_before INTEGER NOT NULL,
  elo_after  INTEGER,
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX room_participants_active_unique
  ON room_participants (room_id, user_id)
  WHERE left_at IS NULL;
CREATE INDEX room_participants_room_idx ON room_participants (room_id);
CREATE INDEX room_participants_user_idx ON room_participants (user_id);
