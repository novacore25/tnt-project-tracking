SELECT c.id, c.nama, c.start_date::date, c.end_date::date,
  COUNT(DISTINCT v.link_video) as total_links,
  COUNT(DISTINCT CASE WHEN v.link_video ~ '/video/([0-9]+)' THEN substring(v.link_video from '/video/([0-9]+)') ELSE v.link_video END) as total_unique_vids
FROM campaigns c
LEFT JOIN campaign_creators cc ON cc.campaign_id = c.id AND cc.approval IN ('approved', 'alternate')
LEFT JOIN videos v ON v.campaign_creator_id = cc.id AND v.link_video IS NOT NULL AND v.link_video !~* 'drive\.google\.com|docs\.google\.com'
WHERE c.id IN (56, 57, 141, 75)
GROUP BY c.id, c.nama, c.start_date, c.end_date
ORDER BY c.id;
