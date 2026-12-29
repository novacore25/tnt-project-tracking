import { db, sqlInList } from '@/db';
import { sql } from 'drizzle-orm';
import { normalizeWaPhone } from '@/lib/waPhone';
import type { WaAuthProfile } from '@/lib/waExtensionAuth';

export const WA_FOLLOWUP_STATUSES = [
  { value: 'ditawari', label: 'Ditawari' },
  { value: 'mau_pending_listing', label: 'Mau / Pending Listing' },
  { value: 'follow_up_va', label: 'Follow Up VA / Checkout' },
  { value: 'follow_up_alamat', label: 'Follow Up Alamat' },
  { value: 'follow_up_sampel', label: 'Follow Up Sampel / Resi' },
  { value: 'follow_up_vt', label: 'Follow Up 2 VT' },
  { value: 'follow_up_pembayaran', label: 'Follow Up Pembayaran' },
  { value: 'overdue', label: 'Overdue / Kendala' },
  { value: 'selesai', label: 'Selesai' },
  { value: 'tidak_berminat', label: 'Tidak Berminat / Ghosting' },
] as const;

export type WaFollowupStatus = (typeof WA_FOLLOWUP_STATUSES)[number]['value'];

const VALID_STATUS_SET = new Set<string>(WA_FOLLOWUP_STATUSES.map((s) => s.value));

export function isValidWaFollowupStatus(status: string): status is WaFollowupStatus {
  return VALID_STATUS_SET.has(status);
}

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

/**
 * Ekspresi SQL untuk menormalisasi kolom nomor telepon di PostgreSQL ke format 628xxx.
 */
function sqlNormalizePhoneExpr(colSql: ReturnType<typeof sql.raw>) {
  return sql`
    CASE
      WHEN REGEXP_REPLACE(COALESCE(${colSql}, ''), '[^0-9]', '', 'g') LIKE '0%'
        THEN '62' || SUBSTRING(REGEXP_REPLACE(COALESCE(${colSql}, ''), '[^0-9]', '', 'g') FROM 2)
      WHEN REGEXP_REPLACE(COALESCE(${colSql}, ''), '[^0-9]', '', 'g') LIKE '8%'
           AND LENGTH(REGEXP_REPLACE(COALESCE(${colSql}, ''), '[^0-9]', '', 'g')) BETWEEN 9 AND 13
        THEN '62' || REGEXP_REPLACE(COALESCE(${colSql}, ''), '[^0-9]', '', 'g')
      ELSE REGEXP_REPLACE(COALESCE(${colSql}, ''), '[^0-9]', '', 'g')
    END
  `;
}

export interface WaPaymentProofItem {
  label: string;
  url: string;
  nominal: number;
  paid_at: string | null;
}

export interface WaCampaignPaymentSummary {
  status: 'paid' | 'in_progress' | 'unpaid';
  total_paid: number;
  total_pending: number;
  paid_at: string | null;
  latest_batch_status: string | null;
  bukti_transfer_urls: WaPaymentProofItem[];
}

export interface WaDbCampaignItem {
  campaign_creator_id: number;
  campaign_id: number;
  campaign_nama: string;
  brand_nama: string | null;
  campaign_status: string;
  approval: string;
  qty_vt: number;
  videos_count: number;
  price: number;
  status_bayar: string | null;
  pic_assist: string | null;
  sample_progress: string | null;
  creator_id?: number;
  creator_username?: string;
  payment_summary?: WaCampaignPaymentSummary;
}

export interface WaTagItem {
  id: number;
  phone_normalized: string;
  creator_id: number | null;
  campaign_id: number;
  campaign_nama: string;
  brand_nama: string | null;
  status_followup: WaFollowupStatus;
  notes: string | null;
  last_pic_name: string | null;
  last_pic_email: string | null;
  last_wa_account: string | null;
  last_chat_direction: 'in' | 'out' | null;
  last_chat_at: string | null;
  updated_at: string;
}

export interface WaMessageItem {
  id: number;
  phone_normalized: string;
  wa_account: string;
  wa_message_id: string;
  direction: 'in' | 'out';
  sender_name: string | null;
  message_text: string;
  quoted_message_text: string | null;
  message_type: string;
  sent_at: string | null;
  sent_at_raw: string | null;
  synced_by_name: string | null;
}

export interface WaCreatorSummary {
  id: number;
  username: string;
  display_name: string | null;
  nama_asli: string | null;
  avatar_url: string | null;
  matched_phones: string[];
}

export interface CreatorPhoneContext {
  phone_normalized: string;
  creator: WaCreatorSummary | null;
  creators: WaCreatorSummary[];
  staging: {
    id: number;
    username: string;
    display_name: string | null;
    status_staging: string;
  } | null;
  dbCampaigns: WaDbCampaignItem[];
  waTags: WaTagItem[];
  recentMessages: WaMessageItem[];
  has_blacklist_warning: boolean;
  blacklist_reasons: string[];
  last_wa_info: {
    pic_name: string | null;
    wa_account: string | null;
    updated_at: string | null;
    direction: 'in' | 'out' | null;
  } | null;
}

/**
 * Mencari creator_id berdasarkan daftar nomor WA kreator (HANYA creator_contacts & creators.no_whatsapp).
 * Sengaja mengecualikan nomor_wa_dealing dan creator_pic_contacts karena itu nomor WA admin/PIC dealing.
 */
async function resolveAllCreatorsByPhones(normalizedPhones: string[]): Promise<Map<string, WaCreatorSummary[]>> {
  if (normalizedPhones.length === 0) {
    return new Map<string, WaCreatorSummary[]>();
  }

  const normContactExpr = sqlNormalizePhoneExpr(sql.raw('cc_num.nomor'));
  const normCreatorExpr = sqlNormalizePhoneExpr(sql.raw('c.no_whatsapp'));

  const rows = asRows<{
    matched_phone: string;
    creator_id: number;
    username: string;
    display_name: string | null;
    nama_asli: string | null;
    avatar_url: string | null;
    raw_phone: string | null;
  }>(
    await db.execute(sql`
      SELECT
        ${normContactExpr} AS matched_phone,
        c.id AS creator_id,
        c.username,
        c.display_name,
        c.nama_asli,
        c.avatar_url,
        cc_num.nomor AS raw_phone
      FROM creator_contacts cc_num
      JOIN creators c ON c.id = cc_num.creator_id
      WHERE ${normContactExpr} IN ${sqlInList(normalizedPhones)}

      UNION ALL

      SELECT
        ${normCreatorExpr} AS matched_phone,
        c.id AS creator_id,
        c.username,
        c.display_name,
        c.nama_asli,
        c.avatar_url,
        c.no_whatsapp AS raw_phone
      FROM creators c
      WHERE c.no_whatsapp IS NOT NULL
        AND TRIM(c.no_whatsapp) != ''
        AND ${normCreatorExpr} IN ${sqlInList(normalizedPhones)}
    `)
  );

  const phoneToCreators = new Map<string, WaCreatorSummary[]>();

  for (const r of rows) {
    const phone = r.matched_phone;
    if (!phone) continue;
    const list = phoneToCreators.get(phone) ?? [];
    const cid = Number(r.creator_id);
    const existing = list.find((c) => c.id === cid);
    if (!existing) {
      list.push({
        id: cid,
        username: r.username,
        display_name: r.display_name,
        nama_asli: r.nama_asli,
        avatar_url: r.avatar_url,
        matched_phones: r.raw_phone ? [r.raw_phone] : [],
      });
      phoneToCreators.set(phone, list);
    } else if (r.raw_phone && !existing.matched_phones.includes(r.raw_phone)) {
      existing.matched_phones.push(r.raw_phone);
    }
  }

  return phoneToCreators;
}

