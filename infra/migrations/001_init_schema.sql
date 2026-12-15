CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    username VARCHAR(50) UNIQUE NOT NULL,
    password_hash TEXT,
    auth_provider VARCHAR(20) NOT NULL DEFAULT 'LOCAL',
    avatar_url TEXT,
    elo_rating INT NOT NULL DEFAULT 1000 CHECK (elo_rating >= 100),
    peak_elo INT NOT NULL DEFAULT 1000,
    total_rated_calls INT NOT NULL DEFAULT 0,
    total_practice_calls INT NOT NULL DEFAULT 0,
    target_goal VARCHAR(50) NOT NULL DEFAULT 'GENERAL_FLUENCY',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_elo_rating ON users (elo_rating);

CREATE TABLE rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    room_mode VARCHAR(20) NOT NULL CHECK (room_mode IN ('ONE_ON_ONE', 'GD')),
    match_type VARCHAR(20) NOT NULL CHECK (match_type IN ('RANDOM', 'FRIEND')),
    is_rated BOOLEAN NOT NULL DEFAULT TRUE,
    invite_code VARCHAR(12) UNIQUE,
    topic TEXT,
    max_participants INT NOT NULL DEFAULT 2 CHECK (max_participants BETWEEN 2 AND 8),
    call_status VARCHAR(20) NOT NULL DEFAULT 'WAITING'
        CHECK (call_status IN ('WAITING', 'ACTIVE', 'COMPLETED', 'CANCELLED')),
    started_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    duration_seconds INT DEFAULT 0 CHECK (duration_seconds >= 0),
    transcript_r2_key TEXT,
    ai_status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (ai_status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
    ai_error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_friend_invite_code CHECK (
        (match_type = 'FRIEND' AND invite_code IS NOT NULL) OR
        (match_type = 'RANDOM' AND invite_code IS NULL)
    )
);

CREATE INDEX idx_rooms_invite_code ON rooms (invite_code) WHERE invite_code IS NOT NULL;
CREATE INDEX idx_rooms_ai_status ON rooms (ai_status) WHERE ai_status IN ('PENDING', 'PROCESSING', 'FAILED');
CREATE INDEX idx_rooms_created_at ON rooms (created_at DESC);

CREATE TABLE room_participants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL DEFAULT 'MEMBER' CHECK (role IN ('HOST', 'MEMBER')),
    speaker_label VARCHAR(30) NOT NULL,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at TIMESTAMPTZ,
    spoken_seconds INT NOT NULL DEFAULT 0 CHECK (spoken_seconds >= 0),
    elo_before INT NOT NULL CHECK (elo_before >= 100),
    elo_after INT NOT NULL CHECK (elo_after >= 100),
    elo_delta INT NOT NULL DEFAULT 0,
    feedback_status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (feedback_status IN ('PENDING', 'READY', 'FAILED')),
    CONSTRAINT uq_room_participant UNIQUE (room_id, user_id),
    CONSTRAINT uq_room_speaker_label UNIQUE (room_id, speaker_label)
);

CREATE INDEX idx_participants_user_joined ON room_participants (user_id, joined_at DESC);
CREATE INDEX idx_participants_room ON room_participants (room_id);

CREATE TABLE processed_events (
    event_id UUID NOT NULL,
    consumer_group VARCHAR(100) NOT NULL,
    topic VARCHAR(100) NOT NULL,
    event_type VARCHAR(50) NOT NULL,
    room_id UUID REFERENCES rooms(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PROCESSING'
        CHECK (status IN ('PROCESSING', 'COMPLETED', 'FAILED')),
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    PRIMARY KEY (event_id, consumer_group)
);

CREATE INDEX idx_processed_events_room ON processed_events (room_id) WHERE room_id IS NOT NULL;
CREATE INDEX idx_processed_events_processed_at ON processed_events (processed_at DESC);

CREATE TABLE revision_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    overall_summary TEXT NOT NULL,
    strengths JSONB NOT NULL DEFAULT '[]'::jsonb,
    mistakes JSONB NOT NULL DEFAULT '[]'::jsonb,
    recommended_drills JSONB NOT NULL DEFAULT '[]'::jsonb,
    critic_passed BOOLEAN NOT NULL DEFAULT FALSE,
    critic_retries INT NOT NULL DEFAULT 0 CHECK (critic_retries >= 0),
    model_version VARCHAR(100),
    user_notes TEXT NOT NULL DEFAULT '',
    is_bookmarked BOOLEAN NOT NULL DEFAULT FALSE,
    langfuse_trace_id VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_revision_notes_room_user UNIQUE (room_id, user_id)
);

CREATE INDEX idx_revision_notes_user_created ON revision_notes (user_id, created_at DESC);
CREATE INDEX idx_revision_notes_mistakes_gin ON revision_notes USING GIN (mistakes);

CREATE TABLE quiz_questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    revision_note_id UUID REFERENCES revision_notes(id) ON DELETE SET NULL,
    question_index SMALLINT NOT NULL CHECK (question_index BETWEEN 1 AND 10),
    concept_tag VARCHAR(100) NOT NULL,
    category VARCHAR(50) NOT NULL,
    prompt TEXT NOT NULL,
    options JSONB NOT NULL,
    correct_option_index SMALLINT NOT NULL CHECK (correct_option_index BETWEEN 0 AND 3),
    explanation TEXT NOT NULL,
    source_quote TEXT,
    selected_option_index SMALLINT CHECK (selected_option_index BETWEEN 0 AND 3),
    is_correct BOOLEAN,
    answered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_quiz_room_user_index UNIQUE (room_id, user_id, question_index)
);

CREATE INDEX idx_quiz_user_concept ON quiz_questions (user_id, concept_tag);
CREATE INDEX idx_quiz_room_user ON quiz_questions (room_id, user_id);

CREATE TABLE coaching_memories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_room_id UUID REFERENCES rooms(id) ON DELETE SET NULL,
    category VARCHAR(50) NOT NULL,
    concept_tag VARCHAR(100) NOT NULL,
    mistake_summary TEXT NOT NULL,
    example_quote TEXT NOT NULL,
    suggested_fix TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'IMPROVING', 'MASTERED')),
    occurrence_count INT NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
    consecutive_correct_mcqs INT NOT NULL DEFAULT 0 CHECK (consecutive_correct_mcqs >= 0),
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    embedding VECTOR(768) NOT NULL,
    CONSTRAINT uq_coaching_memories_user_concept UNIQUE (user_id, concept_tag)
);

CREATE INDEX idx_memories_user_status ON coaching_memories (user_id, status, last_seen_at DESC);
CREATE INDEX idx_memories_embedding_hnsw ON coaching_memories USING hnsw (embedding vector_cosine_ops);

CREATE TABLE coach_chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    thread_id UUID NOT NULL,
    pinned_note_id UUID REFERENCES revision_notes(id) ON DELETE SET NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('USER', 'ASSISTANT', 'TOOL')),
    content TEXT NOT NULL,
    tool_calls JSONB NOT NULL DEFAULT '[]'::jsonb,
    citations JSONB NOT NULL DEFAULT '[]'::jsonb,
    langfuse_trace_id VARCHAR(128),
    token_usage JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_coach_chat_user_thread_time ON coach_chat_messages (user_id, thread_id, created_at ASC);
CREATE INDEX idx_coach_chat_pinned_note ON coach_chat_messages (pinned_note_id) WHERE pinned_note_id IS NOT NULL;