-- Migration: Create WhatsApp Extension tables (extension_tokens, wa_campaign_tags, wa_messages)
-- Timestamp: 20261211130000
-- Reference: wa-extension-implementation-plan.md

-- 1. Token akses ekstensi per PIC (aman untuk banyak Chrome Profile per akun WA)
CREATE TABLE IF NOT EXISTS extension_tokens (
  id SERIAL PRIMARY KEY,
  profile_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Chrome Extension WA',
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_extension_tokens_profile
  ON extension_tokens (profile_id, created_at DESC);

-- 2. Tag Campaign & Status Follow-Up WhatsApp (tidak otomatis membuat baris campaign_creators)
CREATE TABLE IF NOT EXISTS wa_campaign_tags (
  id SERIAL PRIMARY KEY,
  phone_normalized TEXT NOT NULL,
  creator_id INTEGER REFERENCES creators(id) ON DELETE SET NULL,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  status_followup TEXT NOT NULL CHECK (
    status_followup IN (
      'ditawari',
      'mau_pending_listing',
      'follow_up_alamat',
      'follow_up_sampel',
      'follow_up_vt',
      'follow_up_pembayaran',
      'selesai',
      'tidak_berminat'
    )
  ),
  notes TEXT,
  last_pic_profile_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_pic_name TEXT,
  last_pic_email TEXT,
  last_wa_account TEXT,
  last_chat_direction TEXT CHECK (last_chat_direction IN ('in', 'out')),
  last_chat_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_wa_campaign_tags_phone_campaign UNIQUE (phone_normalized, campaign_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_campaign_tags_phone
  ON wa_campaign_tags (phone_normalized, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_wa_campaign_tags_creator
  ON wa_campaign_tags (creator_id)
  WHERE creator_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wa_campaign_tags_campaign
  ON wa_campaign_tags (campaign_id, updated_at DESC);

-- 3. Histori chat ringan (maksimal 10 inbound + 10 outbound terbaru per nomor, siap untuk AI Fase 2)
CREATE TABLE IF NOT EXISTS wa_messages (
  id SERIAL PRIMARY KEY,
  phone_normalized TEXT NOT NULL,
  creator_id INTEGER REFERENCES creators(id) ON DELETE SET NULL,
  wa_account TEXT NOT NULL,
  wa_message_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  sender_name TEXT,
  message_text TEXT NOT NULL,
  quoted_message_text TEXT,
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (
    message_type IN ('text', 'image', 'video', 'document', 'audio', 'other')
  ),
  sent_at TIMESTAMPTZ,
  sent_at_raw TEXT,
  synced_by_profile_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  synced_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_wa_messages_phone_msg_id UNIQUE (phone_normalized, wa_message_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_messages_phone_dir_sent
  ON wa_messages (phone_normalized, direction, sent_at DESC NULLS LAST, id DESC);

CREATE INDEX IF NOT EXISTS idx_wa_messages_creator
  ON wa_messages (creator_id)
  WHERE creator_id IS NOT NULL;