async function resolveCreatorsByPhones(normalizedPhones: string[]): Promise<Map<string, WaCreatorSummary>> {
  const all = await resolveAllCreatorsByPhones(normalizedPhones);
  const single = new Map<string, WaCreatorSummary>();
  for (const [phone, list] of all.entries()) {
    if (list.length > 0) single.set(phone, list[0]);
  }
  return single;
}

/**
 * Mengambil konteks lengkap per nomor WA:
 * - Profil kreator dari DB TNT (username, display_name)
 * - Histori campaign yang pernah diikuti di DB (campaign_creators)
 * - Tag WA follow-up (wa_campaign_tags)
 * - Hingga 10 inbound + 10 outbound chat terbaru (wa_messages)
 */
export async function lookupCreatorContextByPhones(
  rawPhones: string[]
): Promise<Record<string, CreatorPhoneContext>> {
  const normalizedPhones = Array.from(
    new Set(rawPhones.map((p) => normalizeWaPhone(p)).filter((p): p is string => Boolean(p)))
  );

  const result: Record<string, CreatorPhoneContext> = {};
  if (normalizedPhones.length === 0) return result;

  for (const phone of normalizedPhones) {
    result[phone] = {
      phone_normalized: phone,
      creator: null,
      creators: [],
      staging: null,
      dbCampaigns: [],
      waTags: [],
      recentMessages: [],
      has_blacklist_warning: false,
      blacklist_reasons: [],
      last_wa_info: null,
    };
  }

  // 1. Cocokkan ke creators & creator_contacts (dukung multi-akun per 1 nomor WA)
  const phoneToCreators = await resolveAllCreatorsByPhones(normalizedPhones);
  const creatorUsernameById = new Map<number, string>();
  const matchedCreatorIdsSet = new Set<number>();

  for (const [phone, creatorsList] of phoneToCreators.entries()) {
    if (result[phone]) {
      result[phone].creators = creatorsList;
      result[phone].creator = creatorsList[0] ?? null;
    }
    for (const c of creatorsList) {
      matchedCreatorIdsSet.add(c.id);
      creatorUsernameById.set(c.id, c.username);
    }
  }
  const matchedCreatorIds = Array.from(matchedCreatorIdsSet);

  // 2. Fallback cek creator_staging untuk nomor yang belum ada di creators
  const unmatchedPhones = normalizedPhones.filter((p) => !phoneToCreators.has(p));
  if (unmatchedPhones.length > 0) {
    const normStagingExpr = sqlNormalizePhoneExpr(sql.raw('cs.no_whatsapp'));
    const stagingRows = asRows<{
      matched_phone: string;
      id: number;
      username: string;
      display_name: string | null;
      status_staging: string;
    }>(
      await db.execute(sql`
        SELECT
          ${normStagingExpr} AS matched_phone,
          cs.id,
          cs.username,
          cs.display_name,
          cs.status_staging
        FROM creator_staging cs
        WHERE cs.no_whatsapp IS NOT NULL
          AND TRIM(cs.no_whatsapp) != ''
          AND ${normStagingExpr} IN ${sqlInList(unmatchedPhones)}
        ORDER BY cs.id DESC
      `)
    );

    for (const row of stagingRows) {
      if (result[row.matched_phone] && !result[row.matched_phone].staging) {
        result[row.matched_phone].staging = {
          id: Number(row.id),
          username: row.username,
          display_name: row.display_name,
          status_staging: row.status_staging,
        };
      }
    }
  }

  // 3. Ambil histori campaign dari campaign_creators untuk creator yang cocok (+ status pembayaran & bukti bayar)
  const campaignsByCreatorId = new Map<number, WaDbCampaignItem[]>();
  if (matchedCreatorIds.length > 0) {
    const ccRows = asRows<{
      creator_id: number;
      campaign_creator_id: number;
      campaign_id: number;
      campaign_nama: string;
      brand_nama: string | null;
      campaign_status: string;
      approval: string;
      qty_vt: number;
      videos_count: number;
      price: string | number | null;
      status_bayar: string | null;
      pic_assist: string | null;
      sample_progress: string | null;
    }>(
      await db.execute(sql`
        SELECT
          cc.creator_id,
          cc.id AS campaign_creator_id,
          cc.campaign_id,
          c.nama AS campaign_nama,
          b.nama AS brand_nama,
          c.status AS campaign_status,
          cc.approval,
          COALESCE(cc.qty_vt, 0)::int AS qty_vt,
          COALESCE(v.cnt, 0)::int AS videos_count,
          COALESCE(cc.price, 0)::bigint AS price,
          cc.status_bayar,
          cc.pic_assist,
          cc.sample_progress
        FROM campaign_creators cc
        JOIN campaigns c ON c.id = cc.campaign_id
        LEFT JOIN brands b ON b.id = c.brand_id
        LEFT JOIN (
          SELECT campaign_creator_id, COUNT(*)::int AS cnt
          FROM videos
          GROUP BY campaign_creator_id
        ) v ON v.campaign_creator_id = cc.id
        WHERE cc.creator_id IN ${sqlInList(matchedCreatorIds)}
        ORDER BY cc.created_at DESC, cc.id DESC
      `)
    );

    const ccIds = ccRows.map((r) => Number(r.campaign_creator_id));
    const paymentByCcId = new Map<number, WaCampaignPaymentSummary>();

    if (ccIds.length > 0) {
      const payRows = asRows<{
        campaign_creator_id: number;
        final_status: string | null;
        nominal: string | number | null;
        actual_transfer: string | number | null;
        payment_type: string | null;
        batch_label: string | null;
        batch_status: string | null;
        paid_at: string | null;
        bukti_transfer_url: string | null;
      }>(
        await db.execute(sql`
          SELECT
            pi.campaign_creator_id,
            pi.final_status,
            COALESCE(pi.nominal, 0)::bigint AS nominal,
            COALESCE(pi.actual_transfer, 0)::bigint AS actual_transfer,
            pi.payment_type,
            pb.batch_label,
            pb.status AS batch_status,
            pb.paid_at::text AS paid_at,
            pb.bukti_transfer_url
          FROM payment_items pi
          INNER JOIN payment_batches pb ON pb.id = pi.batch_id
          WHERE pi.campaign_creator_id IN ${sqlInList(ccIds)}
            AND COALESCE(pi.payment_type, '') != 'ads'
          ORDER BY pb.paid_at DESC NULLS LAST, pi.created_at DESC, pi.id DESC
        `)
      );

      for (const pr of payRows) {
        const ccId = Number(pr.campaign_creator_id);
        const existing = paymentByCcId.get(ccId) ?? {
          status: 'unpaid' as const,
          total_paid: 0,
          total_pending: 0,
          paid_at: null,
          latest_batch_status: null,
          bukti_transfer_urls: [],
        };

        const fStatus = String(pr.final_status || '').toLowerCase();
        const nom = Number(pr.nominal || 0);
        const actual = Number(pr.actual_transfer || 0);
        const paidNominal = actual > 0 ? actual : nom;

        if (!existing.latest_batch_status && fStatus !== 'rejected' && fStatus !== 'cancelled') {
          existing.latest_batch_status = pr.batch_status || fStatus || null;
        }

        if (fStatus === 'paid') {
          existing.total_paid += paidNominal;
          if (!existing.paid_at && pr.paid_at) {
            existing.paid_at = pr.paid_at;
          }
          const proofUrl = (pr.bukti_transfer_url || '').trim();
          if (proofUrl && !existing.bukti_transfer_urls.some((b) => b.url === proofUrl)) {
            existing.bukti_transfer_urls.push({
              label: pr.batch_label || pr.payment_type || 'Bukti Transfer',
              url: proofUrl,
              nominal: paidNominal,
              paid_at: pr.paid_at,
            });
          }
        } else if (fStatus !== 'rejected' && fStatus !== 'cancelled') {
          existing.total_pending += nom;
        }

        if (existing.total_paid > 0) {
          existing.status = 'paid';
        } else if (existing.total_pending > 0) {
          existing.status = 'in_progress';
        }

        paymentByCcId.set(ccId, existing);
      }
    }

    for (const row of ccRows) {
      const cid = Number(row.creator_id);
      const ccId = Number(row.campaign_creator_id);
      const arr = campaignsByCreatorId.get(cid) ?? [];
      arr.push({
        campaign_creator_id: ccId,
        campaign_id: Number(row.campaign_id),
        campaign_nama: row.campaign_nama,
        brand_nama: row.brand_nama,
        campaign_status: row.campaign_status,
        approval: row.approval,
        qty_vt: Number(row.qty_vt || 0),
        videos_count: Number(row.videos_count || 0),
        price: Number(row.price || 0),
        status_bayar: row.status_bayar,
        pic_assist: row.pic_assist,
        sample_progress: row.sample_progress,
        creator_id: cid,
        creator_username: creatorUsernameById.get(cid) || undefined,
        payment_summary: paymentByCcId.get(ccId) ?? {
          status:
            String(row.status_bayar || '').toLowerCase() === 'paid' ||
            String(row.status_bayar || '').toLowerCase() === 'lunas'
              ? 'paid'
              : 'unpaid',
          total_paid: 0,
          total_pending: 0,
          paid_at: null,
          latest_batch_status: null,
          bukti_transfer_urls: [],
        },
      });
      campaignsByCreatorId.set(cid, arr);
    }

    for (const phone of normalizedPhones) {
      const creatorsList = result[phone].creators;
      if (creatorsList.length > 0) {
        const merged: WaDbCampaignItem[] = [];
        for (const cr of creatorsList) {
          const list = campaignsByCreatorId.get(cr.id) ?? [];
          merged.push(...list);
        }
        result[phone].dbCampaigns = merged;
      }
    }
  }

  // 4. Ambil Tag WA (wa_campaign_tags)
  const tagRows = asRows<WaTagItem>(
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
      WHERE t.phone_normalized IN ${sqlInList(normalizedPhones)}
      ORDER BY t.updated_at DESC, t.id DESC
    `)
  );

  for (const tag of tagRows) {
    if (result[tag.phone_normalized]) {
      result[tag.phone_normalized].waTags.push({
        ...tag,
        id: Number(tag.id),
        creator_id: tag.creator_id ? Number(tag.creator_id) : null,
        campaign_id: Number(tag.campaign_id),
      });
    }
  }

  // 5. Ambil hingga 10 inbound + 10 outbound terbaru per nomor (wa_messages)
  const msgRows = asRows<WaMessageItem>(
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
            PARTITION BY phone_normalized, direction
            ORDER BY sent_at DESC NULLS LAST, id DESC
          ) AS rn
        FROM wa_messages
        WHERE phone_normalized IN ${sqlInList(normalizedPhones)}
      )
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
        sent_at,
        sent_at_raw,
        synced_by_name
      FROM ranked
      WHERE rn <= 10
      ORDER BY sent_at ASC NULLS LAST, id ASC
    `)
  );

  for (const msg of msgRows) {
    if (result[msg.phone_normalized]) {
      result[msg.phone_normalized].recentMessages.push({
        ...msg,
        id: Number(msg.id),
      });
    }
  }

  // 6. Hitung warning blacklist/ghosting & ringkasan WA terakhir lintas akun
  for (const phone of normalizedPhones) {
    const ctx = result[phone];
    const reasons: string[] = [];

    for (const t of ctx.waTags) {
      if (t.status_followup === 'tidak_berminat') {
        reasons.push(`Ghosting / Tidak Berminat di ${t.campaign_nama}`);
      } else if (t.status_followup === 'overdue') {
        reasons.push(`Overdue di ${t.campaign_nama}`);
      }
    }

    for (const c of ctx.dbCampaigns) {
      if (c.approval === 'not_approved') {
        reasons.push(`Not Approved di ${c.campaign_nama}`);
      } else if (c.campaign_status === 'selesai' && c.videos_count < Math.max(c.qty_vt, 1)) {
        reasons.push(`VT tidak lengkap (${c.videos_count}/${Math.max(c.qty_vt, 1)}) di ${c.campaign_nama} (Selesai)`);
      }
    }

    ctx.blacklist_reasons = Array.from(new Set(reasons));
    ctx.has_blacklist_warning = ctx.blacklist_reasons.length > 0;

    const latestTag = ctx.waTags[0] || null;
    const latestMsg = ctx.recentMessages[ctx.recentMessages.length - 1] || null;
    if (latestTag || latestMsg) {
      ctx.last_wa_info = {
        pic_name: latestTag?.last_pic_name || latestMsg?.synced_by_name || null,
        wa_account: latestTag?.last_wa_account || latestMsg?.wa_account || null,
        updated_at: latestTag?.updated_at || latestMsg?.sent_at || null,
        direction: latestTag?.last_chat_direction || latestMsg?.direction || null,
      };
    }
  }

  return result;
}

