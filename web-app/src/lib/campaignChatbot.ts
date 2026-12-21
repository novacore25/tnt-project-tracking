import { db } from "@/db";
import { sql } from "drizzle-orm";

function asRows<T = any>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

function getChatAiConfig() {
  const baseUrl = (process.env.AI_ROUTER_URL || process.env.OPENAI_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const apiKey = (process.env.AI_ROUTER_API_KEY || process.env.OPENAI_API_KEY || "").trim();
  const model = (process.env.AI_CHAT_MODEL || "gemini/gemini-3-flash-preview").trim();
  if (!baseUrl || !apiKey) {
    throw new Error("AI_ROUTER_URL atau AI_ROUTER_API_KEY belum dikonfigurasi di environment server.");
  }
  return { baseUrl, apiKey, model };
}

function parseCompletionResponse(raw: string): { content: string; tool_calls?: any[] } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed);
    const msg = parsed?.choices?.[0]?.message;
    return {
      content: String(msg?.content || ""),
      tool_calls: Array.isArray(msg?.tool_calls) ? msg.tool_calls : undefined,
    };
  }
  const contentParts: string[] = [];
  const toolCallMap = new Map<number, any>();
  for (const line of trimmed.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("data: ")) continue;
    const payload = t.slice(6);
    if (payload === "[DONE]") break;
    try {
      const obj = JSON.parse(payload);
      const delta = obj?.choices?.[0]?.delta;
      if (delta?.content) contentParts.push(delta.content);
      if (Array.isArray(delta?.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index || 0);
          const cur = toolCallMap.get(idx) || {
            id: tc.id || `call_${idx}`,
            type: "function",
            function: { name: "", arguments: "" },
          };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.function.name += tc.function.name;
          if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
          toolCallMap.set(idx, cur);
        }
      }
    } catch {
      // ignore partial SSE chunk
    }
  }
  return {
    content: contentParts.join(""),
    tool_calls: toolCallMap.size > 0 ? Array.from(toolCallMap.values()) : undefined,
  };
}

