-- Simpan pemilik asli video dari hasil Sync Metrik Publik TikTok
-- agar tab "Riwayat & Audit Import" bisa menampilkan pemilik asli video (fallback via video ID)
-- dan mendeteksi jika link video ternyata milik username lain.

ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS scraped_author_username text,
  ADD COLUMN IF NOT EXISTS scraped_author_uid text;