export async function upsertWaCampaignTag(
  input: {
    phone: string;
    campaignId: number;
    statusFollowup: WaFollowupStatus;
    notes?: string | null;
    waAccount?: string | null;
    lastChatDirection?: 'in' | 'out' | null;
    lastChatAt?: string | null;
  },
  profile: WaAuthProfile
) {
  const phoneNormalized = normalizeWaPhone(input.phone);
  if (!phoneNormalized) {
    throw new Error('Nomor WhatsApp tidak valid.');
  }
  if (!isValidWaFollowupStatus(input.statusFollowup)) {
    throw new Error('Status follow-up tidak valid.');
  }

  const creatorMap = await resolveCreatorsByPhones([phoneNormalized]);
  const creatorId = creatorMap.get(phoneNormalized)?.id ?? null;

  const lastChatAtDate =
    input.lastChatAt && !Number.isNaN(Date.parse(input.lastChatAt))
      ? new Date(input.lastChatAt).toISOString()
      : null;

  const rows = asRows<WaTagItem>(
    await db.execute(sql`
      INSERT INTO wa_campaign_tags (
        phone_normalized,
        creator_id,
        campaign_id,
        status_followup,
        notes,
        last_pic_profile_id,
        last_pic_name,
        last_pic_email,
        last_wa_account,
        last_chat_direction,
        last_chat_at,
        updated_at
      )
      VALUES (
        ${phoneNormalized},
        ${creatorId},
        ${input.campaignId},
        ${input.statusFollowup},
        ${input.notes?.trim() || null},
        ${profile.id}::uuid,
        ${profile.nama},
        ${profile.email},
        ${input.waAccount?.trim() || null},
        ${input.lastChatDirection || null},
        ${lastChatAtDate}::timestamptz,
        NOW()
      )
      ON CONFLICT (phone_normalized, campaign_id) DO UPDATE SET
        creator_id = COALESCE(EXCLUDED.creator_id, wa_campaign_tags.creator_id),
        status_followup = EXCLUDED.status_followup,
        notes = EXCLUDED.notes,
        last_pic_profile_id = EXCLUDED.last_pic_profile_id,
        last_pic_name = EXCLUDED.last_pic_name,
        last_pic_email = EXCLUDED.last_pic_email,
        last_wa_account = COALESCE(EXCLUDED.last_wa_account, wa_campaign_tags.last_wa_account),
        last_chat_direction = COALESCE(EXCLUDED.last_chat_direction, wa_campaign_tags.last_chat_direction),
        last_chat_at = COALESCE(EXCLUDED.last_chat_at, wa_campaign_tags.last_chat_at),
        updated_at = NOW()
      RETURNING *
    `)
  );

  if (creatorId) {
    await db.execute(sql`
      UPDATE campaign_creators
      SET
        wa_last_followup_at = NOW(),
        wa_last_followup_by = ${profile.nama}
      WHERE campaign_id = ${input.campaignId}
        AND creator_id = ${creatorId}
    `).catch((err) => console.error('[upsertWaCampaignTag] update cc followup error:', err));
  }

  return rows[0];
}