async function callChatRouter(
  messages: any[],
  tools?: any[],
  onDelta?: (chunk: string) => void
): Promise<{ content: string; tool_calls?: any[] }> {
  const { baseUrl, apiKey, model } = getChatAiConfig();
  const fallbackModel = "gemini/gemini-3-flash-preview";

  const attempt = async (targetModel: string, timeoutMs: number) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const body: any = {
        model: targetModel,
        messages,
        temperature: 0.3,
        stream: Boolean(onDelta),
      };
      if (tools && tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
      }
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`9Router HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      if (!onDelta || !res.body) {
        const rawText = await res.text();
        return parseCompletionResponse(rawText);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const contentParts: string[] = [];
      const toolCallMap = new Map<number, any>();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data: ")) continue;
          const payload = t.slice(6);
          if (payload === "[DONE]") break;
          try {
            const obj = JSON.parse(payload);
            if (obj?.error) {
              throw new Error(obj.error?.message || JSON.stringify(obj.error));
            }
            const delta = obj?.choices?.[0]?.delta;
            if (delta?.content) {
              contentParts.push(delta.content);
              onDelta(delta.content);
            }
            if (Array.isArray(delta?.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = Number(tc.index || 0);
                const cur = toolCallMap.get(idx) || {
                  id: tc.id || `call_${idx}`,
                  type: "function",
                  function: { name: "", arguments: "" },
                };
                if (tc.id) cur.id = tc.id;
                if (tc.function?.name) cur.function.name += tc.function.name;
                if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
                toolCallMap.set(idx, cur);
              }
            }
          } catch {
            // ignore partial SSE chunk
          }
        }
      }

      return {
        content: contentParts.join(""),
        tool_calls: toolCallMap.size > 0 ? Array.from(toolCallMap.values()) : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await attempt(model, model === fallbackModel ? 65000 : 35000);
  } catch (err) {
    if (model !== fallbackModel) {
      return await attempt(fallbackModel, 65000);
    }
    throw err;
  }
}

const CHATBOT_TOOLS = [
  {
    type: "function",
    function: {
      name: "list_campaigns",
      description:
        "Ambil daftar campaign beserta ringkasan GMV, ads, jumlah kreator approved, dan jumlah video aktual.",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["aktif", "selesai", "all"] },
          search: { type: "string", description: "Kata kunci nama campaign/brand (opsional)" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_performance",
      description:
        "Ambil detail metrik performa 1 campaign secara akurat: total_gmv, total_gmv_video, total_gmv_live, total_ads_spend, total_ads_gmv, total_creators_approved, total_videos_uploaded, dan top_skus.",
      parameters: {
        type: "object",
        properties: {
          campaign_id: { type: "integer" },
        },
        required: ["campaign_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_winning_videos_insights",
      description:
        "Ambil video dengan GMV atau Views tertinggi beserta transkrip audio, hook, teks di layar, ringkasan visual, dan reasoning konsep AI dari video_ai_insights.",
      parameters: {
        type: "object",
        properties: {
          campaign_id: { type: "integer" },
          limit: { type: "integer", description: "Maksimal 15" },
          order_by: { type: "string", enum: ["gmv", "views"] },
        },
        required: ["campaign_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_campaign_concepts",
      description:
        "Ambil daftar master konsep brief (judul, hook, fitur_usp, cta) beserta jumlah video & total GMV per konsep.",
      parameters: {
        type: "object",
        properties: {
          campaign_id: { type: "integer" },
        },
        required: ["campaign_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_payment_status",
      description:
        "Cek status antrean pembayaran kreator (payment_batches & payment_items): batch mana yang masih di Manager, Executive, Finance, Siap Transfer, atau Lunas.",
      parameters: {
        type: "object",
        properties: {
          campaign_id: { type: "integer", description: "Opsional: filter per campaign" },
          status: {
            type: "string",
            description: "Opsional: filter status batch (misal PENDING_MANAGER, PENDING_FINANCE, PAID)",
          },
          limit: { type: "integer", description: "Maksimal 25" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_staging_creators",
      description:
        "Cari kandidat kreator potensial di Staging Creator (creator_staging) berdasarkan niche, followers, GMV video/live, channel fokus (video/live), atau level.",
      parameters: {
        type: "object",
        properties: {
          niche: { type: "string", description: "Kata kunci niche (misal skincare, beauty)" },
          min_followers: { type: "integer" },
          min_gmv_video: { type: "number" },
          min_gmv_live: { type: "number" },
          channel_focus: { type: "string", enum: ["video", "live", "all"] },
          level: { type: "string" },
          limit: { type: "integer", description: "Maksimal 15" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_creator_pool_and_history",
      description:
        "Cari kreator di Creator Pool utama dan analisis histori performanya di setiap campaign yang pernah diikuti (GMV per campaign, jumlah video, status approval) untuk pertimbangan re-hire di campaign mirip.",
      parameters: {
        type: "object",
        properties: {
          search: { type: "string", description: "Opsional: username atau display_name kreator" },
          campaign_keyword: {
            type: "string",
            description: "Opsional: cari kreator yang pernah sukses di campaign bernama/kategori mirip",
          },
          min_total_gmv: { type: "number", description: "Opsional: minimal total GMV historis" },
          limit: { type: "integer", description: "Maksimal 15" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_user_memory",
      description:
        "Simpan atau perbarui memori/preferensi permanen khusus untuk user ini (gaya skrip, fokus metrik, instruksi khusus) agar diingat di semua sesi chat berikutnya.",
      parameters: {
        type: "object",
        properties: {
          memory_key: { type: "string", description: "Kunci singkat lowercase_snake_case" },
          content: { type: "string", description: "Isi memori yang jelas dan ringkas" },
        },
        required: ["memory_key", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_user_memory",
      description: "Hapus memori user berdasarkan memory_key jika user meminta melupakan sesuatu.",
      parameters: {
        type: "object",
        properties: {
          memory_key: { type: "string" },
        },
        required: ["memory_key"],
      },
    },
  },
];

const GLOBAL_CHAT_ROLES = new Set(["admin", "manager", "executive"]);

async function getUserAllowedCampaignIds(userId: string, role: string): Promise<number[] | null> {
  if (GLOBAL_CHAT_ROLES.has(role) || role === "finance") return null; // null = all campaigns
  const rows = asRows<{ all_campaigns: boolean; campaign_id: number | null }>(
    await db.execute(sql`
      SELECT all_campaigns, campaign_id
      FROM user_campaigns
      WHERE user_id::text = ${userId}
    `)
  );
  if (rows.some((r) => r.all_campaigns)) return null;
  return rows.map((r) => Number(r.campaign_id)).filter((id) => id > 0);
}

function getToolsForRole(role: string) {
  if (role === "anggota") {
    return CHATBOT_TOOLS.filter((t) => t.function.name !== "get_payment_status");
  }
  return CHATBOT_TOOLS;
}

async function executeChatTool(userId: string, userRole: string, name: string, args: any): Promise<any> {
  const allowedCampaignIds = await getUserAllowedCampaignIds(userId, userRole);
  const canAccessCampaign = (cid: number) =>
    allowedCampaignIds === null || allowedCampaignIds.includes(cid);

  if (name === "get_payment_status" && userRole === "anggota") {
    return { error: "Akses ditolak: data keuangan/pembayaran hanya untuk Manager, Finance, atau Executive." };
  }

  if (name === "list_campaigns") {
    const status = args?.status && args.status !== "all" ? String(args.status) : null;
    const search = args?.search ? `%${String(args.search).trim()}%` : null;
    if (allowedCampaignIds !== null && allowedCampaignIds.length === 0) {
      return [];
    }
    const rows = asRows(
      await db.execute(sql`
        WITH cc_counts AS (
          SELECT campaign_id,
                 COUNT(*) FILTER (WHERE approval = 'approved')::int AS total_creators_approved
          FROM campaign_creators
          GROUP BY campaign_id
        ),
        vid_counts AS (
          SELECT cc.campaign_id,
                 COUNT(v.id) FILTER (WHERE v.link_video IS NOT NULL OR v.content_uid IS NOT NULL)::int AS total_videos_uploaded
          FROM videos v
          JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
          GROUP BY cc.campaign_id
        )
        SELECT
          c.id, c.nama, c.status, c.tipe_campaign, c.campaign_group, c.start_date, c.end_date,
          c.target_gmv, c.target_video, c.target_creator,
          ROUND(COALESCE(v.total_gmv, 0)) AS total_gmv,
          ROUND(COALESCE(v.total_gmv_video, 0)) AS total_gmv_video,
          ROUND(COALESCE(v.total_gmv_live, 0)) AS total_gmv_live,
          ROUND(COALESCE(v.total_ads_spend, 0)) AS total_ads_spend,
          ROUND(COALESCE(v.total_ads_gmv, 0)) AS total_ads_gmv,
          COALESCE(ccc.total_creators_approved, 0) AS total_creators_approved,
          COALESCE(vc.total_videos_uploaded, 0) AS total_videos_uploaded
        FROM campaigns c
        LEFT JOIN vw_campaign_summary v ON v.campaign_id = c.id
        LEFT JOIN cc_counts ccc ON ccc.campaign_id = c.id
        LEFT JOIN vid_counts vc ON vc.campaign_id = c.id
        WHERE (${status}::text IS NULL OR c.status = ${status})
          AND (${search}::text IS NULL OR c.nama ILIKE ${search})
        ORDER BY (c.status = 'aktif') DESC, COALESCE(v.total_gmv, 0) DESC
        LIMIT 50
      `)
    );
    return allowedCampaignIds === null
      ? rows.slice(0, 30)
      : rows.filter((r: any) => canAccessCampaign(Number(r.id))).slice(0, 30);
  }

  if (name === "get_campaign_performance") {
    const cid = Number(args?.campaign_id);
    if (!cid) return { error: "campaign_id wajib diisi" };
    if (!canAccessCampaign(cid)) {
      return { error: "Anda tidak memiliki akses ke campaign ini." };
    }
    const [summary, countsRes, topSkus] = await Promise.all([
      db.execute(sql`
        SELECT
          c.id, c.nama, c.status, c.tipe_campaign, c.campaign_group, c.start_date, c.end_date,
          c.target_gmv, c.target_video, c.target_creator,
          ROUND(COALESCE(v.total_gmv, 0)) AS total_gmv,
          ROUND(COALESCE(v.total_gmv_video, 0)) AS total_gmv_video,
          ROUND(COALESCE(v.total_gmv_live, 0)) AS total_gmv_live,
          ROUND(COALESCE(v.total_ads_spend, 0)) AS total_ads_spend,
          ROUND(COALESCE(v.total_ads_gmv, 0)) AS total_ads_gmv
        FROM campaigns c
        LEFT JOIN vw_campaign_summary v ON v.campaign_id = c.id
        WHERE c.id = ${cid}
        LIMIT 1
      `),
      db.execute(sql`
        SELECT
          (SELECT COUNT(*)::int FROM campaign_creators WHERE campaign_id = ${cid} AND approval = 'approved') AS total_creators_approved,
          (SELECT COUNT(v.id)::int FROM videos v JOIN campaign_creators cc ON cc.id = v.campaign_creator_id WHERE cc.campaign_id = ${cid} AND (v.link_video IS NOT NULL OR v.content_uid IS NOT NULL)) AS total_videos_uploaded,
          (SELECT COUNT(v.id)::int FROM videos v JOIN campaign_creators cc ON cc.id = v.campaign_creator_id WHERE cc.campaign_id = ${cid} AND v.vt_approval = 'approved') AS total_videos_approved
      `),
      db.execute(sql`
        SELECT sk.id AS sku_id, sk.product_id, sk.nama_produk,
               ROUND(COALESCE(SUM(s.gmv), 0)) AS gmv,
               COALESCE(SUM(s.quantity), 0)::int AS qty_sold
        FROM skus sk
        LEFT JOIN sales s ON s.sku_id = sk.id AND s.campaign_id = ${cid}
        WHERE sk.campaign_id = ${cid}
        GROUP BY sk.id, sk.product_id, sk.nama_produk
        ORDER BY gmv DESC
        LIMIT 10
      `),
    ]);
    const cRow = asRows(summary)[0] || null;
    const cnt = asRows(countsRes)[0] || {};
    return {
      campaign: cRow ? { ...cRow, ...cnt } : null,
      top_skus: asRows(topSkus),
    };
  }

  if (name === "get_winning_videos_insights") {
    const cid = Number(args?.campaign_id);
    const limit = Math.min(15, Math.max(1, Number(args?.limit) || 10));
    const orderBy = args?.order_by === "views" ? "views" : "gmv";
    if (!cid) return { error: "campaign_id wajib diisi" };
    if (!canAccessCampaign(cid)) {
      return { error: "Anda tidak memiliki akses ke campaign ini." };
    }

    return asRows(
      await db.execute(sql`
        WITH video_gmv AS (
          SELECT content_uid, ROUND(SUM(gmv)) AS gmv, SUM(quantity) AS sold
          FROM sales
          WHERE campaign_id = ${cid} AND COALESCE(content_uid, '') != ''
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
          cr_main.username AS creator_username,
          v.link_video,
          v.concept,
          COALESCE(vg.gmv, 0) AS gmv,
          COALESCE(vg.sold, 0) AS sold,
          GREATEST(COALESCE(v.scraped_views, 0), COALESCE(ov.max_views, 0)) AS views,
          vai.audio_type,
          vai.hook_text,
          vai.on_screen_text,
          LEFT(COALESCE(vai.audio_transcript, ''), 700) AS audio_transcript,
          vai.visual_summary,
          vai.product_match,
          vai.top_concepts
        FROM videos v
        JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
        JOIN creators cr_main ON cr_main.id = cc.creator_id
        LEFT JOIN video_ai_insights vai ON vai.video_id = v.id AND vai.status = 'done'
        LEFT JOIN video_gmv vg ON vg.content_uid = v.content_uid
        LEFT JOIN video_ov ov ON ov.content_uid = v.content_uid
        WHERE cc.campaign_id = ${cid}
          AND COALESCE(TRIM(v.link_video), '') != ''
        ORDER BY
          CASE WHEN ${orderBy} = 'views' THEN GREATEST(COALESCE(v.scraped_views, 0), COALESCE(ov.max_views, 0)) ELSE COALESCE(vg.gmv, 0) END DESC,
          COALESCE(vg.gmv, 0) DESC,
          GREATEST(COALESCE(v.scraped_views, 0), COALESCE(ov.max_views, 0)) DESC
        LIMIT ${limit}
      `)
    );
  }

  if (name === "get_campaign_concepts") {
    const cid = Number(args?.campaign_id);
    if (!cid) return { error: "campaign_id wajib diisi" };
    if (!canAccessCampaign(cid)) {
      return { error: "Anda tidak memiliki akses ke campaign ini." };
    }
    return asRows(
      await db.execute(sql`
        WITH video_gmv AS (
          SELECT content_uid, SUM(gmv) AS gmv
          FROM sales
          WHERE campaign_id = ${cid} AND COALESCE(content_uid, '') != ''
          GROUP BY content_uid
        )
        SELECT
          cc.id AS concept_id, cc.no_konsep, cc.judul_konsep, cc.hook, cc.fitur_usp, cc.cta, cc.notes,
          COUNT(v.id)::int AS total_videos,
          ROUND(COALESCE(SUM(vg.gmv), 0)) AS total_gmv
        FROM campaign_concepts cc
        LEFT JOIN videos v ON v.concept = ('id:' || cc.id::text)
          AND EXISTS (
            SELECT 1 FROM campaign_creators cr
            WHERE cr.id = v.campaign_creator_id AND cr.campaign_id = ${cid}
          )
        LEFT JOIN video_gmv vg ON vg.content_uid = v.content_uid
        WHERE cc.campaign_id = ${cid}
        GROUP BY cc.id, cc.no_konsep, cc.judul_konsep, cc.hook, cc.fitur_usp, cc.cta, cc.notes
        ORDER BY cc.no_konsep ASC, cc.id ASC
      `)
    );
  }

  if (name === "get_payment_status") {
    const cid = args?.campaign_id ? Number(args.campaign_id) : null;
    const status = args?.status ? String(args.status).trim() : null;
    const limit = Math.min(25, Math.max(1, Number(args?.limit) || 15));
    return asRows(
      await db.execute(sql`
        SELECT
          pb.id AS batch_id,
          c.nama AS campaign_nama,
          pb.campaign_id,
          pb.batch_label,
          pb.status AS batch_status,
          pb.submitted_at,
          pb.paid_at,
          COUNT(pi.id)::int AS total_items,
          ROUND(COALESCE(SUM(pi.nominal), 0)) AS total_nominal,
          COUNT(pi.id) FILTER (WHERE pi.final_status = 'paid')::int AS paid_items,
          COUNT(pi.id) FILTER (WHERE pi.final_status = 'ready_to_pay')::int AS ready_to_pay_items
        FROM payment_batches pb
        JOIN campaigns c ON c.id = pb.campaign_id
        LEFT JOIN payment_items pi ON pi.batch_id = pb.id
        WHERE (${cid}::int IS NULL OR pb.campaign_id = ${cid})
          AND (${status}::text IS NULL OR UPPER(pb.status) = UPPER(${status}))
        GROUP BY pb.id, c.nama, pb.campaign_id, pb.batch_label, pb.status, pb.submitted_at, pb.paid_at
        ORDER BY pb.created_at DESC
        LIMIT ${limit}
      `)
    );
  }

  if (name === "search_staging_creators") {
    const niche = args?.niche ? `%${String(args.niche).trim()}%` : null;
    const minFollowers = args?.min_followers ? Number(args.min_followers) : null;
    const minGmvVideo = args?.min_gmv_video ? Number(args.min_gmv_video) : null;
    const minGmvLive = args?.min_gmv_live ? Number(args.min_gmv_live) : null;
    const channelFocus = args?.channel_focus && args.channel_focus !== "all" ? String(args.channel_focus) : null;
    const level = args?.level ? `%${String(args.level).trim()}%` : null;
    const limit = Math.min(15, Math.max(1, Number(args?.limit) || 10));

    return asRows(
      await db.execute(sql`
        SELECT
          id, username, display_name, level, followers, primary_niche,
          ROUND(COALESCE(gmv_30d, 0)) AS gmv_30d,
          ROUND(COALESCE(gmv_30d_video, 0)) AS gmv_30d_video,
          ROUND(COALESCE(gmv_30d_live, 0)) AS gmv_30d_live,
          pct_video, pct_live, avg_video_views, avg_live_views,
          no_whatsapp, email, status_staging
        FROM creator_staging
        WHERE (${niche}::text IS NULL OR primary_niche ILIKE ${niche})
          AND (${minFollowers}::bigint IS NULL OR COALESCE(followers, 0) >= ${minFollowers})
          AND (${minGmvVideo}::numeric IS NULL OR COALESCE(gmv_30d_video, 0) >= ${minGmvVideo})
          AND (${minGmvLive}::numeric IS NULL OR COALESCE(gmv_30d_live, 0) >= ${minGmvLive})
          AND (${level}::text IS NULL OR COALESCE(level, '') ILIKE ${level})
          AND (
            ${channelFocus}::text IS NULL
            OR (${channelFocus} = 'video' AND COALESCE(pct_video, 0) >= 60)
            OR (${channelFocus} = 'live' AND COALESCE(pct_live, 0) >= 60)
          )
        ORDER BY COALESCE(gmv_30d, 0) DESC
        LIMIT ${limit}
      `)
    );
  }

  if (name === "search_creator_pool_and_history") {
    const search = args?.search ? `%${String(args.search).trim()}%` : null;
    const campaignKw = args?.campaign_keyword ? `%${String(args.campaign_keyword).trim()}%` : null;
    const minTotalGmv = args?.min_total_gmv ? Number(args.min_total_gmv) : null;
    const limit = Math.min(15, Math.max(1, Number(args?.limit) || 10));

    return asRows(
      await db.execute(sql`
        WITH creator_camp_stats AS (
          SELECT
            cc.creator_id,
            cc.campaign_id,
            cam.nama AS campaign_nama,
            cc.approval,
            COUNT(v.id) FILTER (WHERE v.link_video IS NOT NULL OR v.content_uid IS NOT NULL)::int AS videos_count,
            ROUND(COALESCE((
              SELECT SUM(s.gmv)
              FROM sales s
              WHERE s.campaign_id = cc.campaign_id
                AND LOWER(s.creator_username) = LOWER(c.username)
            ), 0)) AS campaign_gmv
          FROM campaign_creators cc
          JOIN creators c ON c.id = cc.creator_id
          JOIN campaigns cam ON cam.id = cc.campaign_id
          LEFT JOIN videos v ON v.campaign_creator_id = cc.id
          GROUP BY cc.creator_id, cc.campaign_id, cam.nama, cc.approval, c.username
        )
        SELECT
          c.id AS creator_id,
          c.username,
          c.display_name,
          c.tier,
          c.no_wa,
          COUNT(DISTINCT ccs.campaign_id)::int AS campaigns_joined,
          COALESCE(SUM(ccs.videos_count), 0)::int AS total_videos_delivered,
          ROUND(COALESCE(SUM(ccs.campaign_gmv), 0)) AS total_historical_gmv,
          JSON_AGG(
            JSON_BUILD_OBJECT(
              'campaign_id', ccs.campaign_id,
              'campaign_nama', ccs.campaign_nama,
              'approval', ccs.approval,
              'videos_count', ccs.videos_count,
              'gmv', ccs.campaign_gmv
            ) ORDER BY ccs.campaign_gmv DESC
          ) AS campaign_history
        FROM creators c
        JOIN creator_camp_stats ccs ON ccs.creator_id = c.id
        WHERE (${search}::text IS NULL OR c.username ILIKE ${search} OR COALESCE(c.display_name, '') ILIKE ${search})
          AND (${campaignKw}::text IS NULL OR EXISTS (
            SELECT 1 FROM creator_camp_stats sub
            WHERE sub.creator_id = c.id AND sub.campaign_nama ILIKE ${campaignKw}
          ))
        GROUP BY c.id, c.username, c.display_name, c.tier, c.no_wa
        HAVING (${minTotalGmv}::numeric IS NULL OR COALESCE(SUM(ccs.campaign_gmv), 0) >= ${minTotalGmv})
        ORDER BY total_historical_gmv DESC
        LIMIT ${limit}
      `)
    );
  }

  if (name === "save_user_memory") {
    const key = String(args?.memory_key || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 60);
    const content = String(args?.content || "").trim().slice(0, 1000);
    if (!key || !content) return { error: "memory_key dan content wajib diisi" };
    await db.execute(sql`
      INSERT INTO ai_user_memories (user_id, memory_key, content, updated_at)
      VALUES (${userId}::uuid, ${key}, ${content}, NOW())
      ON CONFLICT (user_id, memory_key) DO UPDATE
      SET content = EXCLUDED.content, updated_at = NOW()
    `);
    return { ok: true, memory_key: key };
  }

  if (name === "delete_user_memory") {
    const key = String(args?.memory_key || "").trim().toLowerCase();
    if (!key) return { error: "memory_key wajib diisi" };
    await db.execute(sql`
      DELETE FROM ai_user_memories
      WHERE user_id = ${userId}::uuid AND memory_key = ${key}
    `);
    return { ok: true, deleted: key };
  }

  return { error: `Tool tidak dikenal: ${name}` };
}

async function maybeRollContextSummary(
  userId: string,
  sessionId: number,
  currentSummary: string | null,
  summarizedUpToId: number
) {
  const recentWindow = asRows<{ id: number }>(
    await db.execute(sql`
      SELECT id FROM ai_chat_messages
      WHERE session_id = ${sessionId}
      ORDER BY id DESC
      LIMIT 18
    `)
  );
  if (recentWindow.length < 18) return;
  const oldestRecentId = recentWindow[recentWindow.length - 1].id;

  const toSummarize = asRows<{ id: number; role: string; content: string }>(
    await db.execute(sql`
      SELECT id, role, content
      FROM ai_chat_messages
      WHERE session_id = ${sessionId}
        AND id > ${summarizedUpToId}
        AND id < ${oldestRecentId}
      ORDER BY id ASC
      LIMIT 40
    `)
  );
  if (toSummarize.length < 4) return;

  const lastSummarizedId = toSummarize[toSummarize.length - 1].id;
  const transcript = toSummarize
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 800)}`)
    .join("\n");

  const prompt = `Tugas ganda:
1. Gabungkan "Ringkasan Sebelumnya" + "Pesan Tambahan" menjadi ringkasan konteks yang padat (maks 250 kata, Bahasa Indonesia) dengan mempertahankan nama campaign, angka penting, keputusan strategi, dan skrip yang disetujui.
2. Ekstrak jika ada preferensi/kebiasaan/instruksi permanen baru dari user (misal gaya skrip, fokus metrik, format laporan) untuk disimpan ke memori jangka panjang user. Jika tidak ada, kosongkan array.

Ringkasan Sebelumnya:
${currentSummary || "(Belum ada)"}

Pesan Tambahan:
${transcript}

Balas HANYA JSON valid tanpa markdown:
{
  "summary": "...",
  "new_memories": [
    {"memory_key": "snake_case_key", "content": "..."}
  ]
}`;

  try {
    const res = await callChatRouter([{ role: "user", content: prompt }]);
    const cleaned = res.content.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first === -1 || last <= first) return;
    const parsed = JSON.parse(cleaned.slice(first, last + 1));

    if (parsed?.summary) {
      await db.execute(sql`
        UPDATE ai_chat_sessions
        SET context_summary = ${String(parsed.summary).trim()},
            summarized_up_to_id = ${lastSummarizedId},
            updated_at = NOW()
        WHERE id = ${sessionId}
      `);
    }

    if (Array.isArray(parsed?.new_memories)) {
      for (const m of parsed.new_memories.slice(0, 5)) {
        const key = String(m?.memory_key || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 60);
        const content = String(m?.content || "").trim().slice(0, 1000);
        if (!key || !content) continue;
        await db.execute(sql`
          INSERT INTO ai_user_memories (user_id, memory_key, content, updated_at)
          VALUES (${userId}::uuid, ${key}, ${content}, NOW())
          ON CONFLICT (user_id, memory_key) DO UPDATE
          SET content = EXCLUDED.content, updated_at = NOW()
        `);
      }
    }
  } catch {
    // non-fatal if summary/auto-memory fails
  }
}

