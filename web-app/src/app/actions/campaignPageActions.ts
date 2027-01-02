'use server';

import { db } from '@/db';
import { sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { requireCampaignAccess } from '@/lib/guards';
import { parseTikTokCampaignIds, matchesCampaignTikTokRow } from '@/utils/campaignFilter';

function sqlInList(items: any[]) {
  if (!items || items.length === 0) return sql`(NULL)`;
  return sql`(${sql.join(items.map(it => sql`${it}`), sql`, `)})`;
}

async function fetchCampaignTikTokFilterConfig(campaignId: number) {
  const [campRows, skuRows] = await Promise.all([
    db.execute(sql`SELECT tiktok_campaign_ids FROM campaigns WHERE id = ${campaignId} LIMIT 1`).catch(() => []) as Promise<any[]>,
    db.execute(sql`SELECT product_id FROM skus WHERE campaign_id = ${campaignId} AND product_id IS NOT NULL`).catch(() => []) as Promise<any[]>
  ]);
  const tiktokIds = Array.from(parseTikTokCampaignIds(campRows?.[0]?.tiktok_campaign_ids));
  const skuProductIds = Array.from(new Set(
    (skuRows || []).map((r: any) => String(r.product_id || '').trim()).filter(Boolean)
  ));
  return { tiktokIds, skuProductIds };
}

function buildCampaignTikTokWhereSql(
  alias: string,
  campaignId: number,
  config: { tiktokIds: string[]; skuProductIds: string[] },
  allowBufferTransition = false
) {
  const col = (name: string) => sql.raw(`${alias}.${name}`);
  const baseCond = config.skuProductIds.length > 0
    ? sql`${col('product_id')} IS NOT NULL AND TRIM(${col('product_id')}) IN ${sqlInList(config.skuProductIds)}`
    : sql`${col('campaign_id')} = ${campaignId}`;
  const fullCond = config.tiktokIds.length > 0
    ? sql`(${baseCond} AND TRIM(COALESCE(${col('tiktok_campaign_id')}, '')) IN ${sqlInList(config.tiktokIds)})`
    : baseCond;

  if (allowBufferTransition) {
    return sql`((${col('attribution_type')} = 'BUFFER_TRANSISI' AND ${col('campaign_id')} = ${campaignId}) OR ${fullCond})`;
  }
  return fullCond;
}

// ============================================================
// CONCEPTS (Master Konsep)
// ============================================================
export async function fetchCampaignConceptsAction(campaignId: number) {
  try {
    const data = await db.execute(sql`
      SELECT cc.*, sk.nama_produk
      FROM campaign_concepts cc
      LEFT JOIN skus sk ON cc.sku_id = sk.id
      WHERE cc.campaign_id = ${campaignId}
      ORDER BY cc.no_konsep ASC
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function addCampaignConceptAction(concept: {
  campaign_id: number;
  no_konsep: number;
  judul_konsep: string;
  status_approval?: string;
  updated_by?: string;
}) {
  try {
    const [data] = await db.execute(sql`
      INSERT INTO campaign_concepts (campaign_id, no_konsep, judul_konsep, status_approval, updated_by)
      VALUES (${concept.campaign_id}, ${concept.no_konsep}, ${concept.judul_konsep},
              ${concept.status_approval || 'pending'}, ${concept.updated_by || null})
      RETURNING *
    `) as any[];
    revalidatePath(`/campaigns/${concept.campaign_id}/concepts`);
    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function updateCampaignConceptAction(id: number, updates: any) {
  try {
    const [data] = await db.execute(sql`
      UPDATE campaign_concepts SET
        no_konsep = COALESCE(${updates.no_konsep !== undefined ? updates.no_konsep : null}, no_konsep),
        sku_id = CASE WHEN ${updates.sku_id !== undefined} THEN ${updates.sku_id ?? null} ELSE sku_id END,
        judul_konsep = COALESCE(${updates.judul_konsep !== undefined ? updates.judul_konsep : null}, judul_konsep),
        tier = CASE WHEN ${updates.tier !== undefined} THEN ${updates.tier ?? null} ELSE tier END,
        hook = CASE WHEN ${updates.hook !== undefined} THEN ${updates.hook ?? null} ELSE hook END,
        fitur_usp = CASE WHEN ${updates.fitur_usp !== undefined} THEN ${updates.fitur_usp ?? null} ELSE fitur_usp END,
        cta = CASE WHEN ${updates.cta !== undefined} THEN ${updates.cta ?? null} ELSE cta END,
        status_approval = COALESCE(${updates.status_approval !== undefined ? updates.status_approval : null}, status_approval),
        notes = CASE WHEN ${updates.notes !== undefined} THEN ${updates.notes ?? null} ELSE notes END,
        updated_by = COALESCE(${updates.updated_by !== undefined ? updates.updated_by : null}, updated_by),
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `) as any[];
    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteCampaignConceptAction(id: number) {
  try {
    await db.execute(sql`DELETE FROM campaign_concepts WHERE id = ${id}`);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

// ============================================================
// LIVE STATS (Live Schedule & Realization)
// ============================================================
export async function fetchLivePageDataAction(campaignId: number, requireClientApproval: boolean = false) {
  try {
    const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
    const ovWhere = buildCampaignTikTokWhereSql('ov', campaignId, filterConfig);
    const salesWhere = buildCampaignTikTokWhereSql('s', campaignId, filterConfig, true);

    const [ccList, liveSessionsRows, organicLiveRows, salesRows] = await Promise.all([
      db.execute(sql`
        SELECT 
          cc.*,
          c.username, c.nama_asli, c.link_account
        FROM campaign_creators cc
        LEFT JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId}
          AND LOWER(cc.approval) IN ('approved', 'alternate')
          ${requireClientApproval ? sql`AND LOWER(cc.client_approval) IN ('approved', 'not_required')` : sql``}
        ORDER BY cc.id ASC
      `).catch(() => []) as Promise<any[]>,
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
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT 
          ov.id, ov.content_uid, ov.creator_username,
          ov.raw_data->>'Livestream name' as livestream_name,
          ov.post_time as start_time, ov.duration_str,
          COALESCE(ov.video_views, 0) as video_views,
          COALESCE(ov.video_likes, 0) as video_likes
        FROM organic_videos ov
        WHERE ${ovWhere}
          AND (ov.content_type ILIKE '%live%' OR ov.content_type ILIKE '%livestream%')
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT 
          s.content_uid,
          SUM(COALESCE(s.gmv, 0)) as gmv,
          SUM(COALESCE(s.quantity, 1)) as orders
        FROM sales s
        WHERE ${salesWhere}
          AND (s.content_type ILIKE '%live%' OR s.content_type ILIKE '%livestream%')
        GROUP BY s.content_uid
      `).catch(() => []) as Promise<any[]>
    ]);

    const salesByUid = new Map<string, { gmv: number; orders: number }>();
    (salesRows || []).forEach((s: any) => {
      if (!s.content_uid) return;
      salesByUid.set(s.content_uid.toString(), {
        gmv: Number(s.gmv) || 0,
        orders: Number(s.orders) || 0,
      });
    });

    const liveStatsMap = new Map<string, any>();

    (organicLiveRows || []).forEach((row: any) => {
      const uid = (row.content_uid || '').toString();
      if (!uid) return;
      const salesInfo = salesByUid.get(uid) || { gmv: 0, orders: 0 };
      liveStatsMap.set(uid, {
        id: row.id,
        content_uid: uid,
        creator_username: row.creator_username,
        livestream_name: row.livestream_name || null,
        start_time: row.start_time,
        duration_str: row.duration_str || null,
        video_views: Number(row.video_views) || 0,
        video_likes: Number(row.video_likes) || 0,
        gmv: salesInfo.gmv,
        orders: salesInfo.orders,
      });
    });

    (liveSessionsRows || []).forEach((row: any) => {
      const uid = (row.content_uid || '').toString();
      if (!uid) return;
      const existing = liveStatsMap.get(uid);
      const salesInfo = salesByUid.get(uid);
      const calculatedGmv = Math.max(Number(row.gmv) || 0, salesInfo?.gmv || 0);
      const calculatedOrders = Math.max(Number(row.orders) || 0, salesInfo?.orders || 0);

      if (existing) {
        existing.livestream_name = existing.livestream_name || row.livestream_name;
        existing.video_views = Math.max(existing.video_views, Number(row.video_views) || 0);
        existing.video_likes = Math.max(existing.video_likes, Number(row.video_likes) || 0);
        existing.duration_str = existing.duration_str || row.duration_str;
        existing.gmv = Math.max(existing.gmv, calculatedGmv);
        existing.orders = Math.max(existing.orders, calculatedOrders);
      } else {
        liveStatsMap.set(uid, {
          id: row.id,
          content_uid: uid,
          creator_username: row.creator_username,
          livestream_name: row.livestream_name || null,
          start_time: row.start_time,
          duration_str: row.duration_str || null,
          video_views: Number(row.video_views) || 0,
          video_likes: Number(row.video_likes) || 0,
          gmv: calculatedGmv,
          orders: calculatedOrders,
        });
      }
    });

    const formattedCCs = (ccList || []).map((r: any) => ({
      ...r,
      creators: {
        id: r.creator_id,
        username: r.username,
        nama_asli: r.nama_asli,
        link_account: r.link_account,
      }
    }));

    return {
      success: true,
      creators: formattedCCs,
      actualLives: Array.from(liveStatsMap.values())
    };
  } catch (err: any) {
    console.error('fetchLivePageDataAction error:', err);
    return { success: false, creators: [], actualLives: [], error: err.message };
  }
}