export async function deleteWaCampaignTag(params: {
  id?: number;
  phone?: string;
  campaignId?: number;
}) {
  if (params.id && Number.isInteger(params.id)) {
    await db.execute(sql`DELETE FROM wa_campaign_tags WHERE id = ${params.id}`);
    return;
  }
  const phoneNormalized = normalizeWaPhone(params.phone);
  if (phoneNormalized && params.campaignId) {
    await db.execute(sql`
      DELETE FROM wa_campaign_tags
      WHERE phone_normalized = ${phoneNormalized}
        AND campaign_id = ${params.campaignId}
    `);
  }
}

export interface IncomingWaMessageInput {
  waMessageId: string;
  direction: 'in' | 'out';
  senderName?: string | null;
  messageText: string;
  quotedMessageText?: string | null;
  messageType?: 'text' | 'image' | 'video' | 'document' | 'audio' | 'other';
  sentAtIso?: string | null;
  sentAtRaw?: string | null;
}

/**
 * Menyimpan histori chat WA ke wa_messages secara append-only & deduplikatif (backup permanen).
 * Default (Opsi A): hanya menyimpan nomor yang terdaftar di DB TNT (creators, creator_staging, atau wa_campaign_tags).
 */
export async function syncWaMessagesBatch(
  input: {
    phone: string;
    waAccount: string;
    messages: IncomingWaMessageInput[];
    onlyRegistered?: boolean;
  },
  profile: WaAuthProfile
) {
  const phoneNormalized = normalizeWaPhone(input.phone);
  if (!phoneNormalized) {
    throw new Error('Nomor WhatsApp tidak valid.');
  }

  const creatorMap = await resolveCreatorsByPhones([phoneNormalized]);
  const creatorId = creatorMap.get(phoneNormalized)?.id ?? null;

  // Opsi A (Privasi): Auto-backup hanya untuk nomor yang terdaftar di DB TNT
  // (Creator Pool / creator_contacts, Staging Creator, atau sudah punya Tag WA di TNT).
  const enforceRegistered = input.onlyRegistered !== false;
  if (enforceRegistered && !creatorId) {
    const normStagingExpr = sqlNormalizePhoneExpr(sql.raw('cs.no_whatsapp'));
    const regCheck = asRows<{ found: number }>(
      await db.execute(sql`
        SELECT 1 AS found
        FROM creator_staging cs
        WHERE cs.no_whatsapp IS NOT NULL
          AND TRIM(cs.no_whatsapp) != ''
          AND ${normStagingExpr} = ${phoneNormalized}
        UNION ALL
        SELECT 1 AS found
        FROM wa_campaign_tags t
        WHERE t.phone_normalized = ${phoneNormalized}
        LIMIT 1
      `)
    );

    if (regCheck.length === 0) {
      return {
        phone_normalized: phoneNormalized,
        creator_id: null,
        received: 0,
        inserted: 0,
        skipped: true,
        reason: 'not_in_tnt_db' as const,
      };
    }
  }

  const waAccount = input.waAccount?.trim() || 'WA Web';

  // Backup permanen append-only (hingga 200 pesan per batch agar histori SOW/ratecard saat scroll ikut tersimpan utuh)
  const capped = input.messages.slice(-200);

  let insertedCount = 0;

  for (const msg of capped) {
    const msgId = msg.waMessageId?.trim();
    const text = (msg.messageText || '').trim();
    if (!msgId || !text) continue;

    const sentAtIso =
      msg.sentAtIso && !Number.isNaN(Date.parse(msg.sentAtIso))
        ? new Date(msg.sentAtIso).toISOString()
        : null;

    const msgType = ['text', 'image', 'video', 'document', 'audio', 'other'].includes(
      msg.messageType || ''
    )
      ? msg.messageType!
      : 'text';

    const inserted = asRows<{ id: number }>(
      await db.execute(sql`
        INSERT INTO wa_messages (
          phone_normalized,
          creator_id,
          wa_account,
          wa_message_id,
          direction,
          sender_name,
          message_text,
          quoted_message_text,
          message_type,
          sent_at,
          sent_at_raw,
          synced_by_profile_id,
          synced_by_name
        )
        VALUES (
          ${phoneNormalized},
          ${creatorId},
          ${waAccount},
          ${msgId},
          ${msg.direction},
          ${msg.senderName?.trim() || null},
          ${text},
          ${msg.quotedMessageText?.trim() || null},
          ${msgType},
          ${sentAtIso}::timestamptz,
          ${msg.sentAtRaw?.trim() || null},
          ${profile.id}::uuid,
          ${profile.nama}
        )
        ON CONFLICT (phone_normalized, wa_message_id) DO NOTHING
        RETURNING id
      `)
    );

    if (inserted.length > 0) insertedCount++;
  }

  // Perbarui ringkasan arah chat terakhir pada tag WA milik nomor ini
  const lastMsg = input.messages[input.messages.length - 1];
  if (lastMsg) {
    const lastSentIso =
      lastMsg.sentAtIso && !Number.isNaN(Date.parse(lastMsg.sentAtIso))
        ? new Date(lastMsg.sentAtIso).toISOString()
        : null;

    await db.execute(sql`
      UPDATE wa_campaign_tags
      SET
        creator_id = COALESCE(creator_id, ${creatorId}),
        last_chat_direction = ${lastMsg.direction},
        last_chat_at = COALESCE(${lastSentIso}::timestamptz, last_chat_at),
        last_wa_account = COALESCE(${waAccount}, last_wa_account)
      WHERE phone_normalized = ${phoneNormalized}
    `);
  }

  return {
    phone_normalized: phoneNormalized,
    creator_id: creatorId,
    received: capped.length,
    inserted: insertedCount,
    skipped: false,
    reason: null,
  };
}

