"use server";

import { db } from "@/db";
import { sql } from "drizzle-orm";
import { requireCampaignAccess } from "@/lib/guards";
import {
  isCampaignSyncRunning,
  startCampaignAiSync,
  analyzeSingleVideoById,
  type VideoAiInsightRow,
  type TopConceptItem,
} from "@/lib/videoAiWorker";

function asRows<T = any>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export async function getCampaignVideoAiStatusAction(campaignId: number) {
  await requireCampaignAccess(campaignId);

  const [jobRes, summaryRes, insightsRes] = await Promise.all([
    db.execute(sql`
      SELECT id, status, total_count, processed_count, success_count, failed_count, last_error, current_step, activity_logs, started_at, finished_at
      FROM video_ai_jobs
      WHERE campaign_id = ${campaignId}
      ORDER BY started_at DESC
      LIMIT 1
    `),
    db.execute(sql`
      SELECT
        COUNT(v.id) FILTER (WHERE COALESCE(TRIM(v.link_video), '') != '')::int AS total_with_link,
        COUNT(vai.id) FILTER (WHERE vai.status = 'done')::int AS analyzed_count,
        COUNT(vai.id) FILTER (WHERE vai.status IN ('unavailable', 'failed'))::int AS failed_count,
        COUNT(vai.id) FILTER (WHERE vai.status = 'done' AND vai.product_match = FALSE)::int AS mismatch_count,
        COUNT(v.id) FILTER (
          WHERE COALESCE(TRIM(v.link_video), '') != ''
            AND (COALESCE(TRIM(v.concept), '') = '' OR v.concept = 'Auto-detected')
            AND COALESCE(vai.status, 'pending') NOT IN ('done', 'unavailable')
        )::int AS pending_empty_count,
        COUNT(v.id) FILTER (
          WHERE COALESCE(TRIM(v.link_video), '') != ''
            AND COALESCE(TRIM(v.concept), '') != ''
            AND v.concept != 'Auto-detected'
            AND COALESCE(vai.status, 'pending') NOT IN ('done', 'unavailable')
        )::int AS pending_filled_count
      FROM videos v
      JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
      LEFT JOIN video_ai_insights vai ON vai.video_id = v.id
      WHERE cc.campaign_id = ${campaignId}
    `),
    db.execute(sql`
      SELECT
        video_id,
        status,
        error_message,
        audio_type,
        audio_transcript,
        on_screen_text,
        hook_text,
        visual_summary,
        detected_sku_id,
        product_match,
        product_match_confidence,
        visual_product_evidence,
        top_concepts,
        ai_top1_concept_id,
        ai_top1_confidence,
        human_override,
        analyzed_at
      FROM video_ai_insights
      WHERE campaign_id = ${campaignId}
    `),
  ]);

  const latestJob = asRows<any>(jobRes)[0] || null;
  const s = asRows<any>(summaryRes)[0] || {};
  const totalWithLink = Number(s.total_with_link || 0);
  const analyzedCount = Number(s.analyzed_count || 0);
  const failedCount = Number(s.failed_count || 0);
  const pendingCount = Math.max(0, totalWithLink - analyzedCount - failedCount);

  const insightsByVideoId: Record<number, VideoAiInsightRow> = {};
  for (const r of asRows<any>(insightsRes)) {
    let parsedTop: TopConceptItem[] = [];
    if (Array.isArray(r.top_concepts)) {
      parsedTop = r.top_concepts;
    } else if (typeof r.top_concepts === "string") {
      try {
        parsedTop = JSON.parse(r.top_concepts);
      } catch {
        parsedTop = [];
      }
    }
    insightsByVideoId[Number(r.video_id)] = {
      video_id: Number(r.video_id),
      status: r.status,
      error_message: r.error_message || null,
      audio_type: r.audio_type || null,
      audio_transcript: r.audio_transcript || null,
      on_screen_text: r.on_screen_text || null,
      hook_text: r.hook_text || null,
      visual_summary: r.visual_summary || null,
      detected_sku_id: r.detected_sku_id ? Number(r.detected_sku_id) : null,
      product_match: typeof r.product_match === "boolean" ? r.product_match : null,
      product_match_confidence:
        r.product_match_confidence != null ? Number(r.product_match_confidence) : null,
      visual_product_evidence: r.visual_product_evidence || null,
      top_concepts: parsedTop,
      ai_top1_concept_id: r.ai_top1_concept_id ? Number(r.ai_top1_concept_id) : null,
      ai_top1_confidence: r.ai_top1_confidence != null ? Number(r.ai_top1_confidence) : null,
      human_override: Boolean(r.human_override),
      analyzed_at: r.analyzed_at ? new Date(r.analyzed_at).toISOString() : null,
    };
  }

  return {
    isRunning: isCampaignSyncRunning(campaignId) || latestJob?.status === "running",
    latestJob: latestJob
      ? {
          id: Number(latestJob.id),
          status: String(latestJob.status),
          total_count: Number(latestJob.total_count || 0),
          processed_count: Number(latestJob.processed_count || 0),
          success_count: Number(latestJob.success_count || 0),
          failed_count: Number(latestJob.failed_count || 0),
          last_error: latestJob.last_error || null,
          started_at: latestJob.started_at ? new Date(latestJob.started_at).toISOString() : null,
          current_step: latestJob.current_step ? String(latestJob.current_step) : null,
          activity_logs: Array.isArray(latestJob.activity_logs)
            ? latestJob.activity_logs
            : typeof latestJob.activity_logs === "string"
              ? (() => {
                  try {
                    return JSON.parse(latestJob.activity_logs);
                  } catch {
                    return [];
                  }
                })()
              : [],
        }
      : null,
    summary: {
      totalWithLink,
      analyzedCount,
      failedCount,
      pendingCount: Number(s.pending_empty_count ?? pendingCount),
      pendingFilledCount: Number(s.pending_filled_count || 0),
      mismatchCount: Number(s.mismatch_count || 0),
    },
    insightsByVideoId,
  };
}

