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

async function callChatRouter(messages: any[], tools?: any[]) {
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
        stream: false,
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
      const rawText = await res.text();
      if (!res.ok) {
        throw new Error(`9Router HTTP ${res.status}: ${rawText.slice(0, 200)}`);
      }
      return parseCompletionResponse(rawText);
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await attempt(model, model === fallbackModel ? 60000 : 35000);
  } catch (err) {
    if (model !== fallbackModel) {
      return await attempt(fallbackModel, 60000);
    }
    throw err;
  }
}

const CHATBOT_TOOLS = [
  {
    type: "function",
    function: {
      name: "list_campaigns",
      description: "Ambil daftar campaign beserta ringkasan GMV, ads, dan target dari vw_campaign_summary.",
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
      description: "Ambil detail metrik performa 1 campaign (GMV video, GMV live, Ads spend/ROAS, pencapaian video/kreator, dan top SKU).",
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
      description: "Ambil video dengan GMV atau Views tertinggi beserta transkrip audio, hook, teks di layar, ringkasan visual, dan reasoning konsep AI dari video_ai_insights.",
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
      description: "Ambil daftar master konsep brief (judul, hook, fitur_usp, cta) beserta jumlah video & total GMV per konsep.",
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
      name: "get_top_creators",
      description: "Ambil daftar top kreator di 1 campaign atau cari kreator di database.",
      parameters: {
        type: "object",
        properties: {
          campaign_id: { type: "integer", description: "Opsional: filter per campaign" },
          search: { type: "string", description: "Opsional: cari username kreator" },
          limit: { type: "integer", description: "Maksimal 15" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_user_memory",
      description: "Simpan atau perbarui memori/preferensi permanen khusus untuk user ini (gaya skrip, fokus metrik, instruksi khusus) agar diingat di semua sesi chat berikutnya.",
      parameters: {
        type: "object",
        properties: {
          memory_key: { type: "string", description: "Kunci singkat lowercase_snake_case, misal: gaya_skrip_favorit" },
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

async function executeChatTool(userId: string, name: string, args: any): Promise<any> {
  if (name === "list_campaigns") {
    const status = args?.status && args.status !== "all" ? String(args.status) : null;
    const search = args?.search ? `%${String(args.search).trim()}%` : null;
    const rows = asRows(
      await db.execute(sql`
        SELECT
          c.id, c.nama, c.status, c.tipe_campaign, c.campaign_group, c.start_date, c.end_date,
          c.target_gmv, c.target_video, c.target_creator,
          ROUND(COALESCE(v.total_gmv, 0)) AS total_gmv,
          ROUND(COALESCE(v.total_gmv_video, 0)) AS total_gmv_video,
          ROUND(COALESCE(v.total_gmv_live, 0)) AS total_gmv_live,
          ROUND(COALESCE(v.total_ads_spend, 0)) AS total_ads_spend,
          ROUND(COALESCE(v.total_ads_gmv, 0)) AS total_ads_gmv,
          COALESCE(v.achievement_video, 0) AS achievement_video,
          COALESCE(v.achievement_creator, 0) AS achievement_creator
        FROM campaigns c
        LEFT JOIN vw_campaign_summary v ON v.campaign_id = c.id
        WHERE (${status}::text IS NULL OR c.status = ${status})
          AND (${search}::text IS NULL OR c.nama ILIKE ${search})
        ORDER BY (c.status = 'aktif') DESC, COALESCE(v.total_gmv, 0) DESC
        LIMIT 30
      `)
    );
    return rows;
  }

  if (name === "get_campaign_performance") {
    const cid = Number(args?.campaign_id);
    if (!cid) return { error: "campaign_id wajib diisi" };
    const [summary, topSkus] = await Promise.all([
      db.execute(sql`
        SELECT
          c.id, c.nama, c.status, c.tipe_campaign, c.campaign_group, c.start_date, c.end_date,
          c.target_gmv, c.target_video, c.target_creator,
          ROUND(COALESCE(v.total_gmv, 0)) AS total_gmv,
          ROUND(COALESCE(v.total_gmv_video, 0)) AS total_gmv_video,
          ROUND(COALESCE(v.total_gmv_live, 0)) AS total_gmv_live,
          ROUND(COALESCE(v.total_ads_spend, 0)) AS total_ads_spend,
          ROUND(COALESCE(v.total_ads_gmv, 0)) AS total_ads_gmv,
          COALESCE(v.achievement_video, 0) AS achievement_video,
          COALESCE(v.achievement_creator, 0) AS achievement_creator
        FROM campaigns c
        LEFT JOIN vw_campaign_summary v ON v.campaign_id = c.id
        WHERE c.id = ${cid}
        LIMIT 1
      `),
      db.execute(sql`
        SELECT sk.id AS sku_id, sk.product_id, sk.nama_produk,
               ROUND(COALESCE(SUM(s.gmv), 0)) AS gmv,
               COALESCE(SUM(s.quantity), 0) AS qty_sold
        FROM skus sk
        LEFT JOIN sales s ON s.sku_id = sk.id AND s.campaign_id = ${cid}
        WHERE sk.campaign_id = ${cid}
        GROUP BY sk.id, sk.product_id, sk.nama_produk
        ORDER BY gmv DESC
        LIMIT 10
      `),
    ]);
    return {
      campaign: asRows(summary)[0] || null,
      top_skus: asRows(topSkus),
    };
  }

  if (name === "get_winning_videos_insights") {
    const cid = Number(args?.campaign_id);
    const limit = Math.min(15, Math.max(1, Number(args?.limit) || 10));
    const orderBy = args?.order_by === "views" ? "views" : "gmv";
    if (!cid) return { error: "campaign_id wajib diisi" };

    const rows = asRows(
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
    return rows;
  }

  if (name === "get_campaign_concepts") {
    const cid = Number(args?.campaign_id);
    if (!cid) return { error: "campaign_id wajib diisi" };
    const rows = asRows(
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
    return rows;
  }

  if (name === "get_top_creators") {
    const cid = args?.campaign_id ? Number(args.campaign_id) : null;
    const search = args?.search ? `%${String(args.search).trim()}%` : null;
    const limit = Math.min(15, Math.max(1, Number(args?.limit) || 10));
    const rows = asRows(
      await db.execute(sql`
        SELECT
          c.id AS creator_id, c.username, c.display_name, c.tier,
          COUNT(DISTINCT cc.campaign_id)::int AS campaigns_count,
          ROUND(COALESCE(SUM(s.gmv), 0)) AS total_gmv
        FROM creators c
        JOIN campaign_creators cc ON cc.creator_id = c.id
        LEFT JOIN sales s ON LOWER(s.creator_username) = LOWER(c.username)
          AND (${cid}::int IS NULL OR s.campaign_id = ${cid})
        WHERE (${cid}::int IS NULL OR cc.campaign_id = ${cid})
          AND (${search}::text IS NULL OR c.username ILIKE ${search} OR c.display_name ILIKE ${search})
        GROUP BY c.id, c.username, c.display_name, c.tier
        ORDER BY total_gmv DESC
        LIMIT ${limit}
      `)
    );
    return rows;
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

async function maybeRollContextSummary(sessionId: number, currentSummary: string | null, summarizedUpToId: number) {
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

  const prompt = `Ringkas dan gabungkan konteks obrolan ini secara padat dan jelas (maksimal 250 kata, Bahasa Indonesia) agar diskusi berikutnya tetap nyambung penuh. Pertahankan nama campaign, angka penting, keputusan strategi, dan gaya skrip yang disepakati.

Ringkasan Sebelumnya:
${currentSummary || "(Belum ada)"}

Pesan Tambahan untuk Digabung:
${transcript}`;

  try {
    const res = await callChatRouter([{ role: "user", content: prompt }]);
    if (res.content) {
      await db.execute(sql`
        UPDATE ai_chat_sessions
        SET context_summary = ${res.content.trim()},
            summarized_up_to_id = ${lastSummarizedId},
            updated_at = NOW()
        WHERE id = ${sessionId}
      `);
    }
  } catch {
    // non-fatal if summary fails
  }
}

export async function runCampaignChatTurn(params: {
  userId: string;
  userName: string;
  userRole: string;
  sessionId?: number | null;
  message: string;
  currentCampaignId?: number | null;
}) {
  const { userId, userName, userRole, message, currentCampaignId } = params;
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

  const systemPrompt = `Kamu adalah TNT Campaign AI Assistant untuk internal manajemen TNT Agency (mirip asisten strategist & copywriter di Discord).
User saat ini: ${userName} (Role: ${userRole}).
Tanggal hari ini: ${today}.
${currentCampaignId ? `Halaman campaign yang sedang dibuka user: campaign_id = ${currentCampaignId}.` : "User sedang berada di halaman umum (bukan halaman campaign spesifik)."}

Aturan mutlak:
1. Jawab dalam Bahasa Indonesia yang tajam, ringkas, dan berbasis data nyata.
2. JANGAN mengarang angka GMV, views, atau transkrip video. Selalu panggil tool yang tersedia untuk mengambil data terbaru dari database.
3. Jika user meminta membuat skrip video atau analisis konten, panggil get_winning_videos_insights dan get_campaign_concepts terlebih dahulu agar skrip berdasar video winning nyata.
4. Gunakan save_user_memory secara proaktif bila user menyebutkan preferensi permanen (misal gaya bahasa, format laporan, target fokus), dan hormati memori user di bawah ini.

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
  for (let step = 0; step < 5; step++) {
    const res = await callChatRouter(llmMessages, CHATBOT_TOOLS);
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
        const toolResult = await executeChatTool(userId, tc.function?.name, parsedArgs);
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
  }

  await db.execute(sql`
    INSERT INTO ai_chat_messages (session_id, role, content)
    VALUES (${sessionId}, 'assistant', ${finalReply})
  `);
  await db.execute(sql`
    UPDATE ai_chat_sessions SET updated_at = NOW() WHERE id = ${sessionId}
  `);

  // Non-blocking rolling summary update
  void maybeRollContextSummary(
    sessionId,
    sess?.context_summary || null,
    Number(sess?.summarized_up_to_id || 0)
  );

  return {
    sessionId,
    reply: finalReply,
  };
}