export interface CampaignQueueFilters {
  approvalFilter?: string;
  vtFilter?: 'incomplete' | '0' | '1' | 'all';
  claimMode?: 'all' | 'unclaimed' | 'mine';
  cooldownHours?: number;
  tagStatusFilter?: string;
  replyFilter?: 'all' | 'needs_reply';
  profileId?: string;
}

/**
 * Menarik daftar kreator dari campaign TNT beserta nomor WA kreator (bukan nomor WA PIC dealing),
 * mendukung filter progres VT (0/2, 1/2, <2), claim/lock antar-PIC, dan cooldown chat.
 */
export async function fetchCampaignQueueCreators(
  campaignId: number,
  filtersOrApproval?: string | CampaignQueueFilters
) {
  const filters: CampaignQueueFilters =
    typeof filtersOrApproval === 'string'
      ? { approvalFilter: filtersOrApproval }
      : (filtersOrApproval ?? {});

  const approvalFilter = filters.approvalFilter || 'all';
  const vtFilter = filters.vtFilter || 'all';
  const claimMode = filters.claimMode || 'all';
  const cooldownHours = Number(filters.cooldownHours || 0);
  const profileId = filters.profileId || null;

  const vtCondition =
    vtFilter === 'incomplete'
      ? sql`AND COALESCE(v.cnt, 0) < COALESCE(NULLIF(cc.qty_vt, 0), 2)`
      : vtFilter === '0'
        ? sql`AND COALESCE(v.cnt, 0) = 0`
        : vtFilter === '1'
          ? sql`AND COALESCE(v.cnt, 0) = 1`
          : sql``;

  const claimCondition =
    claimMode === 'unclaimed'
      ? sql`AND (cc.wa_claimed_by IS NULL OR cc.wa_claimed_at < NOW() - INTERVAL '4 hours')`
      : claimMode === 'mine' && profileId
        ? sql`AND cc.wa_claimed_by = ${profileId}::uuid AND cc.wa_claimed_at >= NOW() - INTERVAL '4 hours'`
        : sql``;

  const cooldownCondition =
    cooldownHours > 0
      ? sql`AND (cc.wa_last_followup_at IS NULL OR cc.wa_last_followup_at < NOW() - (${cooldownHours} * INTERVAL '1 hour'))`
      : sql``;

  const rows = asRows<{
    campaign_creator_id: number;
    creator_id: number;
    username: string;
    display_name: string | null;
    approval: string;
    qty_vt: number;
    videos_count: number;
    pic_assist: string | null;
    sample_progress: string | null;
    wa_claimed_by: string | null;
    wa_claimed_by_name: string | null;
    wa_claimed_at: string | null;
    wa_last_followup_at: string | null;
    wa_last_followup_by: string | null;
    active_contact_nomor: string | null;
    any_contact_nomor: string | null;
    creator_no_whatsapp: string | null;
  }>(
    await db.execute(sql`
      SELECT
        cc.id AS campaign_creator_id,
        c.id AS creator_id,
        c.username,
        c.display_name,
        cc.approval,
        COALESCE(NULLIF(cc.qty_vt, 0), 2)::int AS qty_vt,
        COALESCE(v.cnt, 0)::int AS videos_count,
        cc.pic_assist,
        cc.sample_progress,
        CASE
          WHEN cc.wa_claimed_at >= NOW() - INTERVAL '4 hours' THEN cc.wa_claimed_by::text
          ELSE NULL
        END AS wa_claimed_by,
        CASE
          WHEN cc.wa_claimed_at >= NOW() - INTERVAL '4 hours' THEN cc.wa_claimed_by_name
          ELSE NULL
        END AS wa_claimed_by_name,
        CASE
          WHEN cc.wa_claimed_at >= NOW() - INTERVAL '4 hours' THEN cc.wa_claimed_at::text
          ELSE NULL
        END AS wa_claimed_at,
        cc.wa_last_followup_at::text AS wa_last_followup_at,
        cc.wa_last_followup_by,
        (
          SELECT ct.nomor
          FROM creator_contacts ct
          WHERE ct.creator_id = c.id AND ct.status = 'aktif' AND ct.nomor IS NOT NULL AND TRIM(ct.nomor) != ''
          ORDER BY ct.id DESC LIMIT 1
        ) AS active_contact_nomor,
        (
          SELECT ct.nomor
          FROM creator_contacts ct
          WHERE ct.creator_id = c.id AND ct.nomor IS NOT NULL AND TRIM(ct.nomor) != ''
          ORDER BY ct.id DESC LIMIT 1
        ) AS any_contact_nomor,
        NULLIF(TRIM(c.no_whatsapp), '') AS creator_no_whatsapp
      FROM campaign_creators cc
      JOIN creators c ON c.id = cc.creator_id
      LEFT JOIN (
        SELECT campaign_creator_id, COUNT(*)::int AS cnt
        FROM videos
        GROUP BY campaign_creator_id
      ) v ON v.campaign_creator_id = cc.id
      WHERE cc.campaign_id = ${campaignId}
      ${
        approvalFilter && approvalFilter !== 'all'
          ? sql`AND cc.approval = ${approvalFilter}`
          : sql``
      }
      ${vtCondition}
      ${claimCondition}
      ${cooldownCondition}
      ORDER BY cc.wa_last_followup_at ASC NULLS FIRST, cc.created_at ASC, cc.id ASC
    `)
  );

  const items = rows.map((r) => {
    const rawPhone = r.active_contact_nomor || r.any_contact_nomor || r.creator_no_whatsapp;
    const phoneNormalized = normalizeWaPhone(rawPhone);
    return {
      campaign_creator_id: Number(r.campaign_creator_id),
      creator_id: Number(r.creator_id),
      username: r.username,
      display_name: r.display_name,
      approval: r.approval,
      qty_vt: Number(r.qty_vt || 2),
      videos_count: Number(r.videos_count || 0),
      pic_assist: r.pic_assist,
      sample_progress: r.sample_progress,
      wa_claimed_by: r.wa_claimed_by,
      wa_claimed_by_name: r.wa_claimed_by_name,
      wa_claimed_at: r.wa_claimed_at,
      wa_last_followup_at: r.wa_last_followup_at,
      wa_last_followup_by: r.wa_last_followup_by,
      phone_normalized: phoneNormalized,
      raw_phone: rawPhone,
    };
  });

  const validPhones = Array.from(
    new Set(items.map((i) => i.phone_normalized).filter((p): p is string => Boolean(p)))
  );
  const contextMap = await lookupCreatorContextByPhones(validPhones);

  const tagStatusFilter = filters.tagStatusFilter || 'all';
  const replyFilter = filters.replyFilter || 'all';

  let enriched = items.map((item) => ({
    ...item,
    context: item.phone_normalized ? contextMap[item.phone_normalized] ?? null : null,
  }));

  if (tagStatusFilter !== 'all') {
    enriched = enriched.filter((item) => {
      const tags = item.context?.waTags || [];
      const campTag = tags.find((t) => t.campaign_id === campaignId) || tags[0] || null;
      if (tagStatusFilter === 'untagged') return !campTag;
      return campTag?.status_followup === tagStatusFilter;
    });
  }

  if (replyFilter === 'needs_reply') {
    enriched = enriched.filter((item) => {
      const ctx = item.context;
      if (!ctx) return false;
      const lastMsg = ctx.recentMessages?.[ctx.recentMessages.length - 1];
      const lastDir = lastMsg?.direction || ctx.last_wa_info?.direction || null;
      return lastDir === 'in';
    });
  }

  return enriched;
}

