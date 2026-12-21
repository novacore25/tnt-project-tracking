import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { requireUser, AuthError } from "@/lib/guards";
import { runCampaignChatTurn } from "@/lib/campaignChatbot";

const STAFF_CHAT_LIMIT = 25;
const STAFF_WINDOW_HOURS = 2;
const UNLIMITED_ROLES = new Set(["admin", "manager", "executive"]);

function asRows<T = any>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

async function getUserChatQuota(userId: string, role: string) {
  if (UNLIMITED_ROLES.has(role)) {
    return {
      isLimited: false,
      limit: null as number | null,
      used: 0,
      remaining: null as number | null,
      resetInMinutes: 0,
    };
  }

  const rows = asRows<{ created_at: string }>(
    await db.execute(sql`
      SELECT m.created_at
      FROM ai_chat_messages m
      JOIN ai_chat_sessions s ON s.id = m.session_id
      WHERE s.user_id = ${userId}::uuid
        AND m.role = 'user'
        AND m.created_at >= NOW() - (${STAFF_WINDOW_HOURS} || ' hours')::interval
      ORDER BY m.created_at ASC
    `)
  );

  const used = rows.length;
  const remaining = Math.max(0, STAFF_CHAT_LIMIT - used);
  let resetInMinutes = 0;

  if (remaining === 0 && rows[0]?.created_at) {
    const oldestMs = new Date(rows[0].created_at).getTime();
    const resetAtMs = oldestMs + STAFF_WINDOW_HOURS * 60 * 60 * 1000;
    resetInMinutes = Math.max(1, Math.ceil((resetAtMs - Date.now()) / 60000));
  }

  return {
    isLimited: true,
    limit: STAFF_CHAT_LIMIT,
    used,
    remaining,
    resetInMinutes,
  };
}

export async function GET(req: NextRequest) {
  try {
    const { profile } = await requireUser();
    const sessionIdParam = Number(req.nextUrl.searchParams.get("sessionId") || 0);

    const [sessionsRes, memoriesRes, quota] = await Promise.all([
      db.execute(sql`
        SELECT id, title, context_summary, last_campaign_id, created_at, updated_at
        FROM ai_chat_sessions
        WHERE user_id = ${profile.id}::uuid
        ORDER BY updated_at DESC
        LIMIT 30
      `),
      db.execute(sql`
        SELECT id, memory_key, content, updated_at
        FROM ai_user_memories
        WHERE user_id = ${profile.id}::uuid
        ORDER BY updated_at DESC
      `),
      getUserChatQuota(profile.id, profile.role),
    ]);

    const sessions = asRows(sessionsRes);
    const activeSessionId = sessionIdParam
      ? sessions.find((s: any) => Number(s.id) === sessionIdParam)?.id || null
      : sessions[0]?.id || null;

    const messages = activeSessionId
      ? asRows(
          await db.execute(sql`
            SELECT id, role, content, created_at
            FROM ai_chat_messages
            WHERE session_id = ${Number(activeSessionId)}
            ORDER BY id ASC
          `)
        )
      : [];

    return NextResponse.json({
      activeSessionId,
      sessions,
      messages,
      memories: asRows(memoriesRes),
      quota,
    });
  } catch (err: any) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: err?.message || "Gagal memuat data chat" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { sessionUser, profile } = await requireUser();
    const quota = await getUserChatQuota(profile.id, profile.role);
    if (quota.isLimited && (quota.remaining ?? 0) <= 0) {
      const h = Math.floor(quota.resetInMinutes / 60);
      const m = quota.resetInMinutes % 60;
      const waitText = h > 0 ? `${h} jam ${m} menit` : `${m} menit`;
      return NextResponse.json(
        {
          error: `Batas ${STAFF_CHAT_LIMIT} chat per 2 jam telah tercapai. Reset dalam ${waitText}.`,
          quota,
        },
        { status: 429 }
      );
    }

    const body = await req.json();
    const message = String(body?.message || "").trim();
    if (!message) {
      return NextResponse.json({ error: "Pesan tidak boleh kosong." }, { status: 400 });
    }
    const sessionId = body?.sessionId ? Number(body.sessionId) : null;
    const currentCampaignId = body?.currentCampaignId ? Number(body.currentCampaignId) : null;

    if (body?.stream === false) {
      const result = await runCampaignChatTurn({
        userId: profile.id,
        userName: (sessionUser as any)?.name || profile.email,
        userRole: profile.role,
        sessionId,
        message,
        currentCampaignId,
      });
      return NextResponse.json(result);
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const sendEvent = (obj: any) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        };
        try {
          const result = await runCampaignChatTurn({
            userId: profile.id,
            userName: (sessionUser as any)?.name || profile.email,
            userRole: profile.role,
            sessionId,
            message,
            currentCampaignId,
            onDelta: (chunk) => sendEvent({ type: "delta", text: chunk }),
            onStatus: (text) => sendEvent({ type: "status", text }),
          });
          sendEvent({ type: "done", sessionId: result.sessionId });
        } catch (err: any) {
          console.error("[ai-chat] stream error:", err);
          sendEvent({ type: "error", error: err?.message || "Gagal memproses chat AI" });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (err: any) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: err?.message || "Gagal memproses chat AI" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { profile } = await requireUser();
    const memoryId = Number(req.nextUrl.searchParams.get("memoryId") || 0);
    const sessionId = Number(req.nextUrl.searchParams.get("sessionId") || 0);

    if (memoryId) {
      await db.execute(sql`
        DELETE FROM ai_user_memories
        WHERE id = ${memoryId} AND user_id = ${profile.id}::uuid
      `);
      return NextResponse.json({ ok: true });
    }

    if (sessionId) {
      await db.execute(sql`
        DELETE FROM ai_chat_sessions
        WHERE id = ${sessionId} AND user_id = ${profile.id}::uuid
      `);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Parameter tidak valid" }, { status: 400 });
  } catch (err: any) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: err?.message || "Gagal menghapus data" }, { status: 500 });
  }
}