// ============================================================
// ADS KURS UPDATE
// ============================================================
export async function updateAdsPerformanceKursAction(id: number, kurs: number) {
  try {
    // Kurs ini ditulis TANPA guard sebelumnya, jadi Someone bisa mengetik
    // 17.313 dan tersimpan 17.313, bukan 17313. Akibatnya revenue dan cost
    // baris itu 1000x terlalu kecil. importActions.ts:475 sudah punya
    // heuristics, fungsi ini tidak punya, dan itulah sebabnya 313 baris rusak
    // terverifikasi 1 Okt 2026.
    //
    // Heuristik yang sama dipakai di sini: nilai di bawah 16000 pasti salah
    // karena kurs riil IDR/USD ada di kisaran 16000 sampai 20000. Nol
    // diizinkan karena dipakai untuk menandai baris yang datanya korup.
    let kursVal = Number(kurs);
    if (!Number.isFinite(kursVal) || kursVal < 0) {
      return { success: false, error: 'Kurs tidak valid' };
    }
    if (kursVal > 0 && kursVal < 16000) kursVal = kursVal * 1000;

    await db.execute(sql`
      UPDATE ads_performance SET kurs = ${kursVal} WHERE id = ${id}
    `);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

// ============================================================
// DAILY PERFORMANCE DATA
// ============================================================
export async function fetchDailyPerformancePageDataAction(campaignId: number) {
  try {
    const [campaignRes, skusRes, ccRes, vidRes, adsRes, salesRes, orgRes, liveRes] = await Promise.all([
      db.execute(sql`SELECT * FROM campaigns WHERE id = ${campaignId} LIMIT 1`).catch(() => []) as Promise<any[]>,
      db.execute(sql`SELECT id, product_id, nama_produk FROM skus WHERE campaign_id = ${campaignId}`).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT 
          cc.id, cc.creator_id, cc.tier, cc.approval, cc.created_at, cc.approved_at, cc.content_type, cc.qty_vt, cc.qty_live,
          c.username, c.nama_asli
        FROM campaign_creators cc
        LEFT JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId}
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT 
          v.id, v.campaign_creator_id, v.created_at, v.link_video, v.content_uid,
          v.scraped_views, v.scraped_likes, v.scraped_comments, v.scraped_shares, v.scraped_duration, v.scraped_post_time,
          0 as views, 0 as likes,
          c.username as creator_username
        FROM videos v
        JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
        LEFT JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId}
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT ad_id, tanggal, gross_revenue_usd, kurs
        FROM ads_performance
        WHERE campaign_id = ${campaignId}
        ORDER BY tanggal ASC
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT order_id, tanggal, gmv, quantity, price, creator_username, content_uid, content_type, product_id, order_status, is_refund, commission_rate, campaign_id, tiktok_campaign_id, attribution_type
        FROM sales
        WHERE campaign_id = ${campaignId}
           OR (product_id IS NOT NULL AND product_id IN (SELECT product_id FROM skus WHERE campaign_id = ${campaignId} AND product_id IS NOT NULL))
        ORDER BY id DESC
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT content_uid, post_time, content_type, creator_username, product_id, video_views, video_likes, duration_str, video_product_rpm, campaign_id, tiktok_campaign_id
        FROM organic_videos
        WHERE campaign_id = ${campaignId}
           OR (product_id IS NOT NULL AND product_id IN (SELECT product_id FROM skus WHERE campaign_id = ${campaignId} AND product_id IS NOT NULL))
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT ls.id, ls.livestream_room_id, ls.start_time, ls.end_time, ls.creator_username, ls.duration_str, ls.live_views, ls.live_likes
        FROM live_sessions ls
        JOIN campaign_creators cc ON ls.campaign_creator_id = cc.id
        WHERE cc.campaign_id = ${campaignId}
      `).catch(() => []) as Promise<any[]>
    ]);

    const campaign = campaignRes[0] || null;
    const skus = skusRes || [];
    const campaignCreators = (ccRes || []).map(r => ({
      ...r,
      creators: { username: r.username }
    }));
    const videos = vidRes || [];
    const ads = adsRes || [];
    const sales = salesRes || [];
    const organicVideos = orgRes || [];
    const liveSessions = liveRes || [];

    // Map videos to creators with string keys to avoid type mismatch
    const videosByCcId = new Map<string, any[]>();
    for (const v of videos) {
      const key = String(v.campaign_creator_id);
      if (!videosByCcId.has(key)) {
        videosByCcId.set(key, []);
      }
      videosByCcId.get(key)!.push(v);
    }
    for (const cc of campaignCreators) {
      cc.videos = videosByCcId.get(String(cc.id)) || [];
    }

    return {
      success: true,
      campaign,
      skus,
      campaignCreators,
      videos,
      ads,
      sales,
      organicVideos,
      liveSessions
    };
  } catch (err: any) {
    console.error('fetchDailyPerformancePageDataAction error:', err);
    return { success: false, error: err.message };
  }
}

// ============================================================
// PERFORMA DATA
// ============================================================
export async function fetchPerformaPageFullDataAction(campaignId: number) {
  try {
    // 1. Cek apakah ini campaign arsip Thick & Thin Media (archive_campaigns)
    const [archiveCamp] = (await db.execute(sql`SELECT * FROM archive_campaigns WHERE id = ${campaignId} LIMIT 1`).catch(() => [])) as any[];
    if (archiveCamp) {
      const [ccRes, vidRes, salesRes, adsRes] = await Promise.all([
        db.execute(sql`
          SELECT 
            id, creator_id, approval, created_at, content_type, qty_vt, qty_live, tier, price,
            username, nama_asli, link_account
          FROM archive_campaign_creators
          WHERE campaign_id = ${campaignId}
          ORDER BY id ASC
        `).catch(() => []) as Promise<any[]>,
        db.execute(sql`
          SELECT v.id, v.campaign_creator_id, v.urutan, v.link_video, v.link_draft, v.concept, v.vt_approval, v.created_at
          FROM archive_videos v
          JOIN archive_campaign_creators cc ON v.campaign_creator_id = cc.id
          WHERE cc.campaign_id = ${campaignId}
          ORDER BY v.id ASC
        `).catch(() => []) as Promise<any[]>,
        db.execute(sql`
          SELECT tanggal, gmv, quantity, creator_username, content_uid, content_type, campaign_id, price, order_id
          FROM archive_sales
          WHERE campaign_id = ${campaignId}
        `).catch(() => []) as Promise<any[]>,
        db.execute(sql`
          SELECT 
            ap.id, ap.campaign_id, 
            COALESCE(ap.creator_id, cc.creator_id, cc.id) as creator_id,
            ap.creator_username as username, 
            ap.campaign_ads_name, ap.ad_id, ap.ad_name, ap.cost_usd, ap.gross_revenue_usd, ap.kurs, ap.tanggal
          FROM archive_ads_performance ap
          LEFT JOIN archive_campaign_creators cc 
            ON ap.campaign_id = cc.campaign_id 
           AND LOWER(TRIM(ap.creator_username)) = LOWER(TRIM(cc.username))
          WHERE ap.campaign_id = ${campaignId}
        `).catch(() => []) as Promise<any[]>,
      ]);

      const rawCc = ccRes || [];
      const videos = vidRes || [];
      const sales = salesRes || [];
      const ads = adsRes || [];

      const videosByCcId = new Map<number, any[]>();
      for (const v of videos) {
        if (!videosByCcId.has(v.campaign_creator_id)) {
          videosByCcId.set(v.campaign_creator_id, []);
        }
        videosByCcId.get(v.campaign_creator_id)!.push(v);
      }

      const campaignCreators = rawCc.map((r: any) => ({
        ...r,
        creators: {
          id: r.creator_id || r.id,
          username: r.username,
          nama_asli: r.nama_asli,
          link_account: r.link_account,
        },
        videos: videosByCcId.get(r.id) || []
      }));

      return {
        success: true,
        campaign: archiveCamp,
        concepts: [],
        skus: [],
        campaignCreators,
        videos,
        sales,
        ads,
        organicVideos: [],
        creatorAliases: [],
        creatorAddresses: []
      };
    }

    const [campaignRes, conceptsRes, skusRes, ccRes, vidRes, salesRes, adsRes, orgRes, aliasesRes, addressesRes] = await Promise.all([
      db.execute(sql`SELECT * FROM campaigns WHERE id = ${campaignId} LIMIT 1`) as Promise<any[]>,
      db.execute(sql`
        SELECT cc.*, sk.nama_produk
        FROM campaign_concepts cc
        LEFT JOIN skus sk ON cc.sku_id = sk.id
        WHERE cc.campaign_id = ${campaignId}
        ORDER BY cc.no_konsep ASC
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`SELECT id, product_id, nama_produk FROM skus WHERE campaign_id = ${campaignId}`).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT 
          cc.id, cc.creator_id, cc.approval, cc.created_at, cc.approved_at, cc.content_type, cc.qty_vt, cc.qty_live, cc.tier, cc.price,
          c.id as c_id, c.username, c.nama_asli, c.link_account
        FROM campaign_creators cc
        LEFT JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId}
          AND LOWER(cc.approval) IN ('approved', 'pending', 'alternate')
        ORDER BY cc.id ASC
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT v.id, v.campaign_creator_id, v.content_uid, v.vt_approval, v.urutan, v.link_video, v.link_draft, v.concept, v.sku_id, v.created_at,
               v.scraped_views, v.scraped_likes, v.scraped_comments, v.scraped_shares, v.scraped_duration, v.scraped_post_time
        FROM videos v
        JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
        WHERE cc.campaign_id = ${campaignId}
        ORDER BY v.id ASC
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT tanggal, gmv, quantity, creator_username, content_uid, content_type, product_id, campaign_id, tiktok_campaign_id, attribution_type
        FROM sales
        WHERE campaign_id = ${campaignId}
           OR (product_id IS NOT NULL AND product_id IN (SELECT product_id FROM skus WHERE campaign_id = ${campaignId} AND product_id IS NOT NULL))
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT ap.*, c.username
        FROM ads_performance ap
        LEFT JOIN creators c ON ap.creator_id = c.id
        WHERE ap.campaign_id = ${campaignId}
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT content_uid, post_time, content_type, creator_username, video_views, video_likes, product_id, campaign_id, tiktok_campaign_id
        FROM organic_videos
        WHERE campaign_id = ${campaignId}
           OR (product_id IS NOT NULL AND product_id IN (SELECT product_id FROM skus WHERE campaign_id = ${campaignId} AND product_id IS NOT NULL))
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT ca.creator_id, LOWER(ca.alias_username) as alias, c.username as primary_username
        FROM creator_aliases ca
        JOIN creators c ON ca.creator_id = c.id
        WHERE ca.creator_id IN (SELECT creator_id FROM campaign_creators WHERE campaign_id = ${campaignId})
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT ca.id, ca.campaign_creator_id, ca.proses
        FROM creator_addresses ca
        JOIN campaign_creators cc ON ca.campaign_creator_id = cc.id
        WHERE cc.campaign_id = ${campaignId}
      `).catch(() => []) as Promise<any[]>
    ]);

    const campaign = campaignRes[0] || null;
    const concepts = conceptsRes || [];
    const skus = skusRes || [];
    const rawCc = ccRes || [];
    const videos = vidRes || [];
    const sales = salesRes || [];
    const ads = adsRes || [];
    const organicVideos = orgRes || [];
    const creatorAliases = aliasesRes || [];
    const creatorAddresses = (addressesRes as any[]) || [];

    // Map videos
    const videosByCcId = new Map<number, any[]>();
    for (const v of videos) {
      if (!videosByCcId.has(v.campaign_creator_id)) {
        videosByCcId.set(v.campaign_creator_id, []);
      }
      videosByCcId.get(v.campaign_creator_id)!.push(v);
    }

    const campaignCreators = rawCc.map(r => ({
      ...r,
      creators: {
        id: r.c_id,
        username: r.username,
        nama_asli: r.nama_asli,
        link_account: r.link_account,
      },
      videos: videosByCcId.get(r.id) || []
    }));

    return {
      success: true,
      campaign,
      concepts,
      skus,
      campaignCreators,
      videos,
      sales,
      ads,
      organicVideos,
      creatorAliases,
      creatorAddresses
    };
  } catch (err: any) {
    console.error('fetchPerformaPageFullDataAction error:', err);
    return { success: false, error: err.message };
  }
}

// ============================================================
// LISTING DATA (Campaign Listing page)
// ============================================================
export async function fetchListingPageDataAction(campaignId: number) {
  try {
    const [campaignRes, ccRes, skusRes, notesRes, contactsRes, snapshotsRes] = await Promise.all([
      db.execute(sql`SELECT * FROM campaigns WHERE id = ${campaignId} LIMIT 1`) as Promise<any[]>,
      db.execute(sql`
        SELECT 
          cc.*,
          c.id as creator_db_id, c.username, c.nama_lengkap as nama_asli, c.link_portofolio as link_account,
          c.status as creator_status, c.catatan as creator_catatan
        FROM campaign_creators cc
        LEFT JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId}
        ORDER BY cc.id DESC
      `) as Promise<any[]>,
      db.execute(sql`SELECT id, product_id, nama_produk FROM skus WHERE campaign_id = ${campaignId}`) as Promise<any[]>,
      db.execute(sql`
        SELECT cn.* FROM creator_notes cn
        JOIN campaign_creators cc ON cn.creator_id = cc.creator_id
        WHERE cc.campaign_id = ${campaignId}
        ORDER BY cn.created_at DESC
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT ct.* FROM creator_contacts ct
        JOIN campaign_creators cc ON ct.creator_id = cc.creator_id
        WHERE cc.campaign_id = ${campaignId}
      `).catch(() => []) as Promise<any[]>,
      db.execute(sql`
        SELECT cs.* FROM creator_snapshots cs
        JOIN campaign_creators cc ON cs.creator_id = cc.creator_id
        WHERE cc.campaign_id = ${campaignId}
        ORDER BY cs.tanggal_update DESC
      `).catch(() => []) as Promise<any[]>
    ]);

    const campaign = campaignRes[0] || null;
    const skus = skusRes || [];
    const notes = notesRes || [];
    const contacts = contactsRes || [];
    const snapshots = snapshotsRes || [];

    // Group relations
    const notesMap = new Map<number, any[]>();
    notes.forEach(n => {
      if (!notesMap.has(n.creator_id)) notesMap.set(n.creator_id, []);
      notesMap.get(n.creator_id)!.push(n);
    });

    const contactsMap = new Map<number, any[]>();
    contacts.forEach(c => {
      if (!contactsMap.has(c.creator_id)) contactsMap.set(c.creator_id, []);
      contactsMap.get(c.creator_id)!.push(c);
    });

    const snapshotsMap = new Map<number, any[]>();
    snapshots.forEach(s => {
      if (!snapshotsMap.has(s.creator_id)) snapshotsMap.set(s.creator_id, []);
      snapshotsMap.get(s.creator_id)!.push(s);
    });

    const campaignCreators = (ccRes || []).map(r => ({
      ...r,
      creators: {
        id: r.creator_db_id,
        username: r.username,
        nama_asli: r.nama_asli,
        link_account: r.link_account,
        status: r.creator_status,
        catatan: r.creator_catatan,
        creator_notes: notesMap.get(r.creator_id) || [],
        creator_contacts: contactsMap.get(r.creator_id) || [],
        creator_snapshots: snapshotsMap.get(r.creator_id) || []
      }
    }));

    return {
      success: true,
      campaign,
      skus,
      campaignCreators
    };
  } catch (err: any) {
    console.error('fetchListingPageDataAction error:', err);
    return { success: false, error: err.message };
  }
}

// ============================================================
// REVISION NOTES (Campaign Creator Notes)
// ============================================================
let notesTableEnsured = false;
export async function ensureNotesTable() {
  if (notesTableEnsured) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS campaign_creator_notes (
        id SERIAL PRIMARY KEY,
        campaign_creator_id INTEGER REFERENCES campaign_creators(id) ON DELETE CASCADE,
        role VARCHAR(50),
        field_name TEXT,
        isi TEXT,
        notes TEXT,
        author_id TEXT,
        author_name VARCHAR(255),
        updated_by TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
    `);

    await db.execute(sql`
      DO $$
      BEGIN
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS role VARCHAR(50);
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS field_name TEXT;
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS isi TEXT;
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS notes TEXT;
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS author_id TEXT;
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS author_name VARCHAR(255);
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS updated_by TEXT;
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
        ALTER TABLE campaign_creator_notes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();

        ALTER TABLE campaign_creator_notes ALTER COLUMN field_name DROP NOT NULL;
        ALTER TABLE campaign_creator_notes ALTER COLUMN notes DROP NOT NULL;
        ALTER TABLE campaign_creator_notes ALTER COLUMN role DROP NOT NULL;
        ALTER TABLE campaign_creator_notes ALTER COLUMN isi DROP NOT NULL;
        ALTER TABLE campaign_creator_notes DROP CONSTRAINT IF EXISTS campaign_creator_notes_author_id_fkey;
        ALTER TABLE campaign_creator_notes ALTER COLUMN author_id TYPE TEXT USING author_id::text;
      EXCEPTION
        WHEN OTHERS THEN NULL;
      END $$;
    `);
    notesTableEnsured = true;
  } catch (err) {
    console.error('ensureNotesTable error:', err);
  }
}

