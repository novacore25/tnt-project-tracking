'use server';

import { db, sqlInList } from '@/db';
import { sql } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { normalizeKurs } from '@/utils/computed';
import { aggregateAdsByLatestDate, aggregateAdsIncrementalByPeriod, computeCampaignCoreKpis, type DailyPerfPoint } from '@/lib/campaignMetrics';
import { parseTikTokCampaignIds, matchesCampaignTikTokRow } from '@/utils/campaignFilter';
import { calculateWinningProducts } from '@/utils/winningProducts';
import { getConceptOptionValue, resolveMasterConcept } from '@/utils/conceptMatching';

export async function loginPortal(campaignId: number, pin: string) {
  let [campaign] = await db.execute(sql`
    SELECT id, pin FROM campaigns WHERE id = ${campaignId} LIMIT 1
  `) as any[];

  if (!campaign) {
    const [archiveCamp] = await db.execute(sql`
      SELECT id, pin FROM archive_campaigns WHERE id = ${campaignId} LIMIT 1
    `) as any[];
    if (archiveCamp) {
      campaign = archiveCamp;
    }
  }

  if (!campaign) {
    return { success: false, message: 'Campaign tidak ditemukan.' };
  }

  if (!campaign.pin) {
    return { success: false, message: 'Campaign ini belum dikonfigurasi dengan PIN akses Klien.' };
  }

  if (campaign.pin !== pin) {
    return { success: false, message: 'PIN salah.' };
  }

  // Set cookie
  const cookieStore = await cookies();
  cookieStore.set(`portal_pin_${campaignId}`, pin, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/'
  });

  return { success: true };
}

export async function logoutPortal(campaignId: number) {
  const cookieStore = await cookies();
  cookieStore.delete(`portal_pin_${campaignId}`);
  return { success: true };
}

/**
 * Cek autentikasi portal ringan (1 query) untuk layout.tsx
 * agar tidak memanggil getPortalData() penuh dua kali per load.
 */
export async function checkPortalAuth(campaignId: number): Promise<boolean> {
  if (!Number.isFinite(campaignId) || campaignId <= 0) return false;
  const cookieStore = await cookies();
  const pin = cookieStore.get(`portal_pin_${campaignId}`)?.value;
  if (!pin) return false;

  let [campaign] = await db.execute(sql`
    SELECT pin FROM campaigns WHERE id = ${campaignId} LIMIT 1
  `) as any[];

  if (!campaign) {
    const [archiveCamp] = await db.execute(sql`
      SELECT pin FROM archive_campaigns WHERE id = ${campaignId} LIMIT 1
    `) as any[];
    if (archiveCamp) campaign = archiveCamp;
  }

  return Boolean(campaign && campaign.pin && campaign.pin === pin);
}

function extractTikTokUploadDate(videoId: string): string | null {
  try {
    const cleanId = String(videoId || '').trim();
    if (!/^\d{15,22}$/.test(cleanId)) return null;
    const id = BigInt(cleanId);
    const timestamp = Number(id >> BigInt(32)) * 1000;
    // Guard anti-time-travel: TikTok didirikan 2016, dan video tidak mungkin di masa depan
    const minTs = 1451606400000; // 2016-01-01
    const maxTs = Date.now() + (2 * 24 * 60 * 60 * 1000); // Now + toleransi 2 hari
    if (timestamp < minTs || timestamp > maxTs) return null;

    const d = new Date(timestamp);
    if (isNaN(d.getTime())) return null;
    const wibTime = new Date(d.getTime() + (7 * 60 * 60 * 1000));
    return wibTime.toISOString().substring(0, 10);
  } catch {
    return null;
  }
}

