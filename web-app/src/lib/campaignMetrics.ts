import { normalizeKurs } from '@/utils/computed';

// ============================================================================
// SINGLE SOURCE OF TRUTH — KALKULASI METRIK CAMPAIGN (INTERNAL & PORTAL)
// ============================================================================
// Dipakai bersama oleh:
//   - PerformaClient.tsx (Internal)
//   - portalActions.ts (Portal Brand)
// Aturan wajib (AGENTS.md #7 & #8):
//   1. Ads dihitung dari baris TANGGAL TERAKHIR per `ad_id` (laporan all-time).
//      Kurs diambil dari baris itu sendiri — JANGAN `MAX`.
//   2. Delta Ads harian/bulanan dihitung inkremental per `ad_id` terurut kronologis.
//   3. Semua akumulasi angka memaksa Number() agar `pg` bigint/numeric string
//      tidak pernah dirangkai sebagai string ("0123").
// ============================================================================

export interface CreatorAdsStats {
  gmvAds: number;
  costAds: number;
  itemsSoldAds: number;
}

export interface AggregatedAdsResult {
  latestAdsMap: Map<string, any>;
  adsStatsByCreator: Record<number, CreatorAdsStats>;
  globalAdsGmv: number;
  globalAdsGmvUsd: number;
  globalAdsSpendUsd: number;
  mappedAdsGmv: number;
  unmappedAdsGmv: number;
  unmappedAdsCost: number;
  unmappedAdsItemsSold: number;
}

/**
 * Agregasi Video Shopping Ads berdasarkan baris TANGGAL TERAKHIR per `ad_id`.
 * Opsional menerima `creatorIdByUsername` agar baris ads yang belum punya `creator_id`
 * tetap bisa dipetakan ke kreator via username (konsisten dengan PerformaClient).
 */
export function aggregateAdsByLatestDate(
  rawAdsData: any[] | null | undefined,
  creatorIdByUsername?: Map<string, number>
): AggregatedAdsResult {
  const latestAdsMap = new Map<string, any>();

  if (rawAdsData && rawAdsData.length > 0) {
    for (const row of rawAdsData) {
      if (!row?.ad_id) continue;
      const existing = latestAdsMap.get(row.ad_id);
      if (!existing || new Date(row.tanggal) > new Date(existing.tanggal)) {
        latestAdsMap.set(row.ad_id, row);
      }
    }
  }

  const adsStatsByCreator: Record<number, CreatorAdsStats> = {};
  let globalAdsGmv = 0;
  let globalAdsGmvUsd = 0;
  let globalAdsSpendUsd = 0;
  let mappedAdsGmv = 0;
  let unmappedAdsGmv = 0;
  let unmappedAdsCost = 0;
  let unmappedAdsItemsSold = 0;

  for (const ad of latestAdsMap.values()) {
    const kurs = normalizeKurs(ad.kurs);
    const grossRevenueUsd = Number(ad.gross_revenue_usd) || 0;
    const costUsd = Number(ad.cost_usd) || 0;
    const purchases = Number(ad.purchases) || 0;
    const adGmvIdr = grossRevenueUsd * kurs;
    const adCostIdr = costUsd * kurs;

    globalAdsGmv += adGmvIdr;
    globalAdsGmvUsd += grossRevenueUsd;
    globalAdsSpendUsd += costUsd;

    const uLower = String(ad.username || ad.creator_username || '').toLowerCase().trim();
    const mappedCreatorId =
      Number(ad.creator_id) ||
      (creatorIdByUsername && uLower ? creatorIdByUsername.get(uLower) || 0 : 0);

    if (mappedCreatorId) {
      mappedAdsGmv += adGmvIdr;
      if (!adsStatsByCreator[mappedCreatorId]) {
        adsStatsByCreator[mappedCreatorId] = { gmvAds: 0, costAds: 0, itemsSoldAds: 0 };
      }
      adsStatsByCreator[mappedCreatorId].gmvAds += adGmvIdr;
      adsStatsByCreator[mappedCreatorId].costAds += adCostIdr;
      adsStatsByCreator[mappedCreatorId].itemsSoldAds += purchases;
    } else {
      unmappedAdsGmv += adGmvIdr;
      unmappedAdsCost += adCostIdr;
      unmappedAdsItemsSold += purchases;
    }
  }

  return {
    latestAdsMap,
    adsStatsByCreator,
    globalAdsGmv,
    globalAdsGmvUsd,
    globalAdsSpendUsd,
    mappedAdsGmv,
    unmappedAdsGmv,
    unmappedAdsCost,
    unmappedAdsItemsSold,
  };
}

