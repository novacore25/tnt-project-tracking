/**
 * Helper global untuk mencocokkan baris data TikTok (`sales` & `organic_videos`)
 * dengan konfigurasi campaign.
 *
 * Aturan (Keputusan Owner 1 Des 2026):
 * 1. Jika campaign memiliki SKU (`product_id` di menu Produk), wajib cocok `product_id`.
 *    Jika belum punya SKU, cocok berdasarkan `campaign_id`.
 * 2. Jika campaign JUGA menginput `tiktok_campaign_ids` di Campaign Settings,
 *    maka wajib cocok `tiktok_campaign_id` juga (gabungan product_id + campaign_id TikTok).
 * 3. Jika `tiktok_campaign_ids` kosong, cukup gunakan `product_id` saja seperti sebelumnya.
 * 4. Pengecualian resmi: baris `sales` dengan `attribution_type = 'BUFFER_TRANSISI'`
 *    milik campaign ini tetap diikutsertakan agar angka rekonsiliasi SALSA & MS Glow terjaga.
 */

export function parseTikTokCampaignIds(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const s = String(item ?? '').trim();
      if (s) out.add(s);
    }
    return out;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/^\{|\}$/g, '');
    for (const part of cleaned.split(',')) {
      const s = part.replace(/^"|"$/g, '').trim();
      if (s) out.add(s);
    }
  }
  return out;
}

export function matchesCampaignTikTokRow(params: {
  row: {
    product_id?: string | null;
    campaign_id?: number | string | null;
    tiktok_campaign_id?: string | null;
    attribution_type?: string | null;
  };
  campaignId: number;
  skuSet: Set<string>;
  tiktokCampaignIdSet: Set<string>;
}): boolean {
  const { row, campaignId, skuSet, tiktokCampaignIdSet } = params;
  const hasSkus = skuSet.size > 0;
  const hasTikTokIds = tiktokCampaignIdSet.size > 0;

  // Pengecualian resmi untuk BUFFER_TRANSISI milik campaign ini
  if (
    row.attribution_type === 'BUFFER_TRANSISI' &&
    Number(row.campaign_id) === Number(campaignId)
  ) {
    return true;
  }

  const rawPid = row.product_id ? String(row.product_id).trim() : '';
  if (hasSkus) {
    if (!rawPid || !skuSet.has(rawPid)) return false;
  } else {
    if (row.campaign_id && Number(row.campaign_id) !== Number(campaignId)) return false;
  }

  if (hasTikTokIds) {
    const rowTtId = row.tiktok_campaign_id ? String(row.tiktok_campaign_id).trim() : '';
    if (!rowTtId || !tiktokCampaignIdSet.has(rowTtId)) return false;
  }

  return true;
}
