import { db } from '@/db';
import { sql } from 'drizzle-orm';
import {
  startVpsJob,
  updateVpsJobProgress,
  finishVpsJob,
} from '@/lib/vpsJobLogger';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface WorkerGlobalState {
  running: boolean;
  stopRequested: boolean;
  activeJobId: number | null;
  cooldownUntil: number;
  skippedCreatorCooldown: Map<number, number>; // creator_id -> epoch ms (skip 12 jam jika video mati/beda akun)
  checkedRenameAt: Map<number, number>; // creator_id -> epoch ms (cek ulang rename min tiap 24 jam)
}

function getWorkerState(): WorkerGlobalState {
  const g = globalThis as unknown as { __tntCreatorUidWorker?: WorkerGlobalState };
  if (!g.__tntCreatorUidWorker) {
    g.__tntCreatorUidWorker = {
      running: false,
      stopRequested: false,
      activeJobId: null,
      cooldownUntil: 0,
      skippedCreatorCooldown: new Map<number, number>(),
      checkedRenameAt: new Map<number, number>(),
    };
  }
  return g.__tntCreatorUidWorker;
}

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getCreatorUidWorkerRuntime() {
  const st = getWorkerState();
  return {
    running: st.running,
    activeJobId: st.activeJobId,
    cooldownUntil: st.cooldownUntil > Date.now() ? new Date(st.cooldownUntil).toISOString() : null,
  };
}

export function stopCreatorUidWorker() {
  const st = getWorkerState();
  st.stopRequested = true;
  return { stopping: st.running, activeJobId: st.activeJobId };
}

export async function getCreatorUidStats() {
  const res = await db.execute(sql`
    WITH vid_creators AS (
      SELECT DISTINCT cc.creator_id
      FROM campaign_creators cc
      JOIN videos v ON v.campaign_creator_id = cc.id
      WHERE v.link_video LIKE '%tiktok.com%/video/%'
    ),
    org_unames AS (
      SELECT DISTINCT LOWER(creator_username) AS uname
      FROM organic_videos
      WHERE content_uid ~ '^[0-9]{15,22}$'
        AND creator_username IS NOT NULL
    )
    SELECT
      COUNT(*)::int AS total_creators,
      COUNT(*) FILTER (WHERE tiktok_uid IS NOT NULL AND TRIM(tiktok_uid) <> '')::int AS has_uid,
      COUNT(*) FILTER (WHERE tiktok_cid IS NOT NULL AND TRIM(tiktok_cid) <> '')::int AS has_cid,
      COUNT(*) FILTER (
        WHERE (tiktok_uid IS NULL OR TRIM(tiktok_uid) = '')
          AND (vc.creator_id IS NOT NULL OR ou.uname IS NOT NULL)
      )::int AS eligible_remaining,
      COUNT(*) FILTER (
        WHERE vc.creator_id IS NOT NULL OR ou.uname IS NOT NULL
      )::int AS eligible_total,
      COUNT(*) FILTER (
        WHERE vc.creator_id IS NULL AND ou.uname IS NULL
      )::int AS profile_only
    FROM creators c
    LEFT JOIN vid_creators vc ON vc.creator_id = c.id
    LEFT JOIN org_unames ou ON ou.uname = LOWER(c.username)
  `);
  const row = asRows<{
    total_creators: number;
    has_uid: number;
    has_cid: number;
    eligible_remaining: number;
    eligible_total: number;
    profile_only: number;
  }>(res)[0];

  return {
    totalCreators: Number(row?.total_creators || 0),
    hasUid: Number(row?.has_uid || 0),
    hasCid: Number(row?.has_cid || 0),
    eligibleRemaining: Number(row?.eligible_remaining || 0),
    eligibleTotal: Number(row?.eligible_total || 0),
    profileOnly: Number(row?.profile_only || 0),
  };
}