export async function startCampaignVideoAiSyncAction(
  campaignId: number,
  mode: "sync_missing" | "sync_filled" | "reclassify" = "sync_missing"
) {
  const { profile } = await requireCampaignAccess(campaignId);
  return startCampaignAiSync(campaignId, profile.email, mode);
}

export async function pauseCampaignVideoAiSyncAction(campaignId: number) {
  await requireCampaignAccess(campaignId);
  await db.execute(sql`
    UPDATE video_ai_jobs
    SET status = 'paused', finished_at = NOW()
    WHERE campaign_id = ${campaignId} AND status = 'running'
  `);
  return { ok: true };
}

export async function recordHumanConceptOverrideAction(
  campaignId: number,
  videoId: number,
  conceptVal: string
) {
  const { profile } = await requireCampaignAccess(campaignId);
  const match = String(conceptVal || "").match(/^id:(\d+)$/);
  const selectedConceptId = match ? Number(match[1]) : null;
  if (!selectedConceptId) return { ok: true };

  await db.execute(sql`
    UPDATE video_ai_insights
    SET human_override = (ai_top1_concept_id IS DISTINCT FROM ${selectedConceptId}),
        human_concept_id = ${selectedConceptId},
        human_updated_by = ${profile.email},
        human_updated_at = NOW(),
        updated_at = NOW()
    WHERE video_id = ${videoId} AND campaign_id = ${campaignId}
  `);
  return { ok: true };
}

export async function analyzeSingleVideoAiAction(
  campaignId: number,
  videoId: number
): Promise<{ status: "done" | "unavailable" | "failed"; errorMessage?: string; top1ConceptVal?: string }> {
  await requireCampaignAccess(campaignId);
  try {
    return await analyzeSingleVideoById(campaignId, videoId);
  } catch (err: any) {
    return {
      status: "failed",
      errorMessage: String(err?.message || "Gagal menganalisis video dengan AI"),
    };
  }
}

/**
 * Menandai daftar video yang link-nya tidak bisa dibuka / ID palsu saat Sync Metrik Publik
 * ke `video_ai_insights` (`status = 'unavailable'`) agar persisten tampil di tab
 * "Riwayat & Audit Import" tanpa menimpa video yang sudah berstatus `done`.
 */
export async function markVideosUnavailableAction(
  campaignId: number,
  items: Array<{ videoId: number; contentUid?: string | null; reason: string }>
) {
  await requireCampaignAccess(campaignId);
  if (!Array.isArray(items) || items.length === 0) return { ok: true, count: 0 };

  let saved = 0;
  for (const item of items) {
    const vid = Number(item.videoId);
    if (!Number.isFinite(vid) || vid <= 0) continue;
    const reason = String(item.reason || "Link tidak bisa dibuka di TikTok").slice(0, 500);
    const uid = item.contentUid ? String(item.contentUid).trim() : null;

    // Pastikan video memang milik campaign ini sebelum update
    const owned = (await db.execute(sql`
      SELECT v.id
      FROM videos v
      JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
      WHERE v.id = ${vid} AND cc.campaign_id = ${campaignId}
      LIMIT 1
    `)) as any[];
    if (!owned[0]) continue;

    await db.execute(sql`
      INSERT INTO video_ai_insights (video_id, campaign_id, content_uid, status, error_message, updated_at)
      VALUES (${vid}, ${campaignId}, ${uid}, 'unavailable', ${reason}, NOW())
      ON CONFLICT (video_id) DO UPDATE SET
        status = CASE WHEN video_ai_insights.status = 'done' THEN 'done' ELSE 'unavailable' END,
        error_message = CASE WHEN video_ai_insights.status = 'done' THEN video_ai_insights.error_message ELSE EXCLUDED.error_message END,
        updated_at = NOW()
    `);
    saved++;
  }

  return { ok: true, count: saved };
}
