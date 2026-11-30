-- Migration: 20261130123500_global_fix_approved_at_and_dedup_videos.sql
-- Description:
-- 1. Global fix approved_at pada campaign_creators:
--    Menyelaraskan 484 baris kreator approved yang sebelumnya approved_at bernilai NULL
--    (terutama akibat pembuatan otomatis saat Bulk Import Link Video).
--    Diset approved_at = created_at agar tercatat akurat di kartu performa bulanan.
-- 2. Deduplikasi 4 baris video berlebih pada campaign 75 (content_uid: 7704287864623828245).

-- PREFLIGHT CHECK (Berdasarkan audit 30 Nov 2026):
-- - 484 baris campaign_creators dengan approval = 'approved' AND approved_at IS NULL (15 campaign).
-- - 4 baris duplikat videos ID 78955, 78956, 78957, 78958 pada campaign 75.

BEGIN;

-- 1. Update approved_at untuk seluruh kreator yang sudah approved tetapi approved_at NULL
UPDATE campaign_creators
SET approved_at = COALESCE(created_at, NOW())
WHERE approval = 'approved' AND approved_at IS NULL;

-- 2. Hapus 4 baris duplikat video pada campaign 75 (menyisakan ID 77088 yang asli)
DELETE FROM videos 
WHERE id IN (78955, 78956, 78957, 78958);

COMMIT;
