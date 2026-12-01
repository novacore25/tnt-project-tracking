-- 93-sync-tiktok-campaign-ids-dan-reroute-289.sql
-- Tujuan:
--   1. Melengkapi tiktok_campaign_ids pada 6 campaign lama (33, 37, 38, 39, 44, 46)
--      yang punya ID batch kedua di data sales/organic_videos agar tidak kehilangan data
--      saat filter gabungan (product_id + tiktok_campaign_id) diaktifkan.
--   2. Membersihkan 4 product_id nyasar di MS Glow Beauty (41) agar hanya berisi ID campaign TikTok valid.
--   3. Mengisi tiktok_campaign_ids untuk THE FACE (141) = {'7693827949956679432'}
--      (Community THE FACE 289 sudah berisi {'7709341779917276980'}).
--   4. Re-routing sales.campaign_id & organic_videos.campaign_id untuk 141 vs 289
--      agar Dashboard (vw_campaign_summary) juga 100% sinkron.

\pset pager off
\set ON_ERROR_STOP on

BEGIN;

-- 1. Lengkapi ID batch tambahan untuk 6 campaign lama
UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7584662142017324821', '7611394151699105556']::text[]
WHERE id = 33; -- OMG Makeup

UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7584710148561159956', '7617694973635233544', '7611387692267472660']::text[]
WHERE id = 37; -- WARDAH

UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7631144514002683665', '7643750076185200404']::text[]
WHERE id = 38; -- PWS

UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7615139819409622805', '7593232311572547349']::text[]
WHERE id = 39; -- NAISDAY

UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7597540592340436756', '7592895745331840789', '7644816288045483797']::text[]
WHERE id = 44; -- KIME

UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7631140567631972112', '7643606629893670677']::text[]
WHERE id = 46; -- SYB

-- 2. Bersihkan product_id nyasar di MS Glow Beauty (41)
UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7636980760977770248']::text[]
WHERE id = 41; -- MS Glow Beauty

-- 3. Isi tiktok_campaign_ids untuk THE FACE (141)
UPDATE campaigns
SET tiktok_campaign_ids = ARRAY['7693827949956679432']::text[]
WHERE id = 141; -- THE FACE

-- 4. Re-route campaign_id & sku_id pada sales & organic_videos untuk 141 vs 289
UPDATE sales s
SET
  campaign_id = 289,
  sku_id = COALESCE((SELECT sk.id FROM skus sk WHERE sk.campaign_id = 289 AND TRIM(sk.product_id) = TRIM(s.product_id) LIMIT 1), s.sku_id)
WHERE TRIM(s.tiktok_campaign_id) = '7709341779917276980'
  AND (s.campaign_id IS DISTINCT FROM 289);

UPDATE sales s
SET
  campaign_id = 141,
  sku_id = COALESCE((SELECT sk.id FROM skus sk WHERE sk.campaign_id = 141 AND TRIM(sk.product_id) = TRIM(s.product_id) LIMIT 1), s.sku_id)
WHERE TRIM(s.tiktok_campaign_id) = '7693827949956679432'
  AND (s.campaign_id IS DISTINCT FROM 141);

UPDATE organic_videos ov
SET campaign_id = 289
WHERE TRIM(ov.tiktok_campaign_id) = '7709341779917276980'
  AND (ov.campaign_id IS DISTINCT FROM 289);

UPDATE organic_videos ov
SET campaign_id = 141
WHERE TRIM(ov.tiktok_campaign_id) = '7693827949956679432'
  AND (ov.campaign_id IS DISTINCT FROM 141);

-- 5. Pastikan auto-sync scheduler di DB juga ter-pause
UPDATE tiktok_authorizations
SET is_scheduler_paused = true, updated_at = NOW()
WHERE is_scheduler_paused IS DISTINCT FROM true;

-- 6. GUARD VERIFIKASI: pastikan 0 campaign lama kehilangan baris sales maupun organic_videos!
DO $$
DECLARE
  v_dropped_campaigns int;
BEGIN
  WITH c_check AS (
    SELECT c.id, c.nama, c.tiktok_campaign_ids
    FROM campaigns c
    WHERE c.tiktok_campaign_ids IS NOT NULL
      AND array_length(c.tiktok_campaign_ids, 1) > 0
      AND c.id NOT IN (141, 289)
  ),
  diffs AS (
    SELECT
      cw.id,
      (SELECT COUNT(*) FROM sales s
       WHERE s.product_id IN (SELECT product_id FROM skus WHERE campaign_id = cw.id AND product_id IS NOT NULL)) as s_before,
      (SELECT COUNT(*) FROM sales s
       WHERE s.product_id IN (SELECT product_id FROM skus WHERE campaign_id = cw.id AND product_id IS NOT NULL)
         AND (
           (s.attribution_type = 'BUFFER_TRANSISI' AND s.campaign_id = cw.id)
           OR TRIM(s.tiktok_campaign_id) = ANY(cw.tiktok_campaign_ids)
         )) as s_after,
      (SELECT COUNT(DISTINCT ov.content_uid) FROM organic_videos ov
       WHERE ov.product_id IN (SELECT product_id FROM skus WHERE campaign_id = cw.id AND product_id IS NOT NULL)) as ov_before,
      (SELECT COUNT(DISTINCT ov.content_uid) FROM organic_videos ov
       WHERE ov.product_id IN (SELECT product_id FROM skus WHERE campaign_id = cw.id AND product_id IS NOT NULL)
         AND TRIM(ov.tiktok_campaign_id) = ANY(cw.tiktok_campaign_ids)) as ov_after
    FROM c_check cw
  )
  SELECT COUNT(*) INTO v_dropped_campaigns
  FROM diffs
  WHERE s_after < s_before OR ov_after < ov_before;

  IF v_dropped_campaigns > 0 THEN
    RAISE EXCEPTION 'ABORT: % campaign lama mengalami penurunan data!', v_dropped_campaigns;
  END IF;
END $$;

COMMIT;

-- Ringkasan hasil akhir semua campaign yang memiliki tiktok_campaign_ids
WITH c_with_tt AS (
  SELECT c.id, c.nama, c.tiktok_campaign_ids
  FROM campaigns c
  WHERE c.tiktok_campaign_ids IS NOT NULL AND array_length(c.tiktok_campaign_ids, 1) > 0
)
SELECT
  cw.id,
  cw.nama,
  cw.tiktok_campaign_ids,
  (SELECT COUNT(*) FROM sales s
   WHERE s.product_id IN (SELECT product_id FROM skus WHERE campaign_id = cw.id AND product_id IS NOT NULL)
     AND (
       (s.attribution_type = 'BUFFER_TRANSISI' AND s.campaign_id = cw.id)
       OR TRIM(s.tiktok_campaign_id) = ANY(cw.tiktok_campaign_ids)
     )) as sales_matched,
  (SELECT COUNT(DISTINCT ov.content_uid) FROM organic_videos ov
   WHERE ov.product_id IN (SELECT product_id FROM skus WHERE campaign_id = cw.id AND product_id IS NOT NULL)
     AND TRIM(ov.tiktok_campaign_id) = ANY(cw.tiktok_campaign_ids)) as orgvid_matched
FROM c_with_tt cw
ORDER BY cw.id;
