-- Simulasi perhitungan video Performa vs Daily untuk Campaign 56 (Zeluxe), 57 (Ghaniskin), 141 (The Face), 75 (Felaufee)

-- 1. Hitung total video approved di tabel videos
SELECT cc.campaign_id, c.nama,
  COUNT(v.id) as total_video_rows,
  COUNT(DISTINCT v.link_video) as total_distinct_links,
  COUNT(DISTINCT CASE 
    WHEN v.link_video ~ '/video/([0-9]+)' THEN substring(v.link_video from '/video/([0-9]+)')
    WHEN v.content_uid IS NOT NULL AND v.content_uid <> '' THEN v.content_uid
    ELSE v.link_video
  END) as total_unique_video_ids
FROM videos v
JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
JOIN campaigns c ON cc.campaign_id = c.id
WHERE cc.campaign_id IN (56, 57, 141, 75)
  AND cc.approval IN ('approved', 'alternate')
  AND v.link_video IS NOT NULL
  AND v.link_video !~* 'drive\.google\.com|docs\.google\.com'
GROUP BY cc.campaign_id, c.nama
ORDER BY cc.campaign_id;
