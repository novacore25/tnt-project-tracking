-- Simpan metrik video TikTok publik sementara saat Bulk Import (views, likes, comments, shares, durasi, tanggal post).
-- Sumber resmi tetap `organic_videos`: seluruh query & UI wajib mendahulukan `organic_videos` jika `content_uid` sudah terkoneksi.

ALTER TABLE videos
  ADD COLUMN IF NOT EXISTS scraped_views bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scraped_likes bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scraped_comments bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scraped_shares bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scraped_duration text,
  ADD COLUMN IF NOT EXISTS scraped_post_time timestamptz,
  ADD COLUMN IF NOT EXISTS scraped_at timestamptz;
