WITH approved_cc AS (
  SELECT cc.id, c.username
  FROM campaign_creators cc
  JOIN creators c ON cc.creator_id = c.id
  WHERE cc.campaign_id = 57 AND cc.approval IN ('approved', 'alternate')
),
all_vids AS (
  SELECT v.id, v.campaign_creator_id, v.link_video, v.created_at, acc.username
  FROM videos v
  JOIN approved_cc acc ON v.campaign_creator_id = acc.id
  WHERE v.link_video IS NOT NULL AND v.link_video !~* 'drive\.google\.com|docs\.google\.com'
)
SELECT 
  COUNT(*) as total_vids,
  COUNT(CASE WHEN created_at IS NULL THEN 1 END) as null_created_at,
  COUNT(CASE WHEN created_at < '2026-07-01' THEN 1 END) as created_at_before_start,
  COUNT(CASE WHEN link_video ~ '/video/([0-9]+)' THEN 1 END) as has_match,
  COUNT(CASE WHEN link_video !~ '/video/([0-9]+)' THEN 1 END) as no_match
FROM all_vids;
