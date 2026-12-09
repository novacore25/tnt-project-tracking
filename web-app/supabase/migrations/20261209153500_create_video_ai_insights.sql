-- Migration: Create video_ai_insights, video_ai_jobs, and skus.image_url
-- Purpose: Store multimodal AI video analysis (transcript, hook, on-screen text, visual summary,
--          product match, top-3 concept predictions, human overrides) and per-campaign sync jobs.

ALTER TABLE skus
  ADD COLUMN IF NOT EXISTS image_url TEXT;

CREATE TABLE IF NOT EXISTS video_ai_insights (
  id SERIAL PRIMARY KEY,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  content_uid TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'done', 'unavailable', 'failed')),
  error_message TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  audio_type TEXT,
  audio_transcript TEXT,
  on_screen_text TEXT,
  hook_text TEXT,
  visual_summary TEXT,
  detected_sku_id INTEGER REFERENCES skus(id) ON DELETE SET NULL,
  product_match BOOLEAN,
  product_match_confidence INTEGER,
  visual_product_evidence TEXT,
  top_concepts JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_top1_concept_id INTEGER REFERENCES campaign_concepts(id) ON DELETE SET NULL,
  ai_top1_confidence INTEGER,
  human_override BOOLEAN NOT NULL DEFAULT FALSE,
  human_concept_id INTEGER REFERENCES campaign_concepts(id) ON DELETE SET NULL,
  human_updated_by TEXT,
  human_updated_at TIMESTAMPTZ,
  model_used TEXT,
  analyzed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT video_ai_insights_video_id_key UNIQUE (video_id)
);

CREATE INDEX IF NOT EXISTS idx_video_ai_insights_campaign_status
  ON video_ai_insights (campaign_id, status);

CREATE INDEX IF NOT EXISTS idx_video_ai_insights_content_uid
  ON video_ai_insights (content_uid);

CREATE INDEX IF NOT EXISTS idx_video_ai_insights_human_override
  ON video_ai_insights (campaign_id, human_override)
  WHERE human_override = TRUE;

CREATE TABLE IF NOT EXISTS video_ai_jobs (
  id SERIAL PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'paused', 'failed')),
  total_count INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  started_by TEXT,
  last_error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_video_ai_jobs_campaign_started
  ON video_ai_jobs (campaign_id, started_at DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tnt_hermes_reader') THEN
    GRANT SELECT ON video_ai_insights TO tnt_hermes_reader;
    GRANT SELECT ON video_ai_jobs TO tnt_hermes_reader;
  END IF;
END $$;
