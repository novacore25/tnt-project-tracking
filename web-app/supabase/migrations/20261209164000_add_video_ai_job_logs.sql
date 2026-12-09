-- Migration: Add current_step and activity_logs to video_ai_jobs
-- Purpose: Support 1-line live AI status + scrollable terminal log accordion in UI.

ALTER TABLE video_ai_jobs
  ADD COLUMN IF NOT EXISTS current_step TEXT,
  ADD COLUMN IF NOT EXISTS activity_logs JSONB NOT NULL DEFAULT '[]'::jsonb;
