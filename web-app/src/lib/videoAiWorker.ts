import { db } from "@/db";
import { sql } from "drizzle-orm";
import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";

export interface TopConceptItem {
  concept_id: number;
  no_konsep: number;
  judul: string;
  confidence: number;
  reason: string;
}

export interface VideoAiInsightRow {
  video_id: number;
  status: string;
  error_message: string | null;
  audio_type: string | null;
  audio_transcript: string | null;
  on_screen_text: string | null;
  hook_text: string | null;
  visual_summary: string | null;
  detected_sku_id: number | null;
  product_match: boolean | null;
  product_match_confidence: number | null;
  visual_product_evidence: string | null;
  top_concepts: TopConceptItem[];
  ai_top1_concept_id: number | null;
  ai_top1_confidence: number | null;
  human_override: boolean;
  analyzed_at: string | null;
}

const g = globalThis as unknown as {
  __videoAiRunningCampaigns?: Set<number>;
};

function getRunningSet(): Set<number> {
  if (!g.__videoAiRunningCampaigns) {
    g.__videoAiRunningCampaigns = new Set<number>();
  }
  return g.__videoAiRunningCampaigns;
}

function asRows<T = any>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export function isCampaignSyncRunning(campaignId: number): boolean {
  return getRunningSet().has(campaignId);
}

function getAiConfig() {
  const baseUrl = (process.env.AI_ROUTER_URL || process.env.OPENAI_BASE_URL || "").trim().replace(/\/+$/, "");
  const apiKey = (process.env.AI_ROUTER_API_KEY || process.env.OPENAI_API_KEY || "").trim();
  const model = (process.env.AI_VIDEO_MODEL || "gemini/gemini-3-flash-preview").trim();
  if (!baseUrl || !apiKey) {
    throw new Error("AI_ROUTER_URL atau AI_ROUTER_API_KEY belum dikonfigurasi di environment server.");
  }
  return { baseUrl, apiKey, model };
}

function parseSseOrJsonContent(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed);
    return parsed?.choices?.[0]?.message?.content || "";
  }
  const parts: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("data: ")) continue;
    const payload = t.slice(6);
    if (payload === "[DONE]") break;
    try {
      const obj = JSON.parse(payload);
      const delta = obj?.choices?.[0]?.delta?.content;
      if (delta) parts.push(delta);
    } catch {
      // ignore partial SSE chunk
    }
  }
  return parts.join("");
}

function extractJsonObject(raw: string): any {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
    throw new Error("Respons AI tidak mengandung JSON valid.");
  }
  return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
}

async function call9RouterWithModel(model: string, messages: any[], temperature = 0.1, timeoutMs = 45000): Promise<any> {
  const { baseUrl, apiKey } = getAiConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        stream: false,
      }),
      signal: controller.signal,
    });
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`9Router HTTP ${res.status}: ${rawText.slice(0, 200)}`);
    }
    const content = parseSseOrJsonContent(rawText);
    return extractJsonObject(content);
  } finally {
    clearTimeout(timer);
  }
}

