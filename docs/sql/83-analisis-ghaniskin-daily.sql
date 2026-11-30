-- Analisis 172 video Ghaniskin yang ada di Performa tapi tidak ada di Daily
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
  COUNT(DISTINCT link_video) as unique_links,
  COUNT(DISTINCT CASE WHEN link_video ~ '/video/([0-9]+)' THEN substring(link_video from '/video/([0-9]+)') ELSE link_video END) as unique_vid_ids,
  COUNT(CASE WHEN link_video ~ '/video/([0-9]+)' THEN 1 END) as standard_format_vids,
  COUNT(CASE WHEN link_video !~ '/video/([0-9]+)' THEN 1 END) as non_standard_format_vids
FROM all_vids;