async function fetchAuthorFromVideoId(videoId: string): Promise<{
  ok: boolean;
  authorUid?: string;
  authorUsername?: string;
  rateLimited?: boolean;
  permanentUnavailable?: boolean;
  error?: string;
}> {
  try {
    const url = `https://www.tiktok.com/@_/video/${encodeURIComponent(videoId)}`;
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': IPHONE_UA },
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    });

    if (res.status === 429) {
      return { ok: false, rateLimited: true, error: 'TikTok HTTP 429 (rate limit)' };
    }
    if (!res.ok) {
      return { ok: false, error: `TikTok HTTP ${res.status}` };
    }

    const html = await res.text();
    if (!html || html.length < 2000) {
      return { ok: false, rateLimited: true, error: `TikTok JS-shell (${html.length} byte)` };
    }
    const lower = html.toLowerCase();
    if (lower.includes('captcha') || lower.includes('verify-center')) {
      return { ok: false, rateLimited: true, error: 'Terblokir CAPTCHA TikTok' };
    }

    const apiMatch = html.match(/<script id="api-data" type="application\/json">([\s\S]*?)<\/script>/);
    if (!apiMatch?.[1]) {
      const scMatch = html.match(/"statusCode":(10\d+)/);
      const statusCode = scMatch?.[1];
      if (statusCode === '10204' || statusCode === '10222' || statusCode === '10216' || statusCode === '10217' || statusCode === '10202') {
        return { ok: false, permanentUnavailable: true, error: `Video tidak tersedia / private (kode ${statusCode})` };
      }
      return { ok: false, error: 'api-data tidak ditemukan di halaman TikTok' };
    }

    const apiData = JSON.parse(apiMatch[1]);
    const item = apiData?.videoDetail?.itemInfo?.itemStruct || apiData?.itemDetail?.itemInfo?.itemStruct || null;
    const author = item?.author;
    const authorUid = author?.id ? String(author.id).trim() : '';
    const authorUsername = typeof author?.uniqueId === 'string' ? author.uniqueId.trim().toLowerCase() : '';

    if (!/^\d{10,24}$/.test(authorUid) || !authorUsername) {
      return { ok: false, permanentUnavailable: true, error: 'author.id / uniqueId tidak tersedia pada video' };
    }

    return { ok: true, authorUid, authorUsername };
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      ok: false,
      rateLimited: isTimeout,
      error: isTimeout ? 'TikTok timeout (>10 dtk)' : (err?.message || 'Error koneksi TikTok'),
    };
  }
}

async function checkLatestUsernameByUid(tiktokUid: string): Promise<{
  ok: boolean;
  latestUsername?: string;
  rateLimited?: boolean;
  error?: string;
}> {
  try {
    const res = await fetch(`https://www.tiktok.com/share/user/${encodeURIComponent(tiktokUid)}`, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
    });
    if (res.status === 429) {
      return { ok: false, rateLimited: true, error: 'TikTok HTTP 429 pada /share/user' };
    }
    const loc = res.headers.get('location') || '';
    const m = loc.match(/tiktok\.com\/@([a-zA-Z0-9_.]+)/);
    if (!m?.[1]) {
      return { ok: false, error: `Redirect /share/user tidak memuat @username (status ${res.status})` };
    }
    return { ok: true, latestUsername: m[1].toLowerCase().trim() };
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      ok: false,
      rateLimited: isTimeout,
      error: isTimeout ? 'Timeout /share/user (>8 dtk)' : (err?.message || 'Error cek redirect'),
    };
  }
}