export async function fetchRevisionNotesAction(ccIds: number[]) {
  if (!ccIds || ccIds.length === 0) return { success: true, data: [] };
  try {
    await ensureNotesTable();
    const data = await db.execute(sql`
      SELECT 
        id, 
        campaign_creator_id, 
        COALESCE(role, field_name) as role, 
        COALESCE(isi, notes) as isi, 
        COALESCE(author_id, updated_by) as author_id, 
        COALESCE(author_name, updated_by, 'Manager') as author_name, 
        created_at, 
        COALESCE(updated_at, created_at) as updated_at
      FROM campaign_creator_notes
      WHERE campaign_creator_id IN ${sqlInList(ccIds)}
        AND (role ILIKE 'draft_revisi_%' OR field_name ILIKE 'draft_revisi_%')
      ORDER BY COALESCE(updated_at, created_at) ASC, id ASC
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function upsertRevisionNoteAction(params: {
  existingId?: number;
  ccId: number;
  urutan: number;
  noteText: string;
  authorId?: string;
  authorName?: string;
}) {
  try {
    await ensureNotesTable();
    const roleKey = `draft_revisi_${params.urutan}`;
    const authorName = params.authorName || 'Manager';
    const authorId = params.authorId ? String(params.authorId) : null;

    // Check if a note already exists by existingId OR by (campaign_creator_id, role)
    let noteId = params.existingId;
    if (!noteId) {
      const existing = (await db.execute(sql`
        SELECT id FROM campaign_creator_notes
        WHERE campaign_creator_id = ${params.ccId} 
          AND (role = ${roleKey} OR field_name = ${roleKey})
        ORDER BY id DESC LIMIT 1
      `)) as any[];
      if (existing && existing.length > 0) {
        noteId = existing[0].id;
      }
    }

    if (noteId) {
      const rows = (await db.execute(sql`
        UPDATE campaign_creator_notes
        SET isi = ${params.noteText},
            notes = ${params.noteText},
            role = ${roleKey},
            field_name = ${roleKey},
            author_id = ${authorId},
            author_name = ${authorName},
            updated_by = ${authorName},
            updated_at = NOW()
        WHERE id = ${noteId}
        RETURNING id, campaign_creator_id, COALESCE(role, field_name) as role, COALESCE(isi, notes) as isi, COALESCE(author_id, updated_by) as author_id, COALESCE(author_name, updated_by, 'Manager') as author_name, created_at, COALESCE(updated_at, created_at) as updated_at
      `)) as any[];

      // Dual-write directly to videos table
      try {
        await ensureVideoColumns();
        await db.execute(sql`
          UPDATE videos 
          SET revision_notes = ${params.noteText},
              revision_notes_updated_by = ${authorName},
              revision_notes_updated_at = NOW()
          WHERE campaign_creator_id = ${params.ccId} AND urutan = ${params.urutan}
        `);
      } catch (vErr) {
        console.error('Error syncing revision_notes to videos table:', vErr);
      }

      return { success: true, data: rows[0] };
    } else {
      const rows = (await db.execute(sql`
        INSERT INTO campaign_creator_notes (
          campaign_creator_id, role, field_name, isi, notes, author_id, author_name, updated_by, created_at, updated_at
        ) VALUES (
          ${params.ccId}, ${roleKey}, ${roleKey}, ${params.noteText}, ${params.noteText}, ${authorId}, ${authorName}, ${authorName}, NOW(), NOW()
        )
        RETURNING id, campaign_creator_id, COALESCE(role, field_name) as role, COALESCE(isi, notes) as isi, COALESCE(author_id, updated_by) as author_id, COALESCE(author_name, updated_by, 'Manager') as author_name, created_at, COALESCE(updated_at, created_at) as updated_at
      `)) as any[];

      // Dual-write directly to videos table
      try {
        await ensureVideoColumns();
        await db.execute(sql`
          UPDATE videos 
          SET revision_notes = ${params.noteText},
              revision_notes_updated_by = ${authorName},
              revision_notes_updated_at = NOW()
          WHERE campaign_creator_id = ${params.ccId} AND urutan = ${params.urutan}
        `);
      } catch (vErr) {
        console.error('Error syncing revision_notes to videos table:', vErr);
      }

      return { success: true, data: rows[0] };
    }
  } catch (err: any) {
    console.error('upsertRevisionNoteAction error:', err);
    return { success: false, error: err.message };
  }
}

// ============================================================
// VIDEO OPERATIONS (Server Actions)
// ============================================================
export async function ensureVideoColumns() {
  try {
    await db.execute(sql`
      DO $$
      BEGIN
        ALTER TABLE creators ADD COLUMN IF NOT EXISTS added_by text;

        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS added_by text;
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS client_approval text DEFAULT 'not_required';
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS content_type text DEFAULT 'Video';
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS qty_live integer DEFAULT 0;
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS nominal_pelunasan bigint DEFAULT 0;
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS approved_by text;
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS approved_at timestamptz;
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS not_approved_by text;
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS not_approved_at timestamptz;
        ALTER TABLE campaign_creators ADD COLUMN IF NOT EXISTS assigned_sku_ids jsonb;

        ALTER TABLE videos ADD COLUMN IF NOT EXISTS link_draft text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS link_draft_updated_by text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS link_draft_updated_at timestamptz;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS vt_approved_by text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS vt_approved_at timestamptz;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS vt_approval text DEFAULT 'pending';
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS revision_notes text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS revision_notes_updated_by text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS revision_notes_updated_at timestamptz;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS concept text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS concept_updated_at timestamptz;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS concept_updated_by text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS link_video text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS content_uid text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS sku_id integer;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS added_by text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_views bigint DEFAULT 0;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_likes bigint DEFAULT 0;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_comments bigint DEFAULT 0;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_shares bigint DEFAULT 0;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_duration text;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_post_time timestamptz;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_at timestamptz;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_anchor_products jsonb;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_anchor_checked_at timestamptz;
        ALTER TABLE videos ADD COLUMN IF NOT EXISTS scraped_collect_count bigint DEFAULT 0;
      EXCEPTION
        WHEN OTHERS THEN NULL;
      END $$;
    `);

    // PENTING (6 Okt 2026): JANGAN drop CHECK constraint di sini.
    //
    // Blok lama melakukan `DROP CONSTRAINT ... conname ILIKE '%vt_approval%'`
    // SETIAP KALI halaman video dibuka. Efeknya: constraint itu hilang
    // permanen di produksi, jadi nilai vt_approval apa pun bisa masuk
    // tanpa ditolak. Formasi constraint yang benar sekarang dibuat ulang
    // di bawah dengan ADD CONSTRAINT (bisa diulang karena DO-blok di bawah
    // membersihkannya lebih dulu).
    await db.execute(sql`
      DO $$
      DECLARE
        r RECORD;
      BEGIN
        FOR r IN (
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'videos'::regclass
            AND contype = 'c'
            AND conname ILIKE '%vt_approval%'
        ) LOOP
          EXECUTE 'ALTER TABLE videos DROP CONSTRAINT IF EXISTS ' || quote_ident(r.conname);
        END LOOP;

        ALTER TABLE videos
          ADD CONSTRAINT videos_vt_approval_check
          CHECK (vt_approval IN ('pending','approved','revisi','reject'));
      EXCEPTION
        WHEN OTHERS THEN NULL;
      END $$;
    `);
  } catch (err) {
    console.error('ensureVideoColumns error:', err);
  }
}

function safeDate(val: any): string | null {
  if (!val) return null;
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export async function upsertVideoAction(params: {
  id?: number;
  campaign_creator_id: number;
  urutan: number;
  concept?: string;
  concept_updated_at?: string;
  concept_updated_by?: string;
  link_draft?: string;
  link_draft_updated_by?: string;
  link_draft_updated_at?: string;
  link_video?: string;
  content_uid?: string;
  sku_id?: number | null;
  vt_approval?: string;
  vt_approved_by?: string;
  vt_approved_at?: string;
  revision_notes?: string;
  revision_notes_updated_by?: string;
  revision_notes_updated_at?: string;
  added_by?: string;
}) {
  try {
    await ensureVideoColumns();

    // GUARD: pastikan campaign_creator_id benar-benar milik campaign yang
    // boleh diakses user SEBELUM menyentuh baris video.
    //
    //Sebelum ini `WHERE id = ?` saja, jadi siapa pun yang login bisa
    // menebak `id` dan mengubah video campaign lain. Ownership harus di
    // WHERE (pola yang benar sudah ada di skuActions.ts:50), bukan dicek
    // terpisah setelahnya.
    const cc = await db.execute(sql`
      SELECT cc.campaign_id FROM campaign_creators cc WHERE cc.id = ${params.campaign_creator_id} LIMIT 1
    `) as any[];
    if (!cc[0]) {
      return { success: false, error: 'campaign_creator_id tidak ditemukan' };
    }
    await requireCampaignAccess(Number(cc[0].campaign_id));

    if (params.id) {
      // Update
      const sets: any[] = [];
      if (params.concept !== undefined) sets.push(sql`concept = ${params.concept}`);
      if (params.concept_updated_at !== undefined) sets.push(sql`concept_updated_at = ${safeDate(params.concept_updated_at)}`);
      if (params.concept_updated_by !== undefined) sets.push(sql`concept_updated_by = ${params.concept_updated_by}`);
      if (params.link_draft !== undefined) sets.push(sql`link_draft = ${params.link_draft}`);
      if (params.link_draft_updated_by !== undefined) sets.push(sql`link_draft_updated_by = ${params.link_draft_updated_by}`);
      if (params.link_draft_updated_at !== undefined) sets.push(sql`link_draft_updated_at = ${safeDate(params.link_draft_updated_at)}`);
      if (params.link_video !== undefined) sets.push(sql`link_video = ${params.link_video}`);
      if (params.content_uid !== undefined) sets.push(sql`content_uid = ${params.content_uid}`);
      if (params.sku_id !== undefined) sets.push(sql`sku_id = ${params.sku_id}`);
      if (params.vt_approval !== undefined) sets.push(sql`vt_approval = ${params.vt_approval}`);
      if (params.vt_approved_by !== undefined) sets.push(sql`vt_approved_by = ${params.vt_approved_by}`);
      if (params.vt_approved_at !== undefined) sets.push(sql`vt_approved_at = ${safeDate(params.vt_approved_at)}`);
      if (params.revision_notes !== undefined) sets.push(sql`revision_notes = ${params.revision_notes}`);
      if (params.revision_notes_updated_by !== undefined) sets.push(sql`revision_notes_updated_by = ${params.revision_notes_updated_by}`);
      if (params.revision_notes_updated_at !== undefined) sets.push(sql`revision_notes_updated_at = ${safeDate(params.revision_notes_updated_at)}`);
      if (params.added_by !== undefined) sets.push(sql`added_by = ${params.added_by}`);

      if (sets.length === 0) return { success: true, data: null };
      // `AND campaign_creator_id` menambah-yakin: baris yang salah campaign
      // tidak akan ter-update walau guard di atas lolos.
      const rows = await db.execute(sql`
        UPDATE videos SET ${sql.join(sets, sql`, `)}
        WHERE id = ${params.id} AND campaign_creator_id = ${params.campaign_creator_id}
        RETURNING *
      `) as any[];
      if (!rows[0]) {
        return { success: false, error: 'Video tidak ditemukan pada campaign ini' };
      }
      return { success: true, data: rows[0] };
    } else {
      // Check existing for same ccId + urutan
      const existing = await db.execute(sql`
        SELECT id FROM videos WHERE campaign_creator_id = ${params.campaign_creator_id} AND urutan = ${params.urutan} LIMIT 1
      `) as any[];
      if (existing.length > 0) {
        // Update existing
        return upsertVideoAction({ ...params, id: existing[0].id });
      }
      // Insert new
      const rows = await db.execute(sql`
        INSERT INTO videos (
          campaign_creator_id, urutan, concept, concept_updated_at, concept_updated_by,
          link_draft, link_draft_updated_by, link_draft_updated_at,
          link_video, content_uid, sku_id, vt_approval, vt_approved_by, vt_approved_at,
          revision_notes, revision_notes_updated_by, revision_notes_updated_at, added_by
        ) VALUES (
          ${params.campaign_creator_id}, ${params.urutan}, ${params.concept || ''},
          ${safeDate(params.concept_updated_at)},
          ${params.concept_updated_by || null},
          ${params.link_draft || null},
          ${params.link_draft_updated_by || null},
          ${safeDate(params.link_draft_updated_at)},
          ${params.link_video || null},
          ${params.content_uid || null},
          ${params.sku_id || null},
          ${params.vt_approval || 'pending'},
          ${params.vt_approved_by || null},
          ${safeDate(params.vt_approved_at)},
          ${params.revision_notes || null},
          ${params.revision_notes_updated_by || null},
          ${safeDate(params.revision_notes_updated_at)},
          ${params.added_by || null}
        ) RETURNING *
      `) as any[];
      return { success: true, data: rows[0] || null };
    }
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function insertVideoAction(params: {
  campaign_creator_id: number;
  urutan: number;
  concept?: string;
  link_video?: string;
  content_uid?: string;
  sku_id?: number | null;
  vt_approval?: string;
  added_by?: string;
}) {
  try {
    await ensureVideoColumns();
    const rows = await db.execute(sql`
      INSERT INTO videos (campaign_creator_id, urutan, concept, link_video, content_uid, sku_id, vt_approval, added_by)
      VALUES (${params.campaign_creator_id}, ${params.urutan}, ${params.concept || ''}, ${params.link_video || ''}, ${params.content_uid || null}, ${params.sku_id || null}, ${params.vt_approval || 'pending'}, ${params.added_by || null})
      RETURNING *
    `) as any[];
    return { success: true, data: rows[0] || null };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteVideoAction(videoId: number) {
  try {
    // Backend Safeguard: Cek apakah video sudah terhubung ke data TikTok (organic_videos atau sales)
    const connected = (await db.execute(sql`
      SELECT v.id FROM videos v
      WHERE v.id = ${videoId}
        AND v.content_uid IS NOT NULL
        AND (
          EXISTS (
            SELECT 1 FROM organic_videos ov 
            WHERE (ov.content_uid = v.content_uid OR ov.content_uid = REPLACE(v.content_uid, 'video_', ''))
              AND (ov.video_views > 0 OR ov.video_likes > 0)
          )
          OR EXISTS (
            SELECT 1 FROM sales s 
            WHERE (s.content_uid = v.content_uid OR s.content_uid = REPLACE(v.content_uid, 'video_', ''))
          )
        )
    `)) as any[];
    if (connected && connected.length > 0) {
      return { 
        success: false, 
        error: 'Video ini sudah terhubung dengan data TikTok (views/penjualan) dan tidak dapat dihapus demi integritas data.' 
      };
    }

    await db.execute(sql`DELETE FROM videos WHERE id = ${videoId}`);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteVideosAction(videoIds: number[]) {
  if (!videoIds || videoIds.length === 0) return { success: true };
  try {
    // Backend Safeguard: Cek apakah ada video yang sudah terhubung dengan data TikTok (organic_videos atau sales)
    const connectedVideos = (await db.execute(sql`
      SELECT v.id, v.content_uid 
      FROM videos v
      WHERE v.id IN ${sqlInList(videoIds)}
        AND v.content_uid IS NOT NULL
        AND (
          EXISTS (
            SELECT 1 FROM organic_videos ov 
            WHERE (ov.content_uid = v.content_uid OR ov.content_uid = REPLACE(v.content_uid, 'video_', ''))
              AND (ov.video_views > 0 OR ov.video_likes > 0)
          )
          OR EXISTS (
            SELECT 1 FROM sales s 
            WHERE (s.content_uid = v.content_uid OR s.content_uid = REPLACE(v.content_uid, 'video_', ''))
          )
        )
    `)) as any[];

    if (connectedVideos && connectedVideos.length > 0) {
      const ids = connectedVideos.map((r: any) => r.id).join(', ');
      return { 
        success: false, 
        error: `Tindakan dibatalkan: Ada ${connectedVideos.length} video (ID: ${ids}) yang sudah terhubung dengan data TikTok (views/penjualan). Video yang memiliki data TikTok tidak dapat dihapus.` 
      };
    }

    await db.execute(sql`DELETE FROM videos WHERE id IN ${sqlInList(videoIds)}`);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function bulkInsertVideosAction(videoList: Array<{
  campaign_creator_id: number;
  urutan: number;
  concept?: string;
  link_video?: string;
  content_uid?: string;
  vt_approval?: string;
  added_by?: string;
}>) {
  if (!videoList || videoList.length === 0) return { success: true };
  try {
    await ensureVideoColumns();
    for (const v of videoList) {
      await db.execute(sql`
        INSERT INTO videos (campaign_creator_id, urutan, concept, link_video, content_uid, vt_approval, added_by)
        VALUES (${v.campaign_creator_id}, ${v.urutan}, ${v.concept || ''}, ${v.link_video || null}, ${v.content_uid || null}, ${v.vt_approval || 'pending'}, ${v.added_by || null})
      `);
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchVideosByCcIdsAction(ccIds: number[]) {
  if (!ccIds || ccIds.length === 0) return { success: true, data: [] };
  try {
    const data = await db.execute(sql`SELECT * FROM videos WHERE campaign_creator_id IN ${sqlInList(ccIds)} ORDER BY urutan ASC`) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function bulkVerifyVideoLinksAction(
  campaignId: number,
  items: Array<{
    id: string;
    originalUrl: string;
    expandedUrl: string;
    username?: string;
    videoId?: string;
    expandError?: string;
  }>
) {
  try {
    // SEBELUMNYA tanpa cek auth: campaignId datang dari argumen, jadi
    // siapa pun yang punya session bisa memverifikasi link milik campaign
    // mana pun. Ditutup 30 Sep 2026.
    try {
      await requireCampaignAccess(campaignId);
    } catch (err: any) {
      return { success: false, results: [], error: err?.message ?? 'Akses ditolak.' };
    }

    if (!items || items.length === 0) {
      return { success: true, results: [] };
    }

    const videoIds = items.map(it => {
      const exp = it.expandedUrl || it.originalUrl || '';
      return it.videoId || exp.match(/\/(?:video|photo)\/(\d+)/)?.[1] || '';
    }).filter(Boolean) as string[];

    const shortUrls = items.map(it => it.originalUrl).filter(Boolean) as string[];

    // 1. Fetch cached link details (creator_username, final_url) from tiktok_link_cache
    let cachedLinks: any[] = [];
    try {
      if (videoIds.length > 0 || shortUrls.length > 0) {
        cachedLinks = (await db.execute(sql`
          SELECT video_id, short_url, creator_username, final_url
          FROM tiktok_link_cache
          WHERE (
            ${videoIds.length > 0 ? sql`video_id IN ${sqlInList(videoIds)}` : sql`FALSE`}
            OR ${shortUrls.length > 0 ? sql`short_url IN ${sqlInList(shortUrls)}` : sql`FALSE`}
          )
          AND creator_username IS NOT NULL AND creator_username != ''
        `)) as any[];
      }
    } catch (err) {
      console.warn('Gagal membaca tiktok_link_cache di bulkVerify:', err);
    }

    const cacheByVid = new Map<string, any>();
    const cacheByShort = new Map<string, any>();
    cachedLinks.forEach(c => {
      if (c.video_id) cacheByVid.set(c.video_id, c);
      if (c.short_url) cacheByShort.set(c.short_url, c);
    });

    // 1b. Fetch existing official TikTok data (`organic_videos`) for these videoIds
    // Agar link yang SUDAH terkoneksi dengan laporan resmi TikTok tidak di-scrape ulang,
    // sekaligus langsung mendapat views/likes resmi & fallback creator_username.
    const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
    const skuSet = new Set<string>(filterConfig.skuProductIds);
    const tiktokCampaignIdSet = new Set<string>(filterConfig.tiktokIds);

    const connectedOrgMap = new Map<
      string,
      { views: number; likes: number; postTime: string | null; durationStr: string | null; creatorUsername: string | null }
    >();
    if (videoIds.length > 0) {
      const orgRows = (await db.execute(sql`
        SELECT content_uid, creator_username, product_id, campaign_id, tiktok_campaign_id,
               video_views, video_likes, post_time, duration_str
        FROM organic_videos
        WHERE content_uid IN ${sqlInList(videoIds)}
          AND LOWER(COALESCE(content_type, 'video')) NOT LIKE '%live%'
      `).catch(() => [])) as any[];

      for (const row of orgRows) {
        if (!matchesCampaignTikTokRow({ row, campaignId, skuSet, tiktokCampaignIdSet })) continue;
        const uid = String(row.content_uid || '').trim();
        if (!uid) continue;

        const views = Number(row.video_views || 0);
        const likes = Number(row.video_likes || 0);
        const rawU = String(row.creator_username || '').replace(/^@/, '').toLowerCase().trim();
        const creatorUsername = rawU && rawU !== 'unknown' ? rawU : null;
        const postTime = row.post_time ? new Date(row.post_time).toISOString() : null;
        const durationStr = row.duration_str ? String(row.duration_str) : null;

        const existing = connectedOrgMap.get(uid);
        if (!existing) {
          connectedOrgMap.set(uid, { views, likes, postTime, durationStr, creatorUsername });
        } else {
          existing.views = Math.max(existing.views, views);
          existing.likes = Math.max(existing.likes, likes);
          if (!existing.postTime && postTime) existing.postTime = postTime;
          if (!existing.durationStr && durationStr) existing.durationStr = durationStr;
          if (!existing.creatorUsername && creatorUsername) existing.creatorUsername = creatorUsername;
        }
      }
    }

    const rawUsernames = items.map(it => {
      const exp = it.expandedUrl || it.originalUrl || '';
      const vId = it.videoId || exp.match(/\/(?:video|photo)\/(\d+)/)?.[1] || '';
      const cached = (vId && cacheByVid.get(vId)) || (it.originalUrl && cacheByShort.get(it.originalUrl));
      const orgMatch = vId ? connectedOrgMap.get(vId) : undefined;
      const u = it.username
        || exp.match(/tiktok\.com\/@([a-zA-Z0-9_.-]+)\//)?.[1]
        || it.originalUrl?.match(/tiktok\.com\/@([a-zA-Z0-9_.-]+)\//)?.[1]
        || cached?.creator_username
        || orgMatch?.creatorUsername
        || '';
      return u.trim().toLowerCase();
    }).filter(Boolean);
    const usernames = Array.from(new Set(rawUsernames));

    // 2. Fetch existing videos by content_uid across database
    let existingVideos: any[] = [];
    if (videoIds.length > 0) {
      existingVideos = (await db.execute(sql`
        SELECT 
          v.id as video_id,
          v.content_uid,
          v.campaign_creator_id,
          v.sku_id,
          v.scraped_at,
          v.scraped_post_time,
          v.scraped_views,
          v.scraped_likes,
          v.scraped_comments,
          v.scraped_shares,
          v.scraped_duration,
          cc.campaign_id,
          c.username as creator_username
        FROM videos v
        LEFT JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
        LEFT JOIN creators c ON cc.creator_id = c.id
        WHERE v.content_uid IN ${sqlInList(videoIds)}
      `)) as any[];
    }

    const existingVideoMap = new Map<string, any>();
    existingVideos.forEach(v => {
      if (v.content_uid) existingVideoMap.set(v.content_uid, v);
    });

    // 3. Fetch campaign creators for this campaign matching usernames
    let campaignCreators: any[] = [];
    if (usernames.length > 0) {
      campaignCreators = (await db.execute(sql`
        SELECT 
          cc.id as cc_id,
          cc.campaign_id,
          c.id as creator_id,
          LOWER(c.username) as username,
          c.nama_asli
        FROM campaign_creators cc
        JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId} AND LOWER(c.username) IN ${sqlInList(usernames)}
      `)) as any[];
    }
    const ccMap = new Map<string, any>();
    campaignCreators.forEach(cc => {
      if (cc.username) ccMap.set(cc.username, cc);
    });

    // 4. Fetch global creators matching usernames
    let globalCreators: any[] = [];
    if (usernames.length > 0) {
      globalCreators = (await db.execute(sql`
        SELECT id as creator_id, LOWER(username) as username, nama_asli
        FROM creators
        WHERE LOWER(username) IN ${sqlInList(usernames)}
      `)) as any[];
    }
    const globalCreatorMap = new Map<string, any>();
    globalCreators.forEach(c => {
      if (c.username) globalCreatorMap.set(c.username, c);
    });

    // Track duplicates within current batch
    const seenBatchVideoIds = new Set<string>();

    const results = items.map(item => {
      const expUrl = item.expandedUrl || item.originalUrl || '';
      const vId = item.videoId 
        || expUrl.match(/\/(?:video|photo)\/(\d+)/)?.[1] 
        || item.originalUrl?.match(/\/(?:video|photo)\/(\d+)/)?.[1] 
        || '';
      
      const cached = (vId && cacheByVid.get(vId)) || (item.originalUrl && cacheByShort.get(item.originalUrl));
      const orgMatch = vId ? connectedOrgMap.get(vId) : undefined;

      const rawUserMatch = item.username
        || expUrl.match(/tiktok\.com\/@([a-zA-Z0-9_.-]+)\//)?.[1]
        || item.originalUrl?.match(/tiktok\.com\/@([a-zA-Z0-9_.-]+)\//)?.[1]
        || cached?.creator_username
        || orgMatch?.creatorUsername
        || '';
      const uName = rawUserMatch.toLowerCase().trim();

      const finalExpandedUrl = (cached?.final_url && !expUrl.match(/tiktok\.com\/@[a-zA-Z0-9_.-]+\//))
        ? cached.final_url
        : (uName && vId && expUrl.includes('/@/'))
          ? expUrl.replace('/@/', `/@${uName}/`)
          : expUrl;

      // 1. Cek apakah ini link mati / diarahkan ke homepage TikTok
      if (expUrl.includes('tiktok.com/?_r=1') || expUrl === 'https://www.tiktok.com/' || expUrl === 'https://m.tiktok.com/') {
        return {
          id: item.id,
          originalUrl: item.originalUrl,
          expandedUrl: item.expandedUrl,
          username: '',
          videoId: '',
          status: 'error',
          statusText: '[Link Mati] Video sudah dihapus atau di-private oleh kreator di TikTok',
          canImport: false,
        };
      }

      // 2. Cek apakah ini konten foto (TikTok Photo Mode / Carousel)
      const isPhoto = expUrl.includes('/photo/') || item.originalUrl.includes('/photo/');
      if (isPhoto) {
        return {
          id: item.id,
          originalUrl: item.originalUrl,
          expandedUrl: item.expandedUrl,
          username: uName || '',
          videoId: vId || '',
          status: 'error',
          statusText: '[Bukan Video] Konten berupa Foto Slide / Carousel (TikTok Photo Mode)',
          canImport: false,
        };
      }

      // 3. PRIORITASKAN CEK DUPLIKAT BATCH & DATABASE DULUAN jika Video ID ada!
      if (vId) {
        if (seenBatchVideoIds.has(vId)) {
          return {
            id: item.id,
            originalUrl: item.originalUrl,
            expandedUrl: item.expandedUrl,
            username: uName || item.username,
            videoId: vId,
            status: 'duplicate_batch',
            statusText: 'Duplikat dalam antrean input',
            canImport: false,
          };
        }
        seenBatchVideoIds.add(vId);

        const dbVideo = existingVideoMap.get(vId);
        if (dbVideo) {
          const knownCreator = dbVideo.creator_username || uName || '';
          if (Number(dbVideo.campaign_id) === Number(campaignId)) {
            if (orgMatch) {
              return {
                id: item.id,
                originalUrl: item.originalUrl,
                expandedUrl: finalExpandedUrl,
                username: knownCreator,
                videoId: vId,
                status: 'duplicate_db',
                statusText: knownCreator
                  ? `Sudah ada & terkoneksi TikTok (@${knownCreator})`
                  : 'Sudah ada & terkoneksi TikTok',
                canImport: false,
                isConnectedOrganic: true,
                officialViews: orgMatch.views,
                officialLikes: orgMatch.likes,
                officialPostTime: orgMatch.postTime,
                officialDuration: orgMatch.durationStr,
              };
            }

            const hasCompleteScraped = Boolean(dbVideo.scraped_at && dbVideo.scraped_post_time);
            if (hasCompleteScraped) {
              return {
                id: item.id,
                originalUrl: item.originalUrl,
                expandedUrl: finalExpandedUrl,
                username: knownCreator,
                videoId: vId,
                status: 'duplicate_db',
                statusText: knownCreator
                  ? `Sudah ada & metrik lengkap (@${knownCreator})`
                  : 'Sudah ada di campaign ini (metrik lengkap)',
                canImport: false,
                isConnectedOrganic: false,
                scrapedViews: Number(dbVideo.scraped_views || 0),
                scrapedLikes: Number(dbVideo.scraped_likes || 0),
                scrapedComments: Number(dbVideo.scraped_comments || 0),
                scrapedShares: Number(dbVideo.scraped_shares || 0),
                scrapedDuration: dbVideo.scraped_duration || null,
                scrapedPostTime: dbVideo.scraped_post_time ? new Date(dbVideo.scraped_post_time).toISOString() : null,
              };
            }

            // Video sudah ada di campaign ini, belum terkoneksi TikTok, dan metrik/tanggal post-nya masih kosong
            return {
              id: item.id,
              originalUrl: item.originalUrl,
              expandedUrl: finalExpandedUrl,
              username: knownCreator,
              videoId: vId,
              status: 'ready_update',
              statusText: 'Lengkapi Metrik & Tgl Post (Sudah di Campaign)',
              ccId: dbVideo.campaign_creator_id,
              existingVideoDbId: Number(dbVideo.video_id),
              canImport: true,
              isConnectedOrganic: false,
            };
          } else {
            return {
              id: item.id,
              originalUrl: item.originalUrl,
              expandedUrl: item.expandedUrl,
              username: knownCreator,
              videoId: vId,
              status: 'duplicate_db',
              statusText: `Sudah terdaftar di campaign #${dbVideo.campaign_id || 'lain'}${knownCreator ? ` (@${knownCreator})` : ''}`,
              canImport: false,
            };
          }
        }
      }

      // 4. Jika Video ID tidak ditemukan sama sekali
      if (!vId) {
        return {
          id: item.id,
          originalUrl: item.originalUrl,
          expandedUrl: item.expandedUrl,
          username: uName || item.username || '',
          videoId: '',
          status: 'error',
          statusText: item.expandError
            || 'Format URL TikTok tidak valid (Video ID tidak ditemukan)',
          canImport: false,
        };
      }

      // 5. Jika Video ID ada (baru), tetapi username belum terdeteksi
      if (!uName) {
        return {
          id: item.id,
          originalUrl: item.originalUrl,
          expandedUrl: item.expandedUrl,
          username: '',
          videoId: vId,
          status: 'error',
          statusText: 'Username kreator tidak terdeteksi (Pilih kreator di tabel)',
          canImport: false,
        };
      }

      const officialMeta = orgMatch
        ? {
            isConnectedOrganic: true,
            officialViews: orgMatch.views,
            officialLikes: orgMatch.likes,
            officialPostTime: orgMatch.postTime,
            officialDuration: orgMatch.durationStr,
          }
        : {
            isConnectedOrganic: false,
          };

      // Check if creator is already in this campaign
      const ccMatch = ccMap.get(uName);
      if (ccMatch) {
        return {
          id: item.id,
          originalUrl: item.originalUrl,
          expandedUrl: finalExpandedUrl,
          username: uName,
          videoId: vId,
          status: 'ready_existing',
          statusText: 'Kreator Terdaftar (Campaign)',
          creatorName: ccMatch.nama_asli,
          ccId: ccMatch.cc_id,
          creatorId: ccMatch.creator_id,
          canImport: true,
          ...officialMeta,
        };
      }

      // Check if creator exists in global master
      const globalMatch = globalCreatorMap.get(uName);
      if (globalMatch) {
        return {
          id: item.id,
          originalUrl: item.originalUrl,
          expandedUrl: finalExpandedUrl,
          username: uName,
          videoId: vId,
          status: 'ready_global',
          statusText: 'Kreator Master (Akan Masuk Campaign)',
          creatorName: globalMatch.nama_asli,
          creatorId: globalMatch.creator_id,
          canImport: true,
          ...officialMeta,
        };
      }

      // Brand new creator
      return {
        id: item.id,
        originalUrl: item.originalUrl,
        expandedUrl: finalExpandedUrl,
        username: uName,
        videoId: vId,
        status: 'ready_new',
        statusText: 'Kreator Baru (Auto-Detect)',
        canImport: true,
        ...officialMeta,
      };
    });

    return { success: true, results };
  } catch (err: any) {
    console.error('bulkVerifyVideoLinksAction error:', err);
    return { success: false, error: err.message, results: [] };
  }
}

