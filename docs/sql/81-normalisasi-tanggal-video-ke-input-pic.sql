-- ==============================================================================
-- 81-normalisasi-tanggal-video-ke-input-pic.sql
-- NORMALISASI TANGGAL VIDEO DAN ORGANIK SESUAI INSTRUKSI USER (30 Nov 2026)
-- 1. Normalisasi videos.created_at yang mendahului c.start_date ke c.start_date
-- 2. Normalisasi organic_videos.post_time yang mendahului c.start_date ke c.start_date
-- ==============================================================================

\pset pager off
\set ON_ERROR_STOP on

BEGIN;

\echo '1. Mengupdate videos.created_at yang sebelum start_date campaign...'
UPDATE videos
SET created_at = c.start_date + interval '08:00:00'
FROM campaign_creators cc
JOIN campaigns c ON cc.campaign_id = c.id
WHERE videos.campaign_creator_id = cc.id
  AND videos.created_at < c.start_date;

\echo '2. Mengupdate organic_videos.post_time yang sebelum start_date campaign...'
UPDATE organic_videos
SET post_time = c.start_date + interval '08:00:00'
FROM campaigns c
WHERE organic_videos.campaign_id = c.id
  AND organic_videos.post_time < c.start_date;

COMMIT;

\echo 'Normalisasi tanggal video database berhasil.'
