'use server';

import { db } from '@/db';
import { sql } from 'drizzle-orm';
import { requireUser, requireCampaignAccess, withGuard } from '@/lib/guards';
import { generateExtensionToken } from '@/lib/waExtensionAuth';
import {
  lookupCreatorContextByPhones,
  type WaTagItem,
  type WaMessageItem,
} from '@/lib/waFollowupService';
import { normalizeWaPhone } from '@/lib/waPhone';

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export interface ExtensionTokenSummary {
  id: number;
  token_prefix: string;
  label: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export async function fetchMyExtensionTokensAction() {
  return withGuard(async () => {
    const { profile } = await requireUser();
    const rows = asRows<ExtensionTokenSummary>(
      await db.execute(sql`
        SELECT
          id,
          token_prefix,
          label,
          last_used_at::text AS last_used_at,
          revoked_at::text AS revoked_at,
          created_at::text AS created_at
        FROM extension_tokens
        WHERE profile_id = ${profile.id}::uuid
        ORDER BY created_at DESC
        LIMIT 20
      `)
    );
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  });
}

export async function createExtensionTokenAction(label: string) {
  return withGuard(async () => {
    const { profile } = await requireUser();
    const cleanLabel = label.trim() || 'Chrome Extension WA';
    const { rawToken, tokenHash, tokenPrefix } = generateExtensionToken();

    const rows = asRows<ExtensionTokenSummary>(
      await db.execute(sql`
        INSERT INTO extension_tokens (profile_id, token_hash, token_prefix, label)
        VALUES (${profile.id}::uuid, ${tokenHash}, ${tokenPrefix}, ${cleanLabel})
        RETURNING
          id,
          token_prefix,
          label,
          last_used_at::text AS last_used_at,
          revoked_at::text AS revoked_at,
          created_at::text AS created_at
      `)
    );

    return {
      rawToken,
      token: { ...rows[0], id: Number(rows[0].id) },
    };
  });
}

export async function revokeExtensionTokenAction(tokenId: number) {
  return withGuard(async () => {
    const { profile } = await requireUser();
    await db.execute(sql`
      UPDATE extension_tokens
      SET revoked_at = NOW()
      WHERE id = ${tokenId}
        AND profile_id = ${profile.id}::uuid
        AND revoked_at IS NULL
    `);
    return true;
  });
}

/**
 * Mengambil ringkasan Tag WA & 10 inbound/10 outbound chat untuk halaman /creator-pool/[id] (read-only).
 */
export async function fetchCreatorWaContextAction(creatorId: number, rawPhones: string[]) {
  return withGuard(async () => {
    await requireUser();

    const normalizedPhones = Array.from(
      new Set(rawPhones.map((p) => normalizeWaPhone(p)).filter((p): p is string => Boolean(p)))
    );

    const byPhone =
      normalizedPhones.length > 0 ? await lookupCreatorContextByPhones(normalizedPhones) : {};

    // Ambil juga tag/pesan yang sudah terikat langsung via creator_id (jika ada nomor baru)
    const [directTags, directMsgs] = await Promise.all([
      asRows<WaTagItem>(
        await db.execute(sql`
          SELECT
            t.id,
            t.phone_normalized,
            t.creator_id,
            t.campaign_id,
            c.nama AS campaign_nama,
            b.nama AS brand_nama,
            t.status_followup,
            t.notes,
            t.last_pic_name,
            t.last_pic_email,
            t.last_wa_account,
            t.last_chat_direction,
            t.last_chat_at::text AS last_chat_at,
            t.updated_at::text AS updated_at
          FROM wa_campaign_tags t
          JOIN campaigns c ON c.id = t.campaign_id
          LEFT JOIN brands b ON b.id = c.brand_id
          WHERE t.creator_id = ${creatorId}
          ORDER BY t.updated_at DESC
        `)
      ),
      asRows<WaMessageItem>(
        await db.execute(sql`
          WITH ranked AS (
            SELECT
              id,
              phone_normalized,
              wa_account,
              wa_message_id,
              direction,
              sender_name,
              message_text,
              quoted_message_text,
              message_type,
              sent_at::text AS sent_at,
              sent_at_raw,
              synced_by_name,
              ROW_NUMBER() OVER (
                PARTITION BY direction
                ORDER BY sent_at DESC NULLS LAST, id DESC
              ) AS rn
            FROM wa_messages
            WHERE creator_id = ${creatorId}
          )
          SELECT * FROM ranked WHERE rn <= 10
          ORDER BY sent_at ASC NULLS LAST, id ASC
        `)
      ),
    ]);

    const tagMap = new Map<number, WaTagItem>();
    for (const ctx of Object.values(byPhone)) {
      for (const t of ctx.waTags) tagMap.set(Number(t.id), t);
    }
    for (const t of directTags) tagMap.set(Number(t.id), { ...t, id: Number(t.id) });

    const msgMap = new Map<number, WaMessageItem>();
    for (const ctx of Object.values(byPhone)) {
      for (const m of ctx.recentMessages) msgMap.set(Number(m.id), m);
    }
    for (const m of directMsgs) msgMap.set(Number(m.id), { ...m, id: Number(m.id) });

    const waTags = Array.from(tagMap.values()).sort(
      (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    );
    const recentMessages = Array.from(msgMap.values()).sort(
      (a, b) => new Date(a.sent_at || 0).getTime() - new Date(b.sent_at || 0).getTime()
    );

    return { waTags, recentMessages };
  });
}

/**
 * Mengambil peta Tag WA per creator_id untuk halaman /campaigns/[id]/listing (read-only).
 */
export async function fetchCampaignWaTagsMapAction(campaignId: number) {
  return withGuard(async () => {
    await requireCampaignAccess(campaignId);

    const rows = asRows<WaTagItem>(
      await db.execute(sql`
        SELECT
          t.id,
          t.phone_normalized,
          t.creator_id,
          t.campaign_id,
          c.nama AS campaign_nama,
          NULL::text AS brand_nama,
          t.status_followup,
          t.notes,
          t.last_pic_name,
          t.last_pic_email,
          t.last_wa_account,
          t.last_chat_direction,
          t.last_chat_at::text AS last_chat_at,
          t.updated_at::text AS updated_at
        FROM wa_campaign_tags t
        JOIN campaigns c ON c.id = t.campaign_id
        WHERE t.campaign_id = ${campaignId}
          AND t.creator_id IS NOT NULL
        ORDER BY t.updated_at DESC
      `)
    );

    const map: Record<number, WaTagItem> = {};
    for (const r of rows) {
      if (r.creator_id) {
        map[Number(r.creator_id)] = {
          ...r,
          id: Number(r.id),
          creator_id: Number(r.creator_id),
          campaign_id: Number(r.campaign_id),
        };
      }
    }
    return map;
  });
}
