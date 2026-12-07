export type WinningProductTab = 'gmv' | 'views' | 'er' | 'itemsSold' | 'gpm' | 'vt';

export interface WinningProductVideoItem {
  id: any;
  content_uid: string;
  link_video: string;
  views: number;
  likes: number;
  er: number;
  gmv: number;
  itemsSold: number;
  gpm: number;
  concept_no: string | null;
  concept_title: string | null;
  post_time: any;
}

export interface WinningProductCreatorItem {
  username: string;
  tier: string;
  gmv: number;
  itemsSold: number;
  totalVt: number;
  totalViews: number;
  totalLikes: number;
  likeEr: number;
  gpm: number;
  videos: WinningProductVideoItem[];
}

export interface WinningProductItem {
  id: any;
  product_id: string;
  nama_produk: string;
  total_gmv: number;
  items_sold: number;
  total_creators: number;
  total_vt: number;
  total_views: number;
  total_likes: number;
  like_er: number;
  gpm: number;
  creators: WinningProductCreatorItem[];
}

export interface CalculateWinningProductsInput {
  skus: any[];
  salesData: any[];
  organicVideos: any[];
  concepts: any[];
  creatorInfoMap: Map<string, { username: string; tier: string; approval: string }>;
  creatorDbVideosMap: Map<string, any[]>;
  aliasToPrimaryMap: Map<string, string>;
}

/**
 * Menghitung agregasi performa Winning Products sampai level kreator & video VT
 * secara seragam untuk halaman Internal Performa dan Portal Klien.
 */