export async function commitBulkImportVideosAction(
  campaignId: number,
  items: Array<{
    originalUrl: string;
    expandedUrl: string;
    username: string;
    videoId: string;
    skuId?: number | null;
    scrapedViews?: number;
    scrapedLikes?: number;
    scrapedComments?: number;
    scrapedShares?: number;
    scrapedDuration?: string | null;
    scrapedPostTime?: string | null;
  }>,
  addedById?: string,
  picName?: string
) {
  try {
    // SEBELUMNYA tanpa cek auth. Fungsi ini menulis ke `creators`,
    // `campaign_creators`, `creator_snapshots`, dan `videos` â€” hanya
    // berdasarkan campaignId dari argumen, tanpa verifikasi pemilik.
    // Ditutup 30 Sep 2026.
    try {
      await requireCampaignAccess(campaignId);
    } catch (err: any) {
      return { success: false, error: err?.message ?? 'Akses ditolak.' };
    }

    await ensureVideoColumns();
    await ensureNotesTable();

    if (!items || items.length === 0) {
      return { success: false, error: 'Tidak ada video yang valid untuk diimport.' };
    }

    // Deduplicate items in memory by videoId
    const uniqueItemsMap = new Map<string, typeof items[0]>();
    for (const item of items) {
      if (item.videoId && !uniqueItemsMap.has(item.videoId)) {
        uniqueItemsMap.set(item.videoId, item);
      }
    }
    const cleanItems = Array.from(uniqueItemsMap.values());
    const videoIds = cleanItems.map(it => it.videoId);

    // Final safety check against DB duplicate videos (sekalian identifikasi video campaign ini yg butuh update metrik)
    let existingVids: any[] = [];
    if (videoIds.length > 0) {
      existingVids = (await db.execute(sql`
        SELECT v.id, v.content_uid, v.scraped_at, v.scraped_post_time, cc.campaign_id
        FROM videos v
        LEFT JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
        WHERE v.content_uid IN ${sqlInList(videoIds)}
      `)) as any[];
    }
    const existingVidMap = new Map<string, any>();
    for (const r of existingVids) {
      if (r.content_uid && !existingVidMap.has(r.content_uid)) {
        existingVidMap.set(r.content_uid, r);
      }
    }

    // Cek mana yang sudah ada di organic_videos campaign ini (terkoneksi resmi):
    // untuk yang sudah terkoneksi, kita tidak menyimpan atau menimpa scraped_* sementara.
    const connectedInOrganicSet = new Set<string>();
    if (videoIds.length > 0) {
      const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
      const skuSet = new Set<string>(filterConfig.skuProductIds);
      const tiktokCampaignIdSet = new Set<string>(filterConfig.tiktokIds);
      const orgRows = (await db.execute(sql`
        SELECT content_uid, product_id, campaign_id, tiktok_campaign_id
        FROM organic_videos
        WHERE content_uid IN ${sqlInList(videoIds)}
          AND LOWER(COALESCE(content_type, 'video')) NOT LIKE '%live%'
      `).catch(() => [])) as any[];
      for (const row of orgRows) {
        if (!matchesCampaignTikTokRow({ row, campaignId, skuSet, tiktokCampaignIdSet })) continue;
        if (row.content_uid) connectedInOrganicSet.add(String(row.content_uid).trim());
      }
    }

    const validItemsToInsert = cleanItems.filter(it => !existingVidMap.has(it.videoId));
    const validItemsToUpdate = cleanItems.filter(it => {
      const ex = existingVidMap.get(it.videoId);
      if (!ex || Number(ex.campaign_id) !== Number(campaignId)) return false;
      if (connectedInOrganicSet.has(it.videoId)) return false;
      const needsFill = !ex.scraped_at || !ex.scraped_post_time;
      const hasNewData =
        Number(it.scrapedViews || 0) > 0 ||
        Number(it.scrapedLikes || 0) > 0 ||
        Number(it.scrapedComments || 0) > 0 ||
        Number(it.scrapedShares || 0) > 0 ||
        Boolean(it.scrapedDuration) ||
        Boolean(it.scrapedPostTime);
      return needsFill && (hasNewData || Boolean(it.skuId));
    });

    if (validItemsToInsert.length === 0 && validItemsToUpdate.length === 0) {
      return {
        success: true,
        insertedCount: 0,
        updatedCount: 0,
        skippedCount: cleanItems.length,
        message: 'Semua video sudah ada di database dengan data lengkap (Dilewati).'
      };
    }

    // Group items to insert by username (lowercase)
    const creatorGroup = new Map<string, typeof validItemsToInsert>();
    validItemsToInsert.forEach(item => {
      const u = item.username.trim().toLowerCase();
      if (!creatorGroup.has(u)) creatorGroup.set(u, []);
      creatorGroup.get(u)!.push(item);
    });

    const usernames = Array.from(creatorGroup.keys());

    // Semua penulisan DB dibungkus SATU transaksi: creators,
    // campaign_creators, creator_snapshots, videos INSERT, dan videos UPDATE.
    const result = await db.transaction(async (tx) => {
      let insertedTotal = 0;
      let updatedTotal = 0;

      // 1. Ensure all creators exist in `creators` table
      for (const u of usernames) {
      await tx.execute(sql`
        INSERT INTO creators (username, link_account, added_by)
        VALUES (${u}, ${'https://www.tiktok.com/@' + u}, ${addedById || null})
        ON CONFLICT (lower(username)) DO UPDATE SET link_account = EXCLUDED.link_account
      `);
    }

    let creatorRows: any[] = [];
    if (usernames.length > 0) {
      creatorRows = (await tx.execute(sql`
        SELECT id, LOWER(username) as username FROM creators WHERE LOWER(username) IN ${sqlInList(usernames)}
      `)) as any[];
    }
    const creatorMap = new Map<string, number>(creatorRows.map((r: any) => [r.username, r.id]));

    // 2. Ensure `campaign_creators` exist for this campaign
    for (const u of usernames) {
      const creatorId = creatorMap.get(u);
      if (!creatorId) continue;
      const vidsCount = creatorGroup.get(u)!.length;

      const existingCc = (await tx.execute(sql`
        SELECT id, qty_vt FROM campaign_creators WHERE campaign_id = ${campaignId} AND creator_id = ${creatorId} LIMIT 1
      `)) as any[];

      if (existingCc.length === 0) {
        await tx.execute(sql`
          INSERT INTO campaign_creators (
            campaign_id, creator_id, tier, price, qty_vt, qty_live, content_type,
            approval, approved_at, pic_assist, notes_manager, notes_pic, sample_progress,
            gmv_organic_legacy, gmv_ads_legacy, status_bayar, nominal_pelunasan,
            client_approval, added_by
          ) VALUES (
            ${campaignId}, ${creatorId}, 'Nano', 0, ${vidsCount}, 0, 'Video',
            'approved', NOW(), ${picName || '-'}, '', '', 'Belum',
            0, 0, 'belum', 0,
            'not_required', ${addedById || null}
          )
        `);

        // Insert initial snapshot
        await tx.execute(sql`
          INSERT INTO creator_snapshots (creator_id, followers, gmv_30d, gmv_30d_video, gmv_30d_live, tanggal_update, updated_by)
          VALUES (${creatorId}, 0, 0, 0, 0, CURRENT_DATE, ${picName || 'Bulk Import'})
          ON CONFLICT DO NOTHING
        `);
      }
    }

    // 3. Fetch final `campaign_creators` IDs for this campaign
    let ccRows: any[] = [];
    if (usernames.length > 0) {
      ccRows = (await tx.execute(sql`
        SELECT cc.id as cc_id, LOWER(c.username) as username
        FROM campaign_creators cc
        JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId} AND LOWER(c.username) IN ${sqlInList(usernames)}
      `)) as any[];
    }
    const ccIdMap = new Map<string, number>(ccRows.map((r: any) => [r.username, r.cc_id]));

    // 4. For each creator, get current MAX(urutan) and insert new video entries
    for (const [u, creatorItems] of creatorGroup.entries()) {
      const ccId = ccIdMap.get(u);
      if (!ccId) continue;

      const maxUrutanRes = (await tx.execute(sql`
        SELECT COALESCE(MAX(urutan), 0) as max_urutan FROM videos WHERE campaign_creator_id = ${ccId}
      `)) as any[];
      let currentUrutan = Number(maxUrutanRes[0]?.max_urutan || 0);

      for (const item of creatorItems) {
        currentUrutan++;
        const finalUrl = item.expandedUrl || item.originalUrl;
        const isConnected = connectedInOrganicSet.has(item.videoId);
        const sViews = isConnected ? 0 : Math.max(0, Math.round(Number(item.scrapedViews) || 0));
        const sLikes = isConnected ? 0 : Math.max(0, Math.round(Number(item.scrapedLikes) || 0));
        const sComments = isConnected ? 0 : Math.max(0, Math.round(Number(item.scrapedComments) || 0));
        const sShares = isConnected ? 0 : Math.max(0, Math.round(Number(item.scrapedShares) || 0));
        const sDuration = isConnected ? null : (item.scrapedDuration ? String(item.scrapedDuration).trim() : null);
        const sPostTime = isConnected ? null : (item.scrapedPostTime ? String(item.scrapedPostTime).trim() : null);
        const hasScraped = !isConnected && (sViews > 0 || sLikes > 0 || sComments > 0 || sShares > 0 || Boolean(sDuration) || Boolean(sPostTime));

        await tx.execute(sql`
          INSERT INTO videos (
            campaign_creator_id, urutan, concept, link_video, content_uid, sku_id,
            vt_approval, added_by,
            scraped_views, scraped_likes, scraped_comments, scraped_shares,
            scraped_duration, scraped_post_time, scraped_at
          ) VALUES (
            ${ccId}, ${currentUrutan}, '', ${finalUrl}, ${item.videoId}, ${item.skuId || null},
            'pending', ${picName || 'PIC'},
            ${sViews}, ${sLikes}, ${sComments}, ${sShares},
            ${sDuration}, ${sPostTime ? sql`${sPostTime}::timestamptz` : sql`NULL`}, ${hasScraped ? sql`NOW()` : sql`NULL`}
          )
        `);
        insertedTotal++;
      }

      // Update qty_vt on campaign_creators if current total videos exceeds qty_vt
      await tx.execute(sql`
        UPDATE campaign_creators
        SET qty_vt = GREATEST(qty_vt, ${currentUrutan}),
            approval = 'approved'
        WHERE id = ${ccId}
      `);
    }

      // 5. Update metrik publik sementara untuk video campaign ini yang sebelumnya kosong
      for (const item of validItemsToUpdate) {
        const ex = existingVidMap.get(item.videoId);
        if (!ex?.id) continue;
        const sViews = Math.max(0, Math.round(Number(item.scrapedViews) || 0));
        const sLikes = Math.max(0, Math.round(Number(item.scrapedLikes) || 0));
        const sComments = Math.max(0, Math.round(Number(item.scrapedComments) || 0));
        const sShares = Math.max(0, Math.round(Number(item.scrapedShares) || 0));
        const sDuration = item.scrapedDuration ? String(item.scrapedDuration).trim() : null;
        const sPostTime = item.scrapedPostTime ? String(item.scrapedPostTime).trim() : null;
        const hasScraped = sViews > 0 || sLikes > 0 || sComments > 0 || sShares > 0 || Boolean(sDuration) || Boolean(sPostTime);

        await tx.execute(sql`
          UPDATE videos v
          SET
            scraped_views = ${sViews},
            scraped_likes = ${sLikes},
            scraped_comments = ${sComments},
            scraped_shares = ${sShares},
            scraped_duration = COALESCE(${sDuration}, v.scraped_duration),
            scraped_post_time = COALESCE(${sPostTime ? sql`${sPostTime}::timestamptz` : sql`NULL`}, v.scraped_post_time),
            scraped_at = CASE WHEN ${hasScraped} THEN NOW() ELSE v.scraped_at END,
            sku_id = COALESCE(${item.skuId || null}, v.sku_id)
          FROM campaign_creators cc
          WHERE v.campaign_creator_id = cc.id
            AND v.id = ${Number(ex.id)}
            AND cc.campaign_id = ${campaignId}
        `);
        updatedTotal++;
      }

      const summaryParts: string[] = [];
      if (insertedTotal > 0) summaryParts.push(`${insertedTotal} video baru ditambahkan`);
      if (updatedTotal > 0) summaryParts.push(`${updatedTotal} video dilengkapi metrik & tanggal post-nya`);

      return {
        success: true,
        insertedCount: insertedTotal,
        updatedCount: updatedTotal,
        skippedCount: cleanItems.length - validItemsToInsert.length - validItemsToUpdate.length,
        message: summaryParts.length > 0 ? `Berhasil: ${summaryParts.join(', ')}!` : 'Tidak ada perubahan.'
      };
    });

    revalidatePath(`/campaigns/${campaignId}/video`);
    revalidatePath(`/campaigns/${campaignId}/listing`);
    revalidatePath(`/campaigns/${campaignId}/performa`);

    return result;
  } catch (err: any) {
    console.error('commitBulkImportVideosAction error:', err);
    return { success: false, error: err.message };
  }
}

