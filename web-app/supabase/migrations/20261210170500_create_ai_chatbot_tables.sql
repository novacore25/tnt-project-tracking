-- Migration: Create AI Chatbot tables (per-user sessions, full message history, rolling context summary, and long-term user memories)

CREATE TABLE IF NOT EXISTS ai_chat_sessions (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Obrolan Baru',
  context_summary TEXT,
  summarized_up_to_id INTEGER NOT NULL DEFAULT 0,
  last_campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_user_updated
  ON ai_chat_sessions (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_chat_messages (
  id SERIAL PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_session_id
  ON ai_chat_messages (session_id, id ASC);

CREATE TABLE IF NOT EXISTS ai_user_memories (
  id SERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  memory_key TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ai_user_memories_user_key_unique UNIQUE (user_id, memory_key)
);

CREATE INDEX IF NOT EXISTS idx_ai_user_memories_user
  ON ai_user_memories (user_id, updated_at DESC);
