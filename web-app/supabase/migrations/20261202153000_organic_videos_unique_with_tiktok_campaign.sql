-- Preflight verified 2026-12-02 on db_tnt_project_system:
-- 1. organic_videos_content_product_key: UNIQUE NULLS NOT DISTINCT (content_uid, product_id)
-- 2. organic_videos: 91,380 rows; 0 NULL/empty/untrimmed tiktok_campaign_id; 0 NULL/empty product_id
-- 3. videos: exactly 10 auto-populated rows (added_by IS NULL) in campaign 141 whose content_uid
--    belongs exclusively to tiktok_campaign_id = '7709341779917276980' (campaign 289) in organic_videos.

BEGIN;

-- 1. Normalisasi nilai kosong / spasi pada tiktok_campaign_id agar fallback NULLS NOT DISTINCT konsisten
UPDATE organic_videos
SET tiktok_campaign_id = NULLIF(TRIM(tiktok_campaign_id), '')
WHERE tiktok_campaign_id IS NOT NULL
  AND (TRIM(tiktok_campaign_id) = '' OR tiktok_campaign_id <> TRIM(tiktok_campaign_id));

UPDATE sales
SET tiktok_campaign_id = NULLIF(TRIM(tiktok_campaign_id), '')
WHERE tiktok_campaign_id IS NOT NULL
  AND (TRIM(tiktok_campaign_id) = '' OR tiktok_campaign_id <> TRIM(tiktok_campaign_id));

-- 2. Ubah kunci unik organic_videos:
--    - Jika tiktok_campaign_id ada: unik per (content_uid, product_id, tiktok_campaign_id)
--    - Jika tiktok_campaign_id kosong/NULL: NULLS NOT DISTINCT membuat konflik tetap jatuh ke (content_uid, product_id)
ALTER TABLE organic_videos
  DROP CONSTRAINT IF EXISTS organic_videos_content_product_key;

ALTER TABLE organic_videos
  ADD CONSTRAINT organic_videos_content_product_campaign_key
  UNIQUE NULLS NOT DISTINCT (content_uid, product_id, tiktok_campaign_id);

-- 3. Index untuk mempercepat filter per tiktok_campaign_id
CREATE INDEX IF NOT EXISTS idx_organic_videos_tt_cid ON organic_videos (tiktok_campaign_id);
CREATE INDEX IF NOT EXISTS idx_sales_tt_cid ON sales (tiktok_campaign_id);

-- 4. Bersihkan HANYA 10 baris auto-populate (added_by IS NULL) di tabel videos campaign 141
--    yang content_uid-nya eksklusif milik campaign 289 (7709341779917276980) dan tidak ada
--    di campaign 141 (7693827949956679432). Input manual PIC (added_by IS NOT NULL) tidak tersentuh.
DO $$
DECLARE
  v_deleted integer := 0;
BEGIN
  WITH deleted AS (
    DELETE FROM videos v
    USING campaign_creators cc
    WHERE v.campaign_creator_id = cc.id
      AND cc.campaign_id = 141
      AND v.added_by IS NULL
      AND EXISTS (
        SELECT 1 FROM organic_videos ov289
        WHERE ov289.content_uid = COALESCE(v.content_uid, substring(v.link_video from '/video/(\d+)'))
          AND TRIM(ov289.tiktok_campaign_id) = '7709341779917276980'
      )
      AND NOT EXISTS (
        SELECT 1 FROM organic_videos ov141
        WHERE ov141.content_uid = COALESCE(v.content_uid, substring(v.link_video from '/video/(\d+)'))
          AND TRIM(ov141.tiktok_campaign_id) = '7693827949956679432'
      )
    RETURNING v.id
  )
  SELECT COUNT(*) INTO v_deleted FROM deleted;

  IF v_deleted > 10 THEN
    RAISE EXCEPTION 'Guard gagal: jumlah baris terhapus (%) melebihi 10 baris leak yang terverifikasi', v_deleted;
  END IF;

  RAISE NOTICE 'Berhasil membersihkan % baris video leak campaign 289 dari tabel videos campaign 141', v_deleted;
END $$;

COMMIT;