/**
 * Mengunci (claim) batch antrean campaign untuk 1 PIC selama 4 jam agar tidak tabrakan dengan PIC lain.
 */
export async function claimCampaignQueueBatch(
  input: {
    campaignId: number;
    limit?: number;
    approvalFilter?: string;
    vtFilter?: 'incomplete' | '0' | '1' | 'all';
    cooldownHours?: number;
    tagStatusFilter?: string;
    replyFilter?: 'all' | 'needs_reply';
    campaignCreatorIds?: number[];
  },
  profile: WaAuthProfile
) {
  const limit = Math.min(Math.max(Number(input.limit || 20), 1), 100);
  const approvalFilter = input.approvalFilter || 'all';
  const vtFilter = input.vtFilter || 'incomplete';
  const cooldownHours = Number(input.cooldownHours || 0);
  const tagStatusFilter = input.tagStatusFilter || 'all';
  const replyFilter = input.replyFilter || 'all';

  let targetIds = Array.isArray(input.campaignCreatorIds)
    ? input.campaignCreatorIds.filter((id) => Number.isInteger(id) && id > 0)
    : [];

  // Jika filter status tag WA atau giliran balas aktif, ambil kandidat persis dari fetchCampaignQueueCreators
  if (targetIds.length === 0 && (tagStatusFilter !== 'all' || replyFilter !== 'all')) {
    const filtered = await fetchCampaignQueueCreators(input.campaignId, {
      approvalFilter,
      vtFilter,
      claimMode: 'unclaimed',
      cooldownHours,
      tagStatusFilter,
      replyFilter,
      profileId: profile.id,
    });
    targetIds = filtered
      .filter((i) => Boolean(i.phone_normalized))
      .slice(0, limit)
      .map((i) => i.campaign_creator_id);
    if (targetIds.length === 0) return { claimedIds: [] as number[] };
  }

  if (targetIds.length > 0) {
    const updated = asRows<{ id: number }>(
      await db.execute(sql`
        UPDATE campaign_creators
        SET
          wa_claimed_by = ${profile.id}::uuid,
          wa_claimed_by_name = ${profile.nama},
          wa_claimed_at = NOW()
        WHERE campaign_id = ${input.campaignId}
          AND id IN ${sqlInList(targetIds)}
          AND (wa_claimed_by IS NULL OR wa_claimed_by = ${profile.id}::uuid OR wa_claimed_at < NOW() - INTERVAL '4 hours')
        RETURNING id
      `)
    );
    return { claimedIds: updated.map((r) => Number(r.id)) };
  }

  const vtCondition =
    vtFilter === 'incomplete'
      ? sql`AND COALESCE(v.cnt, 0) < COALESCE(NULLIF(cc.qty_vt, 0), 2)`
      : vtFilter === '0'
        ? sql`AND COALESCE(v.cnt, 0) = 0`
        : vtFilter === '1'
          ? sql`AND COALESCE(v.cnt, 0) = 1`
          : sql``;

  const cooldownCondition =
    cooldownHours > 0
      ? sql`AND (cc.wa_last_followup_at IS NULL OR cc.wa_last_followup_at < NOW() - (${cooldownHours} * INTERVAL '1 hour'))`
      : sql``;

  const updated = asRows<{ id: number }>(
    await db.execute(sql`
      WITH target AS (
        SELECT cc.id
        FROM campaign_creators cc
        LEFT JOIN (
          SELECT campaign_creator_id, COUNT(*)::int AS cnt
          FROM videos
          GROUP BY campaign_creator_id
        ) v ON v.campaign_creator_id = cc.id
        WHERE cc.campaign_id = ${input.campaignId}
          AND (cc.wa_claimed_by IS NULL OR cc.wa_claimed_at < NOW() - INTERVAL '4 hours')
          ${
            approvalFilter && approvalFilter !== 'all'
              ? sql`AND cc.approval = ${approvalFilter}`
              : sql``
          }
          ${vtCondition}
          ${cooldownCondition}
        ORDER BY cc.wa_last_followup_at ASC NULLS FIRST, cc.created_at ASC, cc.id ASC
        LIMIT ${limit}
      )
      UPDATE campaign_creators cc
      SET
        wa_claimed_by = ${profile.id}::uuid,
        wa_claimed_by_name = ${profile.nama},
        wa_claimed_at = NOW()
      FROM target
      WHERE cc.id = target.id
      RETURNING cc.id
    `)
  );

  return { claimedIds: updated.map((r) => Number(r.id)) };
}