async function safeRenameCreator(
  creatorId: number,
  currentUsername: string,
  newUsername: string,
  tiktokUid: string
): Promise<{ renamed: boolean; warning?: string }> {
  const currentLower = currentUsername.toLowerCase().trim();
  const conflictRows = asRows<{ id: number }>(
    await db.execute(sql`
      SELECT id FROM creators WHERE LOWER(username) = ${newUsername} AND id <> ${creatorId} LIMIT 1
    `)
  );
  if (conflictRows.length > 0) {
    return {
      renamed: false,
      warning: `Deteksi ganti @${currentUsername} → @${newUsername}, tapi sudah dipakai creator_id=${conflictRows[0].id} (perlu merge manual)`,
    };
  }

  await db.execute(sql`
    INSERT INTO creator_aliases (creator_id, alias_username, is_primary, notes)
    VALUES (${creatorId}, ${currentLower}, false, ${`Auto-backup sebelum ganti ke @${newUsername} (UID ${tiktokUid})`})
    ON CONFLICT (alias_username) DO UPDATE
      SET is_primary = false
      WHERE creator_aliases.creator_id = ${creatorId}
  `);

  const aliasOwner = asRows<{ creator_id: number }>(
    await db.execute(sql`
      SELECT creator_id FROM creator_aliases WHERE LOWER(alias_username) = ${newUsername} LIMIT 1
    `)
  );
  if (aliasOwner.length === 0) {
    await db.execute(sql`
      INSERT INTO creator_aliases (creator_id, alias_username, is_primary, notes)
      VALUES (${creatorId}, ${newUsername}, true, ${`Auto-rename dari @${currentUsername} (UID ${tiktokUid})`})
    `);
  } else if (Number(aliasOwner[0].creator_id) === creatorId) {
    await db.execute(sql`
      UPDATE creator_aliases
      SET is_primary = true
      WHERE creator_id = ${creatorId} AND LOWER(alias_username) = ${newUsername}
    `);
  }

  const shareUrl = `https://www.tiktok.com/share/user/${tiktokUid}`;
  await db.execute(sql`
    UPDATE creators
    SET
      username = ${newUsername},
      link_account = ${shareUrl},
      last_updated_by = 'VPS UID Worker',
      last_updated_at = NOW()
    WHERE id = ${creatorId}
  `);
  return { renamed: true };
}

