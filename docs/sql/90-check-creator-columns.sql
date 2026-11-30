SELECT table_name, column_name, data_type 
FROM information_schema.columns 
WHERE table_name IN ('creators', 'profiles') 
  AND column_name IN ('id', 'added_by', 'last_updated_by');