export async function releaseCampaignQueueClaim(
  input: { campaignId: number; campaignCreatorIds?: number[] },
  profile: WaAuthProfile
) {
  if (Array.isArray(input.campaignCreatorIds) && input.campaignCreatorIds.length > 0) {
    const ids = input.campaignCreatorIds.filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return { releasedCount: 0 };
    const rows = asRows<{ id: number }>(
      await db.execute(sql`
        UPDATE campaign_creators
        SET wa_claimed_by = NULL, wa_claimed_by_name = NULL, wa_claimed_at = NULL
        WHERE campaign_id = ${input.campaignId}
          AND wa_claimed_by = ${profile.id}::uuid
          AND id IN ${sqlInList(ids)}
        RETURNING id
      `)
    );
    return { releasedCount: rows.length };
  }

  const rows = asRows<{ id: number }>(
    await db.execute(sql`
      UPDATE campaign_creators
      SET wa_claimed_by = NULL, wa_claimed_by_name = NULL, wa_claimed_at = NULL
      WHERE campaign_id = ${input.campaignId}
        AND wa_claimed_by = ${profile.id}::uuid
      RETURNING id
    `)
  );
  return { releasedCount: rows.length };
}

function extractTikTokVideoId(url: string): string | null {
  const match = url.match(/\/(?:video|photo)\/(\d{10,25})/);
  return match ? match[1] : null;
}

/**
 * Mengurai shortlink TikTok (vt.tiktok.com / vm.tiktok.com), mengambil caption/thumbnail via oEmbed,
 * serta mengecek duplikat di tabel videos & kecocokan product_id di organic_videos.
 */
export async function resolveTikTokVideoInfo(rawUrl: string) {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || !/^https?:\/\/([a-z0-9-]+\.)?tiktok\.com\//i.test(trimmed)) {
    throw new Error('URL TikTok tidak valid.');
  }

  let resolvedUrl = trimmed;
  let contentUid = extractTikTokVideoId(resolvedUrl);

  // Follow redirect jika shortlink (vt.tiktok.com / vm.tiktok.com / tiktok.com/t/)
  if (!contentUid) {
    try {
      const resp = await fetch(trimmed, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        signal: AbortSignal.timeout(6000),
      });
      if (resp.url) {
        resolvedUrl = resp.url.split('?')[0];
        contentUid = extractTikTokVideoId(resolvedUrl);
      }
    } catch {
      // Abaikan jika gagal resolve redirect, tetap lanjut dengan rawUrl
    }
  } else {
    resolvedUrl = resolvedUrl.split('?')[0];
  }

  // Ambil metadata ringan via TikTok oEmbed API
  let title: string | null = null;
  let authorName: string | null = null;
  let authorUniqueId: string | null = null;
  let thumbnailUrl: string | null = null;

  try {
    const oembedResp = await fetch(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(resolvedUrl)}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (oembedResp.ok) {
      const data = (await oembedResp.json()) as {
        title?: string;
        author_name?: string;
        author_unique_id?: string;
        thumbnail_url?: string;
      };
      title = data.title || null;
      authorName = data.author_name || null;
      authorUniqueId = data.author_unique_id || null;
      thumbnailUrl = data.thumbnail_url || null;
    }
  } catch {
    // Non-blocking jika oEmbed timeout
  }

  // Cek apakah sudah pernah disimpan di tabel videos
  const existingVideos = asRows<{
    id: number;
    campaign_id: number;
    campaign_nama: string;
    creator_username: string;
  }>(
    await db.execute(sql`
      SELECT
        v.id,
        cc.campaign_id,
        c.nama AS campaign_nama,
        cr.username AS creator_username
      FROM videos v
      JOIN campaign_creators cc ON cc.id = v.campaign_creator_id
      JOIN campaigns c ON c.id = cc.campaign_id
      JOIN creators cr ON cr.id = cc.creator_id
      WHERE (${contentUid ? sql`v.content_uid = ${contentUid} OR` : sql``} v.link_video = ${resolvedUrl} OR v.link_video = ${trimmed})
      LIMIT 5
    `)
  );

  // Cek apakah ada di organic_videos beserta product_id -> cocokkan ke skus campaign
  let matchedProductCampaignIds: number[] = [];
  if (contentUid) {
    const organicMatches = asRows<{ campaign_id: number }>(
      await db.execute(sql`
        SELECT DISTINCT s.campaign_id
        FROM organic_videos ov
        JOIN skus s ON s.product_id = ov.product_id
        WHERE ov.content_uid = ${contentUid}
          AND ov.product_id IS NOT NULL
          AND TRIM(ov.product_id) != ''
      `)
    );
    matchedProductCampaignIds = organicMatches.map((r) => Number(r.campaign_id));
  }

  return {
    raw_url: trimmed,
    resolved_url: resolvedUrl,
    content_uid: contentUid,
    title,
    author_name: authorName,
    author_unique_id: authorUniqueId,
    thumbnail_url: thumbnailUrl,
    existing_videos: existingVideos.map((v) => ({
      id: Number(v.id),
      campaign_id: Number(v.campaign_id),
      campaign_nama: v.campaign_nama,
      creator_username: v.creator_username,
    })),
    matched_product_campaign_ids: matchedProductCampaignIds,
  };
}

/**
 * Menyimpan link VT dari chat WA langsung ke tabel videos pada campaign yang dipilih PIC.
 */