export function calculateWinningProducts({
  skus,
  salesData,
  organicVideos,
  concepts,
  creatorInfoMap,
  creatorDbVideosMap,
  aliasToPrimaryMap,
}: CalculateWinningProductsInput): WinningProductItem[] {
  const conceptsMapByNo = new Map<string, any>();
  (concepts || []).forEach((c: any) => {
    const cNo = String(c.no_konsep || '').trim();
    if (cNo) conceptsMapByNo.set(cNo, c);
  });

  const existingSkuProductIds = new Set(
    (skus || []).map((s: any) => String(s.product_id || '').trim()).filter(Boolean)
  );
  const allSkusToCalculate = [...(skus || [])];

  const appendExtraProduct = (rawPid: unknown) => {
    const pId = String(rawPid || '').trim();
    if (pId && !existingSkuProductIds.has(pId)) {
      existingSkuProductIds.add(pId);
      allSkusToCalculate.push({
        id: -Math.abs(Number(pId) || 999),
        product_id: pId,
        nama_produk: `Produk ${pId}`,
      });
    }
  };

  (salesData || []).forEach((s: any) => appendExtraProduct(s.product_id));
  (organicVideos || []).forEach((ov: any) => appendExtraProduct(ov.product_id));

  const results: WinningProductItem[] = allSkusToCalculate.map((sku: any) => {
    const pId = String(sku.product_id || '').trim();
    const skuDbId = sku.id;
    const namaProduk = sku.nama_produk || `Produk ${pId}`;

    const creatorSales = new Map<
      string,
      {
        gmv: number;
        itemsSold: number;
        uidGmv: Map<string, number>;
        uidItemsSold: Map<string, number>;
        uidDates: Map<string, any>;
        uidLive: Set<string>;
      }
    >();
    let prodTotalGmv = 0;
    let prodItemsSold = 0;

    (salesData || []).forEach((s: any) => {
      if (String(s.product_id || '').trim() !== pId) return;
      const gmv = Number(s.gmv || 0);
      const qty = Number(s.quantity || 0);
      const isLiveSale = String(s.content_type || '').toLowerCase().includes('live');
      prodTotalGmv += gmv;
      prodItemsSold += qty;

      const rawU = (s.creator_username || '').toLowerCase().trim();
      const u = aliasToPrimaryMap.get(rawU) || rawU;
      if (!u) return;

      if (!creatorSales.has(u)) {
        creatorSales.set(u, {
          gmv: 0,
          itemsSold: 0,
          uidGmv: new Map(),
          uidItemsSold: new Map(),
          uidDates: new Map(),
          uidLive: new Set(),
        });
      }
      const cs = creatorSales.get(u)!;
      cs.gmv += gmv;
      cs.itemsSold += qty;

      const uid = String(s.content_uid || '').replace(/^video_/, '').trim();
      if (uid && uid !== '-' && uid !== '0') {
        cs.uidGmv.set(uid, (cs.uidGmv.get(uid) || 0) + gmv);
        cs.uidItemsSold.set(uid, (cs.uidItemsSold.get(uid) || 0) + qty);
        if (s.tanggal && !cs.uidDates.has(uid)) cs.uidDates.set(uid, s.tanggal);
        if (isLiveSale) cs.uidLive.add(uid);
      }
    });

    const creatorOrganicVideos = new Map<string, Map<string, any>>();
    (organicVideos || []).forEach((ov: any) => {
      if (String(ov.product_id || '').trim() !== pId) return;
      const isLive = String(ov.content_type || '').toLowerCase().includes('live');
      if (isLive) return;

      const uid = String(ov.content_uid || '').replace(/^video_/, '').trim();
      if (!uid) return;

      const rawU = (ov.creator_username || '').toLowerCase().trim();
      const u = aliasToPrimaryMap.get(rawU) || rawU;
      if (!u) return;

      if (!creatorOrganicVideos.has(u)) {
        creatorOrganicVideos.set(u, new Map());
      }
      const uVids = creatorOrganicVideos.get(u)!;
      const views = Number(ov.video_views || 0);
      const likes = Number(ov.video_likes || 0);

      if (!uVids.has(uid)) {
        uVids.set(uid, {
          content_uid: uid,
          views,
          likes,
          post_time: ov.post_time,
        });
      } else {
        const cur = uVids.get(uid)!;
        cur.views = Math.max(cur.views, views);
        cur.likes = Math.max(cur.likes, likes);
        if (!cur.post_time && ov.post_time) cur.post_time = ov.post_time;
      }
    });

    const allProductUsernames = new Set<string>([
      ...creatorSales.keys(),
      ...creatorOrganicVideos.keys(),
    ]);

    for (const [u, dbVids] of creatorDbVideosMap.entries()) {
      const hasThisSku = dbVids.some((v: any) => v.sku_id === skuDbId);
      if (hasThisSku) allProductUsernames.add(u);
    }

    const creatorsList: WinningProductCreatorItem[] = [];
    let prodTotalVt = 0;
    let prodTotalViews = 0;
    let prodTotalLikes = 0;

    for (const u of allProductUsernames) {
      const cInfo = creatorInfoMap.get(u) || { username: u, tier: 'Nano', approval: 'approved' };
      const cSale = creatorSales.get(u) || {
        gmv: 0,
        itemsSold: 0,
        uidGmv: new Map<string, number>(),
        uidItemsSold: new Map<string, number>(),
        uidDates: new Map<string, any>(),
        uidLive: new Set<string>(),
      };
      const orgVids = creatorOrganicVideos.get(u) || new Map<string, any>();
      const dbVids = (creatorDbVideosMap.get(u) || []).filter((v: any) => {
        if (v.sku_id && v.sku_id === skuDbId) return true;
        const uid = String(v.content_uid || v.link_video?.match(/video\/(\d+)/i)?.[1] || '').replace(/^video_/, '').trim();
        return Boolean(uid && (orgVids.has(uid) || (cSale.uidGmv.has(uid) && !cSale.uidLive.has(uid))));
      });

      const videoMap = new Map<string, WinningProductVideoItem>();

      for (const [uid, ov] of orgVids.entries()) {
        const vidGmv = cSale.uidGmv.get(uid) || 0;
        const vidSold = cSale.uidItemsSold.get(uid) || 0;
        const gpm = ov.views > 0 ? (vidGmv / ov.views) * 1000 : 0;
        const er = ov.views > 0 ? (ov.likes / ov.views) * 100 : 0;

        const matchedDbVid = dbVids.find((dv: any) => {
          const dvUid = String(dv.content_uid || dv.link_video?.match(/video\/(\d+)/i)?.[1] || '').replace(/^video_/, '').trim();
          return dvUid === uid;
        });
        const cNo = matchedDbVid?.concept ? String(matchedDbVid.concept) : null;
        const conceptObj = cNo ? conceptsMapByNo.get(cNo) : null;

        videoMap.set(uid, {
          id: matchedDbVid?.id || `org_${uid}`,
          content_uid: uid,
          link_video: matchedDbVid?.link_video || `https://www.tiktok.com/@${cInfo.username}/video/${uid}`,
          views: ov.views,
          likes: ov.likes,
          er: Number(er.toFixed(2)),
          itemsSold: vidSold,
          gmv: vidGmv,
          gpm: Math.round(gpm),
          concept_no: cNo,
          concept_title: conceptObj?.judul_konsep || null,
          post_time: ov.post_time || matchedDbVid?.created_at || null,
        });
      }

      for (const dv of dbVids) {
        const uid = String(dv.content_uid || dv.link_video?.match(/video\/(\d+)/i)?.[1] || '').replace(/^video_/, '').trim();
        const key = uid || `db_${dv.id}`;
        if (!videoMap.has(key)) {
          const vidGmv = uid ? (cSale.uidGmv.get(uid) || 0) : 0;
          const vidSold = uid ? (cSale.uidItemsSold.get(uid) || 0) : 0;
          const fbViews = Number(dv.scraped_views || 0);
          const fbLikes = Number(dv.scraped_likes || 0);
          const fbEr = fbViews > 0 ? Number(((fbLikes / fbViews) * 100).toFixed(2)) : 0;
          const fbGpm = fbViews > 0 ? Math.round((vidGmv / fbViews) * 1000) : 0;
          const cNo = dv.concept ? String(dv.concept) : null;
          const conceptObj = cNo ? conceptsMapByNo.get(cNo) : null;

          videoMap.set(key, {
            id: dv.id,
            content_uid: uid,
            link_video: dv.link_video || (uid ? `https://www.tiktok.com/@${cInfo.username}/video/${uid}` : ''),
            views: fbViews,
            likes: fbLikes,
            er: fbEr,
            itemsSold: vidSold,
            gmv: vidGmv,
            gpm: fbGpm,
            concept_no: cNo,
            concept_title: conceptObj?.judul_konsep || null,
            post_time: dv.scraped_post_time || dv.created_at || null,
          });
        }
      }

      // Fallback untuk transaksi sales video yang videonya belum masuk CustomReport (delay report 2 hari)
      for (const [uid, vidGmv] of cSale.uidGmv.entries()) {
        if (!uid || cSale.uidLive.has(uid) || videoMap.has(uid)) continue;
        const vidSold = cSale.uidItemsSold.get(uid) || 0;
        const matchedDbVid = (creatorDbVideosMap.get(u) || []).find((dv: any) => {
          const dvUid = String(dv.content_uid || dv.link_video?.match(/video\/(\d+)/i)?.[1] || '').replace(/^video_/, '').trim();
          return dvUid === uid;
        });
        const cNo = matchedDbVid?.concept ? String(matchedDbVid.concept) : null;
        const conceptObj = cNo ? conceptsMapByNo.get(cNo) : null;

        videoMap.set(uid, {
          id: matchedDbVid?.id || `sale_${uid}`,
          content_uid: uid,
          link_video: matchedDbVid?.link_video || `https://www.tiktok.com/@${cInfo.username}/video/${uid}`,
          views: 0,
          likes: 0,
          er: 0,
          itemsSold: vidSold,
          gmv: vidGmv,
          gpm: 0,
          concept_no: cNo,
          concept_title: conceptObj?.judul_konsep || null,
          post_time: matchedDbVid?.created_at || cSale.uidDates.get(uid) || null,
        });
      }

      const cVideos = Array.from(videoMap.values()).sort((a, b) => (b.gmv - a.gmv) || (b.views - a.views) || (b.itemsSold - a.itemsSold));
      const cViews = cVideos.reduce((sum, v) => sum + (v.views || 0), 0);
      const cLikes = cVideos.reduce((sum, v) => sum + (v.likes || 0), 0);
      const cLikeEr = cViews > 0 ? Number(((cLikes / cViews) * 100).toFixed(2)) : 0;
      const cGpm = cViews > 0 ? Math.round((cSale.gmv / cViews) * 1000) : 0;

      prodTotalViews += cViews;
      prodTotalLikes += cLikes;
      prodTotalVt += cVideos.length;

      creatorsList.push({
        username: cInfo.username,
        tier: cInfo.tier,
        gmv: cSale.gmv,
        itemsSold: cSale.itemsSold,
        totalVt: cVideos.length,
        totalViews: cViews,
        totalLikes: cLikes,
        likeEr: cLikeEr,
        gpm: cGpm,
        videos: cVideos,
      });
    }

    creatorsList.sort((a, b) => (b.gmv - a.gmv) || (b.totalViews - a.totalViews));

    const prodLikeEr = prodTotalViews > 0 ? Number(((prodTotalLikes / prodTotalViews) * 100).toFixed(2)) : 0;
    const prodGpm = prodTotalViews > 0 ? Math.round((prodTotalGmv / prodTotalViews) * 1000) : 0;

    return {
      id: sku.id,
      product_id: pId,
      nama_produk: namaProduk,
      total_gmv: prodTotalGmv,
      items_sold: prodItemsSold,
      total_creators: creatorsList.length,
      total_vt: prodTotalVt,
      total_views: prodTotalViews,
      total_likes: prodTotalLikes,
      like_er: prodLikeEr,
      gpm: prodGpm,
      creators: creatorsList,
    };
  });

  results.sort((a, b) => (b.total_gmv - a.total_gmv) || (b.items_sold - a.items_sold));
  return results;
}

