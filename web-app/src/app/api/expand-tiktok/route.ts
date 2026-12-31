import { NextResponse } from 'next/server';
import type { Session } from 'next-auth';
import { sql } from 'drizzle-orm';
import { auth } from '@/auth';
import { db } from '@/db';

export const dynamic = 'force-dynamic';

// Domain link pendek yang resmi dipakai TikTok.
// PENTING: harus sinkron dengan isShortLink() di ImportVideoClient.tsx:54
// dan VideoClient.tsx:461 — kalau tidak, link dianggap valid di client
// lalu ditolak server (dan PIC melihat "Format URL tidak valid").
const SHORT_HOSTS = ['vt.tiktok.com', 'vm.tiktok.com', 't.tiktok.com'];

// UA browser. Tanpa ini fetch() mengirim UA bawaan Node ("undici"/"node"),
// yang paling gampang ditandai TikTok sebagai bot.
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// iPhone Safari UA membuat TikTok mengembalikan halaman SSR penuh beserta
// objek video (`stats`, `duration`, `createTime`, `statusCode`) tanpa harus lewat TikWM.
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const TIMEOUT_MS = 10_000;

// ============================================================
// RATE LIMIT
// ============================================================
// Setiap panggilan route ini = 1 request outbound ke TikTok dari IP
// server kita. Tanpa batas, route ini bisa dipakai bot untuk menembak
// TikTok terus-menerus.
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 300;

const hitLog = new Map<string, number[]>();

function checkRateLimit(key: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const timestamps = (hitLog.get(key) ?? []).filter(t => now - t < WINDOW_MS);

  if (timestamps.length >= MAX_REQUESTS_PER_WINDOW) {
    hitLog.set(key, timestamps);
    return { allowed: false, retryAfter: Math.ceil((WINDOW_MS - (now - timestamps[0])) / 1000) };
  }

  timestamps.push(now);
  hitLog.set(key, timestamps);

  // Bersihkan key yang sudah stale supaya Map tidak tumbuh terus.
  if (hitLog.size > 500) {
    for (const [k, v] of hitLog) {
      if (v.every(t => now - t >= WINDOW_MS)) hitLog.delete(k);
    }
  }

  return { allowed: true, retryAfter: 0 };
}

// ============================================================
// CACHE: short_url -> final_url
// ============================================================
// Redirect TikTok bersifat permanen, jadi sekali berhasil SELALU berhasil.
// Disimpan di tabel `tiktok_link_cache` (lihat migration
// 20260930090000_create_tiktok_link_cache.sql).
//
// Graceful degradation: kalau tabelnya belum ada (migration belum
// dijalankan), route ini tetap harus bisa dipakai. Semua akses cache
// dibungkus try/catch dan failure-nya diabaikan — fitur kembali ke
// resolusi langsung, hanya tanpa penghematan request.
//
// PENTING: hanya hasil BERHASIL yang disimpan. Kalau link yang gagal
// konversi ikut ter-cache, link itu tidak akan pernah dicoba lagi
// walau TikTok sudah bisaaccessed.
// ============================================================

type CachedLink = { final_url: string; video_id: string | null; creator_username: string | null };

async function readCache(shortUrl: string): Promise<CachedLink | null> {
  try {
    const rows = await db.execute(sql`
      SELECT final_url, video_id, creator_username
      FROM tiktok_link_cache
      WHERE short_url = ${shortUrl}
      LIMIT 1
    `);
    return (rows as unknown as CachedLink[])[0] ?? null;
  } catch (err) {
    // Belum ada di DB, atau DB sedang tidak terjangkau. Fallback ke resolusi langsung.
    return null;
  }
}