async function call9Router(messages: any[], temperature = 0.1): Promise<any> {
  const { model } = getAiConfig();
  const fallbackModel = "gemini/gemini-3-flash-preview";
  try {
    return await call9RouterWithModel(model, messages, temperature, model === fallbackModel ? 75000 : 35000);
  } catch (err: any) {
    if (model !== fallbackModel) {
      return await call9RouterWithModel(fallbackModel, messages, temperature, 75000);
    }
    throw err;
  }
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { stdio: "ignore" });
    proc.on("error", (err) => reject(err));
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}`));
    });
  });
}

function buildHybridTimestamps(durationSec: number): number[] {
  const dur = Math.max(4, durationSec || 15);
  const tsList = [0.5, 2.0, 4.0].filter((t) => t < dur);
  let t = 7.5;
  const step = Math.max(3.5, (dur - 4.0) / 8.0);
  while (t < dur - 0.5 && tsList.length < 11) {
    tsList.push(Number(t.toFixed(2)));
    t += step;
  }
  if (dur > 5.0 && tsList.length < 12) {
    tsList.push(Number((dur - 0.8).toFixed(2)));
  }
  return tsList;
}

async function fetchUrlAsBase64(url: string): Promise<string | null> {
  try {
    if (url.startsWith("data:image/")) {
      const idx = url.indexOf("base64,");
      return idx >= 0 ? url.slice(idx + 7) : null;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.toString("base64");
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function fetchTikwmMedia(linkVideo: string): Promise<{ playUrl: string; caption: string; duration: number }> {
  let lastErr: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(linkVideo)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      try {
        const res = await fetch(apiUrl, {
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: controller.signal,
        });
        const meta = await res.json();
        if (meta?.code !== 0 || !meta?.data?.play) {
          throw new Error(meta?.msg || "Video tidak tersedia di TikTok / tikwm");
        }
        return {
          playUrl: meta.data.play,
          caption: String(meta.data.title || ""),
          duration: Number(meta.data.duration || 15),
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (err: any) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw lastErr || new Error("Gagal mengambil metadata video TikTok");
}

async function extractMediaAssets(videoId: number, playUrl: string, duration: number) {
  const workDir = path.join("/tmp", `vai_${videoId}_${Date.now()}`);
  await fs.mkdir(workDir, { recursive: true });
  const mp4Path = path.join(workDir, "video.mp4");
  const mp3Path = path.join(workDir, "audio.mp3");

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const res = await fetch(playUrl, { signal: controller.signal });
      if (!res.ok) throw new Error(`Gagal download media (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      await fs.writeFile(mp4Path, buf);
    } finally {
      clearTimeout(timer);
    }

    const timestamps = buildHybridTimestamps(duration);
    const frames: string[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const jpgPath = path.join(workDir, `f_${i}.jpg`);
      try {
        await runFfmpeg([
          "-y",
          "-ss",
          String(timestamps[i]),
          "-i",
          mp4Path,
          "-vframes",
          "1",
          "-vf",
          "scale=480:-1",
          "-q:v",
          "5",
          jpgPath,
        ]);
        const fBuf = await fs.readFile(jpgPath);
        frames.push(fBuf.toString("base64"));
      } catch {
        // skip single frame failure
      }
    }

    let audioBase64 = "";
    try {
      await runFfmpeg(["-y", "-i", mp4Path, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", mp3Path]);
      const aBuf = await fs.readFile(mp3Path);
      audioBase64 = aBuf.toString("base64");
    } catch {
      // video might have no audio track
    }

    return { frames, audioBase64 };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function startCampaignAiSync(
  campaignId: number,
  startedBy: string,
  mode: "sync_missing" | "sync_filled" | "reclassify" = "sync_missing"
): Promise<{ started: boolean; jobId: number; totalCount: number; message: string }> {
  const running = getRunningSet();
  if (running.has(campaignId)) {
    const existingRes = await db.execute(sql`
      SELECT id, total_count FROM video_ai_jobs
      WHERE campaign_id = ${campaignId} AND status = 'running'
      ORDER BY started_at DESC LIMIT 1
    `);
    const existing = asRows<{ id: number; total_count: number }>(existingRes)[0];
    return {
      started: false,
      jobId: Number(existing?.id || 0),
      totalCount: Number(existing?.total_count || 0),
      message: "Proses Sync AI untuk campaign ini sedang berjalan.",
    };
  }

  // Count target videos first
  const queueSql =
    mode === "reclassify"
      ? sql`
          SELECT v.id
          FROM videos v
          JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
          JOIN video_ai_insights vai ON vai.video_id = v.id
          WHERE cc.campaign_id = ${campaignId}
            AND vai.status = 'done'
            AND (vai.audio_transcript IS NOT NULL OR vai.visual_summary IS NOT NULL)
        `
      : mode === "sync_filled"
        ? sql`
            SELECT v.id
            FROM videos v
            JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
            LEFT JOIN video_ai_insights vai ON vai.video_id = v.id
            WHERE cc.campaign_id = ${campaignId}
              AND COALESCE(TRIM(v.link_video), '') != ''
              AND COALESCE(TRIM(v.concept), '') != ''
              AND v.concept != 'Auto-detected'
              AND COALESCE(vai.status, 'pending') NOT IN ('done', 'unavailable')
          `
        : sql`
            SELECT v.id
            FROM videos v
            JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
            LEFT JOIN video_ai_insights vai ON vai.video_id = v.id
            WHERE cc.campaign_id = ${campaignId}
              AND COALESCE(TRIM(v.link_video), '') != ''
              AND (COALESCE(TRIM(v.concept), '') = '' OR v.concept = 'Auto-detected')
              AND COALESCE(vai.status, 'pending') NOT IN ('done', 'unavailable')
          `;

  const countRes = await db.execute(queueSql);
  const totalCount = asRows(countRes).length;

  if (totalCount === 0) {
    return {
      started: false,
      jobId: 0,
      totalCount: 0,
      message:
        mode === "reclassify"
          ? "Belum ada video yang memiliki hasil ekstraksi AI untuk diklasifikasi ulang."
          : "Semua video ber-link di campaign ini sudah dianalisis AI.",
    };
  }

  const jobRes = await db.execute(sql`
    INSERT INTO video_ai_jobs (campaign_id, status, total_count, started_by)
    VALUES (${campaignId}, 'running', ${totalCount}, ${startedBy})
    RETURNING id
  `);
  const jobId = Number(asRows<{ id: number }>(jobRes)[0]?.id || 0);

  running.add(campaignId);
  void runCampaignQueue(campaignId, jobId, mode).finally(() => {
    running.delete(campaignId);
  });

  return {
    started: true,
    jobId,
    totalCount,
    message: `Sync AI dimulai untuk ${totalCount} video (prioritas GMV tertinggi, lalu Views tertinggi).`,
  };
}

interface CampaignAiContext {
  concepts: Array<{
    id: number;
    no_konsep: number;
    judul_konsep: string;
    hook: string | null;
    fitur_usp: string | null;
    cta: string | null;
    notes: string | null;
    sku_id: number | null;
  }>;
  skus: Array<{
    id: number;
    product_id: string;
    nama_produk: string;
    image_url: string | null;
  }>;
  skuImages: Map<number, string>;
  model: string;
}

async function loadCampaignAiContext(campaignId: number): Promise<CampaignAiContext> {
  const conceptsRes = await db.execute(sql`
    SELECT cc.id, cc.no_konsep, cc.judul_konsep, cc.hook, cc.fitur_usp, cc.cta, cc.notes, cc.sku_id
    FROM campaign_concepts cc
    WHERE cc.campaign_id = ${campaignId}
    ORDER BY cc.no_konsep ASC, cc.id ASC
  `);
  const concepts = asRows<CampaignAiContext["concepts"][number]>(conceptsRes);

  const skusRes = await db.execute(sql`
    SELECT id, product_id, nama_produk, image_url
    FROM skus
    WHERE campaign_id = ${campaignId}
    ORDER BY id ASC
  `);
  const skus = asRows<CampaignAiContext["skus"][number]>(skusRes);

  const skuImages = new Map<number, string>();
  for (const s of skus) {
    if (s.image_url) {
      const b64 = await fetchUrlAsBase64(s.image_url);
      if (b64) skuImages.set(s.id, b64);
    }
  }

  const { model } = getAiConfig();
  return { concepts, skus, skuImages, model };
}

async function processSingleVideoRow(
  campaignId: number,
  row: any,
  ctx: CampaignAiContext,
  mode: "sync_missing" | "sync_filled" | "reclassify",
  onProgress?: (step: string, logLine?: string) => Promise<void>
): Promise<{ status: "done" | "unavailable" | "failed"; errorMessage?: string; top1ConceptVal?: string }> {
  const { concepts, skus, skuImages, model } = ctx;
  const videoId = Number(row.video_id);
  const label = `ID ${videoId}`;
  let facts: any = null;

  if (mode === "reclassify" && (row.audio_transcript || row.visual_summary)) {
    facts = {
      audio_type: row.audio_type,
      audio_transcript: row.audio_transcript,
      on_screen_text: row.on_screen_text,
      hook_text: row.hook_text,
      visual_summary: row.visual_summary,
      detected_sku_id: row.detected_sku_id,
      product_match: row.product_match,
      product_match_confidence: row.product_match_confidence,
      visual_product_evidence: row.visual_product_evidence,
    };
  } else {
    if (row.content_uid) {
      const cachedRes = await db.execute(sql`
        SELECT audio_type, audio_transcript, on_screen_text, hook_text, visual_summary,
               detected_sku_id, product_match, product_match_confidence, visual_product_evidence
        FROM video_ai_insights
        WHERE content_uid = ${row.content_uid} AND status = 'done'
        LIMIT 1
      `);
      const cached = asRows<any>(cachedRes)[0];
      if (cached) facts = cached;
    }

    if (!facts) {
      await db.execute(sql`
        INSERT INTO video_ai_insights (video_id, campaign_id, content_uid, status)
        VALUES (${videoId}, ${campaignId}, ${row.content_uid || null}, 'processing')
        ON CONFLICT (video_id) DO UPDATE SET status = 'processing', updated_at = NOW()
      `);

      let tikwm: { playUrl: string; caption: string; duration: number };
      try {
        await onProgress?.(`${label}: Mengambil link media via tikwm...`, `${label} → Fetch metadata & link video TikTok...`);
        tikwm = await fetchTikwmMedia(row.link_video);
      } catch (err: any) {
        const msg = String(err?.message || "Video tidak tersedia");
        await onProgress?.(`${label}: Gagal (${msg})`, `${label} ✗ Unavailable: ${msg}`);
        await db.execute(sql`
          INSERT INTO video_ai_insights (video_id, campaign_id, content_uid, status, error_message, retry_count)
          VALUES (${videoId}, ${campaignId}, ${row.content_uid || null}, 'unavailable', ${msg}, 1)
          ON CONFLICT (video_id) DO UPDATE
          SET status = 'unavailable', error_message = ${msg}, retry_count = video_ai_insights.retry_count + 1, updated_at = NOW()
        `);
        return { status: "unavailable", errorMessage: msg };
      }

      await onProgress?.(`${label}: Ekstrak frame hybrid & audio MP3 (${tikwm.duration}s)...`, `${label} → Ekstrak frame hybrid & audio MP3 (${tikwm.duration}s)...`);
      const { frames, audioBase64 } = await extractMediaAssets(videoId, tikwm.playUrl, tikwm.duration);
      const targetSku = row.sku_id ? skus.find((s) => s.id === Number(row.sku_id)) : null;
      const refSkus = targetSku ? [targetSku] : skus;

      const pass1Content: any[] = [
        {
          type: "text",
          text: `Kamu analis konten & produk TikTok Affiliate.
Ekstrak fakta objektif dari video ini (audio MP3, ${frames.length} frame visual, caption) dan cocokkan produknya dengan daftar SKU resmi campaign.

Daftar SKU Campaign:
${JSON.stringify(
  refSkus.map((s) => ({ sku_id: s.id, product_id: s.product_id, nama_produk: s.nama_produk })),
  null,
  2
)}

Caption TikTok: ${tikwm.caption}
Durasi: ${tikwm.duration} detik

Balas HANYA JSON valid tanpa markdown:
{
  "audio_type": "voiceover" | "music_only" | "mixed" | "silent",
  "audio_transcript": "transkrip ucapan lengkap jika ada voiceover, atau deskripsi musik/lirik jika tanpa ucapan",
  "on_screen_text": "semua teks penting yang terlihat di layar",
  "hook_text": "hook 3-5 detik pertama (ucapan atau teks)",
  "visual_summary": "ringkasan adegan visual 2 kalimat",
  "detected_sku_id": <angka sku_id yang paling cocok atau null>,
  "product_match": true | false,
  "product_match_confidence": <0-100>,
  "visual_product_evidence": "penjelasan produk/kemasan yang terlihat dan kecocokannya dengan SKU resmi"
}`,
        },
      ];

      for (const s of refSkus) {
        const refB64 = skuImages.get(s.id);
        if (refB64) {
          pass1Content.push({
            type: "text",
            text: `Foto referensi resmi SKU ${s.id} (${s.nama_produk}):`,
          });
          pass1Content.push({
            type: "image_url",
            image_url: { url: `data:image/jpeg;base64,${refB64}` },
          });
        }
      }

      for (const fB64 of frames) {
        pass1Content.push({
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${fB64}` },
        });
      }
      if (audioBase64) {
        pass1Content.push({
          type: "input_audio",
          input_audio: { data: audioBase64, format: "mp3" },
        });
      }

      await onProgress?.(
        `${label}: Pass 1 AI membaca ${frames.length} frame + audio + cek produk...`,
        `${label} → Pass 1 AI: analisis ${frames.length} frame + audio + verifikasi SKU...`
      );
      facts = await call9Router([{ role: "user", content: pass1Content }], 0.1);
      await onProgress?.(
        `${label}: Pass 1 selesai (${facts?.audio_type || "-"}) | Hook: "${String(facts?.hook_text || "").slice(0, 60)}"`,
        `${label} • Audio: ${facts?.audio_type || "-"} | Produk: ${facts?.product_match ? "Cocok" : "Cek"} | Hook: "${String(facts?.hook_text || "").slice(0, 80)}"`
      );
    }
  }

  const calRes = await db.execute(sql`
    SELECT
      COALESCE(vai.human_concept_id,
        CASE WHEN v.concept ~ '^id:[0-9]+$' THEN SUBSTRING(v.concept FROM 4)::int ELSE NULL END
      ) AS final_concept_id,
      vai.hook_text,
      LEFT(COALESCE(vai.audio_transcript, ''), 220) AS transcript_sample,
      LEFT(COALESCE(vai.on_screen_text, ''), 160) AS screen_sample,
      vai.audio_type
    FROM video_ai_insights vai
    JOIN videos v ON v.id = vai.video_id
    WHERE vai.campaign_id = ${campaignId}
      AND vai.status = 'done'
      AND (
        vai.human_override = TRUE
        OR (COALESCE(v.concept_updated_by, '') != 'AI Auto-Tag' AND v.concept ~ '^id:[0-9]+$')
      )
    ORDER BY COALESCE(vai.human_updated_at, vai.updated_at) DESC
    LIMIT 5
  `);
  const calibrationExamples = asRows<any>(calRes).filter((c: any) => c.final_concept_id);

  const pass2Prompt = `Kamu adalah ahli klasifikasi konsep konten TikTok Affiliate.
Berdasarkan fakta video hasil ekstraksi di bawah ini, pilih TEPAT 3 konsep paling cocok dari Daftar Konsep Campaign (urutan ke-1 = pilihan terbaik yang wajib dipilih).

Aturan penting:
- Jika audio_type = "music_only" (tanpa voiceover), pertimbangkan kuat konsep bertipe Music + Caption kecuali ada tema visual yang jauh lebih dominan sesuai brief.
- Perhatikan contoh koreksi/keputusan tim sebelumnya jika tersedia.

Daftar Konsep Campaign:
${JSON.stringify(
  concepts.map((c) => ({
    concept_id: c.id,
    no_konsep: c.no_konsep,
    judul: c.judul_konsep,
    hook: c.hook,
    fitur_usp: c.fitur_usp,
    cta: c.cta,
    notes: c.notes,
  })),
  null,
  2
)}

${
  calibrationExamples.length > 0
    ? `Contoh Keputusan/Koreksi Tim Sebelumnya:\n${JSON.stringify(calibrationExamples, null, 2)}`
    : ""
}

Fakta Video:
${JSON.stringify(
  {
    audio_type: facts.audio_type,
    hook_text: facts.hook_text,
    on_screen_text: facts.on_screen_text,
    audio_transcript: String(facts.audio_transcript || "").slice(0, 1000),
    visual_summary: facts.visual_summary,
    product_match: facts.product_match,
  },
  null,
  2
)}

Balas HANYA JSON valid tanpa markdown:
{
  "top_concepts": [
    {"concept_id": <int>, "no_konsep": <int>, "judul": "...", "confidence": <0-100>, "reason": "..."},
    {"concept_id": <int>, "no_konsep": <int>, "judul": "...", "confidence": <0-100>, "reason": "..."},
    {"concept_id": <int>, "no_konsep": <int>, "judul": "...", "confidence": <0-100>, "reason": "..."}
  ]
}`;

  await onProgress?.(
    `${label}: Pass 2 AI menalar brief & memilih Top 3 konsep...`,
    `${label} → Pass 2 AI: menalar fakta + brief + kalibrasi tim...`
  );
  const pass2 = await call9Router([{ role: "user", content: pass2Prompt }], 0.1);
  const validIds = new Set(concepts.map((c) => c.id));
  const rawTop: any[] = Array.isArray(pass2?.top_concepts) ? pass2.top_concepts : [];
  const normalizedTop: TopConceptItem[] = [];

  for (const item of rawTop) {
    const matched =
      concepts.find((c) => c.id === Number(item?.concept_id)) ||
      concepts.find((c) => c.no_konsep === Number(item?.no_konsep));
    if (!matched || normalizedTop.some((x) => x.concept_id === matched.id)) continue;
    normalizedTop.push({
      concept_id: matched.id,
      no_konsep: matched.no_konsep,
      judul: matched.judul_konsep,
      confidence: Math.max(0, Math.min(100, Math.round(Number(item?.confidence) || 0))),
      reason: String(item?.reason || ""),
    });
  }
  if (normalizedTop.length === 0 && concepts.length > 0) {
    normalizedTop.push({
      concept_id: concepts[0].id,
      no_konsep: concepts[0].no_konsep,
      judul: concepts[0].judul_konsep,
      confidence: 50,
      reason: "Fallback konsep pertama",
    });
  }

  const top1 = normalizedTop[0];
  const detectedSkuId =
    facts.detected_sku_id && skus.some((s) => s.id === Number(facts.detected_sku_id))
      ? Number(facts.detected_sku_id)
      : null;
  const topJson = JSON.stringify(normalizedTop.slice(0, 3));

  await db.execute(sql`
    INSERT INTO video_ai_insights (
      video_id, campaign_id, content_uid, status, error_message,
      audio_type, audio_transcript, on_screen_text, hook_text, visual_summary,
      detected_sku_id, product_match, product_match_confidence, visual_product_evidence,
      top_concepts, ai_top1_concept_id, ai_top1_confidence, model_used, analyzed_at, updated_at
    )
    VALUES (
      ${videoId}, ${campaignId}, ${row.content_uid || null}, 'done', NULL,
      ${facts.audio_type || null}, ${facts.audio_transcript || null}, ${facts.on_screen_text || null},
      ${facts.hook_text || null}, ${facts.visual_summary || null},
      ${detectedSkuId}, ${typeof facts.product_match === "boolean" ? facts.product_match : null},
      ${facts.product_match_confidence != null ? Math.round(Number(facts.product_match_confidence)) : null},
      ${facts.visual_product_evidence || null},
      ${topJson}::jsonb, ${top1 && validIds.has(top1.concept_id) ? top1.concept_id : null},
      ${top1 ? top1.confidence : null}, ${model}, NOW(), NOW()
    )
    ON CONFLICT (video_id) DO UPDATE SET
      status = 'done',
      error_message = NULL,
      audio_type = EXCLUDED.audio_type,
      audio_transcript = EXCLUDED.audio_transcript,
      on_screen_text = EXCLUDED.on_screen_text,
      hook_text = EXCLUDED.hook_text,
      visual_summary = EXCLUDED.visual_summary,
      detected_sku_id = EXCLUDED.detected_sku_id,
      product_match = EXCLUDED.product_match,
      product_match_confidence = EXCLUDED.product_match_confidence,
      visual_product_evidence = EXCLUDED.visual_product_evidence,
      top_concepts = EXCLUDED.top_concepts,
      ai_top1_concept_id = EXCLUDED.ai_top1_concept_id,
      ai_top1_confidence = EXCLUDED.ai_top1_confidence,
      model_used = EXCLUDED.model_used,
      analyzed_at = NOW(),
      updated_at = NOW()
  `);

  let top1ConceptVal: string | undefined;
  if (top1) {
    await onProgress?.(
      `${label}: ✓ ${top1.no_konsep}. ${top1.judul} (${top1.confidence}%) — ${String(top1.reason || "").slice(0, 90)}`,
      `${label} ✓ Top 1: ${top1.no_konsep}. ${top1.judul} (${top1.confidence}%) — Thinking: ${top1.reason}`
    );
    const conceptVal = `id:${top1.concept_id}`;
    const updRes = await db.execute(sql`
      UPDATE videos
      SET concept = ${conceptVal},
          concept_updated_at = NOW(),
          concept_updated_by = 'AI Auto-Tag'
      WHERE id = ${videoId}
        AND (COALESCE(TRIM(concept), '') = '' OR concept = 'Auto-detected')
      RETURNING concept
    `);
    if (asRows(updRes).length > 0) {
      top1ConceptVal = conceptVal;
    }
  }

  return { status: "done", top1ConceptVal };
}

export async function analyzeSingleVideoById(campaignId: number, videoId: number) {
  const ctx = await loadCampaignAiContext(campaignId);
  if (ctx.concepts.length === 0) {
    throw new Error("Campaign belum memiliki Master Konsep.");
  }

  const videoRes = await db.execute(sql`
    SELECT
      v.id AS video_id,
      v.link_video,
      v.content_uid,
      v.concept,
      v.sku_id,
      vai.status AS insight_status,
      vai.audio_type,
      vai.audio_transcript,
      vai.on_screen_text,
      vai.hook_text,
      vai.visual_summary,
      vai.detected_sku_id,
      vai.product_match,
      vai.product_match_confidence,
      vai.visual_product_evidence
    FROM videos v
    JOIN campaign_creators cr ON cr.id = v.campaign_creator_id
    LEFT JOIN video_ai_insights vai ON vai.video_id = v.id
    WHERE v.id = ${videoId} AND cr.campaign_id = ${campaignId}
    LIMIT 1
  `);
  const row = asRows<any>(videoRes)[0];
  if (!row) throw new Error("Video tidak ditemukan di campaign ini.");
  if (!String(row.link_video || "").trim()) {
    throw new Error("Video belum memiliki Link TikTok.");
  }

  const hasPass1 = row.insight_status === "done" && (row.audio_transcript || row.visual_summary);
  try {
    return await processSingleVideoRow(
      campaignId,
      row,
      ctx,
      hasPass1 ? "reclassify" : "sync_missing"
    );
  } catch (err: any) {
    const msg = String(err?.message || "Gagal analisis video");
    await db.execute(sql`
      INSERT INTO video_ai_insights (video_id, campaign_id, content_uid, status, error_message, retry_count)
      VALUES (${videoId}, ${campaignId}, ${row.content_uid || null}, 'failed', ${msg}, 1)
      ON CONFLICT (video_id) DO UPDATE
      SET status = 'failed', error_message = ${msg}, retry_count = video_ai_insights.retry_count + 1, updated_at = NOW()
    `);
    throw err;
  }
}

async function runCampaignQueue(
  campaignId: number,
  jobId: number,
  mode: "sync_missing" | "sync_filled" | "reclassify"
) {
  let processed = 0;
  let success = 0;
  let failed = 0;

  try {
    const ctx = await loadCampaignAiContext(campaignId);
    if (ctx.concepts.length === 0) {
      await db.execute(sql`
        UPDATE video_ai_jobs
        SET status = 'failed', last_error = 'Campaign belum memiliki Master Konsep.', finished_at = NOW()
        WHERE id = ${jobId}
      `);
      return;
    }

    const videosRes =
      mode === "reclassify"
        ? await db.execute(sql`
            WITH video_gmv AS (
              SELECT content_uid, SUM(gmv) AS total_gmv
              FROM sales
              WHERE campaign_id = ${campaignId} AND COALESCE(content_uid, '') != ''
              GROUP BY content_uid
            ),
            video_ov AS (
              SELECT content_uid, MAX(video_views) AS max_views
              FROM organic_videos
              WHERE COALESCE(content_uid, '') != ''
              GROUP BY content_uid
            )
            SELECT
              v.id AS video_id,
              v.link_video,
              v.content_uid,
              v.concept,
              v.sku_id,
              vai.audio_type,
              vai.audio_transcript,
              vai.on_screen_text,
              vai.hook_text,
              vai.visual_summary,
              vai.detected_sku_id,
              vai.product_match,
              vai.product_match_confidence,
              vai.visual_product_evidence
            FROM videos v
            JOIN campaign_creators cr ON cr.id = v.campaign_creator_id
            JOIN video_ai_insights vai ON vai.video_id = v.id
            LEFT JOIN video_gmv vg ON vg.content_uid = v.content_uid
            LEFT JOIN video_ov ov ON ov.content_uid = v.content_uid
            WHERE cr.campaign_id = ${campaignId}
              AND vai.status = 'done'
            ORDER BY
              (COALESCE(vg.total_gmv, 0) > 0) DESC,
              COALESCE(vg.total_gmv, 0) DESC,
              GREATEST(COALESCE(v.scraped_views, 0), COALESCE(ov.max_views, 0)) DESC,
              v.id ASC
          `)
        : mode === "sync_filled"
          ? await db.execute(sql`
              WITH video_gmv AS (
                SELECT content_uid, SUM(gmv) AS total_gmv
                FROM sales
                WHERE campaign_id = ${campaignId} AND COALESCE(content_uid, '') != ''
                GROUP BY content_uid
              ),
              video_ov AS (
                SELECT content_uid, MAX(video_views) AS max_views
                FROM organic_videos
                WHERE COALESCE(content_uid, '') != ''
                GROUP BY content_uid
              )
              SELECT
                v.id AS video_id,
                v.link_video,
                v.content_uid,
                v.concept,
                v.sku_id
              FROM videos v
              JOIN campaign_creators cr ON cr.id = v.campaign_creator_id
              LEFT JOIN video_ai_insights vai ON vai.video_id = v.id
              LEFT JOIN video_gmv vg ON vg.content_uid = v.content_uid
              LEFT JOIN video_ov ov ON ov.content_uid = v.content_uid
              WHERE cr.campaign_id = ${campaignId}
                AND COALESCE(TRIM(v.link_video), '') != ''
                AND COALESCE(TRIM(v.concept), '') != ''
                AND v.concept != 'Auto-detected'
                AND COALESCE(vai.status, 'pending') NOT IN ('done', 'unavailable')
              ORDER BY
                (COALESCE(vg.total_gmv, 0) > 0) DESC,
                COALESCE(vg.total_gmv, 0) DESC,
                GREATEST(COALESCE(v.scraped_views, 0), COALESCE(ov.max_views, 0)) DESC,
                v.id ASC
            `)
          : await db.execute(sql`
              WITH video_gmv AS (
                SELECT content_uid, SUM(gmv) AS total_gmv
                FROM sales
                WHERE campaign_id = ${campaignId} AND COALESCE(content_uid, '') != ''
                GROUP BY content_uid
              ),
              video_ov AS (
                SELECT content_uid, MAX(video_views) AS max_views
                FROM organic_videos
                WHERE COALESCE(content_uid, '') != ''
                GROUP BY content_uid
              )
              SELECT
                v.id AS video_id,
                v.link_video,
                v.content_uid,
                v.concept,
                v.sku_id
              FROM videos v
              JOIN campaign_creators cr ON cr.id = v.campaign_creator_id
              LEFT JOIN video_ai_insights vai ON vai.video_id = v.id
              LEFT JOIN video_gmv vg ON vg.content_uid = v.content_uid
              LEFT JOIN video_ov ov ON ov.content_uid = v.content_uid
              WHERE cr.campaign_id = ${campaignId}
                AND COALESCE(TRIM(v.link_video), '') != ''
                AND (COALESCE(TRIM(v.concept), '') = '' OR v.concept = 'Auto-detected')
                AND COALESCE(vai.status, 'pending') NOT IN ('done', 'unavailable')
              ORDER BY
                (COALESCE(vg.total_gmv, 0) > 0) DESC,
                COALESCE(vg.total_gmv, 0) DESC,
                GREATEST(COALESCE(v.scraped_views, 0), COALESCE(ov.max_views, 0)) DESC,
                v.id ASC
            `);

    const queue = asRows<any>(videosRes);
    const activityLogs: Array<{ ts: string; line: string }> = [];
    const pushJobProgress = async (step: string, logLine?: string) => {
      if (logLine) {
        const ts = new Date().toLocaleTimeString("id-ID", { hour12: false, timeZone: "Asia/Jakarta" });
        activityLogs.push({ ts, line: logLine });
        if (activityLogs.length > 60) activityLogs.shift();
      }
      const logsJson = JSON.stringify(activityLogs);
      await db.execute(sql`
        UPDATE video_ai_jobs
        SET current_step = ${step},
            activity_logs = ${logsJson}::jsonb
        WHERE id = ${jobId}
      `);
    };

    await pushJobProgress(`Memulai antrean (${queue.length} video)...`, `Memulai Sync AI untuk ${queue.length} video (prioritas GMV tertinggi → Views tertinggi)`);

    for (let idx = 0; idx < queue.length; idx++) {
      const row = queue[idx];
      const jobCheck = await db.execute(sql`SELECT status FROM video_ai_jobs WHERE id = ${jobId}`);
      if (asRows<{ status: string }>(jobCheck)[0]?.status === "paused") {
        await pushJobProgress("Proses dihentikan oleh pengguna.", "Job dihentikan oleh pengguna.");
        break;
      }

      const videoId = Number(row.video_id);
      const prefix = `[${idx + 1}/${queue.length}]`;
      let lastErr: string | null = null;
      try {
        const res = await processSingleVideoRow(
          campaignId,
          row,
          ctx,
          mode,
          (step, logLine) => pushJobProgress(`${prefix} ${step}`, logLine ? `${prefix} ${logLine}` : undefined)
        );
        if (res.status === "done") {
          success++;
        } else {
          failed++;
          lastErr = res.errorMessage || null;
        }
      } catch (err: any) {
        const msg = String(err?.message || "Gagal analisis video");
        lastErr = msg;
        await pushJobProgress(`${prefix} ID ${videoId} ✗ Error: ${msg}`, `${prefix} ID ${videoId} ✗ Error: ${msg}`);
        await db.execute(sql`
          INSERT INTO video_ai_insights (video_id, campaign_id, content_uid, status, error_message, retry_count)
          VALUES (${videoId}, ${campaignId}, ${row.content_uid || null}, 'failed', ${msg}, 1)
          ON CONFLICT (video_id) DO UPDATE
          SET status = 'failed', error_message = ${msg}, retry_count = video_ai_insights.retry_count + 1, updated_at = NOW()
        `);
        failed++;
      }

      processed++;
      await db.execute(sql`
        UPDATE video_ai_jobs
        SET processed_count = ${processed},
            success_count = ${success},
            failed_count = ${failed},
            last_error = COALESCE(${lastErr}, last_error)
        WHERE id = ${jobId}
      `);

      if (mode === "sync_missing") {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    await db.execute(sql`
      UPDATE video_ai_jobs
      SET status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'completed' END,
          processed_count = ${processed},
          success_count = ${success},
          failed_count = ${failed},
          finished_at = NOW()
      WHERE id = ${jobId}
    `);
  } catch (err: any) {
    await db.execute(sql`
      UPDATE video_ai_jobs
      SET status = 'failed', last_error = ${String(err?.message || "Worker error")}, finished_at = NOW()
      WHERE id = ${jobId}
    `);
  }
}