export function getWinningProductMetricValue(prod: any, tab: WinningProductTab): number {
  switch (tab) {
    case 'views': return Number(prod?.total_views || 0);
    case 'er': return Number(prod?.like_er || 0);
    case 'itemsSold': return Number(prod?.items_sold || 0);
    case 'gpm': return Number(prod?.gpm || 0);
    case 'vt': return Number(prod?.total_vt || 0);
    case 'gmv':
    default: return Number(prod?.total_gmv || 0);
  }
}

export function sortWinningProducts(products: any[], tab: WinningProductTab): any[] {
  return [...(products || [])].sort((a, b) => {
    const diff = getWinningProductMetricValue(b, tab) - getWinningProductMetricValue(a, tab);
    if (diff !== 0) return diff;
    return (Number(b.total_gmv || 0) - Number(a.total_gmv || 0))
      || (Number(b.total_views || 0) - Number(a.total_views || 0))
      || (Number(b.total_vt || 0) - Number(a.total_vt || 0));
  });
}

export function sortWinningProductCreators(creators: any[], tab: WinningProductTab): any[] {
  return [...(creators || [])].sort((a, b) => {
    let diff = 0;
    if (tab === 'views') diff = Number(b.totalViews || 0) - Number(a.totalViews || 0);
    else if (tab === 'er') diff = Number(b.likeEr || 0) - Number(a.likeEr || 0);
    else if (tab === 'itemsSold') diff = Number(b.itemsSold || 0) - Number(a.itemsSold || 0);
    else if (tab === 'gpm') diff = Number(b.gpm || 0) - Number(a.gpm || 0);
    else if (tab === 'vt') diff = Number(b.totalVt || 0) - Number(a.totalVt || 0);
    else diff = Number(b.gmv || 0) - Number(a.gmv || 0);
    if (diff !== 0) return diff;
    return (Number(b.gmv || 0) - Number(a.gmv || 0)) || (Number(b.totalViews || 0) - Number(a.totalViews || 0));
  });
}

export function sortWinningProductVideos(videos: any[], tab: WinningProductTab): any[] {
  return [...(videos || [])].sort((a, b) => {
    let diff = 0;
    if (tab === 'views' || tab === 'vt') diff = Number(b.views || 0) - Number(a.views || 0);
    else if (tab === 'er') diff = Number(b.er || 0) - Number(a.er || 0);
    else if (tab === 'itemsSold') diff = Number(b.itemsSold || 0) - Number(a.itemsSold || 0);
    else if (tab === 'gpm') diff = Number(b.gpm || 0) - Number(a.gpm || 0);
    else diff = Number(b.gmv || 0) - Number(a.gmv || 0);
    if (diff !== 0) return diff;
    return (Number(b.gmv || 0) - Number(a.gmv || 0))
      || (Number(b.views || 0) - Number(a.views || 0))
      || (Number(b.itemsSold || 0) - Number(a.itemsSold || 0));
  });
}