export async function saveTikTokVideoToCampaign(
  input: {
    campaignId: number;
    campaignCreatorId?: number | null;
    phone?: string | null;
    linkVideo: string;
    contentUid?: string | null;
  },
  profile: WaAuthProfile
) {
  const linkVideo = (input.linkVideo || '').trim().split('?')[0];
  if (!linkVideo) {
    throw new Error('Link video wajib diisi.');
  }

  let campaignCreatorId =
    input.campaignCreatorId && Number.isInteger(input.campaignCreatorId)
      ? input.campaignCreatorId
      : null;

  if (!campaignCreatorId && input.phone) {
    const phoneNorm = normalizeWaPhone(input.phone);
    if (phoneNorm) {
      const creatorMap = await resolveCreatorsByPhones([phoneNorm]);
      const creator = creatorMap.get(phoneNorm);
      if (creator) {
        const ccRows = asRows<{ id: number }>(
          await db.execute(sql`
            SELECT id
            FROM campaign_creators
            WHERE campaign_id = ${input.campaignId}
              AND creator_id = ${creator.id}
            ORDER BY id DESC
            LIMIT 1
          `)
        );
        campaignCreatorId = ccRows[0] ? Number(ccRows[0].id) : null;
      }
    }
  }

  if (!campaignCreatorId) {
    throw new Error('Kreator ini belum terdaftar di listing campaign yang dipilih.');
  }

  const contentUid = (input.contentUid || '').trim() || extractTikTokVideoId(linkVideo);

  // Cek duplikat di campaign_creator_id yang sama
  const dupRows = asRows<{ id: number; urutan: number; link_video: string }>(
    await db.execute(sql`
      SELECT id, urutan, link_video
      FROM videos
      WHERE campaign_creator_id = ${campaignCreatorId}
        AND (${contentUid ? sql`content_uid = ${contentUid} OR` : sql``} link_video = ${linkVideo})
      LIMIT 1
    `)
  );

  if (dupRows.length > 0) {
    return {
      alreadyExists: true,
      video: {
        id: Number(dupRows[0].id),
        urutan: Number(dupRows[0].urutan),
        link_video: dupRows[0].link_video,
      },
    };
  }

  const nextUrutanRows = asRows<{ next_urutan: number }>(
    await db.execute(sql`
      SELECT (COALESCE(MAX(urutan), 0) + 1)::int AS next_urutan
      FROM videos
      WHERE campaign_creator_id = ${campaignCreatorId}
    `)
  );
  const urutan = Number(nextUrutanRows[0]?.next_urutan || 1);

  const inserted = asRows<{
    id: number;
    campaign_creator_id: number;
    urutan: number;
    link_video: string;
    content_uid: string | null;
    vt_approval: string;
  }>(
    await db.execute(sql`
      INSERT INTO videos (
        campaign_creator_id,
        urutan,
        concept,
        link_video,
        content_uid,
        vt_approval
      )
      VALUES (
        ${campaignCreatorId},
        ${urutan},
        NULL,
        ${linkVideo},
        ${contentUid || null},
        'approved'
      )
      RETURNING id, campaign_creator_id, urutan, link_video, content_uid, vt_approval
    `)
  );

  await db.execute(sql`
    UPDATE campaign_creators
    SET
      wa_last_followup_at = NOW(),
      wa_last_followup_by = ${profile.nama}
    WHERE id = ${campaignCreatorId}
  `).catch(() => {});

  const countRows = asRows<{ cnt: number }>(
    await db.execute(sql`
      SELECT COUNT(*)::int AS cnt
      FROM videos
      WHERE campaign_creator_id = ${campaignCreatorId}
    `)
  );

  return {
    alreadyExists: false,
    video: inserted[0],
    videos_count: Number(countRows[0]?.cnt || urutan),
  };
}

/**
 * Mencari kreator berdasarkan @username atau display_name beserta nomor WA ter-normalisasi.
 */
export async function searchCreatorsForWaExtension(rawQuery: string) {
  const cleaned = rawQuery.trim().replace(/^@+/, '').toLowerCase();
  if (cleaned.length < 2) return [];
  const pattern = `%${cleaned}%`;

  const poolRows = asRows<{
    id: number;
    username: string;
    display_name: string | null;
    nama_asli: string | null;
    active_contact_nomor: string | null;
    any_contact_nomor: string | null;
    no_whatsapp: string | null;
    campaigns_count: number;
  }>(
    await db.execute(sql`
      SELECT
        c.id,
        c.username,
        c.display_name,
        c.nama_asli,
        (
          SELECT ct.nomor
          FROM creator_contacts ct
          WHERE ct.creator_id = c.id AND ct.status = 'aktif' AND ct.nomor IS NOT NULL AND TRIM(ct.nomor) != ''
          ORDER BY ct.id DESC LIMIT 1
        ) AS active_contact_nomor,
        (
          SELECT ct.nomor
          FROM creator_contacts ct
          WHERE ct.creator_id = c.id AND ct.nomor IS NOT NULL AND TRIM(ct.nomor) != ''
          ORDER BY ct.id DESC LIMIT 1
        ) AS any_contact_nomor,
        NULLIF(TRIM(c.no_whatsapp), '') AS no_whatsapp,
        (
          SELECT COUNT(*)::int FROM campaign_creators cc WHERE cc.creator_id = c.id
        ) AS campaigns_count
      FROM creators c
      WHERE LOWER(c.username) LIKE ${pattern}
         OR LOWER(COALESCE(c.display_name, '')) LIKE ${pattern}
         OR LOWER(COALESCE(c.nama_asli, '')) LIKE ${pattern}
      ORDER BY
        CASE WHEN LOWER(c.username) = ${cleaned} THEN 0
             WHEN LOWER(c.username) LIKE ${`${cleaned}%`} THEN 1
             ELSE 2 END,
        c.id DESC
      LIMIT 15
    `)
  );

  const results: Array<{
    id: number;
    source: 'pool' | 'staging';
    username: string;
    display_name: string | null;
    phone_normalized: string | null;
    raw_phone: string | null;
    campaigns_count: number;
  }> = poolRows.map((r) => {
    const rawPhone = r.active_contact_nomor || r.any_contact_nomor || r.no_whatsapp;
    return {
      id: Number(r.id),
      source: 'pool',
      username: r.username,
      display_name: r.display_name || r.nama_asli || null,
      phone_normalized: normalizeWaPhone(rawPhone),
      raw_phone: rawPhone,
      campaigns_count: Number(r.campaigns_count || 0),
    };
  });

  if (results.length < 10) {
    const existingUsernames = new Set(results.map((r) => r.username.toLowerCase()));
    const stagingRows = asRows<{
      id: number;
      username: string;
      display_name: string | null;
      no_whatsapp: string | null;
    }>(
      await db.execute(sql`
        SELECT id, username, display_name, NULLIF(TRIM(no_whatsapp), '') AS no_whatsapp
        FROM creator_staging
        WHERE LOWER(username) LIKE ${pattern}
           OR LOWER(COALESCE(display_name, '')) LIKE ${pattern}
        ORDER BY id DESC
        LIMIT 10
      `)
    );

    for (const s of stagingRows) {
      if (existingUsernames.has(s.username.toLowerCase())) continue;
      results.push({
        id: Number(s.id),
        source: 'staging' as const,
        username: s.username,
        display_name: s.display_name || null,
        phone_normalized: normalizeWaPhone(s.no_whatsapp),
        raw_phone: s.no_whatsapp,
        campaigns_count: 0,
      });
    }
  }

  return results;
}