async function writeCache(shortUrl: string, finalUrl: string) {
  try {
    const videoId = finalUrl.match(/\/(?:video|photo)\/(\d+)/)?.[1] ?? null;
    const username = finalUrl.match(/tiktok\.com\/@([a-zA-Z0-9_.-]+)\//)?.[1]?.toLowerCase() ?? null;

    await db.execute(sql`
      INSERT INTO tiktok_link_cache (short_url, final_url, video_id, creator_username)
      VALUES (${shortUrl}, ${finalUrl}, ${videoId}, ${username})
      ON CONFLICT (short_url) DO UPDATE
        SET final_url = EXCLUDED.final_url,
            video_id = EXCLUDED.video_id,
            creator_username = EXCLUDED.creator_username
    `);
  } catch (err) {
    // Gagal menyimpan cache bukan error fatal — hasil resolusinya tetap
    // dikembalikan ke PIC. TAPI harus terlihat di log, kalau tidak kita
    // tidak akan pernah tahu cache-nya diam-diam kosong.
    console.error('[expand-tiktok] GAGAL simpan cache:', {
      shortUrl,
      pesan: (err as Error)?.message,
    });
  }
}

async function touchCache(shortUrl: string) {
  try {
    await db.execute(sql`
      UPDATE tiktok_link_cache
      SET hit_count = hit_count + 1, last_used_at = NOW()
      WHERE short_url = ${shortUrl}
    `);
  } catch (err) {
    console.error('[expand-tiktok] GAGAL update hit_count:', {
      shortUrl,
      pesan: (err as Error)?.message,
    });
  }
}

function isValidShortUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname.toLowerCase().endsWith('tiktok.com') && SHORT_HOSTS.includes(hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isValidTikTokUrl(url: string): boolean {
  try {
    const { hostname, protocol } = new URL(url);
    return (protocol === 'https:' || protocol === 'http:') && hostname.toLowerCase().endsWith('tiktok.com');
  } catch {
    return false;
  }
}

export interface TikTokAnchorProduct {
  id: string;
  title: string;
}

export interface TikTokPublicMetrics {
  username: string | null;
  authorUid?: string | null;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  collectCount?: number;
  durationSec: number;
  durationStr: string | null;
  postTime: string | null;
  anchorChecked?: boolean;
  anchorProducts?: TikTokAnchorProduct[];
}

function formatDurationSeconds(rawSec: unknown): { durationSec: number; durationStr: string | null } {
  const sec = Math.max(0, Math.round(Number(rawSec) || 0));
  if (sec <= 0) return { durationSec: 0, durationStr: null };
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return { durationSec: sec, durationStr: m > 0 ? `${h}h${m}min` : `${h}h` };
  if (m > 0) return { durationSec: sec, durationStr: s > 0 ? `${m}m${s}s` : `${m}m` };
  return { durationSec: sec, durationStr: `${s}s` };
}

function toIsoPostTime(rawCreateTime: unknown): string | null {
  const num = Number(rawCreateTime);
  if (!Number.isFinite(num) || num <= 0) return null;
  const ms = num > 1e12 ? num : num * 1000;
  const minTs = 1451606400000; // 2016-01-01
  const maxTs = Date.now() + 2 * 24 * 60 * 60 * 1000;
  if (ms < minTs || ms > maxTs) return null;
  const d = new Date(ms);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

// Kalau redirect TikTok sudah membawa username, tidak perlu panggil fallback scraper
// saat mode expand-only. Ini menghemat ~50% request outbound untuk batch besar.
const hasUsername = (url: string) => /tiktok\.com\/@([a-zA-Z0-9_.-]+)\//.test(url);
const hasVideoId = (url: string) => /\/(?:video|photo)\/(\d+)/.test(url);

const TIKWM_MIN_INTERVAL_MS = 1200;
let tikwmChain: Promise<void> = Promise.resolve();
let lastTikwmCallAt = 0;

function runInTikwmQueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = tikwmChain.then(async () => {
    const elapsed = Date.now() - lastTikwmCallAt;
    if (elapsed < TIKWM_MIN_INTERVAL_MS) {
      await new Promise(resolve => setTimeout(resolve, TIKWM_MIN_INTERVAL_MS - elapsed));
    }
    try {
      return await fn();
    } finally {
      lastTikwmCallAt = Date.now();
    }
  });
  tikwmChain = next.then(() => undefined, () => undefined);
  return next;
}

async function fetchVideoMetadataFromTikwm(
  url: string
): Promise<{ metrics: TikTokPublicMetrics | null; error?: string; rateLimited?: boolean }> {
  return runInTikwmQueue(async () => {
    const callOnce = async (): Promise<{ metrics: TikTokPublicMetrics | null; error?: string; rateLimited?: boolean }> => {
      try {
        const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`;
        const res = await fetch(apiUrl, {
          headers: { 'User-Agent': UA },
          signal: AbortSignal.timeout(10_000),
          cache: 'no-store',
        });
        if (!res.ok) {
          return {
            metrics: null,
            error: `TikWM HTTP ${res.status}`,
            rateLimited: res.status === 429,
          };
        }
        const json = await res.json();
        const d = json?.data;
        if (!d || typeof d !== 'object') {
          const tikwmMsg = typeof json?.msg === 'string' && json.msg.trim() ? json.msg.trim() : null;
          const codeStr = json?.code !== undefined ? `code=${json.code}` : 'tanpa data';
          const isLimit = Boolean(tikwmMsg && /limit|second|too fast|frequent/i.test(tikwmMsg));
          return {
            metrics: null,
            error: tikwmMsg ? `TikWM: ${tikwmMsg}` : `TikWM gagal (${codeStr})`,
            rateLimited: isLimit,
          };
        }

        const uniqueId = d?.author?.unique_id;
        const username = uniqueId && typeof uniqueId === 'string' ? uniqueId.toLowerCase().trim() : null;
        const { durationSec, durationStr } = formatDurationSeconds(d.duration);

        return {
          metrics: {
            username,
            views: Math.max(0, Math.round(Number(d.play_count) || 0)),
            likes: Math.max(0, Math.round(Number(d.digg_count) || 0)),
            comments: Math.max(0, Math.round(Number(d.comment_count) || 0)),
            shares: Math.max(0, Math.round(Number(d.share_count) || 0)),
            durationSec,
            durationStr,
            postTime: toIsoPostTime(d.create_time),
          },
        };
      } catch (err: any) {
        console.error('[expand-tiktok] TikWM fallback failed:', err);
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        return {
          metrics: null,
          error: isTimeout ? 'TikWM timeout (>10 dtk)' : `TikWM error: ${err?.message || 'gagal koneksi'}`,
          rateLimited: isTimeout,
        };
      }
    };

    const first = await callOnce();
    if (first.metrics || !first.rateLimited) {
      return first;
    }

    // Jika TikWM masih kena limit 1 req/sec, tunggu 1.35 detik dalam mutex lalu retry 1x
    await new Promise(resolve => setTimeout(resolve, 1350));
    lastTikwmCallAt = Date.now();
    return callOnce();
  });
}

async function fetchTikTokHtmlMetadata(
  url: string,
  targetContentId?: string
): Promise<{ metrics: TikTokPublicMetrics | null; error?: string; permanentUnavailable?: boolean }> {
  try {
    // Kirim hanya User-Agent iPhone Safari agar TikTok membalas SSR payload lengkap (~400 KB)
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': IPHONE_UA,
      },
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });

    if (!res.ok) {
      return { metrics: null, error: `TikTok HTTP ${res.status}` };
    }

    const html = await res.text();
    if (!html || !html.trim()) {
      return { metrics: null, error: 'TikTok HTML: respons kosong' };
    }

    // 1. Jalur utama presisi tinggi: parse <script id="api-data" type="application/json">
    // Dari tes produksi VPS (31 Des 2026), TikTok Mobile SSR selalu menyertakan itemStruct
    // beserta `anchors[]` (type 35 -> extra[] berisi `id` product_id + `keyword` nama produk).
    const apiDataMatch = html.match(/<script id="api-data" type="application\/json">([\s\S]*?)<\/script>/);
    if (apiDataMatch?.[1]) {
      try {
        const apiData = JSON.parse(apiDataMatch[1]);
        const item =
          apiData?.videoDetail?.itemInfo?.itemStruct ||
          apiData?.itemDetail?.itemInfo?.itemStruct ||
          null;
        if (item && typeof item === 'object') {
          const stats = item.stats || item.statsV2 || {};
          const views = Math.max(0, Math.round(Number(stats.playCount) || 0));
          const likes = Math.max(0, Math.round(Number(stats.diggCount) || 0));
          const comments = Math.max(0, Math.round(Number(stats.commentCount) || 0));
          const shares = Math.max(0, Math.round(Number(stats.shareCount) || 0));
          const collectCount = Math.max(0, Math.round(Number(stats.collectCount) || 0));
          const rawDur = item.video?.duration ?? item.duration ?? 0;
          const rawCt = item.createTime ?? 0;
          const username =
            typeof item.author?.uniqueId === 'string' && item.author.uniqueId.trim()
              ? item.author.uniqueId.toLowerCase().trim()
              : null;
          const rawAuthorId = item.author?.id ? String(item.author.id).trim() : '';
          const authorUid = /^\d{10,24}$/.test(rawAuthorId) ? rawAuthorId : null;

          // Ekstrak seluruh product_id keranjang kuning (TikTok Shop anchor) tanpa duplikat
          const anchorMap = new Map<string, TikTokAnchorProduct>();
          const rawAnchors = Array.isArray(item.anchors) ? item.anchors : [];
          for (const anc of rawAnchors) {
            if (!anc || typeof anc !== 'object') continue;
            // Format A: anchor.type === 35 dengan extra berisi JSON string array produk
            if (anc.extra) {
              let parsedExtra: any = anc.extra;
              if (typeof anc.extra === 'string') {
                try {
                  parsedExtra = JSON.parse(anc.extra);
                } catch {
                  parsedExtra = null;
                }
              }
              if (Array.isArray(parsedExtra)) {
                for (const ex of parsedExtra) {
                  const rawId = ex?.id ? String(ex.id).trim() : '';
                  if (/^\d{15,22}$/.test(rawId) && !anchorMap.has(rawId)) {
                    const title = String(ex?.keyword || ex?.title || rawId).trim();
                    anchorMap.set(rawId, { id: rawId, title });
                  }
                }
              }
            }
            // Format B: anchor.type === 33 langsung membawa id product_id
            const directId = anc.id ? String(anc.id).trim() : '';
            if (/^\d{15,22}$/.test(directId) && !anchorMap.has(directId)) {
              const title = String(anc.keyword || anc.title || directId).trim();
              anchorMap.set(directId, { id: directId, title });
            }
          }

          if (views > 0 || likes > 0 || Number(rawCt) > 0 || item.stats) {
            const { durationSec, durationStr } = formatDurationSeconds(rawDur);
            return {
              metrics: {
                username,
                authorUid,
                views,
                likes,
                comments,
                shares,
                collectCount,
                durationSec,
                durationStr,
                postTime: toIsoPostTime(rawCt),
                anchorChecked: true,
                anchorProducts: Array.from(anchorMap.values()),
              },
            };
          }
        }
      } catch {
        // Fallback ke regex parsing di bawah jika JSON api-data tidak valid
      }
    }

    // 2. Fallback regex jika struktur <script id="api-data"> tidak ditemukan
    // Bidik blok JSON item milik videoId target agar tidak tertukar video rekomendasi lain di halaman
    let itemBlock = html;
    if (targetContentId) {
      const exactIdx = html.indexOf(`"id":"${targetContentId}","desc":`);
      const idIdx = exactIdx !== -1 ? exactIdx : html.indexOf(`"id":"${targetContentId}"`);
      if (idIdx !== -1) {
        itemBlock = html.slice(idIdx, idIdx + 14_000);
      }
    }

    const uMatch =
      itemBlock.match(/"author":\{"id":[^}]*?"uniqueId":"([^"]+)"/) ||
      itemBlock.match(/"uniqueId":"([^"]+)"/);
    const username = uMatch?.[1] ? uMatch[1].toLowerCase().trim() : null;

    const statsBlock =
      itemBlock.match(/"stats":(\{[^}]*"playCount":\d+[^}]*\})/)?.[1] || itemBlock;
    const readStatsNum = (key: string) => {
      const m = statsBlock.match(new RegExp(`"${key}"\\s*:\\s*"?(\\d+)"?`));
      return m?.[1] ? Number(m[1]) : 0;
    };

    const views = readStatsNum('playCount');
    const likes = readStatsNum('diggCount');
    const comments = readStatsNum('commentCount');
    const shares = readStatsNum('shareCount');
    const hasStatsObject = /"stats":\{[^}]*"playCount":\d+/.test(itemBlock);

    const durMatch = itemBlock.match(/"video":\{[^}]{0,600}"duration":(\d+)/) || itemBlock.match(/"duration":(\d+)/);
    const rawDuration = durMatch?.[1] ? Number(durMatch[1]) : 0;
    const ctMatch = itemBlock.match(/"createTime":"?(\d+)"?/);
    const rawCreateTime = ctMatch?.[1] ? Number(ctMatch[1]) : 0;

    if (!hasStatsObject && views === 0 && likes === 0 && rawCreateTime === 0) {
      const scMatch = html.match(/"statusCode":(10\d+)/);
      const statusCode = scMatch?.[1];
      if (statusCode === '10204') {
        return {
          metrics: null,
          error: 'Video tidak tersedia / sudah dihapus di TikTok (kode 10204)',
          permanentUnavailable: true,
        };
      }
      if (statusCode === '10222' || statusCode === '10216' || statusCode === '10217') {
        return {
          metrics: null,
          error: `Video private / dibatasi kreator di TikTok (kode ${statusCode})`,
          permanentUnavailable: true,
        };
      }
      if (statusCode === '10202') {
        return {
          metrics: null,
          error: 'Video / akun tidak ditemukan di TikTok (kode 10202)',
          permanentUnavailable: true,
        };
      }

      const lower = html.toLowerCase();
      if (lower.includes('captcha') || lower.includes('verify-center')) {
        return { metrics: null, error: 'TikTok HTML: terblokir CAPTCHA' };
      }
      if (html.length < 10_000) {
        return { metrics: null, error: `TikTok HTML: halaman JS-shell (${html.length} byte)` };
      }
      return { metrics: null, error: 'TikTok HTML: metadata tidak ditemukan (video private/dihapus)' };
    }

    const { durationSec, durationStr } = formatDurationSeconds(rawDuration);
    return {
      metrics: {
        username,
        views,
        likes,
        comments,
        shares,
        durationSec,
        durationStr,
        postTime: toIsoPostTime(rawCreateTime),
      },
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      metrics: null,
      error: isTimeout ? 'TikTok HTML timeout (>8 dtk)' : `TikTok HTML error: ${err?.message || 'gagal koneksi'}`,
    };
  }
}

// Hop pertama vt.tiktok.com biasanya SUDAH langsung menunjuk ke URL video
// (terverifikasi 30 Sep 2026). Jadi kita baca header `Location` dan berhenti
// begitu dapat username + video ID.
//
// Kenapa bukan `redirect: 'follow'`?
//   - 'follow' = request kedua ke halaman video sungguhan (mahal, bisa kena login wall)
//   - 'follow' membuat response.url = halaman akhir, yang bisa kehilangan username
//   - 'manual' = 1 request, jawaban persis dari Location, seperti `curl -I`
const MAX_HOPS = 3;

async function resolveShortUrl(startUrl: string): Promise<string> {
  let current = startUrl;

  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const res = await fetch(current, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'User-Agent': UA, 'Accept': '*/*' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });

    const location = res.headers.get('location');

    // Tidak ada header Location berarti tidak ada redirect: ini URL final.
    if (!location) {
      return res.url && res.url !== current ? res.url : current;
    }

    // new URL(location, current) menangani redirect relatif.
    const next = new URL(location, current).toString();

    if (next === current) return current;
    if (hasUsername(next) && hasVideoId(next)) return next;

    current = next;
  }

  return current;
}

export async function POST(request: Request) {
  try {
    // --- Auth guard (AGENTS.md aturan #9) -----------------------------
    // proxy.ts memang sudah memblokir browser anonim (redirect /login),
    // TAPI itu hanya cek ADA cookie, bukan cookie-nya valid. Orang yang
    // mau-commit bisa set `authjs.session-token=ngarang` dan lolos.
    // Jadi tetap wajib cek di dalam handler.
    // Catatan: jangan pakai `Awaited<ReturnType<typeof auth>>` di sini.
    // `auth` itu overloaded (NextAuth v5 juga menyediakannya untuk middleware),
    // jadi ReturnType-nya menunjuk ke NextMiddleware, bukan Session.
    let session: Session | null = null;
    try {
      session = await auth();
    } catch (err) {
      console.error('[expand-tiktok] auth() threw:', err);
      return NextResponse.json(
        { error: 'Gagal memverifikasi sesi. Silakan logout lalu login ulang.' },
        { status: 500 }
      );
    }

    if (!session?.user) {
      return NextResponse.json({ error: 'Anda harus login.' }, { status: 401 });
    }

    const rateKey = session.user.id || session.user.email || 'anon';
    const rate = checkRateLimit(rateKey);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Terlalu banyak permintaan. Tunggu ${rate.retryAfter} detik lalu coba lagi.` },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfter) } }
      );
    }
    // ------------------------------------------------------------------

    const body = await request.json();
    const rawInputUrl = typeof body?.url === 'string' && body.url.trim()
      ? body.url.trim()
      : (typeof body?.shortUrl === 'string' ? body.shortUrl.trim() : '');
    const fetchMetrics = Boolean(body?.fetchMetrics);

    if (!rawInputUrl || !isValidTikTokUrl(rawInputUrl)) {
      return NextResponse.json(
        { error: 'URL bukan link TikTok yang valid' },
        { status: 400 }
      );
    }

    const inputIsShort = isValidShortUrl(rawInputUrl);
    if (!fetchMetrics && !inputIsShort) {
      return NextResponse.json(
        { error: 'Bukan link pendek TikTok yang valid (vt/vm/t.tiktok.com)' },
        { status: 400 }
      );
    }

    let finalUrl = rawInputUrl;
    let cached = false;

    if (inputIsShort) {
      // --- Cache read: 1 query, 0 request ke TikTok --------------------
      const cachedRow = await readCache(rawInputUrl);
      if (cachedRow?.final_url) {
        void touchCache(rawInputUrl);
        finalUrl = cachedRow.final_url;
        cached = true;
      } else {
        finalUrl = await resolveShortUrl(rawInputUrl);
        // Kode short tidak dikenal -> TikTok arahkan ke homepage. Bukan link video.
        if (!finalUrl || finalUrl === rawInputUrl || !/tiktok\.com\/@/.test(finalUrl)) {
          return NextResponse.json(
            { error: 'Link pendek tidak bisa dikonversi (kode tidak dikenal atau link sudah mati)' },
            { status: 400 }
          );
        }
      }
    }

    let scrapedMetrics: TikTokPublicMetrics | null = null;
    let metricsSource: 'tiktok-ssr' | 'tikwm' | null = null;
    let metricsError: string | null = null;
    let metricsRateLimited = false;
    const needAuthorFallback = !hasUsername(finalUrl);

    if (needAuthorFallback || fetchMetrics) {
      const contentMatch = finalUrl.match(/\/(video|photo)\/(\d+)/);
      const contentType = contentMatch?.[1] || 'video';
      const contentId = contentMatch?.[2];

      const lookupTarget = inputIsShort && needAuthorFallback ? rawInputUrl : finalUrl;

      // 1. Primary cepat & langsung: TikTok Mobile SSR (tanpa limit 1 req/sec TikWM)
      const htmlRes = await fetchTikTokHtmlMetadata(lookupTarget, contentId);

      if (htmlRes.metrics) {
        scrapedMetrics = htmlRes.metrics;
        metricsSource = 'tiktok-ssr';
        if (needAuthorFallback && htmlRes.metrics.username && contentId) {
          finalUrl = `https://www.tiktok.com/@${htmlRes.metrics.username}/${contentType}/${contentId}`;
        }
      } else if (htmlRes.permanentUnavailable) {
        // TikTok mengonfirmasi video dihapus / private (10204/10222/10216/10217): tidak perlu tunggu TikWM 10 detik
        metricsError = htmlRes.error || 'Video tidak tersedia / sudah dihapus di TikTok';
      } else {
        // 2. Fallback opsional ke TikWM hanya jika TikTok SSR terkena challenge/block sementara
        const tikwmRes = await fetchVideoMetadataFromTikwm(lookupTarget);
        if (tikwmRes.metrics) {
          scrapedMetrics = tikwmRes.metrics;
          metricsSource = 'tikwm';
          if (needAuthorFallback && tikwmRes.metrics.username && contentId) {
            finalUrl = `https://www.tiktok.com/@${tikwmRes.metrics.username}/${contentType}/${contentId}`;
          }
        } else {
          metricsRateLimited = Boolean(tikwmRes.rateLimited);
          metricsError = [htmlRes.error, tikwmRes.error].filter(Boolean).join(' | ') || 'Gagal mengambil metrik publik';
          if (needAuthorFallback && contentId && contentType === 'video') {
            // Fallback oEmbed (hanya username author, tanpa views/likes)
            try {
              const oembedUrl = `https://www.tiktok.com/oembed?url=https://www.tiktok.com/video/${contentId}`;
              const oembedRes = await fetch(oembedUrl, {
                headers: { 'User-Agent': UA, 'Accept': 'application/json' },
                signal: AbortSignal.timeout(TIMEOUT_MS),
                cache: 'no-store',
              });
              if (oembedRes.ok) {
                const oembedData = await oembedRes.json();
                if (oembedData?.author_unique_id) {
                  finalUrl = `https://www.tiktok.com/@${oembedData.author_unique_id}/video/${contentId}`;
                }
              }
            } catch (err) {
              console.error('Failed to fetch oEmbed for username:', err);
            }
          }
        }
      }
    }

    // Cache redirect permanen untuk shortUrl hanya bila username + video ID sudah lengkap
    if (inputIsShort && !cached) {
      if (hasUsername(finalUrl) && hasVideoId(finalUrl)) {
        await writeCache(rawInputUrl, finalUrl);
      } else {
        console.warn('[expand-tiktok] Resolusi ok tapi URL tidak lengkap, TIDAK di-cache:', {
          shortUrl: rawInputUrl,
          finalUrl,
          adaUsername: hasUsername(finalUrl),
          adaVideoId: hasVideoId(finalUrl),
        });
      }
    }

    return NextResponse.json({
      originalUrl: rawInputUrl,
      expandedUrl: finalUrl,
      cached,
      metrics: scrapedMetrics,
      metricsSource,
      metricsError,
      rateLimited: metricsRateLimited && !scrapedMetrics,
    });
  } catch (error: any) {
    // Timeout TikTok = dia menahan. Balas 504 supaya client tahu ini rate limit,
    // bukan link rusak. Client juga akan memperlambat otomatis (adaptive delay).
    const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    if (isTimeout) {
      return NextResponse.json(
        { error: 'TikTok tidak merespons (timeout). Sistem akan memperlambat, coba lagi nanti.' },
        { status: 504 }
      );
    }
    console.error('Error expanding TikTok URL:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
