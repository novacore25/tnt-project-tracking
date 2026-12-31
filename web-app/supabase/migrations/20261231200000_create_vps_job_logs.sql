-- Tabel terpusat monitoring seluruh job background & sync VPS (ditampilkan di /activity-log).
-- Mengumpulkan log untuk: creator_uid_sync, public_metrics_sync, video_ai_sync, orders_ingest, system.

CREATE TABLE IF NOT EXISTS vps_job_logs (
  id bigserial PRIMARY KEY,
  job_type text NOT NULL,
  title text NOT NULL,
  campaign_id integer REFERENCES campaigns(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'partial', 'paused', 'failed')),
  total_count integer NOT NULL DEFAULT 0,
  processed_count integer NOT NULL DEFAULT 0,
  success_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  warning_count integer NOT NULL DEFAULT 0,
  started_by text,
  current_step text,
  last_error text,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  activity_logs jsonb NOT NULL DEFAULT '[]'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_vps_job_logs_started_at ON vps_job_logs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_vps_job_logs_type_started ON vps_job_logs (job_type, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_vps_job_logs_status ON vps_job_logs (status);
