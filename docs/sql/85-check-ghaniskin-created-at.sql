WITH approved_cc AS (
  SELECT cc.id, c.username
  FROM campaign_creators cc
  JOIN creators c ON cc.creator_id = c.id
  WHERE cc.campaign_id = 57 AND cc.approval IN ('approved', 'alternate')
),
all_vids AS (
  SELECT v.id, v.campaign_creator_id, v.link_video, v.created_at,
    to_char(v.created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM') as input_month
  FROM videos v
  JOIN approved_cc acc ON v.campaign_creator_id = acc.id
  WHERE v.link_video IS NOT NULL AND v.link_video !~* 'drive\.google\.com|docs\.google\.com'
)
SELECT 
  input_month,
  COUNT(DISTINCT link_video) as count_links
FROM all_vids
GROUP BY 1
ORDER BY 1;