export async function updateExistingVideosScrapedMetricsAction(
  campaignId: number,
  updates: Array<{
    videoDbId: number;
    contentUid?: string | null;
    authorUid?: string | null;
    authorUsername?: string | null;
    scrapedViews: number;
    scrapedLikes: number;
    scrapedComments: number;
    scrapedShares: number;
    scrapedCollectCount?: number;
    scrapedDuration?: string | null;
    scrapedPostTime?: string | null;
    anchorChecked?: boolean;
    anchorProducts?: Array<{ id: string; title: string }> | null;
  }>
) {
  try {
    try {
      await requireCampaignAccess(campaignId);
    } catch (err: any) {
      return { success: false, updatedCount: 0, error: err?.message ?? 'Akses ditolak.' };
    }

    await ensureVideoColumns();

    if (!updates || updates.length === 0) {
      return { success: true, updatedCount: 0, skippedConnectedCount: 0 };
    }

    const uids = Array.from(
      new Set(updates.map(u => String(u.contentUid || '').replace(/^video_/, '').trim()).filter(Boolean))
    );

    const connectedInOrganicSet = new Set<string>();
    if (uids.length > 0) {
      const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
      const skuSet = new Set<string>(filterConfig.skuProductIds);
      const tiktokCampaignIdSet = new Set<string>(filterConfig.tiktokIds);
      const orgRows = (await db.execute(sql`
        SELECT content_uid, product_id, campaign_id, tiktok_campaign_id
        FROM organic_videos
        WHERE content_uid IN ${sqlInList(uids)}
          AND LOWER(COALESCE(content_type, 'video')) NOT LIKE '%live%'
      `).catch(() => [])) as any[];
      for (const row of orgRows) {
        if (!matchesCampaignTikTokRow({ row, campaignId, skuSet, tiktokCampaignIdSet })) continue;
        if (row.content_uid) connectedInOrganicSet.add(String(row.content_uid).trim());
      }
    }

    let updatedCount = 0;
    let skippedConnectedCount = 0;
    const updatedVideoIds: number[] = [];
    const skippedVideoIds: number[] = [];

    await db.transaction(async (tx) => {
      for (const u of updates) {
        const videoDbId = Number(u.videoDbId);
        const cleanUid = String(u.contentUid || '').replace(/^video_/, '').trim();
        if (cleanUid && connectedInOrganicSet.has(cleanUid)) {
          skippedConnectedCount++;
          if (Number.isFinite(videoDbId) && videoDbId > 0) skippedVideoIds.push(videoDbId);
          continue;
        }
        if (!Number.isFinite(videoDbId) || videoDbId <= 0) continue;

        const sViews = Math.max(0, Math.round(Number(u.scrapedViews) || 0));
        const sLikes = Math.max(0, Math.round(Number(u.scrapedLikes) || 0));
        const sComments = Math.max(0, Math.round(Number(u.scrapedComments) || 0));
        const sShares = Math.max(0, Math.round(Number(u.scrapedShares) || 0));
        const sCollect = Math.max(0, Math.round(Number(u.scrapedCollectCount) || 0));
        const sDuration = u.scrapedDuration ? String(u.scrapedDuration).trim() : null;
        const sPostTime = u.scrapedPostTime ? String(u.scrapedPostTime).trim() : null;
        const sAuthorUsername = u.authorUsername ? String(u.authorUsername).replace(/^@/, '').trim() : null;
        const sAuthorUid = u.authorUid && /^\d{10,25}$/.test(String(u.authorUid).trim()) ? String(u.authorUid).trim() : null;
        const hasAnchorCheck = Boolean(u.anchorChecked);
        const anchorJson = hasAnchorCheck
          ? JSON.stringify(
              Array.isArray(u.anchorProducts)
                ? u.anchorProducts
                    .filter((a) => a && typeof a.id === 'string' && /^\d{15,22}$/.test(a.id.trim()))
                    .map((a) => ({ id: a.id.trim(), title: String(a.title || a.id).trim() }))
                : []
            )
          : null;

        await tx.execute(sql`
          UPDATE videos v
          SET
            scraped_views = ${sViews},
            scraped_likes = ${sLikes},
            scraped_comments = ${sComments},
            scraped_shares = ${sShares},
            scraped_collect_count = GREATEST(${sCollect}, COALESCE(v.scraped_collect_count, 0)),
            scraped_duration = COALESCE(${sDuration}, v.scraped_duration),
            scraped_post_time = COALESCE(${sPostTime ? sql`${sPostTime}::timestamptz` : sql`NULL`}, v.scraped_post_time),
            scraped_author_username = COALESCE(${sAuthorUsername}, v.scraped_author_username),
            scraped_author_uid = COALESCE(${sAuthorUid}, v.scraped_author_uid),
            scraped_anchor_products = CASE WHEN ${hasAnchorCheck} THEN ${anchorJson}::jsonb ELSE v.scraped_anchor_products END,
            scraped_anchor_checked_at = CASE WHEN ${hasAnchorCheck} THEN NOW() ELSE v.scraped_anchor_checked_at END,
            scraped_at = NOW()
          FROM campaign_creators cc
          WHERE v.campaign_creator_id = cc.id
            AND v.id = ${videoDbId}
            AND cc.campaign_id = ${campaignId}
        `);
        updatedCount++;
        updatedVideoIds.push(videoDbId);
      }
    });

    const uidFilledCount = { value: 0 };
    const renamedCreators: Array<{ videoDbId: number; creatorId: number; oldUsername: string; newUsername: string; tiktokUid: string }> = [];
    const authorWarnings: Array<{ videoDbId: number; message: string }> = [];

    // Sinkronisasi permanen creators.tiktok_uid & riwayat ganti username (creator_aliases)
    // Dijalankan terpisah setelah transaksi metrik video selesai agar tidak pernah membatalkan simpan metrik.
    for (const u of updates) {
      const videoDbId = Number(u.videoDbId);
      if (!updatedVideoIds.includes(videoDbId)) continue;
      const authorUid = u.authorUid ? String(u.authorUid).trim() : '';
      const authorUsername = u.authorUsername ? String(u.authorUsername).trim().toLowerCase() : '';
      if (!/^\d{10,24}$/.test(authorUid) || !authorUsername || !/^[a-z0-9_.]{1,64}$/.test(authorUsername)) {
        continue;
      }

      try {
        const crRowsRaw = await db.execute(sql`
          SELECT c.id, c.username, c.tiktok_uid, c.link_account
          FROM videos v
          JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
          JOIN creators c ON cc.creator_id = c.id
          WHERE v.id = ${videoDbId}
            AND cc.campaign_id = ${campaignId}
          LIMIT 1
        `);
        const crRows = Array.isArray(crRowsRaw) ? crRowsRaw : ((crRowsRaw as any)?.rows ?? []);
        const cr = crRows[0];
        if (!cr?.id) continue;

        const creatorId = Number(cr.id);
        const currentUsername = String(cr.username || '').trim();
        const currentLower = currentUsername.toLowerCase();
        const existingUid = cr.tiktok_uid ? String(cr.tiktok_uid).trim() : '';
        const shareUrl = `https://www.tiktok.com/share/user/${authorUid}`;

        // Cek apakah authorUid sudah terikat ke creator_id LAIN (cegah duplikat UID)
        const conflictUidRaw = await db.execute(sql`
          SELECT id, username FROM creators WHERE tiktok_uid = ${authorUid} AND id <> ${creatorId} LIMIT 1
        `);
        const conflictUidRows = Array.isArray(conflictUidRaw) ? conflictUidRaw : ((conflictUidRaw as any)?.rows ?? []);
        if (conflictUidRows.length > 0) {
          authorWarnings.push({
            videoDbId,
            message: `Link video milik akun @${authorUsername} (UID ${authorUid}) yang sudah terdaftar sebagai @${conflictUidRows[0].username} — cek apakah salah input link`,
          });
          continue;
        }

        if (existingUid) {
          // Case A: tiktok_uid sudah terisi
          if (existingUid !== authorUid) {
            // Link video milik akun TikTok lain -> JANGAN ubah username maupun tiktok_uid!
            authorWarnings.push({
              videoDbId,
              message: `Beda akun TikTok! DB @${currentUsername} (UID ${existingUid}) vs video @${authorUsername} (UID ${authorUid})`,
            });
            continue;
          }

          // Terbukti orang yang sama! Jika username berubah -> catat ke creator_aliases & update creators.username
          if (authorUsername !== currentLower) {
            const conflictUnameRaw = await db.execute(sql`
              SELECT id FROM creators WHERE LOWER(username) = ${authorUsername} AND id <> ${creatorId} LIMIT 1
            `);
            const conflictUnameRows = Array.isArray(conflictUnameRaw) ? conflictUnameRaw : ((conflictUnameRaw as any)?.rows ?? []);
            if (conflictUnameRows.length > 0) {
              authorWarnings.push({
                videoDbId,
                message: `Terdeteksi ganti username @${currentUsername} → @${authorUsername}, tetapi @${authorUsername} sudah dipakai baris kreator lain (ID ${conflictUnameRows[0].id}) — perlu merge manual`,
              });
              continue;
            }

            // 1. Simpan username lama ke riwayat creator_aliases (is_primary = false)
            await db.execute(sql`
              INSERT INTO creator_aliases (creator_id, alias_username, is_primary, notes)
              VALUES (${creatorId}, ${currentLower}, false, ${`Auto-backup sebelum ganti ke @${authorUsername} (UID ${authorUid})`})
              ON CONFLICT (alias_username) DO UPDATE
                SET is_primary = false
                WHERE creator_aliases.creator_id = ${creatorId}
            `);

            // 2. Pastikan alias baru tercatat sebagai primary (jika belum dimiliki creator lain)
            const aliasOwnerRaw = await db.execute(sql`
              SELECT creator_id FROM creator_aliases WHERE LOWER(alias_username) = ${authorUsername} LIMIT 1
            `);
            const aliasOwnerRows = Array.isArray(aliasOwnerRaw) ? aliasOwnerRaw : ((aliasOwnerRaw as any)?.rows ?? []);
            if (aliasOwnerRows.length === 0) {
              await db.execute(sql`
                INSERT INTO creator_aliases (creator_id, alias_username, is_primary, notes)
                VALUES (${creatorId}, ${authorUsername}, true, ${`Auto-rename dari @${currentUsername} (UID ${authorUid})`})
              `);
            } else if (Number(aliasOwnerRows[0].creator_id) === creatorId) {
              await db.execute(sql`
                UPDATE creator_aliases
                SET is_primary = true
                WHERE creator_id = ${creatorId} AND LOWER(alias_username) = ${authorUsername}
              `);
            }

            // 3. Update username utama & link permanen /share/user/{uid}
            await db.execute(sql`
              UPDATE creators
              SET
                username = ${authorUsername},
                link_account = ${shareUrl},
                last_updated_by = 'Sync Metrik Publik (tiktok_uid)',
                last_updated_at = NOW()
              WHERE id = ${creatorId}
            `);

            renamedCreators.push({
              videoDbId,
              creatorId,
              oldUsername: currentUsername,
              newUsername: authorUsername,
              tiktokUid: authorUid,
            });
          } else if (!cr.link_account || !String(cr.link_account).includes('/share/user/')) {
            await db.execute(sql`
              UPDATE creators SET link_account = ${shareUrl} WHERE id = ${creatorId}
            `);
          }
        } else {
          // Case B: tiktok_uid masih kosong -> hanya isi jika username cocok (atau cocok alias milik kreator ini)
          let matchedOwnAlias = authorUsername === currentLower;
          if (!matchedOwnAlias) {
            const aliasMatchRaw = await db.execute(sql`
              SELECT 1 FROM creator_aliases WHERE creator_id = ${creatorId} AND LOWER(alias_username) = ${authorUsername} LIMIT 1
            `);
            const aliasMatchRows = Array.isArray(aliasMatchRaw) ? aliasMatchRaw : ((aliasMatchRaw as any)?.rows ?? []);
            matchedOwnAlias = aliasMatchRows.length > 0;
          }

          if (!matchedOwnAlias) {
            authorWarnings.push({
              videoDbId,
              message: `Username beda & UID belum tersimpan: DB @${currentUsername} vs video @${authorUsername} (UID ${authorUid}) — cek manual apakah ganti nama atau salah link`,
            });
            continue;
          }

          await db.execute(sql`
            UPDATE creators
            SET
              tiktok_uid = ${authorUid},
              link_account = CASE
                WHEN link_account IS NULL OR TRIM(link_account) = '' OR link_account NOT LIKE '%/share/user/%'
                  THEN ${shareUrl}
                ELSE link_account
              END,
              last_updated_at = NOW()
            WHERE id = ${creatorId}
              AND (tiktok_uid IS NULL OR TRIM(tiktok_uid) = '')
          `);

          // Pastikan username aktif tersimpan di creator_aliases sebagai primary jika belum ada
          await db.execute(sql`
            INSERT INTO creator_aliases (creator_id, alias_username, is_primary, notes)
            VALUES (${creatorId}, ${currentLower}, true, ${`Auto-bind tiktok_uid ${authorUid}`})
            ON CONFLICT (alias_username) DO NOTHING
          `);

          uidFilledCount.value++;
        }
      } catch (crErr: any) {
        console.error('Auto-sync tiktok_uid error:', { videoDbId, err: crErr?.message });
      }
    }

    revalidatePath(`/campaigns/${campaignId}/video`);
    revalidatePath(`/campaigns/${campaignId}/performa`);

    return {
      success: true,
      updatedCount,
      skippedConnectedCount,
      updatedVideoIds,
      skippedVideoIds,
      uidFilledCount: uidFilledCount.value,
      renamedCreators,
      authorWarnings,
    };
  } catch (err: any) {
    console.error('updateExistingVideosScrapedMetricsAction error:', err);
    return { success: false, updatedCount: 0, error: err.message };
  }
}

