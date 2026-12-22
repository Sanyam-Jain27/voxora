CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE ai_outbox (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id           UUID NOT NULL UNIQUE REFERENCES rooms(id) ON DELETE CASCADE,
  transcript_r2_key TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'PUBLISHED', 'PROCESSING', 'COMPLETED', 'DEAD')),
  attempts          INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts      INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  published_at      TIMESTAMPTZ,
  locked_at         TIMESTAMPTZ,
  locked_by         TEXT,
  last_error        TEXT,
  next_run_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX ai_outbox_due_idx ON ai_outbox (next_run_at) WHERE status = 'PENDING';
CREATE INDEX ai_outbox_stuck_idx ON ai_outbox (locked_at) WHERE status IN ('PUBLISHED', 'PROCESSING');
CREATE TRIGGER ai_outbox_updated_at BEFORE UPDATE ON ai_outbox
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE room_ai_reports (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id             UUID NOT NULL UNIQUE REFERENCES rooms(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL,
  model               TEXT NOT NULL,
  prompt_version      TEXT NOT NULL,
  summary             TEXT NOT NULL,
  overall_feedback    TEXT NOT NULL,
  insufficient_speech BOOLEAN NOT NULL DEFAULT FALSE,
  critic_retries      INTEGER NOT NULL DEFAULT 0 CHECK (critic_retries >= 0),
  raw_output_json     JSONB,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE user_room_feedback (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id              UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  communication_score  INTEGER CHECK (communication_score BETWEEN 0 AND 100),
  domain_score         INTEGER CHECK (domain_score BETWEEN 0 AND 100),
  overall_score        INTEGER CHECK (overall_score BETWEEN 0 AND 100),
  strengths_json       JSONB NOT NULL DEFAULT '[]',
  improvements_json    JSONB NOT NULL DEFAULT '[]',
  grounded_quotes_json JSONB NOT NULL DEFAULT '[]',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (room_id, user_id)
);
CREATE INDEX user_room_feedback_user_idx ON user_room_feedback (user_id, created_at DESC);

CREATE TABLE user_revision_notes (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id             UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  markdown_notes      TEXT NOT NULL,
  key_takeaways_json  JSONB NOT NULL DEFAULT '[]',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (room_id, user_id)
);
CREATE INDEX user_revision_notes_user_idx ON user_revision_notes (user_id, created_at DESC);

CREATE TABLE room_mcqs (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id                UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id                UUID REFERENCES users(id) ON DELETE CASCADE,
  question               TEXT NOT NULL,
  options_json           JSONB NOT NULL CHECK (jsonb_typeof(options_json) = 'array' AND jsonb_array_length(options_json) = 4),
  correct_index          INTEGER NOT NULL CHECK (correct_index BETWEEN 0 AND 3),
  explanation            TEXT NOT NULL,
  grounded_segment_index INTEGER CHECK (grounded_segment_index >= 0),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX room_mcqs_room_idx ON room_mcqs (room_id);
CREATE INDEX room_mcqs_user_idx ON room_mcqs (user_id);

CREATE TABLE user_ai_memory (
  user_id                    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  recurring_weaknesses_json  JSONB NOT NULL DEFAULT '[]',
  improved_areas_json        JSONB NOT NULL DEFAULT '[]',
  mastered_topics_json       JSONB NOT NULL DEFAULT '[]',
  recent_focus_json          JSONB NOT NULL DEFAULT '[]',
  last_room_id               UUID REFERENCES rooms(id) ON DELETE SET NULL,
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
