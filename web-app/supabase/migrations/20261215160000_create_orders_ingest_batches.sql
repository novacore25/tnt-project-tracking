-- Migration: Create orders_ingest_batches for Affiliate Orders auto-sync audit log
-- Timestamp: 20261215160000

CREATE TABLE IF NOT EXISTS orders_ingest_batches (
  id SERIAL PRIMARY KEY,
  profile_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  pic_name TEXT NOT NULL,
  pic_email TEXT,
  source TEXT NOT NULL DEFAULT 'orders-export-extension',
  file_name TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  unmapped_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (
    status IN ('processing', 'success', 'partial_error', 'failed')
  ),
  error_details JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_orders_ingest_batches_created
  ON orders_ingest_batches (created_at DESC);
