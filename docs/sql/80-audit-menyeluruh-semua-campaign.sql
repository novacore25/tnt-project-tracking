-- ==============================================================================
-- 80-audit-menyeluruh-semua-campaign.sql
-- AUDIT MENDIRIKAN DAN MENYELURUH SELURUH CAMPAIGN (30 Nov 2026)
-- Memeriksa:
-- 1. Video Anomali & Konsistensi (Out-of-period, Malformed ID, Livestream tersasar)
-- 2. Kreator (Approved, Pending, Not Approved, approved_at NULL, Duplikat)
-- 3. Finansial (Sales Organik, Refund, Ads, Unattributed GMV, Buffer Transisi)
-- 4. Livestream (Sessions vs Organic Live)
-- ==============================================================================

\pset pager off
\set ON_ERROR_STOP off

\echo '=============================================================================='
\echo '1. AUDIT VIDEO PER CAMPAIGN (ANOMALI, FORMAT, OUT-OF-PERIOD, LIVESTREAM)'
\echo '=============================================================================='

WITH live_uids AS (
    SELECT DISTINCT trim(content_uid) as uid
    FROM organic_videos
    WHERE lower(content_type) LIKE '%live%' AND content_uid IS NOT NULL AND trim(content_uid) != ''
    UNION
    SELECT DISTINCT trim(livestream_room_id) as uid
    FROM live_sessions
    WHERE livestream_room_id IS NOT NULL AND trim(livestream_room_id) != ''
),
video_parsed AS (
    SELECT 
        v.id as video_id,
        cc.campaign_id,
        c.nama as campaign_nama,
        c.start_date as campaign_start,
        c.end_date as campaign_end,
        cc.approval as creator_approval,
        v.link_video,
        v.content_uid,
        -- Ekstrak TikTok Video ID menggunakan substring scalar
        CASE 
            WHEN v.link_video ~ '/video/(\d+)' THEN substring(v.link_video from '/video/(\d+)')
            WHEN v.content_uid ~ '^\d+$' THEN trim(v.content_uid)
            ELSE NULL
        END as raw_vid_id,
        CASE
            WHEN v.link_video ~* 'drive\.google\.com|docs\.google\.com' THEN true
            ELSE false
        END as is_gdrive
    FROM videos v
    JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
    JOIN campaigns c ON cc.campaign_id = c.id
),
video_anomali AS (
    SELECT 
        vp.*,
        -- Cek livestream
        CASE 
            WHEN vp.raw_vid_id IS NOT NULL AND lu.uid IS NOT NULL THEN true
            WHEN vp.content_uid IS NOT NULL AND lu2.uid IS NOT NULL THEN true
            ELSE false
        END as is_livestream,
        -- Cek format ID (panjang 19 digit standard Snowflake)
        CASE 
            WHEN vp.raw_vid_id IS NOT NULL AND length(vp.raw_vid_id) = 19 AND vp.raw_vid_id ~ '^\d+$' THEN true
            ELSE false
        END as is_valid_snowflake_format,
        -- Hitung tanggal upload WIB dari Snowflake ID
        CASE 
            WHEN vp.raw_vid_id IS NOT NULL AND length(vp.raw_vid_id) = 19 AND vp.raw_vid_id ~ '^\d+$' THEN
                ((to_timestamp((vp.raw_vid_id::bigint >> 32)) AT TIME ZONE 'Asia/Jakarta'))::date
            ELSE NULL
        END as upload_date_wib
    FROM video_parsed vp
    LEFT JOIN live_uids lu ON lu.uid = vp.raw_vid_id
    LEFT JOIN live_uids lu2 ON lu2.uid = trim(vp.content_uid)
)
SELECT 
    campaign_id,
    substring(campaign_nama, 1, 30) as campaign,
    campaign_start,
    COUNT(*) as total_input_vids,
    COUNT(*) FILTER (WHERE is_livestream) as live_in_vids,
    COUNT(*) FILTER (WHERE is_gdrive) as gdrive_vids,
    COUNT(*) FILTER (WHERE NOT is_gdrive AND NOT is_livestream AND NOT is_valid_snowflake_format) as malformed_id_vids,
    COUNT(*) FILTER (WHERE NOT is_gdrive AND NOT is_livestream AND is_valid_snowflake_format AND upload_date_wib < campaign_start) as out_of_period_vids,
    COUNT(*) FILTER (WHERE NOT is_gdrive AND NOT is_livestream AND is_valid_snowflake_format AND upload_date_wib >= campaign_start AND creator_approval IN ('approved', 'alternate')) as valid_approved_vids,
    COUNT(*) FILTER (WHERE NOT is_gdrive AND NOT is_livestream AND is_valid_snowflake_format AND upload_date_wib >= campaign_start AND creator_approval = 'pending') as valid_pending_vids
FROM video_anomali
GROUP BY campaign_id, campaign_nama, campaign_start
HAVING COUNT(*) > 0
ORDER BY campaign_id;
