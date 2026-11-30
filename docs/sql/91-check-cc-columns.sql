SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'campaign_creators' 
  AND column_name IN ('added_by', 'approved_by', 'not_approved_by');
