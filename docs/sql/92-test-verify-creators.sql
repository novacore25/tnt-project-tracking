-- Test query with casting
SELECT 
  cr.id, cr.username, cr.added_by, cr.created_at, cr.last_updated_by, cr.last_updated_at,
  p_add.nama as adder_name,
  p_upd.nama as updater_name
FROM creators cr
LEFT JOIN profiles p_add ON cr.added_by = p_add.id::text
LEFT JOIN profiles p_upd ON cr.last_updated_by = p_upd.id::text
WHERE LOWER(cr.username) IN ('myerrafaceriview', 'nyonyadewi467', 'milaaaacahy14', 'santiismawati25')
LIMIT 10;
