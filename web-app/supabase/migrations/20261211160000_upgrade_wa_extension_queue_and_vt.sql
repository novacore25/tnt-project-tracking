-- Migration: Upgrade WA Extension queue claim/lock & follow-up statuses
-- Timestamp: 20261211160000

-- 1. Tambah kolom claim/lock & histori follow-up per campaign_creator
ALTER TABLE campaign_creators
  ADD COLUMN IF NOT EXISTS wa_claimed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS wa_claimed_by_name TEXT,
  ADD COLUMN IF NOT EXISTS wa_claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS wa_last_followup_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS wa_last_followup_by TEXT;

CREATE INDEX IF NOT EXISTS idx_cc_wa_claim
  ON campaign_creators (campaign_id, wa_claimed_by, wa_claimed_at);

-- 2. Perluas status_followup pada wa_campaign_tags untuk alur VA & Overdue
ALTER TABLE wa_campaign_tags
  DROP CONSTRAINT IF EXISTS wa_campaign_tags_status_followup_check;

ALTER TABLE wa_campaign_tags
  ADD CONSTRAINT wa_campaign_tags_status_followup_check CHECK (
    status_followup IN (
      'ditawari',
      'mau_pending_listing',
      'follow_up_va',
      'follow_up_alamat',
      'follow_up_sampel',
      'follow_up_vt',
      'follow_up_pembayaran',
      'overdue',
      'selesai',
      'tidak_berminat'
    )
  );