/**
 * Menghitung delta GMV Ads inkremental per tanggal (YYYY-MM-DD) dan per bulan (YYYY-MM)
 * dari snapshot all-time `ads_performance` yang diurutkan kronologis per `ad_id`.
 */
export function aggregateAdsIncrementalByPeriod(rawAdsData: any[] | null | undefined): {
  byDate: Record<string, number>;
  byMonth: Record<string, number>;
} {
  const byDate: Record<string, number> = {};
  const byMonth: Record<string, number> = {};
  if (!rawAdsData || rawAdsData.length === 0) return { byDate, byMonth };

  const sortedAds = [...rawAdsData].sort((a, b) => {
    const ta = a.tanggal ? new Date(a.tanggal).getTime() : 0;
    const tb = b.tanggal ? new Date(b.tanggal).getTime() : 0;
    return ta - tb;
  });

  const previousAdValues: Record<string, number> = {};
  for (const ad of sortedAds) {
    if (!ad.tanggal || !ad.ad_id) continue;
    const dateStr = String(ad.tanggal).substring(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;

    const currentGmv = Number(ad.gross_revenue_usd) || 0;
    const prevGmv = previousAdValues[ad.ad_id] || 0;
    const deltaUsd = currentGmv - prevGmv;
    previousAdValues[ad.ad_id] = currentGmv;

    if (deltaUsd > 0) {
      const kurs = normalizeKurs(ad.kurs);
      const deltaIdr = deltaUsd * kurs;
      byDate[dateStr] = (byDate[dateStr] || 0) + deltaIdr;
      const monthStr = dateStr.substring(0, 7);
      byMonth[monthStr] = (byMonth[monthStr] || 0) + deltaIdr;
    }
  }

  return { byDate, byMonth };
}

export interface CampaignKpiInput {
  organicGmv: number;
  adsGmv?: number;
  totalViews: number;
  totalLikes: number;
  totalItemsSold: number;
  totalApprovedVt: number;
  activeCreatorsCount: number;
  approvedCreatorsCount: number;
}

export interface CampaignCoreKpis {
  activeCreatorsCount: number;
  inactiveCreatorsCount: number;
  totalApprovedVtCount: number;
  revenuePerActiveCreator: number;
  revenuePerVideo: number;
  averageViewsPerVideo: number;
  likeER: number;
  conversionRate: number;
  salesToLikesRatio: number;
}

/**
 * Rasio KPI inti campaign (identik antara halaman Performa internal & Portal Brand).
 */
export function computeCampaignCoreKpis(input: CampaignKpiInput): CampaignCoreKpis {
  const organicGmv = Number(input.organicGmv) || 0;
  const totalViews = Number(input.totalViews) || 0;
  const totalLikes = Number(input.totalLikes) || 0;
  const totalItemsSold = Number(input.totalItemsSold) || 0;
  const totalApprovedVt = Number(input.totalApprovedVt) || 0;
  const activeCreatorsCount = Number(input.activeCreatorsCount) || 0;
  const approvedCreatorsCount = Number(input.approvedCreatorsCount) || 0;

  return {
    activeCreatorsCount,
    inactiveCreatorsCount: Math.max(0, approvedCreatorsCount - activeCreatorsCount),
    totalApprovedVtCount: totalApprovedVt,
    revenuePerActiveCreator: activeCreatorsCount > 0 ? Math.round(organicGmv / activeCreatorsCount) : 0,
    revenuePerVideo: totalApprovedVt > 0 ? Math.round(organicGmv / totalApprovedVt) : 0,
    averageViewsPerVideo: totalApprovedVt > 0 ? Math.round(totalViews / totalApprovedVt) : 0,
    likeER: totalViews > 0 ? Number(((totalLikes / totalViews) * 100).toFixed(2)) : 0,
    conversionRate: totalViews > 0 ? Number(((totalItemsSold / totalViews) * 100).toFixed(2)) : 0,
    salesToLikesRatio: totalLikes > 0 ? Number(((totalItemsSold / totalLikes) * 100).toFixed(2)) : 0,
  };
}

export interface DailyPerfPoint {
  date: string; // YYYY-MM-DD
  organicGmv: number;
  adsGmv: number;
  totalGmv: number;
  itemsSold: number;
  videos: number;
  views: number;
  likes: number;
  liveSessions: number;
}

export interface CampaignPacingSummary {
  totalDays: number;
  elapsedDays: number;
  remainingDays: number;
  timeProgressPct: number;
  primaryProgressPct: number;
  status: 'achieved' | 'on_track' | 'needs_boost' | 'completed' | 'no_target';
  label: string;
}

/**
 * Menghitung indikator pacing (kesehatan laju pencapaian terhadap sisa durasi campaign).
 */
export function computeCampaignPacing(params: {
  startDate?: string | null;
  endDate?: string | null;
  status?: string | null;
  percentGmv: number;
  percentVt: number;
  tipeCampaign?: string | null;
  hasPrimaryTarget: boolean;
}): CampaignPacingSummary {
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  const start = params.startDate ? new Date(params.startDate) : null;
  const end = params.endDate ? new Date(params.endDate) : null;
  if (start) start.setHours(0, 0, 0, 0);
  if (end) end.setHours(0, 0, 0, 0);

  const msPerDay = 1000 * 60 * 60 * 24;
  const totalDays =
    start && end && !isNaN(start.getTime()) && !isNaN(end.getTime())
      ? Math.max(1, Math.round((end.getTime() - start.getTime()) / msPerDay) + 1)
      : 0;
  const elapsedDays =
    start && !isNaN(start.getTime())
      ? Math.max(0, Math.min(totalDays || 9999, Math.round((now.getTime() - start.getTime()) / msPerDay) + 1))
      : 0;
  const remainingDays =
    end && !isNaN(end.getTime())
      ? Math.round((end.getTime() - now.getTime()) / msPerDay)
      : 0;

  const timeProgressPct = totalDays > 0 ? Math.min(100, Math.max(0, Math.round((elapsedDays / totalDays) * 100))) : 0;
  const primaryProgressPct =
    params.tipeCampaign === 'awareness' ? params.percentVt : Math.max(params.percentGmv, 0);

  if (!params.hasPrimaryTarget) {
    return {
      totalDays,
      elapsedDays,
      remainingDays,
      timeProgressPct,
      primaryProgressPct,
      status: 'no_target',
      label: 'Berjalan',
    };
  }

  if (primaryProgressPct >= 100) {
    return {
      totalDays,
      elapsedDays,
      remainingDays,
      timeProgressPct,
      primaryProgressPct,
      status: 'achieved',
      label: 'Target Tercapai',
    };
  }

  if (params.status === 'selesai') {
    return {
      totalDays,
      elapsedDays,
      remainingDays,
      timeProgressPct,
      primaryProgressPct,
      status: 'completed',
      label: 'Campaign Selesai',
    };
  }

  // Toleransi 12% di bawah laju waktu masih dianggap On Track
  const isOnTrack = primaryProgressPct + 12 >= timeProgressPct;
  return {
    totalDays,
    elapsedDays,
    remainingDays,
    timeProgressPct,
    primaryProgressPct,
    status: isOnTrack ? 'on_track' : 'needs_boost',
    label: isOnTrack ? 'On Track' : 'Perlu Akselerasi',
  };
}
