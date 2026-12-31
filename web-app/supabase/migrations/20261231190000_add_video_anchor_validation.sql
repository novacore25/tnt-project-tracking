-- Validasi keranjang kuning (TikTok Shop anchor product_id) & jumlah saves sementara dari Sync Metrik Publik.
-- Prinsip: jika content_uid sudah ada di `organic_videos` milik campaign, data resmi TikTok tetap jadi prioritas utama (0 request ke TikTok).

ALTER TABLE videos
  ADD COLUMN IF NOT EXISTS scraped_anchor_products jsonb,
  ADD COLUMN IF NOT EXISTS scraped_anchor_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS scraped_collect_count bigint DEFAULT 0;