// ============================================================
// LISTING PAGE - COUNTS & RECAP
// ============================================================
export async function fetchCampaignCreatorCountsAction(
  campaignId: number,
  sowMode: 'all' | 'video' | 'live' = 'all'
) {
  try {
    const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
    const ovWhere = buildCampaignTikTokWhereSql('ov', campaignId, filterConfig);
    const salesWhere = buildCampaignTikTokWhereSql('s', campaignId, filterConfig, true);
    const sowWhere = sowMode === 'video'
      ? sql` AND COALESCE(cc.qty_vt, 0) >= 1`
      : sowMode === 'live'
        ? sql` AND COALESCE(cc.qty_live, 0) >= 1`
        : sql``;

    const rows = await db.execute(sql`
      WITH active_usernames AS (
        SELECT DISTINCT LOWER(ov.creator_username) as uname
        FROM organic_videos ov
        WHERE ${ovWhere}
          AND ov.creator_username IS NOT NULL
        UNION
        SELECT DISTINCT LOWER(s.creator_username) as uname
        FROM sales s
        WHERE s.content_uid IS NOT NULL AND s.content_uid != ''
          AND s.creator_username IS NOT NULL
          AND ${salesWhere}
      ),
      active_video_ccs AS (
        SELECT DISTINCT v.campaign_creator_id as id
        FROM videos v
        JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
        WHERE cc.campaign_id = ${campaignId}
          AND (
            (v.link_video IS NOT NULL AND v.link_video != '')
            OR (v.content_uid IS NOT NULL AND v.content_uid != '')
          )
      ),
      active_cc_ids AS (
        SELECT id FROM active_video_ccs
        UNION
        SELECT cc.id
        FROM campaign_creators cc
        JOIN creators c ON cc.creator_id = c.id
        WHERE cc.campaign_id = ${campaignId}
          AND (
            LOWER(c.username) IN (SELECT uname FROM active_usernames)
            OR EXISTS (
              SELECT 1 FROM creator_aliases ca 
              WHERE ca.creator_id = c.id 
                AND LOWER(ca.alias_username) IN (SELECT uname FROM active_usernames)
            )
          )
      )
      SELECT
        COUNT(*) FILTER (WHERE cc.approval = 'approved') as approved,
        COUNT(*) FILTER (WHERE cc.approval = 'pending') as pending,
        COUNT(*) FILTER (WHERE cc.approval = 'alternate') as alternate,
        COUNT(*) FILTER (WHERE cc.approval = 'not_approved') as not_approved,
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE cc.approval = 'approved' AND acc.id IS NOT NULL) as active_approved
      FROM campaign_creators cc
      LEFT JOIN active_cc_ids acc ON cc.id = acc.id
      WHERE cc.campaign_id = ${campaignId}${sowWhere}
    `) as any[];
    const r = rows[0] || {};
    const approved = Number(r.approved || 0);
    const activeApproved = Number(r.active_approved || 0);
    const inactiveApproved = Math.max(0, approved - activeApproved);

    return {
      success: true,
      approved,
      pending: Number(r.pending || 0),
      alternate: Number(r.alternate || 0),
      not_approved: Number(r.not_approved || 0),
      total: Number(r.total || 0),
      activeApproved,
      inactiveApproved
    };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchCampaignCreatorsRecapAction(
  campaignId: number,
  sowMode: 'all' | 'video' | 'live' = 'all'
) {
  try {
    const sowWhere = sowMode === 'video'
      ? sql` AND COALESCE(cc.qty_vt, 0) >= 1`
      : sowMode === 'live'
        ? sql` AND COALESCE(cc.qty_live, 0) >= 1`
        : sql``;
    const data = await db.execute(sql`
      SELECT cc.id, cc.approval, cc.approved_at, cc.not_approved_at, cc.created_at, cc.added_by, cc.tier, cc.creator_id,
             c.username
      FROM campaign_creators cc
      LEFT JOIN creators c ON cc.creator_id = c.id
      WHERE cc.campaign_id = ${campaignId}${sowWhere}
      ORDER BY cc.id ASC
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchCampaignCreatorsDuplicateCheckAction(campaignId: number) {
  try {
    const data = await db.execute(sql`
      SELECT cc.id, cc.campaign_id, cc.creator_id, c.username
      FROM campaign_creators cc
      LEFT JOIN creators c ON cc.creator_id = c.id
      WHERE cc.campaign_id = ${campaignId}
      ORDER BY cc.id ASC
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchDuplicateCcDetailsAction(ccIds: number[]) {
  if (!ccIds || ccIds.length === 0) return { success: true, data: [] };
  try {
    const data = await db.execute(sql`
      SELECT 
        cc.id, cc.campaign_id, cc.creator_id, cc.price, cc.qty_vt, cc.approval, cc.sample_progress, cc.status_bayar, cc.notes_manager, cc.notes_pic,
        c.username,
        json_agg(json_build_object('id', v.id, 'urutan', v.urutan, 'concept', v.concept, 'link_video', v.link_video, 'vt_approval', v.vt_approval)) FILTER (WHERE v.id IS NOT NULL) as videos
      FROM campaign_creators cc
      LEFT JOIN creators c ON cc.creator_id = c.id
      LEFT JOIN videos v ON v.campaign_creator_id = cc.id
      WHERE cc.id IN ${sqlInList(ccIds)}
      GROUP BY cc.id, c.username
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function mergeCampaignCreatorsAction(survivingId: number, otherIds: number[], updateData: any) {
  try {
    // Move all videos from otherIds to survivingId
    if (otherIds.length > 0) {
      await db.execute(sql`UPDATE videos SET campaign_creator_id = ${survivingId} WHERE campaign_creator_id IN ${sqlInList(otherIds)}`);
    }
    // Update surviving row
    const sets: any[] = [];
    if (updateData.price !== undefined) sets.push(sql`price = ${updateData.price}`);
    if (updateData.qty_vt !== undefined) sets.push(sql`qty_vt = ${updateData.qty_vt}`);
    if (updateData.qty_live !== undefined) sets.push(sql`qty_live = ${updateData.qty_live}`);
    if (updateData.approval !== undefined) sets.push(sql`approval = ${updateData.approval}`);
    if (updateData.sample_progress !== undefined) sets.push(sql`sample_progress = ${updateData.sample_progress}`);
    if (updateData.status_bayar !== undefined) sets.push(sql`status_bayar = ${updateData.status_bayar}`);
    if (updateData.content_type !== undefined) sets.push(sql`content_type = ${updateData.content_type}`);
    if (updateData.tier !== undefined) sets.push(sql`tier = ${updateData.tier}`);
    if (updateData.notes_manager !== undefined) sets.push(sql`notes_manager = ${updateData.notes_manager}`);
    if (updateData.notes_pic !== undefined) sets.push(sql`notes_pic = ${updateData.notes_pic}`);
    if (updateData.approved_by !== undefined) sets.push(sql`approved_by = ${updateData.approved_by}`);
    if (updateData.approved_at !== undefined) sets.push(sql`approved_at = ${updateData.approved_at}`);
    if (updateData.not_approved_by !== undefined) sets.push(sql`not_approved_by = ${updateData.not_approved_by}`);
    if (updateData.not_approved_at !== undefined) sets.push(sql`not_approved_at = ${updateData.not_approved_at}`);
    if (updateData.assigned_sku_ids !== undefined) sets.push(sql`assigned_sku_ids = ${updateData.assigned_sku_ids}`);
    
    if (sets.length > 0) {
      await db.execute(sql`UPDATE campaign_creators SET ${sql.join(sets, sql`, `)} WHERE id = ${survivingId}`);
    }
    // Delete other rows
    if (otherIds.length > 0) {
      await db.execute(sql`DELETE FROM campaign_creators WHERE id IN ${sqlInList(otherIds)}`);
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchOrgVideoUsernamesAction(campaignId: number) {
  try {
    const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
    const ovWhere = buildCampaignTikTokWhereSql('ov', campaignId, filterConfig);
    const data = await db.execute(sql`SELECT DISTINCT ov.creator_username FROM organic_videos ov WHERE ${ovWhere} AND ov.creator_username IS NOT NULL`) as any[];
    return { success: true, data: (data || []).map((r: any) => r.creator_username?.toLowerCase()).filter(Boolean) };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchSalesVideoUsernamesAction(campaignId: number) {
  try {
    const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
    const salesWhere = buildCampaignTikTokWhereSql('s', campaignId, filterConfig, true);
    const data = await db.execute(sql`SELECT DISTINCT s.creator_username FROM sales s WHERE ${salesWhere} AND s.content_uid IS NOT NULL AND s.creator_username IS NOT NULL`) as any[];
    return { success: true, data: (data || []).map((r: any) => r.creator_username?.toLowerCase()).filter(Boolean) };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchCreatorIdsByUsernamesAction(usernames: string[]) {
  if (!usernames || usernames.length === 0) return { success: true, data: [] };
  try {
    const data = await db.execute(sql`SELECT id FROM creators WHERE LOWER(username) IN ${sqlInList(usernames.map(u => u.toLowerCase()))}`) as any[];
    return { success: true, data: (data || []).map((r: any) => r.id) };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchVideoCreatorIdsForCampaignAction(campaignId: number) {
  try {
    const data = await db.execute(sql`
      SELECT DISTINCT cc.creator_id FROM videos v
      JOIN campaign_creators cc ON v.campaign_creator_id = cc.id
      WHERE cc.campaign_id = ${campaignId}
    `) as any[];
    return { success: true, data: (data || []).map((r: any) => r.creator_id) };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchSalesByCreatorUsernamesAction(campaignId: number, creatorUsernames: string[], skuProductIds: string[]) {
  if (!creatorUsernames || creatorUsernames.length === 0 || !skuProductIds || skuProductIds.length === 0) return { success: true, data: [] };
  try {
    const cleanUsernames = Array.from(new Set(
      creatorUsernames.map(u => (u || '').replace(/^@/, '').toLowerCase().trim()).filter(Boolean)
    ));
    if (cleanUsernames.length === 0) return { success: true, data: [] };

    const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
    const effectiveConfig = {
      tiktokIds: filterConfig.tiktokIds,
      skuProductIds: filterConfig.skuProductIds.length > 0 ? filterConfig.skuProductIds : skuProductIds
    };
    const salesWhere = buildCampaignTikTokWhereSql('s', campaignId, effectiveConfig, true);
    const ovWhere = buildCampaignTikTokWhereSql('ov', campaignId, effectiveConfig);

    const data = await db.execute(sql`
      SELECT DISTINCT content_uid, creator_username, product_id
      FROM (
        SELECT s.content_uid, s.creator_username, s.product_id
        FROM sales s
        WHERE ${salesWhere}
          AND LOWER(REPLACE(s.creator_username, '@', '')) IN ${sqlInList(cleanUsernames)}
          AND s.content_uid IS NOT NULL
          AND s.content_uid != ''
          AND s.content_uid != '-'
          AND LOWER(COALESCE(s.content_type, '')) NOT IN ('live', 'livestream')
        UNION ALL
        SELECT ov.content_uid, ov.creator_username, ov.product_id
        FROM organic_videos ov
        WHERE ${ovWhere}
          AND LOWER(REPLACE(ov.creator_username, '@', '')) IN ${sqlInList(cleanUsernames)}
          AND ov.content_uid IS NOT NULL
          AND ov.content_uid != ''
          AND ov.content_uid != '-'
          AND LOWER(COALESCE(ov.content_type, '')) NOT IN ('live', 'livestream')
      ) combined
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchStaffProfilesAction() {
  try {
    const data = await db.execute(sql`SELECT id, nama FROM profiles ORDER BY nama ASC`) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

function buildActiveContentConditionSql(
  campaignId: number,
  filterConfig: { tiktokIds: string[]; skuProductIds: string[] },
  mode: 'active' | 'inactive'
) {
  const ovWhere = buildCampaignTikTokWhereSql('ov', campaignId, filterConfig);
  const salesWhere = buildCampaignTikTokWhereSql('s', campaignId, filterConfig, true);

  if (mode === 'active') {
    return sql`(
      EXISTS (
        SELECT 1 FROM videos v 
        WHERE v.campaign_creator_id = cc.id 
          AND (
            (v.link_video IS NOT NULL AND v.link_video != '') 
            OR (v.content_uid IS NOT NULL AND v.content_uid != '')
          )
      )
      OR LOWER(c.username) IN (
        SELECT DISTINCT LOWER(ov.creator_username) 
        FROM organic_videos ov 
        WHERE ${ovWhere} AND ov.creator_username IS NOT NULL
      )
      OR LOWER(c.username) IN (
        SELECT DISTINCT LOWER(s.creator_username) 
        FROM sales s 
        WHERE ${salesWhere}
          AND s.content_uid IS NOT NULL AND s.content_uid != '' AND s.creator_username IS NOT NULL
      )
    )`;
  }

  return sql`(
    NOT EXISTS (
      SELECT 1 FROM videos v 
      WHERE v.campaign_creator_id = cc.id 
        AND (
          (v.link_video IS NOT NULL AND v.link_video != '') 
          OR (v.content_uid IS NOT NULL AND v.content_uid != '')
        )
    )
    AND LOWER(c.username) NOT IN (
      SELECT DISTINCT LOWER(ov.creator_username) 
      FROM organic_videos ov 
      WHERE ${ovWhere} AND ov.creator_username IS NOT NULL
    )
    AND LOWER(c.username) NOT IN (
      SELECT DISTINCT LOWER(s.creator_username) 
      FROM sales s 
      WHERE ${salesWhere}
        AND s.content_uid IS NOT NULL AND s.content_uid != '' AND s.creator_username IS NOT NULL
    )
  )`;
}

// ============================================================
// LISTING FETCH (Paginated with filters via raw SQL)
// ============================================================
export async function fetchListingPagePaginatedAction(params: {
  campaignId: number;
  pageNum: number;
  pageSize?: number;
  statusFilter?: string;
  tierFilter?: string;
  levelFilter?: string;
  nicheFilter?: string;
  addedByFilter?: string;
  actionByFilter?: string;
  contentTypeFilter?: string;
  conceptFilter?: string;
  search?: string;
  actionDateFilter?: string;
  notesFilter?: string;
  pendingWithVideoFilter?: boolean;
  unattributedFilter?: boolean;
  activeContentFilter?: 'all' | 'active' | 'inactive';
  sowMode?: 'all' | 'video' | 'live';
}) {
  const {
    campaignId, pageNum, pageSize = 40,
    statusFilter, tierFilter, levelFilter, nicheFilter, addedByFilter, actionByFilter,
    contentTypeFilter, conceptFilter, search, actionDateFilter,
    notesFilter, pendingWithVideoFilter, unattributedFilter, activeContentFilter, sowMode
  } = params;
  const offset = pageNum * pageSize;
  const conditions: any[] = [sql`cc.campaign_id = ${campaignId}`];

  if (sowMode === 'video') conditions.push(sql`COALESCE(cc.qty_vt, 0) >= 1`);
  if (sowMode === 'live') conditions.push(sql`COALESCE(cc.qty_live, 0) >= 1`);
  
  if (statusFilter && statusFilter !== 'all') conditions.push(sql`cc.approval = ${statusFilter}`);
  if (tierFilter) conditions.push(sql`(cc.tier ILIKE ${'%' + tierFilter + '%'} OR EXISTS (SELECT 1 FROM creator_snapshots cs WHERE cs.creator_id = cc.creator_id AND cs.tier ILIKE ${'%' + tierFilter + '%'} LIMIT 1))`);
  if (levelFilter) conditions.push(sql`EXISTS (SELECT 1 FROM creator_snapshots cs WHERE cs.creator_id = cc.creator_id AND cs.level = ${Number(levelFilter)} LIMIT 1)`);
  if (nicheFilter) conditions.push(sql`EXISTS (SELECT 1 FROM creator_niches cn WHERE cn.creator_id = cc.creator_id AND cn.niche_id = ${Number(nicheFilter)} LIMIT 1)`);
  if (addedByFilter) conditions.push(sql`cc.added_by = ${addedByFilter}`);
  if (actionByFilter) conditions.push(sql`(cc.approved_by = ${actionByFilter} OR cc.not_approved_by = ${actionByFilter})`);
  if (contentTypeFilter) conditions.push(sql`cc.content_type = ${contentTypeFilter}`);
  if (conceptFilter) conditions.push(sql`EXISTS (SELECT 1 FROM videos v WHERE v.campaign_creator_id = cc.id AND v.concept = ${conceptFilter} LIMIT 1)`);
  if (search) {
    const s = '%' + search + '%';
    conditions.push(sql`(c.username ILIKE ${s} OR c.nama_asli ILIKE ${s})`);
  }
  if (actionDateFilter) {
    const start = new Date(`${actionDateFilter}T00:00:00+07:00`).toISOString();
    const end = new Date(`${actionDateFilter}T23:59:59+07:00`).toISOString();
    conditions.push(sql`(\
      (cc.approval = 'approved' AND (cc.approved_at >= ${start} AND cc.approved_at <= ${end})) OR\
      (cc.approval IN ('not_approved','alternate') AND (cc.not_approved_at >= ${start} AND cc.not_approved_at <= ${end})) OR\
      (cc.approval = 'pending' AND cc.created_at >= ${start} AND cc.created_at <= ${end})\
    )`);
  }
  if (notesFilter === 'Ada Notes') {
    conditions.push(sql`(
      (cc.notes_manager IS NOT NULL AND cc.notes_manager != '') OR
      (cc.notes_pic IS NOT NULL AND cc.notes_pic != '') OR
      (cc.notes_client IS NOT NULL AND cc.notes_client != '')
    )`);
  }
  const needsTikTokFilter = Boolean(pendingWithVideoFilter || unattributedFilter || activeContentFilter === 'active' || activeContentFilter === 'inactive');
  const filterConfig = needsTikTokFilter ? await fetchCampaignTikTokFilterConfig(campaignId) : null;

  if (pendingWithVideoFilter && filterConfig) {
    const ovWhere = buildCampaignTikTokWhereSql('ov', campaignId, filterConfig);
    const salesWhere = buildCampaignTikTokWhereSql('s', campaignId, filterConfig, true);
    conditions.push(sql`(
      cc.approval != 'approved' AND (
        EXISTS (
          SELECT 1 FROM videos v 
          WHERE v.campaign_creator_id = cc.id 
            AND v.link_video IS NOT NULL 
            AND v.link_video != ''
        )
        OR EXISTS (
          SELECT 1 FROM organic_videos ov 
          WHERE ${ovWhere}
            AND LOWER(ov.creator_username) = LOWER(c.username)
        )
        OR EXISTS (
          SELECT 1 FROM sales s 
          WHERE ${salesWhere}
            AND LOWER(s.creator_username) = LOWER(c.username) 
            AND s.content_uid IS NOT NULL 
            AND s.content_uid != ''
        )
      )
    )`);
  }
  if (unattributedFilter && filterConfig) {
    const salesWhere = buildCampaignTikTokWhereSql('s', campaignId, filterConfig, true);
    conditions.push(sql`(
      cc.approval != 'approved' AND (
        EXISTS (
          SELECT 1 FROM sales s 
          WHERE ${salesWhere}
            AND LOWER(s.creator_username) = LOWER(c.username) 
            AND s.gmv > 0
        )
      )
    )`);
  }
  if ((activeContentFilter === 'active' || activeContentFilter === 'inactive') && filterConfig) {
    conditions.push(buildActiveContentConditionSql(campaignId, filterConfig, activeContentFilter));
  }

  const whereClause = sql`WHERE ${sql.join(conditions, sql` AND `)}`;

  try {
    const data = await db.execute(sql`
      SELECT 
        cc.*,
        c.id as creator_db_id, c.username, c.nama_asli, c.display_name, c.mcn, c.avatar_url, c.link_account,
        p_add.nama as added_by_name, p_app.nama as approved_by_name, p_rej.nama as not_approved_by_name,
        (
          SELECT json_agg(jsonb_build_object('id', ct.id, 'nomor', ct.nomor, 'status', ct.status))
          FROM creator_contacts ct 
          WHERE ct.creator_id = cc.creator_id
        ) as creator_contacts,
        (
          SELECT json_agg(to_jsonb(cs) ORDER BY cs.tanggal_update DESC, cs.id DESC)
          FROM creator_snapshots cs 
          WHERE cs.creator_id = cc.creator_id
        ) as creator_snapshots,
        (
          SELECT json_agg(jsonb_build_object('niche_id', cn.niche_id, 'nama', n.nama, 'niches', jsonb_build_object('nama', n.nama)))
          FROM creator_niches cn 
          LEFT JOIN niches n ON cn.niche_id = n.id 
          WHERE cn.creator_id = cc.creator_id
        ) as creator_niches,
        (
          SELECT json_agg(jsonb_build_object(
            'id', v.id, 
            'campaign_creator_id', v.campaign_creator_id,
            'urutan', v.urutan, 
            'concept', v.concept, 
            'concept_updated_at', v.concept_updated_at, 
            'concept_updated_by', v.concept_updated_by, 
            'link_draft', v.link_draft,
            'link_draft_updated_by', v.link_draft_updated_by,
            'link_draft_updated_at', v.link_draft_updated_at,
            'link_video', v.link_video, 
            'vt_approval', v.vt_approval, 
            'vt_approved_by', v.vt_approved_by,
            'vt_approved_at', v.vt_approved_at,
            'revision_notes', v.revision_notes,
            'revision_notes_updated_by', v.revision_notes_updated_by,
            'revision_notes_updated_at', v.revision_notes_updated_at,
            'content_uid', v.content_uid,
            'sku_id', v.sku_id,
            'created_at', v.created_at
          ) ORDER BY v.urutan ASC)
          FROM videos v 
          WHERE v.campaign_creator_id = cc.id
        ) as videos
      FROM campaign_creators cc
      LEFT JOIN creators c ON cc.creator_id = c.id
      LEFT JOIN profiles p_add ON cc.added_by = p_add.id
      LEFT JOIN profiles p_app ON cc.approved_by = p_app.id
      LEFT JOIN profiles p_rej ON cc.not_approved_by = p_rej.id
      ${whereClause}
      ORDER BY cc.id DESC
      LIMIT ${pageSize} OFFSET ${offset}
    `) as any[];

    const mapped = (data || []).map((r: any) => ({
      ...r,
      creator_id: r.creator_id || r.creator_db_id,
      creators: {
        id: r.creator_db_id,
        username: r.username,
        nama_asli: r.nama_asli,
        display_name: r.display_name,
        mcn: r.mcn,
        avatar_url: r.avatar_url,
        link_account: r.link_account,
        creator_contacts: r.creator_contacts || [],
        creator_snapshots: r.creator_snapshots || [],
        creator_niches: r.creator_niches || [],
      },
      videos: r.videos || [],
      added_by_profile: r.added_by_name ? { nama: r.added_by_name } : null,
      approved_by_profile: r.approved_by_name ? { nama: r.approved_by_name } : null,
      not_approved_by_profile: r.not_approved_by_name ? { nama: r.not_approved_by_name } : null,
    }));

    return { success: true, data: mapped, hasMore: mapped.length === pageSize };
  } catch (err: any) {
    console.error('fetchListingPagePaginatedAction error:', err);
    return { success: false, data: [], hasMore: false, error: err.message };
  }
}

// ============================================================
// CREATOR SEARCH & SNAPSHOT for listing add-creator modal
// ============================================================
export async function searchCreatorsWithSnapshotsAction(usernames: string[]) {
  if (!usernames || usernames.length === 0) return { success: true, data: [] };
  try {
    const data = await db.execute(sql`
      SELECT 
        c.id, c.username, c.added_by,
        json_agg(DISTINCT jsonb_build_object('id', ct.id, 'nomor', ct.nomor, 'status', ct.status)) FILTER (WHERE ct.id IS NOT NULL) as creator_contacts,
        json_agg(DISTINCT jsonb_build_object('id', cs.id, 'ratecard', cs.ratecard, 'followers', cs.followers, 'tanggal_update', cs.tanggal_update)) FILTER (WHERE cs.id IS NOT NULL) as creator_snapshots,
        json_agg(DISTINCT jsonb_build_object('niche_id', cn.niche_id)) FILTER (WHERE cn.niche_id IS NOT NULL) as creator_niches,
        json_agg(DISTINCT jsonb_build_object('campaign_id', cc2.campaign_id, 'nama', camp.nama)) FILTER (WHERE cc2.id IS NOT NULL) as campaign_creators
      FROM creators c
      LEFT JOIN creator_contacts ct ON ct.creator_id = c.id
      LEFT JOIN creator_snapshots cs ON cs.creator_id = c.id
      LEFT JOIN creator_niches cn ON cn.creator_id = c.id
      LEFT JOIN campaign_creators cc2 ON cc2.creator_id = c.id
      LEFT JOIN campaigns camp ON cc2.campaign_id = camp.id
      WHERE LOWER(c.username) IN ${sqlInList(usernames.map(u => u.toLowerCase()))}
      GROUP BY c.id
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchCreatorSnapshotsBatchAction(creatorIds: number[]) {
  if (!creatorIds || creatorIds.length === 0) return { success: true, data: [] };
  try {
    const data = await db.execute(sql`
      SELECT DISTINCT ON (creator_id) *
      FROM creator_snapshots WHERE creator_id IN ${sqlInList(creatorIds)}
      ORDER BY creator_id, id DESC
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchExistingCcUsernamesAction(campaignId: number) {
  try {
    const data = await db.execute(sql`
      SELECT LOWER(c.username) as username, cc.creator_id
      FROM campaign_creators cc
      JOIN creators c ON cc.creator_id = c.id
      WHERE cc.campaign_id = ${campaignId}
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function insertCreatorsAndCcAction(campaignId: number, creatorPayloads: any[], campaignCreatorPayloads: any[]) {
  try {
    // Upsert creators
    for (const c of creatorPayloads) {
      await db.execute(sql`
        INSERT INTO creators (username, link_account, added_by)
        VALUES (${c.username}, ${c.link_account}, ${c.added_by || null})
        ON CONFLICT (lower(username)) DO UPDATE SET link_account = EXCLUDED.link_account
        RETURNING id
      `);
    }
    // Get the IDs for each creator
    const allUsernames = creatorPayloads.map(c => c.username.toLowerCase());
    const crRows = await db.execute(sql`SELECT id, LOWER(username) as username FROM creators WHERE LOWER(username) IN ${sqlInList(allUsernames)}`) as any[];
    const crMap = new Map(crRows.map((r: any) => [r.username, r.id]));
    
    // Insert campaign creators
    for (const cc of campaignCreatorPayloads) {
      const cId = crMap.get(cc.username?.toLowerCase()) || cc.creator_id;
      if (!cId) continue;
      await db.execute(sql`
        INSERT INTO campaign_creators (
          campaign_id, creator_id, tier, price, qty_vt, qty_live, content_type,
          approval, pic_assist, notes_manager, notes_pic, sample_progress,
          gmv_organic_legacy, gmv_ads_legacy, status_bayar, nominal_pelunasan,
          client_approval, added_by
        ) VALUES (
          ${campaignId}, ${cId}, ${cc.tier}, ${cc.price}, ${cc.qty_vt}, ${cc.qty_live || 0}, ${cc.content_type || 'Video'},
          'pending', ${cc.pic_assist || '-'}, '', '', 'Belum',
          0, 0, 'belum', 0,
          ${cc.client_approval || 'not_required'}, ${cc.added_by || null}
        )
        ON CONFLICT DO NOTHING
      `);
    }
    
    // Insert initial snapshots for creators needing one
    for (const cc of campaignCreatorPayloads) {
      if (!cc.creator_id && !crMap.get(cc.username?.toLowerCase())) continue;
      const cId = cc.creator_id || crMap.get(cc.username?.toLowerCase());
      if (!cId || cc.hasSnapshot) continue;
      await db.execute(sql`
        INSERT INTO creator_snapshots (creator_id, followers, gmv_30d, gmv_30d_video, gmv_30d_live, ratecard, tier, tanggal_update, updated_by)
        VALUES (${cId}, 0, 0, 0, 0, ${cc.price || 0}, 'Nano', CURRENT_DATE, ${cc.pic_assist || 'System'})
        ON CONFLICT DO NOTHING
      `);
    }
    
    return { success: true };
  } catch (err: any) {
    console.error('insertCreatorsAndCcAction error:', err);
    return { success: false, error: err.message };
  }
}

// ============================================================
// EXPORT (All creators data)
// ============================================================
export async function fetchExportCampaignCreatorsAction(
  campaignId: number, 
  statuses: string[],
  activeContentFilter?: 'all' | 'active' | 'inactive'
) {
  if (!statuses || statuses.length === 0) return { success: true, data: [] };
  try {
    const conditions = [
      sql`cc.campaign_id = ${campaignId}`,
      sql`cc.approval IN ${sqlInList(statuses)}`
    ];

    if (activeContentFilter === 'active' || activeContentFilter === 'inactive') {
      const filterConfig = await fetchCampaignTikTokFilterConfig(campaignId);
      conditions.push(buildActiveContentConditionSql(campaignId, filterConfig, activeContentFilter));
    }

    const whereClause = sql`WHERE ${sql.join(conditions, sql` AND `)}`;

    const data = await db.execute(sql`
      SELECT 
        cc.*,
        c.username, c.nama_asli, c.link_account,
        json_agg(DISTINCT jsonb_build_object('nomor', ct.nomor, 'status', ct.status)) FILTER (WHERE ct.id IS NOT NULL) as creator_contacts,
        json_agg(DISTINCT jsonb_build_object('id', cs.id, 'level', cs.level, 'followers', cs.followers, 'gmv_30d', cs.gmv_30d, 'gmv_30d_video', cs.gmv_30d_video, 'gmv_30d_live', cs.gmv_30d_live, 'tanggal_update', cs.tanggal_update)) FILTER (WHERE cs.id IS NOT NULL) as creator_snapshots
      FROM campaign_creators cc
      LEFT JOIN creators c ON cc.creator_id = c.id
      LEFT JOIN creator_contacts ct ON ct.creator_id = cc.creator_id
      LEFT JOIN creator_snapshots cs ON cs.creator_id = cc.creator_id
      ${whereClause}
      GROUP BY cc.id, c.username, c.nama_asli, c.link_account
      ORDER BY cc.id DESC
    `) as any[];
    const mapped = (data || []).map((r: any) => ({
      ...r,
      creators: {
        username: r.username,
        nama_asli: r.nama_asli,
        link_account: r.link_account,
        creator_contacts: r.creator_contacts || [],
        creator_snapshots: r.creator_snapshots || [],
      }
    }));
    return { success: true, data: mapped };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

// ============================================================
// SPREADSHEET IMPORT CREATOR - Server Actions
// ============================================================
export async function fetchCreatorsWithSnapshotsForImportAction(usernames: string[]) {
  if (!usernames || usernames.length === 0) return { success: true, data: [] };
  const cleanUsernames = usernames.map(u => (u || '').toLowerCase().trim()).filter(Boolean);
  if (cleanUsernames.length === 0) return { success: true, data: [] };
  try {
    const data = await db.execute(sql`
      SELECT
        c.id, c.username, c.display_name, c.mcn, c.avatar_url,
        COALESCE(
          (SELECT json_agg(to_jsonb(cs) ORDER BY cs.id DESC)
           FROM creator_snapshots cs WHERE cs.creator_id = c.id), '[]'::json
        ) as creator_snapshots,
        COALESCE(
          (SELECT json_agg(json_build_object(
            'id', ct.id,
            'nomor', ct.nomor,
            'status', ct.status
          ) ORDER BY ct.id DESC)
           FROM creator_contacts ct WHERE ct.creator_id = c.id), '[]'::json
        ) as creator_contacts
      FROM creators c
      WHERE LOWER(c.username) IN ${sqlInList(cleanUsernames)}
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchCampaignCreatorsForImportAction(campaignId: number, creatorIds: number[]) {
  if (!creatorIds || creatorIds.length === 0) return { success: true, data: [] };
  try {
    const data = await db.execute(sql`
      SELECT cc.creator_id, cc.price, cc.qty_vt, cc.qty_live,
             c.username
      FROM campaign_creators cc
      JOIN creators c ON cc.creator_id = c.id
      WHERE cc.campaign_id = ${campaignId}
        AND cc.creator_id IN ${sqlInList(creatorIds)}
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function fetchCampaignCreatorsFullForImportAction(campaignId: number, approvalFilter?: string) {
  try {
    const conditions: any[] = [sql`cc.campaign_id = ${campaignId}`];
    if (approvalFilter && approvalFilter !== 'all') {
      if (approvalFilter === 'auto_detect') {
        conditions.push(sql`cc.tier = 'Auto-Detect'`);
      } else if (approvalFilter === 'approve' || approvalFilter === 'approved') {
        conditions.push(sql`LOWER(cc.approval) IN ('approve', 'approved')`);
      } else if (approvalFilter === 'not_approve' || approvalFilter === 'not_approved' || approvalFilter === 'rejected') {
        conditions.push(sql`LOWER(cc.approval) IN ('not_approve', 'not_approved', 'rejected')`);
      } else {
        conditions.push(sql`LOWER(cc.approval) = ${approvalFilter.toLowerCase()}`);
      }
    }
    const whereClause = sql`WHERE ${sql.join(conditions, sql` AND `)}`;
    const data = await db.execute(sql`
      SELECT
        cc.id, cc.creator_id, cc.price, cc.qty_vt, cc.qty_live, cc.content_type, cc.tier, cc.approval,
        json_build_object(
          'id', c.id,
          'username', c.username,
          'creator_contacts', COALESCE(
            (SELECT json_agg(json_build_object('id', ct.id, 'nomor', ct.nomor, 'status', ct.status) ORDER BY ct.id DESC)
             FROM creator_contacts ct WHERE ct.creator_id = c.id), '[]'::json
          ),
          'creator_snapshots', COALESCE(
            (SELECT json_agg(json_build_object('id', cs.id, 'followers', cs.followers, 'level', cs.level, 'gmv_30d', cs.gmv_30d, 'gmv_30d_video', cs.gmv_30d_video, 'gmv_30d_live', cs.gmv_30d_live, 'ratecard', cs.ratecard, 'tanggal_update', cs.tanggal_update) ORDER BY cs.id DESC)
             FROM creator_snapshots cs WHERE cs.creator_id = c.id), '[]'::json
          )
        ) as creators
      FROM campaign_creators cc
      JOIN creators c ON cc.creator_id = c.id
      ${whereClause}
    `) as any[];
    return { success: true, data: data || [] };
  } catch (err: any) {
    return { success: false, data: [], error: err.message };
  }
}

export async function saveCreatorImportBatchAction(params: {
  campaignId: number;
  isClientApprovalRequired: boolean;
  picName?: string;
  picId?: string;
  rows: Array<{
    username: string;
    creatorId?: number;
    status: string;
    action?: string;
    followers?: number;
    gmv_30d?: number;
    gmv_30_days?: number;
    gmv_30d_video?: number;
    gmv_30_days_video?: number;
    gmv_30d_live?: number;
    gmv_30_days_live?: number;
    ratecard?: number;
    rate_card?: number;
    tier: string;
    level: number | null;
    no_wa: string;
    qty_vt: number;
    qty_live: number;
    content_type: string;
    lastSnap?: any;
  }>;
}) {
  const { campaignId, isClientApprovalRequired, picName, picId, rows } = params;
  let successCount = 0;
  const errors: any[] = [];
  await db.execute(sql`ALTER TABLE creator_snapshots ADD COLUMN IF NOT EXISTS campaign_id integer`);

  for (const row of rows) {
    try {
      let cid = row.creatorId;
      const cleanUsername = (row.username || '').toLowerCase().trim();
      // Jangan `continue` diam-diam: baris yang dilewati harus dilaporkan,
      // kalau tidak jumlah "berhasil" jadi tidak jujur dengan yang tersimpan.
      if (!cleanUsername) {
        errors.push({ username: row.username, error: 'Username kosong' });
        continue;
      }
      
      if (!cid) {
        // Try to find by username (case-insensitive)
        const existing = await db.execute(sql`SELECT id FROM creators WHERE LOWER(username) = ${cleanUsername} LIMIT 1`) as any[];
        if (existing.length > 0) {
          cid = existing[0].id;
        } else {
          // Insert new creator (Note: creators table has no 'status' column)
          const inserted = await db.execute(sql`
            INSERT INTO creators (username, link_account, added_by)
            VALUES (${row.username.trim()}, ${'https://www.tiktok.com/@' + row.username.trim()}, ${picId || null})
            ON CONFLICT (lower(username)) DO UPDATE SET link_account = EXCLUDED.link_account
            RETURNING id
          `) as any[];
          cid = inserted[0]?.id;
        }
      }
      
      if (!cid) {
        errors.push({ username: row.username, error: 'Kreator gagal dibuat/ditemukan di database' });
        continue;
      }
      
      if (row.status === 'duplicate_campaign' && row.action === 'skip') {
        successCount++;
        continue;
      }
      
      // Resolve values supporting multiple property conventions
      const rowFollowers = Number(row.followers) || 0;
      const rowGmv = Number(row.gmv_30_days ?? row.gmv_30d) || 0;
      const rowGmvVid = Number(row.gmv_30_days_video ?? row.gmv_30d_video) || 0;
      const rowGmvLive = Number(row.gmv_30_days_live ?? row.gmv_30d_live) || 0;
      const rowRatecard = Number(row.rate_card ?? row.ratecard) || 0;

      // Check existing snapshot
      const snapRows = await db.execute(sql`SELECT id, campaign_id, followers, gmv_30d, gmv_30d_video, gmv_30d_live, ratecard, level FROM creator_snapshots WHERE creator_id = ${cid} AND (campaign_id IS NULL OR campaign_id = ${campaignId}) ORDER BY (CASE WHEN campaign_id = ${campaignId} THEN 0 ELSE 1 END) ASC, tanggal_update DESC NULLS LAST, id DESC`) as any[];
      const lastSnap: any = {};
      for (const s of snapRows) {
        if (!lastSnap.followers && Number(s.followers) > 0) lastSnap.followers = Number(s.followers);
        if (!lastSnap.gmv_30d && Number(s.gmv_30d) > 0) lastSnap.gmv_30d = Number(s.gmv_30d);
        if (!lastSnap.gmv_30d_video && Number(s.gmv_30d_video) > 0) lastSnap.gmv_30d_video = Number(s.gmv_30d_video);
        if (!lastSnap.gmv_30d_live && Number(s.gmv_30d_live) > 0) lastSnap.gmv_30d_live = Number(s.gmv_30d_live);
        if (!lastSnap.ratecard && Number(s.ratecard) > 0) lastSnap.ratecard = Number(s.ratecard);
        if ((lastSnap.level === undefined || lastSnap.level === null) && s.level !== null && s.level !== undefined) lastSnap.level = Number(s.level);
      }
      const newFollowers = rowFollowers || (lastSnap?.followers || 0);
      const newGmv = rowGmv || (lastSnap?.gmv_30d || 0);
      const newGmvVid = rowGmvVid || (lastSnap?.gmv_30d_video || 0);
      const newGmvLive = rowGmvLive || (lastSnap?.gmv_30d_live || 0);
      const newRateCard = rowRatecard || (lastSnap?.ratecard || 0);
      const newLevel = row.level !== undefined && row.level !== null && Number(row.level) > 0 ? Number(row.level) : (lastSnap?.level ?? null);
      const effectiveTier = newFollowers >= 1000000 ? 'Mega' : newFollowers >= 100000 ? 'Macro' : newFollowers >= 10000 ? 'Micro' : 'Nano';
      const existingCampSnap = snapRows.find((s: any) => Number(s.campaign_id) === Number(campaignId));
      if (existingCampSnap) {
        await db.execute(sql`UPDATE creator_snapshots SET followers = ${newFollowers}, gmv_30d = ${newGmv}, gmv_30d_video = ${newGmvVid}, gmv_30d_live = ${newGmvLive}, ratecard = ${newRateCard}, tier = ${effectiveTier}, level = ${newLevel}, tanggal_update = CURRENT_DATE, updated_by = ${picName || 'System'} WHERE id = ${existingCampSnap.id}`);
      }
      
      // Insert snapshot if changed or no existing snapshot
      if (!existingCampSnap) {
        // insert campaign-scoped snapshot
        await db.execute(sql`
          INSERT INTO creator_snapshots (creator_id, campaign_id, followers, gmv_30d, gmv_30d_video, gmv_30d_live, ratecard, tier, level, tanggal_update, updated_by)
          VALUES (${cid}, ${campaignId}, ${newFollowers}, ${newGmv}, ${newGmvVid}, ${newGmvLive}, ${newRateCard}, ${effectiveTier}, ${newLevel}, CURRENT_DATE, ${picName || 'System'})
        `);
      }
      
      // Update phone contact
      if (row.no_wa && row.no_wa.trim()) {
        const noWa = row.no_wa.trim();
        const activeContacts = await db.execute(sql`SELECT id, nomor FROM creator_contacts WHERE creator_id = ${cid} AND status = 'aktif'`) as any[];
        const activeContact = activeContacts[0];
        if (!activeContact || activeContact.nomor !== noWa) {
          const today = new Date().toISOString().split('T')[0];
          if (activeContact) {
            await db.execute(sql`UPDATE creator_contacts SET status = 'arsip', tanggal_diganti = ${today} WHERE id = ${activeContact.id}`);
          }
          const archived = await db.execute(sql`SELECT id FROM creator_contacts WHERE creator_id = ${cid} AND nomor = ${noWa} LIMIT 1`) as any[];
          if (archived.length > 0) {
            await db.execute(sql`UPDATE creator_contacts SET status = 'aktif', tanggal_mulai = ${today}, tanggal_diganti = NULL WHERE id = ${archived[0].id}`);
          } else {
            await db.execute(sql`INSERT INTO creator_contacts (creator_id, nomor, status, tanggal_mulai) VALUES (${cid}, ${noWa}, 'aktif', ${today})`);
          }
        }
      }
      
      // Upsert campaign_creator
      const updateData = {
        tier: effectiveTier || row.tier || 'Nano',
        price: rowRatecard,
        qty_vt: Number(row.qty_vt) || 0,
        qty_live: Number(row.qty_live) || 0,
        content_type: row.content_type || 'Video',
        pic_assist: picName || '-'
      };
      
      if (row.status === 'duplicate_campaign' && row.action === 'update') {
        await db.execute(sql`
          UPDATE campaign_creators SET
            tier = ${updateData.tier}, price = ${updateData.price}, qty_vt = ${updateData.qty_vt},\
            qty_live = ${updateData.qty_live}, content_type = ${updateData.content_type},\
            pic_assist = ${updateData.pic_assist}
          WHERE campaign_id = ${campaignId} AND creator_id = ${cid}
        `);
      } else {
        // Check if exists
        const existingCC = await db.execute(sql`SELECT id FROM campaign_creators WHERE campaign_id = ${campaignId} AND creator_id = ${cid} LIMIT 1`) as any[];
        if (existingCC.length > 0) {
          await db.execute(sql`
            UPDATE campaign_creators SET
              tier = ${updateData.tier}, price = ${updateData.price}, qty_vt = ${updateData.qty_vt},\
              qty_live = ${updateData.qty_live}, content_type = ${updateData.content_type},\
              pic_assist = ${updateData.pic_assist}
            WHERE campaign_id = ${campaignId} AND creator_id = ${cid}
          `);
        } else {
          await db.execute(sql`
            INSERT INTO campaign_creators (
              campaign_id, creator_id, tier, price, qty_vt, qty_live, content_type,
              approval, pic_assist, status_bayar, client_approval, added_by
            ) VALUES (
              ${campaignId}, ${cid}, ${updateData.tier}, ${updateData.price}, ${updateData.qty_vt}, ${updateData.qty_live}, ${updateData.content_type},
              'pending', ${updateData.pic_assist}, 'belum', ${isClientApprovalRequired ? 'pending' : 'not_required'}, ${picId || null}
            )
          `);
        }
      }
      
      successCount++;
    } catch (err: any) {
      errors.push({ username: row.username, error: err.message });
    }
  }
  
  return { success: true, successCount, errors };
}

export async function batchUpdateCampaignCreatorsApprovalAction(creatorIds: number[], status: string, profileId?: string) {
  try {
    if (!creatorIds || creatorIds.length === 0) return { success: true };
    const now = new Date().toISOString();
    const pid = profileId ? sql`${profileId}::uuid` : sql`NULL`;
    if (status === 'approved') {
      await db.execute(sql`
        UPDATE campaign_creators 
        SET approval = ${status}, approved_by = ${pid}, approved_at = ${now}
        WHERE id IN ${sqlInList(creatorIds)}
      `);
    } else if (status === 'not_approved' || status === 'alternate') {
      await db.execute(sql`
        UPDATE campaign_creators 
        SET approval = ${status}, not_approved_by = ${pid}, not_approved_at = ${now}
        WHERE id IN ${sqlInList(creatorIds)}
      `);
    } else {
      await db.execute(sql`
        UPDATE campaign_creators 
        SET approval = ${status}
        WHERE id IN ${sqlInList(creatorIds)}
      `);
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function batchDeleteCampaignCreatorsAction(creatorIds: number[]) {
  try {
    if (!creatorIds || creatorIds.length === 0) return { success: true };
    await db.execute(sql`DELETE FROM campaign_creators WHERE id IN ${sqlInList(creatorIds)}`);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function deleteSingleDuplicateCampaignCreatorAction(deleteId: number, keepId?: number) {
  try {
    if (keepId) {
      await db.execute(sql`UPDATE videos SET campaign_creator_id = ${keepId} WHERE campaign_creator_id = ${deleteId}`);
    }
    await db.execute(sql`DELETE FROM campaign_creators WHERE id = ${deleteId}`);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

export async function fetchCampaignCreatorsForDocumentsAction(params: {
  campaignId: number;
  search?: string;
  approvalFilter?: string;
}) {
  try {
    const { campaignId, search, approvalFilter } = params;
    const conditions: any[] = [sql`cc.campaign_id = ${campaignId}`];

    if (approvalFilter && approvalFilter !== 'all') {
      conditions.push(sql`cc.approval = ${approvalFilter}`);
    }

    if (search && search.trim() !== '') {
      const cleanSearch = search.trim().replace(/^@+/, '').trim();
      if (cleanSearch !== '') {
        const s = `%${cleanSearch}%`;
        conditions.push(sql`(c.username ILIKE ${s} OR c.nama_lengkap ILIKE ${s} OR c.nama_asli ILIKE ${s})`);
      }
    }

    const rows = await db.execute(sql`
      SELECT 
        cc.id as cc_id,
        cc.campaign_id,
        cc.creator_id,
        cc.price,
        cc.qty_vt,
        cc.qty_live,
        cc.approval,
        cc.content_type,
        c.username,
        COALESCE(
          NULLIF(c.nama_lengkap, ''),
          NULLIF(c.nama_asli, ''),
          (
            SELECT ci.nama_ktp
            FROM creator_identities ci
            WHERE ci.creator_id = c.id AND ci.nama_ktp IS NOT NULL AND ci.nama_ktp != ''
            ORDER BY ci.is_primary DESC, ci.id DESC LIMIT 1
          ),
          (
            SELECT pi.nama_penerima
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.nama_penerima IS NOT NULL AND pi.nama_penerima != ''
            ORDER BY pi.id DESC LIMIT 1
          )
        ) as nama_lengkap,
        c.nama_asli,
        c.link_account,
        c.tiktok_uid,
        c.email,
        c.npwp,
        c.tempat_lahir,
        c.tanggal_lahir,
        COALESCE(c.status_binding, 'Non-Binding') as status_binding,
        COALESCE(
          (
            SELECT ct.nomor 
            FROM creator_contacts ct 
            WHERE ct.creator_id = c.id AND ct.status = 'aktif' AND ct.nomor IS NOT NULL AND ct.nomor != ''
            ORDER BY ct.id DESC LIMIT 1
          ),
          (
            SELECT cpc.nomor_wa
            FROM creator_pic_contacts cpc
            WHERE cpc.creator_id = c.id AND cpc.nomor_wa IS NOT NULL AND cpc.nomor_wa != ''
            ORDER BY cpc.is_primary DESC, cpc.id DESC LIMIT 1
          ),
          (
            SELECT pi.nomor_wa_dealing
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.nomor_wa_dealing IS NOT NULL AND pi.nomor_wa_dealing != ''
            ORDER BY pi.id DESC LIMIT 1
          ),
          NULLIF(c.nomor_wa_dealing, ''),
          NULLIF(c.no_whatsapp, '')
        ) as contact_nomor,
        COALESCE(
          (
            SELECT ci.nik 
            FROM creator_identities ci 
            WHERE ci.creator_id = c.id AND ci.nik IS NOT NULL AND ci.nik != ''
            ORDER BY ci.is_primary DESC, ci.id DESC LIMIT 1
          ),
          (
            SELECT pi.nik
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.nik IS NOT NULL AND pi.nik != ''
            ORDER BY pi.id DESC LIMIT 1
          ),
          NULLIF(c.nik, '')
        ) as nik_ktp,
        COALESCE(
          (
            SELECT ci.nama_ktp 
            FROM creator_identities ci 
            WHERE ci.creator_id = c.id AND ci.nama_ktp IS NOT NULL AND ci.nama_ktp != ''
            ORDER BY ci.is_primary DESC, ci.id DESC LIMIT 1
          ),
          (
            SELECT pi.nama_penerima
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.nama_penerima IS NOT NULL AND pi.nama_penerima != ''
            ORDER BY pi.id DESC LIMIT 1
          )
        ) as nama_ktp,
        COALESCE(
          (
            SELECT ci.alamat_ktp 
            FROM creator_identities ci 
            WHERE ci.creator_id = c.id AND ci.alamat_ktp IS NOT NULL AND ci.alamat_ktp != ''
            ORDER BY ci.is_primary DESC, ci.id DESC LIMIT 1
          ),
          (
            SELECT pi.alamat_ktp
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.alamat_ktp IS NOT NULL AND pi.alamat_ktp != ''
            ORDER BY pi.id DESC LIMIT 1
          ),
          NULLIF(c.alamat_ktp, '')
        ) as alamat_ktp,
        COALESCE(
          (
            SELECT cb.bank_name
            FROM creator_bank_accounts cb 
            WHERE cb.creator_id = c.id AND cb.bank_name IS NOT NULL AND cb.bank_name != ''
            ORDER BY cb.is_primary DESC, cb.id ASC LIMIT 1
          ),
          (
            SELECT pi.metode_pembayaran
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.metode_pembayaran IS NOT NULL AND pi.metode_pembayaran != ''
            ORDER BY pi.id DESC LIMIT 1
          )
        ) as bank_name,
        COALESCE(
          (
            SELECT cb.account_number
            FROM creator_bank_accounts cb 
            WHERE cb.creator_id = c.id AND cb.account_number IS NOT NULL AND cb.account_number != ''
            ORDER BY cb.is_primary DESC, cb.id ASC LIMIT 1
          ),
          (
            SELECT pi.nomor_rekening
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.nomor_rekening IS NOT NULL AND pi.nomor_rekening != ''
            ORDER BY pi.id DESC LIMIT 1
          )
        ) as account_number,
        COALESCE(
          (
            SELECT cb.account_holder
            FROM creator_bank_accounts cb 
            WHERE cb.creator_id = c.id AND cb.account_holder IS NOT NULL AND cb.account_holder != ''
            ORDER BY cb.is_primary DESC, cb.id ASC LIMIT 1
          ),
          (
            SELECT pi.nama_penerima
            FROM payment_items pi
            JOIN campaign_creators cc2 ON pi.campaign_creator_id = cc2.id
            WHERE cc2.creator_id = c.id AND pi.nama_penerima IS NOT NULL AND pi.nama_penerima != ''
            ORDER BY pi.id DESC LIMIT 1
          )
        ) as account_holder,
        COALESCE(
          (
            SELECT cab.alamat_jalan || ', ' || cab.kecamatan || ', ' || cab.kota || ', ' || cab.provinsi || ' ' || COALESCE(cab.kodepos, '')
            FROM creator_address_book cab 
            WHERE cab.creator_id = c.id 
            ORDER BY cab.is_primary DESC, cab.id DESC LIMIT 1
          ),
          NULLIF(c.alamat_jalan, ''),
          NULLIF(c.alamat_penerima, '')
        ) as alamat_domisili
      FROM campaign_creators cc
      JOIN creators c ON cc.creator_id = c.id
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY cc.id DESC
      LIMIT 300
    `) as any[];

    return { success: true, data: rows || [] };
  } catch (err: any) {
    console.error('fetchCampaignCreatorsForDocumentsAction error:', err);
    return { success: false, error: err.message, data: [] };
  }
}