export async function startCreatorUidBatch(options?: {
  batchSize?: number;
  renameCheckCount?: number;
  startedBy?: string;
}): Promise<{ started: boolean; jobId: number; message: string }> {
  const st = getWorkerState();
  if (st.running) {
    return {
      started: false,
      jobId: st.activeJobId || 0,
      message: `Worker Update UID Kreator sedang berjalan (Job #${st.activeJobId}).`,
    };
  }
  if (st.cooldownUntil > Date.now()) {
    const mins = Math.ceil((st.cooldownUntil - Date.now()) / 60000);
    return {
      started: false,
      jobId: 0,
      message: `Worker sedang istirahat cooldown anti-block (${mins} menit tersisa).`,
    };
  }

  const batchSize = Math.max(1, Math.min(100, Number(options?.batchSize) || 25));
  const renameCheckCount = Math.max(0, Math.min(20, Number(options?.renameCheckCount) ?? 5));
  const startedBy = options?.startedBy || 'System (Auto)';

  // Ambil kandidat backfill tiktok_uid (maks batchSize) + kandidat cek rename (maks renameCheckCount)
  const fillCandidatesRaw = await db.execute(sql`
    WITH latest_vid AS (
      SELECT
        cc.creator_id,
        SUBSTRING(v.link_video FROM '/video/([0-9]{15,22})') AS video_id,
        v.id AS sort_id
      FROM campaign_creators cc
      JOIN videos v ON v.campaign_creator_id = cc.id
      WHERE v.link_video ~ '/video/[0-9]{15,22}'
      UNION ALL
      SELECT
        c2.id AS creator_id,
        ov.content_uid AS video_id,
        0 AS sort_id
      FROM organic_videos ov
      JOIN creators c2 ON LOWER(c2.username) = LOWER(ov.creator_username)
      WHERE ov.content_uid ~ '^[0-9]{15,22}$'
        AND LOWER(COALESCE(ov.content_type, 'video')) NOT LIKE '%live%'
    ),
    picked AS (
      SELECT DISTINCT ON (creator_id) creator_id, video_id
      FROM latest_vid
      WHERE video_id IS NOT NULL
      ORDER BY creator_id, sort_id DESC, video_id DESC
    )
    SELECT c.id AS creator_id, c.username, p.video_id
    FROM creators c
    JOIN picked p ON p.creator_id = c.id
    WHERE c.tiktok_uid IS NULL OR TRIM(c.tiktok_uid) = ''
    ORDER BY c.last_updated_at ASC NULLS FIRST, c.id DESC
    LIMIT ${batchSize * 2}
  `);

  const now = Date.now();
  const fillTargets = asRows<{ creator_id: number; username: string; video_id: string }>(fillCandidatesRaw)
    .filter((r) => (st.skippedCreatorCooldown.get(Number(r.creator_id)) || 0) < now)
    .slice(0, batchSize);

  const renameCandidatesRaw = renameCheckCount > 0
    ? await db.execute(sql`
        SELECT id AS creator_id, username, tiktok_uid
        FROM creators
        WHERE tiktok_uid IS NOT NULL AND TRIM(tiktok_uid) <> ''
        ORDER BY last_updated_at ASC NULLS FIRST, id ASC
        LIMIT ${renameCheckCount * 2}
      `)
    : [];

  const renameTargets = asRows<{ creator_id: number; username: string; tiktok_uid: string }>(renameCandidatesRaw)
    .filter((r) => (st.checkedRenameAt.get(Number(r.creator_id)) || 0) < now - 24 * 60 * 60 * 1000)
    .slice(0, renameCheckCount);

  const totalCount = fillTargets.length + renameTargets.length;
  if (totalCount === 0) {
    return {
      started: false,
      jobId: 0,
      message: 'Tidak ada kreator yang perlu diisi UID atau dicek ganti username saat ini.',
    };
  }

  const jobId = await startVpsJob({
    jobType: 'creator_uid_sync',
    title: `Update UID & Username Kreator (${fillTargets.length} baru + ${renameTargets.length} cek rename)`,
    totalCount,
    startedBy,
    currentStep: 'Menyiapkan batch...',
    initialLog: `Mulai batch: ${fillTargets.length} kreator backfill UID, ${renameTargets.length} kreator cek rename.`,
  });

  st.running = true;
  st.stopRequested = false;
  st.activeJobId = jobId;

  // Jalankan di background (fire-and-forget aman, terkunci singleton)
  (async () => {
    let processed = 0;
    let success = 0;
    let skipped = 0;
    let failed = 0;
    let warnings = 0;
    let uidFilled = 0;
    let renamed = 0;
    let consecutiveLimits = 0;
    let pausedByLimit = false;
    let lastError: string | null = null;

    try {
      // Fase 1: Backfill tiktok_uid via @_/video/{video_id}
      for (const target of fillTargets) {
        if (st.stopRequested) break;
        const cid = Number(target.creator_id);
        const stepLabel = `[${processed + 1}/${totalCount}] Ambil UID @${target.username} (vid ${target.video_id})`;
        await updateVpsJobProgress(jobId, { currentStep: stepLabel });

        const res = await fetchAuthorFromVideoId(target.video_id);
        processed++;

        if (!res.ok) {
          if (res.rateLimited) {
            consecutiveLimits++;
            failed++;
            lastError = res.error || 'Rate limit TikTok';
            await updateVpsJobProgress(jobId, {
              processedCount: processed,
              failedCount: failed,
              lastError,
              log: { level: 'error', msg: `@${target.username} → ${lastError}` },
            });
            if (consecutiveLimits >= 3) {
              st.cooldownUntil = Date.now() + 15 * 60 * 1000;
              pausedByLimit = true;
              await updateVpsJobProgress(jobId, {
                log: { level: 'warn', msg: '3x limit/CAPTCHA/timeout beruntun — worker cooldown otomatis 15 menit.' },
              });
              break;
            }
          } else {
            skipped++;
            st.skippedCreatorCooldown.set(cid, Date.now() + 12 * 60 * 60 * 1000);
            await updateVpsJobProgress(jobId, {
              processedCount: processed,
              skippedCount: skipped,
              log: { level: 'warn', msg: `@${target.username} dilewati: ${res.error || 'tidak tersedia'}` },
            });
          }
          await sleep(1600);
          continue;
        }

        consecutiveLimits = 0;
        const authorUid = res.authorUid!;
        const authorUsername = res.authorUsername!;
        const currentLower = String(target.username || '').trim().toLowerCase();

        // Guard: pastikan UID belum dipakai kreator lain
        const uidOwner = asRows<{ id: number; username: string }>(
          await db.execute(sql`
            SELECT id, username FROM creators WHERE tiktok_uid = ${authorUid} AND id <> ${cid} LIMIT 1
          `)
        );
        if (uidOwner.length > 0) {
          warnings++;
          st.skippedCreatorCooldown.set(cid, Date.now() + 24 * 60 * 60 * 1000);
          await updateVpsJobProgress(jobId, {
            processedCount: processed,
            warningCount: warnings,
            log: {
              level: 'warn',
              msg: `@${target.username}: video milik @${authorUsername} (UID ${authorUid}) yang sudah terikat ke @${uidOwner[0].username}`,
            },
          });
          await sleep(1500);
          continue;
        }

        // Guard: cocokkan username saat ini atau creator_aliases milik kreator ini
        let ownMatch = authorUsername === currentLower;
        if (!ownMatch) {
          const aliasCheck = asRows(
            await db.execute(sql`
              SELECT 1 FROM creator_aliases WHERE creator_id = ${cid} AND LOWER(alias_username) = ${authorUsername} LIMIT 1
            `)
          );
          ownMatch = aliasCheck.length > 0;
        }

        if (!ownMatch) {
          warnings++;
          st.skippedCreatorCooldown.set(cid, Date.now() + 24 * 60 * 60 * 1000);
          await updateVpsJobProgress(jobId, {
            processedCount: processed,
            warningCount: warnings,
            log: {
              level: 'warn',
              msg: `@${target.username} vs TikTok @${authorUsername} (UID ${authorUid}) — dilewati agar aman (cek apakah ganti nama/salah link)`,
            },
          });
          await sleep(1500);
          continue;
        }

        const shareUrl = `https://www.tiktok.com/share/user/${authorUid}`;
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
          WHERE id = ${cid}
            AND (tiktok_uid IS NULL OR TRIM(tiktok_uid) = '')
        `);
        await db.execute(sql`
          INSERT INTO creator_aliases (creator_id, alias_username, is_primary, notes)
          VALUES (${cid}, ${currentLower}, true, ${`Auto-bind tiktok_uid ${authorUid}`})
          ON CONFLICT (alias_username) DO NOTHING
        `);

        success++;
        uidFilled++;
        await updateVpsJobProgress(jobId, {
          processedCount: processed,
          successCount: success,
          log: { level: 'ok', msg: `@${target.username} → UID ${authorUid} tersimpan` },
        });
        await sleep(1500 + Math.floor(Math.random() * 500));
      }

      // Fase 2: Cek rename kreator yang sudah punya tiktok_uid (HEAD /share/user/{uid})
      if (!st.stopRequested && !pausedByLimit) {
        for (const target of renameTargets) {
          if (st.stopRequested) break;
          const cid = Number(target.creator_id);
          const uid = String(target.tiktok_uid).trim();
          const stepLabel = `[${processed + 1}/${totalCount}] Cek rename @${target.username}`;
          await updateVpsJobProgress(jobId, { currentStep: stepLabel });

          const chk = await checkLatestUsernameByUid(uid);
          processed++;
          st.checkedRenameAt.set(cid, Date.now());

          if (!chk.ok) {
            if (chk.rateLimited) {
              consecutiveLimits++;
              failed++;
              lastError = chk.error || 'Limit /share/user';
              await updateVpsJobProgress(jobId, {
                processedCount: processed,
                failedCount: failed,
                lastError,
                log: { level: 'error', msg: `Cek rename @${target.username}: ${lastError}` },
              });
              if (consecutiveLimits >= 3) {
                st.cooldownUntil = Date.now() + 15 * 60 * 1000;
                pausedByLimit = true;
                break;
              }
            } else {
              skipped++;
              await updateVpsJobProgress(jobId, {
                processedCount: processed,
                skippedCount: skipped,
                log: { level: 'warn', msg: `Cek rename @${target.username} dilewati: ${chk.error}` },
              });
            }
            await sleep(900);
            continue;
          }

          consecutiveLimits = 0;
          const latest = chk.latestUsername!;
          const curLower = String(target.username).toLowerCase().trim();
          if (latest !== curLower) {
            const ren = await safeRenameCreator(cid, target.username, latest, uid);
            if (ren.renamed) {
              success++;
              renamed++;
              await updateVpsJobProgress(jobId, {
                processedCount: processed,
                successCount: success,
                log: { level: 'ok', msg: `RENAME: @${target.username} → @${latest} (UID ${uid}, @lama masuk alias)` },
              });
            } else {
              warnings++;
              await updateVpsJobProgress(jobId, {
                processedCount: processed,
                warningCount: warnings,
                log: { level: 'warn', msg: ren.warning || 'Konflik rename' },
              });
            }
          } else {
            success++;
            await db.execute(sql`UPDATE creators SET last_updated_at = NOW() WHERE id = ${cid}`);
            await updateVpsJobProgress(jobId, {
              processedCount: processed,
              successCount: success,
              log: { level: 'info', msg: `@${target.username} masih sama (OK)` },
            });
          }
          await sleep(700 + Math.floor(Math.random() * 400));
        }
      }

      const finalStatus = pausedByLimit || st.stopRequested
        ? 'paused'
        : failed > 0 && success === 0
          ? 'failed'
          : failed > 0 || warnings > 0
            ? 'partial'
            : 'completed';

      await finishVpsJob(jobId, {
        status: finalStatus,
        processedCount: processed,
        successCount: success,
        skippedCount: skipped,
        failedCount: failed,
        warningCount: warnings,
        lastError,
        currentStep: pausedByLimit
          ? 'Dijeda otomatis (cooldown 15 menit)'
          : st.stopRequested
            ? 'Dihentikan manual'
            : `Selesai (+${uidFilled} UID, ${renamed} rename, ${warnings} peringatan, ${failed} gagal)`,
        summary: { uidFilled, renamed, skipped, warnings, failed },
        finalLog: {
          level: finalStatus === 'failed' ? 'error' : finalStatus === 'completed' ? 'ok' : 'warn',
          msg: `Batch selesai: +${uidFilled} UID baru, ${renamed} rename, ${skipped} dilewati, ${warnings} peringatan, ${failed} gagal.`,
        },
      });
    } catch (err: any) {
      await finishVpsJob(jobId, {
        status: 'failed',
        processedCount: processed,
        successCount: success,
        skippedCount: skipped,
        failedCount: failed + 1,
        warningCount: warnings,
        lastError: err?.message || 'Error tak terduga di worker UID',
        currentStep: 'Gagal karena error tak terduga',
        finalLog: { level: 'error', msg: `Fatal error: ${err?.message || 'unknown'}` },
      });
    } finally {
      st.running = false;
      st.stopRequested = false;
      st.activeJobId = null;
    }
  })();

  return {
    started: true,
    jobId,
    message: `Worker dimulai (Job #${jobId}) untuk ${totalCount} kreator.`,
  };
}
