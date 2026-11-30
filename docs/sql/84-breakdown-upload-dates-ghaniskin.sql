WITH approved_cc AS (
  SELECT cc.id, c.username
  FROM campaign_creators cc
  JOIN creators c ON cc.creator_id = c.id
  WHERE cc.campaign_id = 57 AND cc.approval IN ('approved', 'alternate')
),
all_vids AS (
  SELECT v.id, v.campaign_creator_id, v.link_video, v.created_at,
    substring(v.link_video from '/video/([0-9]+)') as vid_id
  FROM videos v
  JOIN approved_cc acc ON v.campaign_creator_id = acc.id
  WHERE v.link_video IS NOT NULL AND v.link_video !~* 'drive\.google\.com|docs\.google\.com'
)
SELECT 
  CASE 
    WHEN vid_id IS NULL OR length(vid_id) > 19 OR vid_id > '9223372036854775807' THEN 'MALFORMED_OR_OVERFLOW'
    WHEN (vid_id::bigint >> 32) < 1719792000 THEN 'BEFORE_START_DATE'
    ELSE to_char(to_timestamp(vid_id::bigint >> 32) AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM')
  END as month_group,
  COUNT(DISTINCT coalesce(vid_id, link_video)) as count_vids
FROM all_vids
GROUP BY 1
ORDER BY 1;
