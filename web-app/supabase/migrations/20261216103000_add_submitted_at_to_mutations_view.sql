-- Migration: Append pb.submitted_at to vw_payment_mutations
-- Timestamp: 20261216103000

CREATE OR REPLACE VIEW public.vw_payment_mutations AS
SELECT 
  pi.id,
  pi.nominal,
  pi.biaya_transfer,
  pi.payment_type,
  COALESCE(NULLIF(pi.metode_pembayaran, ''), NULLIF(pi.metode_pembayaran, '-'), cb.bank_name) AS metode_pembayaran,
  COALESCE(NULLIF(pi.nama_penerima, ''), NULLIF(pi.nama_penerima, '-'), cb.account_holder) AS nama_penerima,
  COALESCE(NULLIF(pi.nomor_rekening, ''), NULLIF(pi.nomor_rekening, '-'), cb.account_number) AS nomor_rekening,
  pi.notes,
  pi.final_status,
  pb.paid_at,
  pb.batch_label,
  pb.bukti_transfer_url AS bukti_transfer,
  c.nama AS campaign_nama,
  COALESCE(cr.username, 'Ads Top Up') AS username,
  cb.bank_name,
  to_char(pb.paid_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM') AS paid_month,
  pi.bukti_transfer_preview_url AS bukti_transfer_preview,
  pb.submitted_at
FROM payment_items pi
JOIN payment_batches pb ON pi.batch_id = pb.id
JOIN campaigns c ON pb.campaign_id = c.id
LEFT JOIN campaign_creators cc ON pi.campaign_creator_id = cc.id
LEFT JOIN creators cr ON cc.creator_id = cr.id
LEFT JOIN creator_bank_accounts cb ON pi.bank_account_id = cb.id
WHERE pi.final_status = 'paid';