export async function runCampaignChatTurn(params: {
  userId: string;
  userName: string;
  userRole: string;
  sessionId?: number | null;
  message: string;
  currentCampaignId?: number | null;
  onDelta?: (chunk: string) => void;
  onStatus?: (statusText: string) => void;
}) {
  const { userId, userName, userRole, message, currentCampaignId, onDelta, onStatus } = params;
  let sessionId = params.sessionId ? Number(params.sessionId) : 0;

  if (sessionId) {
    const check = asRows(
      await db.execute(sql`
        SELECT id, context_summary, summarized_up_to_id
        FROM ai_chat_sessions
        WHERE id = ${sessionId} AND user_id = ${userId}::uuid
        LIMIT 1
      `)
    );
    if (check.length === 0) sessionId = 0;
  }

  if (!sessionId) {
    const title = message.trim().slice(0, 60) || "Obrolan Baru";
    const created = asRows<{ id: number }>(
      await db.execute(sql`
        INSERT INTO ai_chat_sessions (user_id, title, last_campaign_id)
        VALUES (${userId}::uuid, ${title}, ${currentCampaignId || null})
        RETURNING id
      `)
    );
    sessionId = Number(created[0].id);
  } else if (currentCampaignId) {
    await db.execute(sql`
      UPDATE ai_chat_sessions SET last_campaign_id = ${currentCampaignId}, updated_at = NOW()
      WHERE id = ${sessionId} AND user_id = ${userId}::uuid
    `);
  }

  await db.execute(sql`
    INSERT INTO ai_chat_messages (session_id, role, content)
    VALUES (${sessionId}, 'user', ${message})
  `);

  const [sessionRows, memoryRows, recentRows] = await Promise.all([
    db.execute(sql`
      SELECT context_summary, summarized_up_to_id
      FROM ai_chat_sessions
      WHERE id = ${sessionId} AND user_id = ${userId}::uuid
      LIMIT 1
    `),
    db.execute(sql`
      SELECT memory_key, content
      FROM ai_user_memories
      WHERE user_id = ${userId}::uuid
      ORDER BY updated_at DESC
      LIMIT 30
    `),
    db.execute(sql`
      SELECT id, role, content
      FROM ai_chat_messages
      WHERE session_id = ${sessionId}
      ORDER BY id DESC
      LIMIT 18
    `),
  ]);

  const sess = asRows<{ context_summary: string | null; summarized_up_to_id: number }>(sessionRows)[0];
  const memories = asRows<{ memory_key: string; content: string }>(memoryRows);
  const recentMessages = asRows<{ id: number; role: string; content: string }>(recentRows).reverse();

  const today = new Date().toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "long",
    year: "numeric",
  });

  const systemPrompt = `Kamu adalah TNT Campaign AI Assistant untuk internal manajemen TNT Agency.
User saat ini: ${userName} (Role: ${userRole}).
Tanggal hari ini: ${today}.
${currentCampaignId ? `Halaman campaign yang sedang dibuka user: campaign_id = ${currentCampaignId}.` : "User sedang berada di halaman umum (bukan halaman campaign spesifik)."}

Aturan mutlak:
1. Jawab dalam Bahasa Indonesia yang tajam, ringkas, dan berbasis data nyata (format Markdown rapi).
2. JANGAN pernah mengarang angka GMV, views, jumlah kreator, jumlah video, atau transkrip. Selalu panggil tool yang tersedia terlebih dahulu.
3. JANGAN tertukar antar metrik:
   - \`total_creators_approved\` = jumlah kreator (orang).
   - \`total_videos_uploaded\` = jumlah video yang diunggah.
   Selalu sebut keduanya secara terpisah dan presisi.
4. Jika user meminta skrip video/evaluasi konten, panggil get_winning_videos_insights dan get_campaign_concepts dulu.
5. Jika user mencari kreator terbaik lintas campaign atau kandidat baru, gunakan search_creator_pool_and_history dan/atau search_staging_creators.
6. Jika user menanyakan tagihan/keuangan/pembayaran, gunakan get_payment_status.
7. Gunakan save_user_memory bila user menyebut preferensi permanen, dan hormati memori user di bawah ini.

Memori Jangka Panjang User (${userName}):
${memories.length > 0 ? memories.map((m) => `- [${m.memory_key}]: ${m.content}`).join("\n") : "(Belum ada memori tersimpan untuk user ini)"}

${sess?.context_summary ? `Ringkasan Konteks Obrolan Sebelumnya:\n${sess.context_summary}` : ""}`;

  const llmMessages: any[] = [
    { role: "system", content: systemPrompt },
    ...recentMessages.map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content,
    })),
  ];

  let finalReply = "";
  const activeTools = getToolsForRole(userRole);
  for (let step = 0; step < 6; step++) {
    const res = await callChatRouter(llmMessages, activeTools, onDelta);
    if (res.tool_calls && res.tool_calls.length > 0) {
      llmMessages.push({
        role: "assistant",
        content: res.content || null,
        tool_calls: res.tool_calls,
      });
      for (const tc of res.tool_calls) {
        let parsedArgs: any = {};
        try {
          parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          parsedArgs = {};
        }
        onStatus?.(`Mengambil data (${tc.function?.name})...`);
        let toolResult: any;
        try {
          toolResult = await executeChatTool(userId, userRole, tc.function?.name, parsedArgs);
        } catch (toolErr: any) {
          console.error(`[campaignChatbot] tool ${tc.function?.name} error:`, toolErr);
          toolResult = { error: toolErr?.message || `Gagal menjalankan ${tc.function?.name}` };
        }
        llmMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(toolResult),
        });
      }
      continue;
    }
    finalReply = res.content || "Maaf, tidak ada respons dari model AI.";
    break;
  }

  if (!finalReply) {
    finalReply = "Maaf, batas langkah pencarian data tercapai. Coba perjelas pertanyaan Anda.";
    onDelta?.(finalReply);
  }

  await db.execute(sql`
    INSERT INTO ai_chat_messages (session_id, role, content)
    VALUES (${sessionId}, 'assistant', ${finalReply})
  `);
  await db.execute(sql`
    UPDATE ai_chat_sessions SET updated_at = NOW() WHERE id = ${sessionId}
  `);

  void maybeRollContextSummary(
    userId,
    sessionId,
    sess?.context_summary || null,
    Number(sess?.summarized_up_to_id || 0)
  );

  return {
    sessionId,
    reply: finalReply,
  };
}
