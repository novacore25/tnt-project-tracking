-- Simulasi Performa vs Daily langsung di PostgreSQL
-- Per Campaign: 56, 57, 141, 75

\set cid 75

WITH campaign_info AS (
  SELECT id, nama, start_date::date as start_date, end_date::date as end_date
  FROM campaigns
  WHERE id = :cid
),
approved_creators AS (
  SELECT cc.id as cc_id, lower(trim(c.username)) as username
  FROM campaign_creators cc
  LEFT JOIN creators c ON cc.creator_id = c.id
  WHERE cc.campaign_id = :cid AND cc.approval IN ('approved', 'alternate')
),
live_uids AS (
  SELECT DISTINCT trim(content_uid) as uid
  FROM organic_videos
  WHERE campaign_id = :cid AND (content_type ILIKE '%live%' OR content_type ILIKE '%livestream%')
),
all_approved_videos AS (
  -- Manual videos
  SELECT 
    CASE 
      WHEN v.link_video ~ '/video/([0-9]+)' THEN substring(v.link_video from '/video/([0-9]+)')
      WHEN v.content_uid IS NOT NULL AND v.content_uid <> '' THEN trim(v.content_uid)
      ELSE trim(v.link_video)
    END as video_id,
    v.created_at,
    v.link_video
  FROM videos v
  JOIN approved_creators ac ON v.campaign_creator_id = ac.cc_id
  WHERE v.link_video IS NOT NULL AND v.link_video !~* 'drive\.google\.com|docs\.google\.com'
  
  UNION
  
  -- Organic videos from approved creators
  SELECT 
    trim(ov.content_uid) as video_id,
    ov.post_time as created_at,
    'https://www.tiktok.com/@' || ov.creator_username || '/video/' || ov.content_uid as link_video
  FROM organic_videos ov
  JOIN approved_creators ac ON lower(trim(ov.creator_username)) = ac.username
  WHERE ov.campaign_id = :cid 
    AND (ov.content_type IS NULL OR (ov.content_type NOT ILIKE '%live%' AND ov.content_type NOT ILIKE '%livestream%'))
    AND ov.content_uid IS NOT NULL
),
filtered_videos AS (
  SELECT a.*, ci.start_date
  FROM all_approved_videos a
  CROSS JOIN campaign_info ci
  WHERE a.video_id NOT IN (SELECT uid FROM live_uids)
),
dated_videos AS (
  SELECT 
    video_id,
    -- Hitung canonical date
    CASE 
      -- 1. Coba ekstrak dari snowflake ID jika valid (>= start_date)
      WHEN video_id ~ '^[0-9]{18,19}$' 
           AND (video_id::bigint <= 9223372036854775807) 
           AND (video_id::bigint >> 32) >= extract(epoch from start_date::timestamp with time zone)
           AND (video_id::bigint >> 32) <= extract(epoch from now() + interval '2 days')
        THEN (to_timestamp(video_id::bigint >> 32) AT TIME ZONE 'Asia/Jakarta')::date
      -- 2. Fallback ke created_at (WIB) jika >= start_date
      WHEN created_at IS NOT NULL AND (created_at AT TIME ZONE 'Asia/Jakarta')::date >= start_date
        THEN (created_at AT TIME ZONE 'Asia/Jakarta')::date
      -- 3. Fallback ke start_date campaign
      ELSE start_date
    END as canonical_date
  FROM filtered_videos
)
SELECT 
  to_char(canonical_date, 'YYYY-MM') as month_group,
  COUNT(DISTINCT video_id) as count_unique_videos
FROM dated_videos
GROUP BY 1
ORDER BY 1;
