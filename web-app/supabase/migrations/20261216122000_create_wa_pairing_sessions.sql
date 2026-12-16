-- Migration: Create WA Extension pairing sessions for cross-profile Chrome login
-- Timestamp: 20261216122000

CREATE TABLE IF NOT EXISTS wa_extension_pairing_sessions (
  id SERIAL PRIMARY KEY,
  pairing_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'consumed')),
  approved_profile_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  approved_email TEXT,
  approved_name TEXT,
  raw_token TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  approved_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wa_pairing_expires
  ON wa_extension_pairing_sessions (expires_at);