export async function getPortalData(campaignId: number) {
  const cookieStore = await cookies();
  const pin = cookieStore.get(`portal_pin_${campaignId}`)?.value;
  
  if (!pin) return { authenticated: false };

  let [campaign] = await db.execute(sql`
    SELECT c.*, b.nama as brand_nama
    FROM campaigns c
    LEFT JOIN brands b ON c.brand_id = b.id
    WHERE c.id = ${campaignId}
    LIMIT 1
  `) as any[];

  let isArchive = false;
  if (!campaign) {
    const [archiveCamp] = await db.execute(sql`
      SELECT * FROM archive_campaigns WHERE id = ${campaignId} LIMIT 1
    `) as any[];
    if (archiveCamp) {
      campaign = archiveCamp;
      isArchive = true;
    }
  }

  if (!campaign || campaign.pin !== pin) return { authenticated: false };

  // Jangan pernah kirim `pin` atau `notes_pic` ke payload RSC / browser
  const { pin: _pin, notes_pic: _notesPic, ...safeCampaign } = campaign;

  // ============================================================
  // CABANG KHUSUS CAMPAIGN ARSIP (THICK & THIN MEDIA)
  // ============================================================
  if (isArchive) {
    const [ccRes, vidRes, salesRes, adsRes] = await Promise.all([
      db.execute(sql`
        SELECT 
          id, creator_id, approval, created_at, content_type, qty_vt, qty_live, tier, price,
          username, nama_asli, link_account
        FROM archive_campaign_creators
        WHERE campaign_id = ${campaignId}
        ORDER BY id ASC
      `).catch(err => { console.error('Error fetching archive_campaign_creators:', err); return []; }) as Promise<any[]>,
      db.execute(sql`
        SELECT v.id, v.campaign_creator_id, v.urutan, v.link_video, v.link_draft, v.concept, v.vt_approval, cc.username as creator_username
        FROM archive_videos v
        JOIN archive_campaign_creators cc ON v.campaign_creator_id = cc.id
        WHERE cc.campaign_id = ${campaignId}
        ORDER BY v.id ASC
      `).catch(err => { console.error('Error fetching archive_videos:', err); return []; }) as Promise<any[]>,
      db.execute(sql`
        SELECT tanggal, gmv, quantity, creator_username, content_uid, content_type, campaign_id, price, order_id
        FROM archive_sales
        WHERE campaign_id = ${campaignId}
      `).catch(err => { console.error('Error fetching archive_sales:', err); return []; }) as Promise<any[]>,
      db.execute(sql`
        SELECT id, campaign_id, creator_id, creator_username as username, campaign_ads_name, ad_id, ad_name, cost_usd, gross_revenue_usd, kurs, tanggal
        FROM archive_ads_performance
        WHERE campaign_id = ${campaignId}
      `).catch(err => { console.error('Error fetching archive_ads_performance:', err); return []; }) as Promise<any[]>,
    ]);

    const rawCc = (ccRes as any[]) || [];
    const manualVideos = (vidRes as any[]) || [];
    const salesData = (salesRes as any[]) || [];
    const rawAdsData = (adsRes as any[]) || [];

    // Aggregasi sales organik
    let calcOrganicGmv = 0;
    let totalItemsSold = 0;
    const salesByCreator = new Map<string, { gmv: number; itemsSold: number }>();
    const salesByUid = new Map<string, { gmv: number; quantity: number }>();

    for (const s of salesData) {
      const gmv = Number(s.gmv) || 0;
      const qty = Number(s.quantity) || 0;
      calcOrganicGmv += gmv;
      totalItemsSold += qty;

      const u = (s.creator_username || '').toLowerCase().trim();
      if (u) {
        if (!salesByCreator.has(u)) salesByCreator.set(u, { gmv: 0, itemsSold: 0 });
        const sc = salesByCreator.get(u)!;
        sc.gmv += gmv;
        sc.itemsSold += qty;
      }

      const uid = (s.content_uid || s.order_id || '').toString().trim();
      if (uid) {
        if (!salesByUid.has(uid)) salesByUid.set(uid, { gmv: 0, quantity: 0 });
        const su = salesByUid.get(uid)!;
        su.gmv += gmv;
        su.quantity += qty;
      }
    }

    // Aggregasi Ads
    const latestAdsMap = new Map<string, any>();
    for (const row of rawAdsData) {
      const existing = latestAdsMap.get(row.ad_id);
      if (!existing || new Date(row.tanggal) > new Date(existing.tanggal)) {
        latestAdsMap.set(row.ad_id, row);
      }
    }

    let globalAdsGmv = 0;
    const adsByCreator = new Map<string, number>();
    for (const ad of latestAdsMap.values()) {
      const kurs = normalizeKurs(ad.kurs);
      const grossRevenueUsd = Number(ad.gross_revenue_usd) || 0;
      const adGmvIdr = grossRevenueUsd * kurs;
      globalAdsGmv += adGmvIdr;

      const u = (ad.username || '').toLowerCase().trim();
      if (u) {
        adsByCreator.set(u, (adsByCreator.get(u) || 0) + adGmvIdr);
      }
    }

    // Videos grouped by creator
    const creatorVideoGroupsMap = new Map<string, any>();
    const allApprovedVideoIds = new Set<string>();

    for (const v of manualVideos) {
      const u = (v.creator_username || '').toLowerCase().trim();
      if (!u) continue;

      if (!creatorVideoGroupsMap.has(u)) {
        creatorVideoGroupsMap.set(u, {
          creator_username: u,
          total_videos: 0,
          total_gmv: 0,
          total_views: 0,
          total_likes: 0,
          videos: []
        });
      }

      const group = creatorVideoGroupsMap.get(u)!;
      const uid = String(v.id);
      allApprovedVideoIds.add(uid);

      const sInfo = salesByUid.get(uid) || { gmv: 0, quantity: 0 };
      group.videos.push({
        id: v.id,
        content_uid: uid,
        creator_username: u,
        link_video: v.link_video,
        views: 0,
        likes: 0,
        gmv: sInfo.gmv,
        post_time: null,
        isAuto: false
      });
      group.total_videos += 1;
      group.total_gmv += sInfo.gmv;
    }

    const portalVideos = Array.from(creatorVideoGroupsMap.values());

    // Enriched Creator Data
    const enrichedCcData = rawCc.map((cc: any) => {
      const u = (cc.username || '').toLowerCase().trim();
      const sInfo = salesByCreator.get(u) || { gmv: 0, itemsSold: 0 };
      const adGmv = adsByCreator.get(u) || 0;
      const vGroup = creatorVideoGroupsMap.get(u);
      const totalVt = vGroup ? vGroup.total_videos : 0;
      const isApproved = cc.approval === 'approved' || cc.approval === 'alternate';

      return {
        ...cc,
        creators: {
          id: cc.creator_id || cc.id,
          username: cc.username,
          nama_asli: cc.nama_asli,
          link_account: cc.link_account,
        },
        gmv_organic: sInfo.gmv,
        items_sold: sInfo.itemsSold,
        total_vt: totalVt,
        gmv_ads: adGmv,
        total_gmv: sInfo.gmv + adGmv,
        views: 0,
        likes: 0,
        total_livestreams: 0,
        er: 0,
        client_approval: isApproved ? 'approved' : 'pending'
      };
    });

    const approvedCreatorsCount = enrichedCcData.filter((c: any) => c.approval === 'approved' || c.approval === 'alternate').length;
    const activeCreatorsCount = enrichedCcData.filter((c: any) => c.gmv_organic > 0 || c.total_vt > 0).length;
    const inactiveCreatorsCount = Math.max(0, approvedCreatorsCount - activeCreatorsCount);

    const approvedPerfCreators = enrichedCcData
      .filter((c: any) => c.approval === 'approved' || c.approval === 'alternate')
      .map((c: any) => ({
        id: c.id,
        creator_id: c.creator_id,
        username: c.username || 'unknown',
        nama_asli: c.nama_asli || '',
        link_account: c.link_account || '',
        tier: c.tier || '-',
        gmv: Number(c.total_gmv) || 0,
        views: 0,
        likes: 0,
        items_sold: Number(c.items_sold) || 0,
        total_vt: Number(c.total_vt) || 0,
        er: 0
      }));

    const top10ByGmv = [...approvedPerfCreators].sort((a, b) => b.gmv - a.gmv).slice(0, 10);
    const top10ByViews = [...approvedPerfCreators].slice(0, 10);
    const top10ByER = [...approvedPerfCreators].slice(0, 10);
    const top10ByItemsSold = [...approvedPerfCreators].sort((a, b) => b.items_sold - a.items_sold).slice(0, 10);

    const revenuePerActiveCreator = activeCreatorsCount > 0 ? (calcOrganicGmv + globalAdsGmv) / activeCreatorsCount : 0;
    const revenuePerVideo = allApprovedVideoIds.size > 0 ? (calcOrganicGmv + globalAdsGmv) / allApprovedVideoIds.size : 0;

    // Hitung tren harian & freshness untuk arsip
    const archiveDailyMap = new Map<string, DailyPerfPoint>();
    const ensureArchiveDay = (d: string) => {
      if (!archiveDailyMap.has(d)) {
        archiveDailyMap.set(d, { date: d, organicGmv: 0, adsGmv: 0, totalGmv: 0, itemsSold: 0, videos: 0, views: 0, likes: 0, liveSessions: 0 });
      }
      return archiveDailyMap.get(d)!;
    };
    let archiveMaxTs = 0;
    for (const s of salesData) {
      if (!s.tanggal) continue;
      const ds = String(s.tanggal).substring(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(ds)) {
        const day = ensureArchiveDay(ds);
        day.organicGmv += Number(s.gmv) || 0;
        day.itemsSold += Number(s.quantity) || 0;
      }
      const t = new Date(s.tanggal).getTime();
      if (!isNaN(t) && t > archiveMaxTs) archiveMaxTs = t;
    }
    const archiveAdsInc = aggregateAdsIncrementalByPeriod(rawAdsData);
    for (const [ds, adsIdr] of Object.entries(archiveAdsInc.byDate)) {
      ensureArchiveDay(ds).adsGmv += adsIdr;
    }
    const archiveDailyPerf = Array.from(archiveDailyMap.values())
      .map((d) => ({ ...d, totalGmv: d.organicGmv + d.adsGmv }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const archiveLastUpdatedAt = archiveMaxTs > 0 ? new Date(archiveMaxTs).toISOString() : null;

    return {
      authenticated: true,
      lastUpdatedAt: archiveLastUpdatedAt,
      totalSaves: 0,
      campaign: safeCampaign,
      summary: {
        organic_gmv: calcOrganicGmv,
        total_views: 0,
        total_likes: 0,
        total_videos: allApprovedVideoIds.size
      },
      totalSales: {
        creatorsWithVideo: activeCreatorsCount,
        creatorsWithLive: 0
      },
      totalAwareness: {
        total_views: 0,
        total_likes: 0
      },
      dailyPerf: archiveDailyPerf,
      ccData: enrichedCcData,
      samples: [],
      schedules: [],
      videos: portalVideos,
      skus: [],
      liveHistory: [],
      rpc: {
        organic_gmv: calcOrganicGmv,
        unattributed_gmv: 0,
        total_views: 0,
        total_likes: 0,
        total_videos: allApprovedVideoIds.size,
        total_approved_creators: approvedCreatorsCount,
        total_pending_creators: 0
      },
      fastCountsData: {
        approved: approvedCreatorsCount,
        pending: 0,
        active: activeCreatorsCount,
        inactive: inactiveCreatorsCount,
        pending_with_videos: 0
      },
      fastVideoCountsData: {
        total_approved: allApprovedVideoIds.size,
        total_pending: 0,
        total_livestream: 0
      },
      initialTotalAdsGmv: globalAdsGmv,
      topSkus: [],
      actualLives: [],
      salesPerProduct: [],
      totalItemsSold,
      monthlyStats: [],
      metrics: {
        activeCreatorsCount,
        inactiveCreatorsCount,
        totalApprovedVtCount: allApprovedVideoIds.size,
        revenuePerActiveCreator,
        revenuePerVideo,
        averageViewsPerVideo: 0,
        likeER: 0,
        conversionRate: 0,
        salesToLikesRatio: 0
      },
      top10Creators: {
        byGmv: top10ByGmv,
        byViews: top10ByViews,
        byER: top10ByER,
        byItemsSold: top10ByItemsSold
      },
      winningConcepts: [],
      winningProducts: []
    };
  }

  // Parallel fetch campaign dataset using 100% verified schema
  const [
    skusRes,
    ccDataRes,
    videosRes,
    salesRes,
    organicVideosRes,
    adsRes,
    samplesRes,
    schedulesRes,
    liveSessionsRes,
    conceptsRes,
    aliasesRes
  ] = await Promise.all([
    // 1. SKUs
    db.execute(sql`
      SELECT id, product_id, nama_produk 
      FROM skus 
      WHERE campaign_id = ${campaignId}
    `).catch(err => {
      console.error('Error fetching skus:', err);
      return [];
    }) as Promise<any[]>,

    // 2. Campaign Creators with Snapshots & Contacts
    //    Filter approval WAJIB sama dengan `performaActions.ts:18`.
    //    Tanpa filter ini portal menampilkan 6.160 baris `not_approved`
    //    yang PIC tidak lihat di halaman internal (audit 2 Okt 2026).
    //    Keputusan user: `not_approved` disembunyikan dari portal.
    db.execute(sql`
      SELECT 
        cc.id, cc.creator_id, cc.campaign_id, cc.approval, cc.client_approval, 
        cc.notes_client, cc.tier, cc.content_type, cc.sample_progress,
        cc.assigned_sku_ids, cc.qty_vt, cc.qty_live,
        c.username, c.nama_asli, c.link_account, c.tiktok_uid,
        cs.followers, cs.level, cs.tier as snapshot_tier,
        ct.nomor as no_whatsapp
      FROM campaign_creators cc
      LEFT JOIN creators c ON cc.creator_id = c.id
      LEFT JOIN LATERAL (
        SELECT followers, level, tier FROM creator_snapshots WHERE creator_id = cc.creator_id ORDER BY tanggal_update DESC LIMIT 1
      ) cs ON true
      LEFT JOIN LATERAL (
        SELECT nomor FROM creator_contacts WHERE creator_id = cc.creator_id AND status = 'aktif' LIMIT 1
      ) ct ON true
      WHERE cc.campaign_id = ${campaignId}
        AND LOWER(COALESCE(cc.approval, '')) IN ('approved', 'pending', 'alternate')
      ORDER BY cc.id DESC
    `).catch(err => {
      console.error('Error fetching campaign_creators:', err);
      return [];
    }) as Promise<any[]>,

    // 3. Manual Videos
    db.execute(sql`
      SELECT 
        v.id, v.campaign_creator_id, v.content_uid, v.vt_approval, v.urutan, 
        v.link_video, v.concept, v.sku_id, v.created_at,
        v.scraped_views, v.scraped_likes, v.scraped_comments, v.scraped_shares, v.scraped_collect_count, v.scraped_duration, v.scraped_post_time,
        c.username as creator_username
      FROM videos v
      JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
      LEFT JOIN creators c ON cc.creator_id = c.id
      WHERE cc.campaign_id = ${campaignId}
      ORDER BY v.id ASC
    `).catch(err => {
      console.error('Error fetching manual videos:', err);
      return [];
    }) as Promise<any[]>,

    // 4. Sales Records
    db.execute(sql`
      SELECT tanggal, gmv, quantity, creator_username, content_uid, content_type, product_id, sku_id, campaign_id, tiktok_campaign_id, attribution_type
      FROM sales
      WHERE campaign_id = ${campaignId}
         OR (product_id IS NOT NULL AND product_id IN (SELECT product_id FROM skus WHERE campaign_id = ${campaignId} AND product_id IS NOT NULL))
    `).catch(err => {
      console.error('Error fetching sales:', err);
      return [];
    }) as Promise<any[]>,

    // 5. Organic Videos
    db.execute(sql`
      SELECT id, content_uid, post_time, content_type, creator_username, video_views, video_likes, product_id, campaign_id, tiktok_campaign_id, raw_data, duration_str
      FROM organic_videos
      WHERE campaign_id = ${campaignId}
         OR (product_id IS NOT NULL AND product_id IN (SELECT product_id FROM skus WHERE campaign_id = ${campaignId} AND product_id IS NOT NULL))
    `).catch(err => {
      console.error('Error fetching organic_videos:', err);
      return [];
    }) as Promise<any[]>,

    // 6. Ads Performance
    db.execute(sql`
      SELECT ap.id, ap.campaign_id, ap.creator_id, ap.ad_id, ap.ad_name, ap.campaign_ads_name, ap.cost_usd, ap.gross_revenue_usd, ap.kurs, ap.purchases, ap.tanggal, c.username
      FROM ads_performance ap
      LEFT JOIN creators c ON ap.creator_id = c.id
      WHERE ap.campaign_id = ${campaignId}
    `).catch(err => {
      console.error('Error fetching ads_performance:', err);
      return [];
    }) as Promise<any[]>,

    // 7. Creator Addresses (Sampel) - direct join on campaign_id
    db.execute(sql`
      SELECT ca.*, c.username as creator_username, cc.approval, cc.client_approval
      FROM creator_addresses ca
      JOIN campaign_creators cc ON ca.campaign_creator_id = cc.id
      LEFT JOIN creators c ON cc.creator_id = c.id
      WHERE cc.campaign_id = ${campaignId}
      ORDER BY ca.id DESC
    `).catch(err => {
      console.error('Error fetching creator_addresses:', err);
      return [];
    }) as Promise<any[]>,

    // 8. Live Schedules - direct join on campaign_id
    db.execute(sql`
      SELECT ls.*, c.username as creator_username
      FROM live_schedules ls
      JOIN campaign_creators cc ON ls.campaign_creator_id = cc.id
      LEFT JOIN creators c ON cc.creator_id = c.id
      WHERE cc.campaign_id = ${campaignId}
      ORDER BY ls.tanggal_live ASC
    `).catch(err => {
      console.error('Error fetching live_schedules:', err);
      return [];
    }) as Promise<any[]>,

    // 9. Actual Live Sessions
    db.execute(sql`
      SELECT 
        ls.id, ls.livestream_room_id as content_uid, ls.creator_username, ls.livestream_name, ls.start_time, ls.duration_str,
        COALESCE(ls.live_views, 0) as video_views, COALESCE(ls.live_likes, 0) as video_likes,
        COALESCE(lsp_agg.gmv, 0) as gmv,
        COALESCE(lsp_agg.orders, 0) as orders
      FROM live_sessions ls
      LEFT JOIN (
        SELECT 
          livestream_room_id,
          SUM(COALESCE(gmv, 0)) as gmv,
          SUM(COALESCE(orders, 0)) as orders
        FROM live_session_products
        GROUP BY livestream_room_id
      ) lsp_agg ON ls.livestream_room_id = lsp_agg.livestream_room_id
      WHERE ls.tt_campaign_id = ${campaignId}::text
         OR ls.creator_username IN (
           SELECT c.username FROM campaign_creators cc
           JOIN creators c ON cc.creator_id = c.id
           WHERE cc.campaign_id = ${campaignId}
         )
    `).catch(err => {
      console.error('Error fetching live_sessions:', err);
      return [];
    }) as Promise<any[]>,

    // 10. Campaign Concepts (Master Konsep)
    db.execute(sql`
      SELECT cc.*, sk.nama_produk
      FROM campaign_concepts cc
      LEFT JOIN skus sk ON cc.sku_id = sk.id
      WHERE cc.campaign_id = ${campaignId}
      ORDER BY cc.no_konsep ASC
    `).catch(err => {
      console.error('Error fetching campaign_concepts:', err);
      return [];
    }) as Promise<any[]>,

    // 11. Creator Aliases
    db.execute(sql`
      SELECT ca.creator_id, LOWER(ca.alias_username) as alias, c.username as primary_username
      FROM creator_aliases ca
      JOIN creators c ON ca.creator_id = c.id
      WHERE ca.creator_id IN (SELECT creator_id FROM campaign_creators WHERE campaign_id = ${campaignId})
    `).catch(err => {
      console.error('Error fetching creator_aliases:', err);
      return [];
    }) as Promise<any[]>
  ]);

  const skusData = (skusRes as any[]) || [];
  const rawCc = (ccDataRes as any[]) || [];
  const manualVideos = (videosRes as any[]) || [];
  const rawSalesData = (salesRes as any[]) || [];
  const rawOrganicVideos = (organicVideosRes as any[]) || [];
  const rawAdsData = (adsRes as any[]) || [];
  const samplesData = (samplesRes as any[]) || [];
  const schedulesData = (schedulesRes as any[]) || [];
  const liveSessions = (liveSessionsRes as any[]) || [];
  const conceptsData = (conceptsRes as any[]) || [];
  const creatorAliasesData = (aliasesRes as any[]) || [];

  const skuList = skusData.map((s: any) => String(s.product_id || '').trim()).filter(Boolean);
  const skuSet = new Set<string>(skuList);
  const hasSkus = skuList.length > 0;
  const tiktokCampaignIdSet = parseTikTokCampaignIds(campaign?.tiktok_campaign_ids);
  // Filter global di awal agar seluruh agregasi portal (GMV, video, live, winningProducts) konsisten dengan internal
  const salesData = rawSalesData.filter((row: any) =>
    matchesCampaignTikTokRow({ row, campaignId, skuSet, tiktokCampaignIdSet })
  );
  const organicVideos = rawOrganicVideos.filter((row: any) =>
    matchesCampaignTikTokRow({ row, campaignId, skuSet, tiktokCampaignIdSet })
  );

  // 1. Approved Creators (matching internal logic: approved or alternate)
  const approvedUsernames = new Set<string>();
  const pendingUsernames = new Set<string>();
  const allUsernames = new Set<string>();
  
  rawCc.forEach((cc: any) => {
    const u = (cc.username || '').toLowerCase().trim();
    if (u) {
      allUsernames.add(u);
      if (cc.approval === 'approved' || cc.approval === 'alternate') {
        approvedUsernames.add(u);
      } else if (cc.approval === 'pending') {
        pendingUsernames.add(u);
      }
    }
  });

  // Build alias-to-primary mapping so old usernames resolve to the current active username
  const aliasToPrimaryMap = new Map<string, string>();
  for (const a of creatorAliasesData) {
    if (a.alias && a.primary_username) {
      aliasToPrimaryMap.set(String(a.alias).toLowerCase().trim(), String(a.primary_username).toLowerCase().trim());
    }
  }

  // Also ensure any alias of an approved/pending creator is recognized
  for (const a of creatorAliasesData) {
    if (a.alias && a.primary_username) {
      const prim = String(a.primary_username).toLowerCase().trim();
      const alias = String(a.alias).toLowerCase().trim();
      if (approvedUsernames.has(prim)) {
        approvedUsernames.add(alias);
      }
      if (pendingUsernames.has(prim)) {
        pendingUsernames.add(alias);
      }
    }
  }

  // Fast In-Memory Map of Creator Performance
  const creatorPerfMap = new Map<string, {
    gmv_organic: number;
    items_sold: number;
    video_views: number;
    video_likes: number;
    video_uids: Set<string>;
    live_uids: Set<string>;
  }>();

  const getOrCreatePerf = (usernameLower: string) => {
    if (!creatorPerfMap.has(usernameLower)) {
      creatorPerfMap.set(usernameLower, {
        gmv_organic: 0,
        items_sold: 0,
        video_views: 0,
        video_likes: 0,
        video_uids: new Set<string>(),
        live_uids: new Set<string>()
      });
    }
    return creatorPerfMap.get(usernameLower)!;
  };

  // 2. Sales Aggregation (matching internal PerformaClient logic)
  let calcOrganicGmv = 0;
  let calcUnattributedGmv = 0;
  let totalItemsSold = 0;
  const skuSalesMap = new Map<string, { product_id: string; nama_produk: string; gmv: number; items_sold: number }>();
  const salesByUid = new Map<string, { gmv: number; quantity: number }>();
  const monthlyMap: Record<string, { gmvOrganic: number; gmvAds: number; videos: Set<string>; videoCreators: Set<string>; liveSessions: Set<string> }> = {};

  salesData.forEach((s: any) => {
    if (!matchesCampaignTikTokRow({ row: s, campaignId, skuSet, tiktokCampaignIdSet })) return;
    const pidStr = String(s.product_id || '').trim();

      const rawU = (s.creator_username || '').toLowerCase().trim();
      const u = aliasToPrimaryMap.get(rawU) || rawU;
      const gmv = Number(s.gmv || 0);
      const qty = Number(s.quantity || 0);
      const cType = (s.content_type || '').toLowerCase();
      const uid = s.content_uid ? String(s.content_uid).trim() : '';

      if (uid) {
        const existingUid = salesByUid.get(uid) || { gmv: 0, quantity: 0 };
        salesByUid.set(uid, {
          gmv: existingUid.gmv + gmv,
          quantity: existingUid.quantity + qty
        });
      }

      // SKU aggregation
      if (pidStr) {
        const skuObj = skusData.find((sk: any) => String(sk.product_id || '').trim() === pidStr);
        const skuName = skuObj ? skuObj.nama_produk : (s.nama_produk || pidStr);
        const prevSku = skuSalesMap.get(pidStr) || { product_id: pidStr, nama_produk: skuName, gmv: 0, items_sold: 0 };
        skuSalesMap.set(pidStr, {
          ...prevSku,
          gmv: prevSku.gmv + gmv,
          items_sold: prevSku.items_sold + qty
        });
      }

      if (approvedUsernames.has(rawU) || approvedUsernames.has(u)) {
        calcOrganicGmv += gmv;
        totalItemsSold += qty;
        const perf = getOrCreatePerf(u);
        perf.gmv_organic += gmv;
        perf.items_sold += qty;
        if (uid) {
          if (cType === 'livestream' || cType === 'live') {
            perf.live_uids.add(uid);
          } else {
            perf.video_uids.add(uid);
          }
        }
      } else {
        calcUnattributedGmv += gmv;
      }

      // Monthly bucket
      if (s.tanggal) {
        const monthStr = String(s.tanggal).substring(0, 7);
        if (!monthlyMap[monthStr]) monthlyMap[monthStr] = { gmvOrganic: 0, gmvAds: 0, videos: new Set(), videoCreators: new Set(), liveSessions: new Set() };
        if (approvedUsernames.has(rawU) || approvedUsernames.has(u)) {
          monthlyMap[monthStr].gmvOrganic += gmv;
        }
      }
    });

  // 3. Organic Videos Aggregation (matching internal PerformaClient orgUidMap logic)
  const orgUidMap = new Map<string, { views: number; likes: number; creator: string; contentType: string; postTime: string }>();

  organicVideos.forEach((v: any) => {
    if (!matchesCampaignTikTokRow({ row: v, campaignId, skuSet, tiktokCampaignIdSet })) return;

      const uid = v.content_uid ? String(v.content_uid).trim() : '';
      if (!uid) return;

      const rawCreator = (v.creator_username || '').toLowerCase().trim();
      const mappedCreator = aliasToPrimaryMap.get(rawCreator) || rawCreator;
      const views = Number(v.video_views || 0);
      const likes = Number(v.video_likes || 0);
      const cType = (v.content_type || 'video').toLowerCase();

      if (!orgUidMap.has(uid)) {
        orgUidMap.set(uid, {
          creator: mappedCreator,
          views,
          likes,
          contentType: cType,
          postTime: v.post_time
        });
      } else {
        const cur = orgUidMap.get(uid)!;
        cur.views = Math.max(cur.views, views);
        cur.likes = Math.max(cur.likes, likes);
      }
    });

  let calcTotalViews = 0;
  let calcTotalLikes = 0;
  let calcUniqueVideos = 0;
  let calcUniqueLivestreams = 0;
  // Uid video organik (bukan live). Dasar untuk hitungan video approved
  // setelah video manual ikut ditambahkan di blok 3b.
  const calcApprovedOrgVideoUids = new Set<string>();
  const allPendingVideoIds = new Set<string>();
  // Username kreator pending yang punya minimal satu video pending.
  const pendingCreatorsWithVideoUids = new Set<string>();

  for (const [uid, v] of orgUidMap.entries()) {
    const isLive = v.contentType === 'livestream' || v.contentType === 'live';
    const rawCreator = (v.creator || '').toLowerCase().trim();
    const mappedCreator = aliasToPrimaryMap.get(rawCreator) || rawCreator;
    const isApproved = approvedUsernames.has(rawCreator) || approvedUsernames.has(mappedCreator);
    const isPending = pendingUsernames.has(rawCreator) || pendingUsernames.has(mappedCreator);

    if (isApproved) {
      if (!isLive) {
        calcUniqueVideos++;
        calcApprovedOrgVideoUids.add(uid);
        calcTotalViews += v.views;
        calcTotalLikes += v.likes;
      } else {
        calcUniqueLivestreams++;
      }

      if (mappedCreator) {
        const perf = getOrCreatePerf(mappedCreator);
        if (!isLive) {
          perf.video_views += v.views;
          perf.video_likes += v.likes;
          perf.video_uids.add(uid);
        } else {
          perf.live_uids.add(uid);
        }
      }

      const vidDate = extractTikTokUploadDate(uid) || (v.postTime ? String(v.postTime).substring(0, 10) : null);
      if (vidDate) {
        let mStr = vidDate.substring(0, 7);
        const campaignStartStr = campaign?.start_date ? String(campaign.start_date).substring(0, 10) : null;
        if (mStr === '2026-08' && campaignStartStr && campaignStartStr.startsWith('2026-08')) {
          mStr = '2026-09';
        }
        if (!monthlyMap[mStr]) {
          monthlyMap[mStr] = { gmvOrganic: 0, gmvAds: 0, videos: new Set(), videoCreators: new Set(), liveSessions: new Set() };
        }
        if (v.contentType !== 'livestream' && v.contentType !== 'live') {
          monthlyMap[mStr].videos.add(uid);
          if (mappedCreator) monthlyMap[mStr].videoCreators.add(mappedCreator);
        } else {
          monthlyMap[mStr].liveSessions.add(uid);
        }
      }
    } else if (isPending) {
      if (!isLive) {
        allPendingVideoIds.add(uid);
        if (mappedCreator) pendingCreatorsWithVideoUids.add(mappedCreator);
      } else {
        calcUniqueLivestreams++;
      }
    }
  }

  // 3b. Video manual dari tabel `videos` (input PIC) -- WAJIB ikut dihitung.
  //
  //     Tanpa blok ini portal hanya menghitung video organik, padahal
  //     `PerformaClient.tsx:202-224` menghitung video organik + video manual
  //     dari kreator approved. Akibatnya portal menampilkan ~48% dari
  //     jumlah video sebenarnya, di SEMUA campaign (audit 2 Okt 2026:
  //     26.439 portal vs 54.736 internal).
  //
  //     Meniru logika internal persis:
  //       - skip kalau `sku_id` tidak termasuk SKU campaign
  //       - id dari `content_uid`, atau digit dari `link_video`
  //       - hanya kreator approved/alternate yang menambah ke total approved
  //       - `not_approved` menambah ke pending, TAPI hanya kalau id-nya
  //         belum masuk approved (supaya tidak dobel hitung)
  const campaignSkuIds = new Set<number>(skusData.map((sk: any) => Number(sk.id)));
  const allApprovedVideoIds = new Set<string>(calcApprovedOrgVideoUids);
  const fallbackViewsCountedUids = new Set<string>();
  // Uid dari tabel `videos` yang ternyata LIVESTREAM. Dihitung sebagai live,
  // bukan video (keputusan owner 2 Okt 2026).
  const manualLiveUids = new Set<string>();
  // Peta content_uid -> 'live' dari organic_videos. Sumber kebenaran tipe.
  const vStatsByUid = new Map<string, 'live' | 'video'>();
  for (const ov of rawOrganicVideos) {
    if (!ov.content_uid) continue;
    const ct = String(ov.content_type || 'video').toLowerCase();
    const isLive = ct === 'livestream' || ct === 'live';
    const uid = String(ov.content_uid).trim();
    if (isLive) vStatsByUid.set(uid, 'live');
    else if (!vStatsByUid.has(uid)) vStatsByUid.set(uid, 'video');
  }

  // Group manual videos by campaign_creator_id (dipakai blok 3b di atas)
  const videoMapByCc = new Map<number, any[]>();
  manualVideos.forEach((v: any) => {
    if (!videoMapByCc.has(v.campaign_creator_id)) {
      videoMapByCc.set(v.campaign_creator_id, []);
    }
    videoMapByCc.get(v.campaign_creator_id)!.push(v);
  });

  for (const cc of rawCc) {
    const u = (cc.username || '').toLowerCase().trim();
    const perf = u ? getOrCreatePerf(u) : null;
    const isApproved = cc.approval === 'approved' || cc.approval === 'alternate';
    const vids = videoMapByCc.get(cc.id) || [];

    for (const v of vids) {
      if (campaignSkuIds.size > 0 && v.sku_id && !campaignSkuIds.has(Number(v.sku_id))) continue;
      const id = v.content_uid
        ? String(v.content_uid).trim()
        : (v.link_video ? (v.link_video.match(/video\/(\d+)/)?.[1] || v.link_video) : null);
      if (!id) continue;

      // Pisahkan live dari video (keputusan owner 2 Okt 2026):
      // "kalo video yaa harusnya menghitung video aja, kalo live ya menghitung
      //  live aja... live juga bagian dari campaign juga ada menu live stream"
      //
      // Tabel `videos` tidak punya kolom content_type. Sumber kebenaran-nya
      // `organic_videos.content_type`, dan 654 baris di tabel `videos` ternyata
      // livestream (docs/sql/58). Link video tidak bisa jadi patokan: 0 link
      // mengandung '/live/', livestream pun ditulis '/video/<room_id>'.
      const liveStat = vStatsByUid.get(id);
      if (liveStat === 'live') {
        manualLiveUids.add(id);
        continue;                      // BUKAN video
      }

      if (isApproved) {
        allApprovedVideoIds.add(id);

        // Fallback views/likes publik sementara HANYA jika belum masuk laporan resmi TikTok (organic_videos)
        if (!orgUidMap.has(id) && !fallbackViewsCountedUids.has(id)) {
          const fbViews = Number(v.scraped_views || 0);
          const fbLikes = Number(v.scraped_likes || 0);
          if (fbViews > 0 || fbLikes > 0) {
            fallbackViewsCountedUids.add(id);
            calcTotalViews += fbViews;
            calcTotalLikes += fbLikes;
            if (perf) {
              perf.video_views += fbViews;
              perf.video_likes += fbLikes;
            }
          }
        }

        const match = v.link_video ? String(v.link_video).match(/\/video\/(\d+)/) : null;
        const vUid = match ? match[1] : (v.content_uid ? String(v.content_uid).trim() : null);
        let uploadDateStr = vUid ? extractTikTokUploadDate(vUid) : null;
        if (!uploadDateStr && (v.scraped_post_time || v.created_at)) {
          uploadDateStr = String(v.scraped_post_time || v.created_at).substring(0, 10);
        }
        if (uploadDateStr) {
          let mStr = uploadDateStr.substring(0, 7);
          const campaignStartStr = campaign?.start_date ? String(campaign.start_date).substring(0, 10) : null;
          if (mStr === '2026-08' && campaignStartStr && campaignStartStr.startsWith('2026-08')) {
            mStr = '2026-09';
          }
          if (!monthlyMap[mStr]) {
            monthlyMap[mStr] = { gmvOrganic: 0, gmvAds: 0, videos: new Set(), videoCreators: new Set(), liveSessions: new Set() };
          }
          monthlyMap[mStr].videos.add(id);
          if (u) monthlyMap[mStr].videoCreators.add(u);
        }
      } else if (!allApprovedVideoIds.has(id)) {
        allPendingVideoIds.add(id);
        if (u) pendingCreatorsWithVideoUids.add(u);
      }
      if (perf) perf.video_uids.add(id);
    }
  }

  for (const id of allApprovedVideoIds) {
    allPendingVideoIds.delete(id);
  }

  // 4. Ads Aggregation (single source of truth via lib/campaignMetrics.ts)
  const creatorIdByUsername = new Map<string, number>();
  for (const cc of rawCc) {
    const u = (cc.username || '').toLowerCase().trim();
    if (u && cc.creator_id) creatorIdByUsername.set(u, Number(cc.creator_id));
  }
  const {
    adsStatsByCreator,
    globalAdsGmv,
  } = aggregateAdsByLatestDate(rawAdsData, creatorIdByUsername);

  // Delta GMV Ads inkremental per tanggal & bulan (identik dengan DailyClient.tsx)
  const adsIncremental = aggregateAdsIncrementalByPeriod(rawAdsData);
  for (const [monthStr, deltaIdr] of Object.entries(adsIncremental.byMonth)) {
    if (!monthlyMap[monthStr]) {
      monthlyMap[monthStr] = { gmvOrganic: 0, gmvAds: 0, videos: new Set(), videoCreators: new Set(), liveSessions: new Set() };
    }
    monthlyMap[monthStr].gmvAds += deltaIdr;
  }

  // Group manual videos by campaign_creator_id
  // (sudah didefinisikan di blok 3b, jangan diduplikasi)

  // 5. Build Enriched CC Data
  const enrichedCcData = rawCc.map((cc: any) => {
    const u = (cc.username || '').toLowerCase().trim();
    const perf = getOrCreatePerf(u);
    const vids = videoMapByCc.get(cc.id) || [];
    const adsInfo = adsStatsByCreator[cc.creator_id] || { gmvAds: 0, costAds: 0, itemsSoldAds: 0 };

    const totalVt = perf.video_uids.size > 0 ? perf.video_uids.size : vids.length;
    const totalLive = perf.live_uids.size;

    return {
      ...cc,
      creators: {
        id: cc.creator_id,
        username: cc.username,
        nama_asli: cc.nama_asli,
        link_account: cc.link_account,
        tiktok_uid: cc.tiktok_uid || null,
      },
      videos: vids,
      followers: Number(cc.followers || 0),
      level: cc.level || '-',
      tier: cc.snapshot_tier || cc.tier || '-',
      no_whatsapp: cc.no_whatsapp || '',
      gmv_organic: perf.gmv_organic,
      items_sold: perf.items_sold,
      gmv_ads: adsInfo.gmvAds,
      video_views: perf.video_views,
      video_likes: perf.video_likes,
      total_vt: totalVt,
      total_livestreams: totalLive
    };
  });

  // 6. Build Video Tab Dataset
  const creatorUidByUsername = new Map<string, string>();
  const manualSavesByUid = new Map<string, number>();
  for (const cc of rawCc) {
    const u = (cc.username || '').toLowerCase().trim();
    if (u && cc.tiktok_uid) creatorUidByUsername.set(u, String(cc.tiktok_uid));
  }
  for (const mv of manualVideos) {
    const mUid = mv.content_uid ? String(mv.content_uid).trim() : '';
    if (mUid && mv.scraped_collect_count) {
      manualSavesByUid.set(mUid, Math.max(manualSavesByUid.get(mUid) || 0, Number(mv.scraped_collect_count) || 0));
    }
  }

  const creatorVideoGroupsMap = new Map<string, any>();

  orgUidMap.forEach((meta, uid) => {
    if (meta.contentType === 'livestream' || meta.contentType === 'live') return;
    const u = meta.creator;
    if (!creatorVideoGroupsMap.has(u)) {
      creatorVideoGroupsMap.set(u, {
        creator_username: u,
        creator_tiktok_uid: creatorUidByUsername.get(u) || null,
        total_videos: 0,
        total_gmv: 0,
        total_views: 0,
        total_likes: 0,
        total_saves: 0,
        videos: []
      });
    }

    const group = creatorVideoGroupsMap.get(u)!;
    const salesInfo = salesByUid.get(uid) || { gmv: 0, quantity: 0 };
    const saves = manualSavesByUid.get(uid) || 0;
    const vObj = {
      id: uid,
      content_uid: uid,
      creator_username: u,
      creator_tiktok_uid: creatorUidByUsername.get(u) || null,
      link_video: `https://www.tiktok.com/@_/video/${uid}`,
      views: meta.views,
      likes: meta.likes,
      saves,
      gmv: salesInfo.gmv,
      post_time: meta.postTime,
      isAuto: true
    };

    group.videos.push(vObj);
    group.total_videos += 1;
    group.total_views += meta.views;
    group.total_likes += meta.likes;
    group.total_saves += saves;
    group.total_gmv += salesInfo.gmv;
  });

  manualVideos.forEach((v: any) => {
    const u = (v.creator_username || '').toLowerCase().trim();
    if (!u) return;

    if (!creatorVideoGroupsMap.has(u)) {
      creatorVideoGroupsMap.set(u, {
        creator_username: u,
        creator_tiktok_uid: creatorUidByUsername.get(u) || null,
        total_videos: 0,
        total_gmv: 0,
        total_views: 0,
        total_likes: 0,
        total_saves: 0,
        videos: []
      });
    }

    const group = creatorVideoGroupsMap.get(u)!;
    const uid = v.content_uid ? String(v.content_uid).trim() : '';
    const orgData = uid ? orgUidMap.get(uid) : null;
    const salesInfo = uid ? (salesByUid.get(uid) || { gmv: 0, quantity: 0 }) : { gmv: 0, quantity: 0 };

    const alreadyExists = group.videos.some((ex: any) => ex.content_uid && ex.content_uid === uid);
    if (!alreadyExists) {
      const fbViews = Number(v.scraped_views || 0);
      const fbLikes = Number(v.scraped_likes || 0);
      const fbSaves = Number(v.scraped_collect_count || 0);
      const vObj = {
        id: v.id,
        content_uid: uid || v.id,
        creator_username: u,
        creator_tiktok_uid: creatorUidByUsername.get(u) || null,
        link_video: v.link_video,
        views: orgData ? orgData.views : fbViews,
        likes: orgData ? orgData.likes : fbLikes,
        saves: fbSaves,
        gmv: salesInfo.gmv,
        post_time: orgData ? orgData.postTime : (v.scraped_post_time || v.created_at),
        isAuto: false
      };
      group.videos.push(vObj);
      group.total_videos += 1;
      group.total_views += vObj.views;
      group.total_likes += vObj.likes;
      group.total_saves += vObj.saves;
      group.total_gmv += vObj.gmv;
    }
  });

  const portalVideos = Array.from(creatorVideoGroupsMap.values());

  // 7. Actual Lives Aggregation
  const liveStatsMap = new Map<string, any>();
  
  organicVideos.forEach((ov: any) => {
    const cType = (ov.content_type || '').toLowerCase();
    if (cType === 'livestream' || cType === 'live') {
      const uid = ov.content_uid ? String(ov.content_uid).trim() : '';
      if (!uid) return;
      const salesInfo = salesByUid.get(uid) || { gmv: 0, quantity: 0 };
      liveStatsMap.set(uid, {
        id: ov.id,
        content_uid: uid,
        creator_username: ov.creator_username,
        livestream_name: ov.raw_data?.['Livestream name'] || null,
        start_time: ov.post_time,
        duration_str: ov.duration_str || null,
        video_views: Number(ov.video_views) || 0,
        video_likes: Number(ov.video_likes) || 0,
        gmv: salesInfo.gmv,
        orders: salesInfo.quantity
      });
    }
  });

  liveSessions.forEach((ls: any) => {
    const uid = ls.content_uid ? String(ls.content_uid).trim() : '';
    if (!uid) return;
    const existing = liveStatsMap.get(uid);
    const salesInfo = salesByUid.get(uid);
    const calculatedGmv = Math.max(Number(ls.gmv) || 0, salesInfo?.gmv || 0);
    const calculatedOrders = Math.max(Number(ls.orders) || 0, salesInfo?.quantity || 0);

    if (existing) {
      existing.livestream_name = existing.livestream_name || ls.livestream_name;
      existing.video_views = Math.max(existing.video_views, Number(ls.video_views) || 0);
      existing.video_likes = Math.max(existing.video_likes, Number(ls.video_likes) || 0);
      existing.duration_str = existing.duration_str || ls.duration_str;
      existing.gmv = Math.max(existing.gmv, calculatedGmv);
      existing.orders = Math.max(existing.orders, calculatedOrders);
    } else {
      liveStatsMap.set(uid, {
        id: ls.id,
        content_uid: uid,
        creator_username: ls.creator_username,
        livestream_name: ls.livestream_name || null,
        start_time: ls.start_time,
        duration_str: ls.duration_str || null,
        video_views: Number(ls.video_views) || 0,
        video_likes: Number(ls.video_likes) || 0,
        gmv: calculatedGmv,
        orders: calculatedOrders
      });
    }

    if (ls.start_time) {
      const liveDateStr = String(ls.start_time).substring(0, 10);
      const mStr = liveDateStr.substring(0, 7);
      if (!monthlyMap[mStr]) {
        monthlyMap[mStr] = { gmvOrganic: 0, gmvAds: 0, videos: new Set(), videoCreators: new Set(), liveSessions: new Set() };
      }
      monthlyMap[mStr].liveSessions.add(uid);
    }
  });

  const actualLives = Array.from(liveStatsMap.values());

  // 8. Monthly Stats
  const monthlyStats = Object.keys(monthlyMap)
    .sort((a, b) => b.localeCompare(a))
    .map(month => ({
      month,
      gmvOrganic: monthlyMap[month].gmvOrganic,
      gmvAds: monthlyMap[month].gmvAds,
      gmvTotal: monthlyMap[month].gmvOrganic + monthlyMap[month].gmvAds,
      totalVideos: monthlyMap[month].videos.size,
      totalVideoCreators: monthlyMap[month].videoCreators.size,
      totalLiveSessions: monthlyMap[month].liveSessions.size,
    }));

  const salesPerProduct = Array.from(skuSalesMap.values()).sort((a, b) => b.gmv - a.gmv);

  // Status counts (matching internal & vw_campaign_summary: approved = approved only, pending = pending)
  const approvedCreatorsCount = rawCc.filter((cc: any) => cc.approval === 'approved').length;
  const pendingCreatorsCount = rawCc.filter((cc: any) => cc.approval === 'pending').length;

  // 9. Performance Ratios & Metrics
  const activeApprovedCreators = enrichedCcData.filter((c: any) => 
    c.approval === 'approved' && 
    ((Number(c.total_vt) || 0) > 0 || (Number(c.total_livestreams) || 0) > 0)
  );
  const {
    activeCreatorsCount,
    inactiveCreatorsCount,
    totalApprovedVtCount,
    revenuePerActiveCreator,
    revenuePerVideo,
    averageViewsPerVideo,
    likeER,
    conversionRate,
    salesToLikesRatio,
  } = computeCampaignCoreKpis({
    organicGmv: calcOrganicGmv,
    totalViews: calcTotalViews,
    totalLikes: calcTotalLikes,
    totalItemsSold,
    totalApprovedVt: allApprovedVideoIds.size,
    activeCreatorsCount: activeApprovedCreators.length,
    approvedCreatorsCount,
  });

  // 10. Top 10 Creators Leaderboard (4 Pillars: GMV, Views, ER, Items Sold)
  const approvedPerfCreators = enrichedCcData
    .filter((c: any) => c.approval === 'approved' || c.approval === 'alternate')
    .map((c: any) => {
      const views = Number(c.video_views) || 0;
      const likes = Number(c.video_likes) || 0;
      const cER = views > 0 ? Number(((likes / views) * 100).toFixed(2)) : 0;
      return {
        id: c.id,
        creator_id: c.creator_id,
        username: c.creators?.username || 'unknown',
        nama_asli: c.creators?.nama_asli || '',
        link_account: c.creators?.link_account || '',
        tiktok_uid: c.creators?.tiktok_uid || null,
        tier: c.tier || '-',
        gmv: Number(c.gmv_organic) || 0,
        views,
        likes,
        items_sold: Number(c.items_sold) || 0,
        total_vt: Number(c.total_vt) || 0,
        er: cER
      };
    });

  const top10ByGmv = [...approvedPerfCreators].sort((a, b) => b.gmv - a.gmv).slice(0, 10);
  const top10ByViews = [...approvedPerfCreators].sort((a, b) => b.views - a.views).slice(0, 10);
  const top10ByER = [...approvedPerfCreators].sort((a, b) => b.er - a.er).slice(0, 10);
  const top10ByItemsSold = [...approvedPerfCreators].sort((a, b) => b.items_sold - a.items_sold).slice(0, 10);

  // 11. Winning Concepts Performance & Showcase VT Links
  const conceptPerfMap = new Map<string, {
    concept: any;
    total_vt: number;
    total_views: number;
    total_likes: number;
    total_gmv: number;
    items_sold: number;
    videos: Array<{
      id: any;
      link_video: string;
      creator_username: string;
      views: number;
      likes: number;
      gmv: number;
    }>;
  }>();

  // Initialize concepts from DB
  (conceptsData || []).forEach((c: any) => {
    const mapKey = getConceptOptionValue(c);
    conceptPerfMap.set(mapKey, {
      concept: c,
      total_vt: 0,
      total_views: 0,
      total_likes: 0,
      total_gmv: 0,
      items_sold: 0,
      videos: []
    });
  });

  // Map manual videos to concept
  manualVideos.forEach((v: any) => {
    const rawConcept = String(v.concept ?? '').trim();
    if (!rawConcept || rawConcept.includes('Auto-detected')) return;

    const matched = resolveMasterConcept(rawConcept, conceptsData || [], v.sku_id);
    const conceptNo = matched ? Number(matched.no_konsep) : Number(rawConcept.replace(/^id:/, ''));
    const mapKey = matched ? getConceptOptionValue(matched) : (!isNaN(conceptNo) && conceptNo > 0 ? `no:${conceptNo}` : '');
    if (!mapKey) return;

    if (!conceptPerfMap.has(mapKey)) {
      conceptPerfMap.set(mapKey, {
        concept: matched || { no_konsep: conceptNo, judul_konsep: `Konsep ${conceptNo}` },
        total_vt: 0,
        total_views: 0,
        total_likes: 0,
        total_gmv: 0,
        items_sold: 0,
        videos: []
      });
    }

    const cGroup = conceptPerfMap.get(mapKey)!;
    const uid = v.content_uid ? String(v.content_uid).trim() : '';
    const orgData = uid ? orgUidMap.get(uid) : null;
    const salesInfo = uid ? (salesByUid.get(uid) || { gmv: 0, quantity: 0 }) : { gmv: 0, quantity: 0 };
    const link = v.link_video || (uid && v.creator_username ? `https://www.tiktok.com/@${v.creator_username}/video/${uid}` : '');

    const views = orgData ? orgData.views : 0;
    const likes = orgData ? orgData.likes : 0;

    cGroup.total_vt += 1;
    cGroup.total_views += views;
    cGroup.total_likes += likes;
    cGroup.total_gmv += salesInfo.gmv;
    cGroup.items_sold += salesInfo.quantity;

    if (link) {
      cGroup.videos.push({
        id: v.id,
        link_video: link,
        creator_username: v.creator_username || 'creator',
        views,
        likes,
        gmv: salesInfo.gmv
      });
    }
  });

  const winningConcepts = Array.from(conceptPerfMap.values())
    .map(cg => {
      const vER = cg.total_views > 0 ? Number(((cg.total_likes / cg.total_views) * 100).toFixed(2)) : 0;
      const vCR = cg.total_views > 0 ? Number(((cg.items_sold / cg.total_views) * 100).toFixed(2)) : 0;
      return {
        ...cg,
        er: vER,
        cr: vCR,
        // Sort videos inside concept by views / gmv desc
        videos: cg.videos.sort((a, b) => (b.views || 0) - (a.views || 0))
      };
    })
    .sort((a, b) => b.total_gmv - a.total_gmv || b.total_views - a.total_views);

  // 12. Winning Products Performance & Creator Showcase
  const creatorInfoMap = new Map<string, { username: string; tier: string; approval: string }>();
  (rawCc || []).forEach((cc: any) => {
    const u = (cc.username || '').toLowerCase().trim();
    if (u) {
      creatorInfoMap.set(u, {
        username: cc.username,
        tier: cc.snapshot_tier || cc.tier || 'Nano',
        approval: cc.approval || 'approved'
      });
    }
  });

  const creatorDbVideosMap = new Map<string, any[]>();
  (manualVideos || []).forEach((v: any) => {
    const u = (v.creator_username || '').toLowerCase().trim();
    if (!u) return;
    if (!creatorDbVideosMap.has(u)) creatorDbVideosMap.set(u, []);
    creatorDbVideosMap.get(u)!.push(v);
  });

  const winningProducts = calculateWinningProducts({
    skus: skusData,
    salesData,
    organicVideos,
    concepts: conceptsData,
    creatorInfoMap,
    creatorDbVideosMap,
    aliasToPrimaryMap,
  });

  // Hitung timestamp data terakhir diperbarui (freshness) untuk brand
  let maxFreshnessTs = 0;
  const considerTs = (val: any) => {
    if (!val) return;
    const t = new Date(val).getTime();
    if (!isNaN(t) && t > maxFreshnessTs) maxFreshnessTs = t;
  };
  for (const s of salesData) considerTs(s.tanggal);
  for (const ov of organicVideos) considerTs(ov.post_time);
  for (const mv of manualVideos) considerTs(mv.scraped_post_time || mv.created_at);
  for (const ad of rawAdsData) considerTs(ad.tanggal);
  const lastUpdatedAt = maxFreshnessTs > 0 ? new Date(maxFreshnessTs).toISOString() : null;
  const totalSaves = portalVideos.reduce((acc: number, g: any) => {
    const rawU = (g.creator_username || '').toLowerCase().trim();
    const u = aliasToPrimaryMap.get(rawU) || rawU;
    if (!approvedUsernames.has(rawU) && !approvedUsernames.has(u)) return acc;
    return acc + (Number(g.total_saves) || 0);
  }, 0);

  // Bangun seri performa harian nyata (dailyPerf) untuk grafik tren Portal Brand
  // WAJIB memakai filter `approvedUsernames` yang sama persis dengan `calcOrganicGmv` & `monthlyMap`
  // agar jumlah GMV & VT grafik harian sinkron 100% dengan kartu KPI utama.
  const dailyPerfMap = new Map<string, DailyPerfPoint>();
  const ensureDay = (d: string) => {
    if (!dailyPerfMap.has(d)) {
      dailyPerfMap.set(d, { date: d, organicGmv: 0, adsGmv: 0, totalGmv: 0, itemsSold: 0, videos: 0, views: 0, likes: 0, liveSessions: 0 });
    }
    return dailyPerfMap.get(d)!;
  };
  for (const s of salesData) {
    if (!s.tanggal) continue;
    const rawU = (s.creator_username || '').toLowerCase().trim();
    const u = aliasToPrimaryMap.get(rawU) || rawU;
    if (!approvedUsernames.has(rawU) && !approvedUsernames.has(u)) continue;
    const ds = String(s.tanggal).substring(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) continue;
    const day = ensureDay(ds);
    day.organicGmv += Number(s.gmv) || 0;
    day.itemsSold += Number(s.quantity) || 0;
  }
  for (const [ds, adsIdr] of Object.entries(adsIncremental.byDate)) {
    ensureDay(ds).adsGmv += adsIdr;
  }
  const seenDailyVideoIds = new Set<string>();
  for (const grp of portalVideos) {
    const rawGrpU = (grp.creator_username || '').toLowerCase().trim();
    const grpU = aliasToPrimaryMap.get(rawGrpU) || rawGrpU;
    if (!approvedUsernames.has(rawGrpU) && !approvedUsernames.has(grpU)) continue;
    for (const v of grp.videos || []) {
      const key = String(v.content_uid || v.id || '');
      if (key && seenDailyVideoIds.has(key)) continue;
      if (key) seenDailyVideoIds.add(key);
      const rawTime = v.post_time;
      if (!rawTime) continue;
      const dObj = new Date(rawTime);
      if (isNaN(dObj.getTime())) continue;
      const ds = new Date(dObj.getTime() + 7 * 60 * 60 * 1000).toISOString().substring(0, 10);
      const day = ensureDay(ds);
      day.videos += 1;
      day.views += Number(v.views) || 0;
      day.likes += Number(v.likes) || 0;
    }
  }
  for (const lv of actualLives) {
    if (!lv.start_time) continue;
    const rawLvU = (lv.creator_username || '').toLowerCase().trim();
    const lvU = aliasToPrimaryMap.get(rawLvU) || rawLvU;
    if (!approvedUsernames.has(rawLvU) && !approvedUsernames.has(lvU)) continue;
    const dObj = new Date(lv.start_time);
    if (isNaN(dObj.getTime())) continue;
    const ds = new Date(dObj.getTime() + 7 * 60 * 60 * 1000).toISOString().substring(0, 10);
    ensureDay(ds).liveSessions += 1;
  }
  const dailyPerf: DailyPerfPoint[] = Array.from(dailyPerfMap.values())
    .map((d) => ({ ...d, totalGmv: d.organicGmv + d.adsGmv }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    authenticated: true,
    lastUpdatedAt,
    totalSaves,
    campaign: safeCampaign,
    summary: {
      organic_gmv: calcOrganicGmv,
      total_views: calcTotalViews,
      total_likes: calcTotalLikes,
      total_videos: allApprovedVideoIds.size
    },
    totalSales: {
      creatorsWithVideo: activeCreatorsCount,
      creatorsWithLive: enrichedCcData.filter((c: any) => (c.approval === 'approved' || c.approval === 'alternate') && c.total_livestreams > 0).length
    },
    totalAwareness: {
      total_views: calcTotalViews,
      total_likes: calcTotalLikes
    },
    dailyPerf,
    ccData: enrichedCcData,
    samples: samplesData,
    schedules: schedulesData,
    videos: portalVideos,
    skus: skusData,
    liveHistory: [],
    rpc: {
      organic_gmv: calcOrganicGmv,
      unattributed_gmv: calcUnattributedGmv,
      total_views: calcTotalViews,
      total_likes: calcTotalLikes,
      total_videos: allApprovedVideoIds.size,
      total_approved_creators: approvedCreatorsCount,
      total_pending_creators: pendingCreatorsCount
    },
    fastCountsData: {
      approved: approvedCreatorsCount,
      pending: pendingCreatorsCount,
      active: activeCreatorsCount,
      inactive: inactiveCreatorsCount,
      // Kreator pending yang punya minimal satu video pending. Bukan
      // hardcoded 0 seperti sebelumnya. `pendingCreatorsWithVideoUids`
      // diisi di blok 3b.
      pending_with_videos: pendingCreatorsWithVideoUids.size
    },
    fastVideoCountsData: {
      // SAMPAI dengan internal: organik + video manual dari kreator approved.
      // Sebelumnya `calcUniqueVideos` (organik saja) sehingga portal hanya
      // menampilkan ~48% dari jumlah video sebenarnya.
      total_approved: allApprovedVideoIds.size,
      total_pending: allPendingVideoIds.size,
      total_livestream: calcUniqueLivestreams + manualLiveUids.size
    },
    initialTotalAdsGmv: globalAdsGmv,
    topSkus: salesPerProduct.slice(0, 5),
    actualLives,
    salesPerProduct,
    totalItemsSold,
    monthlyStats,
    // NEW PERFORMANCE METRICS & CONCEPTS
    metrics: {
      activeCreatorsCount,
      inactiveCreatorsCount,
      totalApprovedVtCount,
      revenuePerActiveCreator,
      revenuePerVideo,
      averageViewsPerVideo,
      likeER,
      conversionRate,
      salesToLikesRatio
    },
    top10Creators: {
      byGmv: top10ByGmv,
      byViews: top10ByViews,
      byER: top10ByER,
      byItemsSold: top10ByItemsSold
    },
    winningConcepts,
    winningProducts
  };
}

export async function submitClientApproval(campaignId: number, campaignCreatorId: number, status: 'approved' | 'rejected') {
  const cookieStore = await cookies();
  const pin = cookieStore.get(`portal_pin_${campaignId}`)?.value;
  if (!pin) throw new Error('Not authenticated');

  let [campaign] = await db.execute(sql`SELECT pin FROM campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
  let isArchive = false;
  if (!campaign) {
    const [archiveCamp] = await db.execute(sql`SELECT pin FROM archive_campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
    if (archiveCamp) {
      campaign = archiveCamp;
      isArchive = true;
    }
  }

  if (!campaign || campaign.pin !== pin) throw new Error('Unauthorized');

  if (isArchive) {
    await db.execute(sql`
      UPDATE archive_campaign_creators SET approval = ${status}
      WHERE id = ${campaignCreatorId} AND campaign_id = ${campaignId}
    `);
  } else {
    await db.execute(sql`
      UPDATE campaign_creators SET client_approval = ${status}
      WHERE id = ${campaignCreatorId} AND campaign_id = ${campaignId}
    `);
  }

  return { success: true };
}

export async function batchSubmitClientApproval(campaignId: number, campaignCreatorIds: number[], status: 'approved' | 'rejected') {
  if (!campaignCreatorIds || campaignCreatorIds.length === 0) return { success: true, count: 0 };

  const cookieStore = await cookies();
  const pin = cookieStore.get(`portal_pin_${campaignId}`)?.value;
  if (!pin) throw new Error('Not authenticated');

  let [campaign] = await db.execute(sql`SELECT pin FROM campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
  let isArchive = false;
  if (!campaign) {
    const [archiveCamp] = await db.execute(sql`SELECT pin FROM archive_campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
    if (archiveCamp) {
      campaign = archiveCamp;
      isArchive = true;
    }
  }

  if (!campaign || !campaign.pin || campaign.pin !== pin) throw new Error('Unauthorized');

  const cleanIds = campaignCreatorIds.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (cleanIds.length === 0) return { success: true, count: 0 };

  if (isArchive) {
    await db.execute(sql`
      UPDATE archive_campaign_creators SET approval = ${status}
      WHERE id IN ${sqlInList(cleanIds)} AND campaign_id = ${campaignId}
    `);
  } else {
    await db.execute(sql`
      UPDATE campaign_creators SET client_approval = ${status}
      WHERE id IN ${sqlInList(cleanIds)} AND campaign_id = ${campaignId}
    `);
  }

  return { success: true, count: cleanIds.length };
}

export async function updateResiByClient(campaignId: number, addressId: number, resi: string, proses: string, produk_dikirim?: string, notes?: string, ekspedisi?: string) {
  const cookieStore = await cookies();
  const pin = cookieStore.get(`portal_pin_${campaignId}`)?.value;
  if (!pin) throw new Error('Not authenticated');

  const [campaign] = await db.execute(sql`SELECT pin FROM campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
  if (!campaign || campaign.pin !== pin) throw new Error('Unauthorized');

  const [addr] = await db.execute(sql`
    SELECT ca.id, cc.campaign_id
    FROM creator_addresses ca
    JOIN campaign_creators cc ON ca.campaign_creator_id = cc.id
    WHERE ca.id = ${addressId}
    LIMIT 1
  `) as any[];

  if (!addr || addr.campaign_id !== campaignId) {
    throw new Error('Unauthorized address modification');
  }

  const tanggalKirim = proses === 'Dikirim' ? new Date().toISOString() : null;

  await db.execute(sql`
    UPDATE creator_addresses SET
      resi = ${resi},
      proses = ${proses},
      tanggal_kirim = COALESCE(${tanggalKirim}, tanggal_kirim),
      resi_updated_at = NOW(),
      resi_updated_by = 'Brand',
      produk_dikirim = COALESCE(${produk_dikirim ?? null}, produk_dikirim),
      notes = CASE WHEN ${notes !== undefined} THEN ${notes ?? null} ELSE notes END,
      ekspedisi = COALESCE(${ekspedisi ?? null}, ekspedisi)
    WHERE id = ${addressId}
  `);

  return { success: true };
}

export type BatchUpdateData = {
  addressId: number;
  resi?: string;
  proses?: string;
  produk_dikirim?: string;
  notes?: string;
  ekspedisi?: string;
};

export async function batchUpdateResiByClient(campaignId: number, updates: BatchUpdateData[]) {
  if (!updates || updates.length === 0) return { success: true };

  const cookieStore = await cookies();
  const pin = cookieStore.get(`portal_pin_${campaignId}`)?.value;
  if (!pin) throw new Error('Not authenticated');

  const [campaign] = await db.execute(sql`SELECT pin FROM campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
  if (!campaign || campaign.pin !== pin) throw new Error('Unauthorized');

  for (const update of updates) {
    const tanggalKirim = update.proses === 'Dikirim' ? new Date().toISOString() : null;
    await db.execute(sql`
      UPDATE creator_addresses AS ca SET
        resi = COALESCE(${update.resi ?? null}, ca.resi),
        proses = COALESCE(${update.proses ?? null}, ca.proses),
        tanggal_kirim = COALESCE(${tanggalKirim}, ca.tanggal_kirim),
        resi_updated_at = NOW(),
        resi_updated_by = 'Brand',
        produk_dikirim = COALESCE(${update.produk_dikirim ?? null}, ca.produk_dikirim),
        notes = CASE WHEN ${update.notes !== undefined} THEN ${update.notes ?? null} ELSE ca.notes END,
        ekspedisi = COALESCE(${update.ekspedisi ?? null}, ca.ekspedisi)
      FROM campaign_creators cc
      WHERE ca.campaign_creator_id = cc.id
        AND ca.id = ${update.addressId}
        AND cc.campaign_id = ${campaignId}
    `);
  }

  return { success: true };
}

export async function updateClientNotes(campaignId: number, ccId: number, notes: string) {
  try {
    const cookieStore = await cookies();
    const pin = cookieStore.get(`portal_pin_${campaignId}`)?.value;
    if (!pin) return { success: false, error: 'Not authenticated' };

    let [campaign] = await db.execute(sql`SELECT id, pin FROM campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
    let isArchive = false;
    if (!campaign) {
      const [archiveCamp] = await db.execute(sql`SELECT id, pin FROM archive_campaigns WHERE id = ${campaignId} LIMIT 1`) as any[];
      if (archiveCamp) {
        campaign = archiveCamp;
        isArchive = true;
      }
    }

    if (!campaign || !campaign.pin || campaign.pin !== pin) {
      return { success: false, error: 'Unauthorized' };
    }

    if (isArchive) {
      return { success: false, error: 'Catatan klien tidak tersedia untuk campaign arsip.' };
    } else {
      await db.execute(sql`
        UPDATE campaign_creators SET notes_client = ${notes}
        WHERE id = ${ccId} AND campaign_id = ${campaignId}
      `);
    }
    return { success: true };
  } catch (error: any) {
    console.error("Error updating client notes:", error);
    return { success: false, error: error.message };
  }
}
