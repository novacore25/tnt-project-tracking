import Papa from 'papaparse';
import { db, sqlInList } from '@/db';
import { sql } from 'drizzle-orm';
import type { WaAuthProfile } from '@/lib/waExtensionAuth';

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

function findHeader(headers: string[], candidates: string[]): string | null {
  const normalized = headers.map((h) => ({ raw: h, low: h.trim().toLowerCase() }));
  for (const cand of candidates) {
    const exact = normalized.find((h) => h.low === cand);
    if (exact) return exact.raw;
  }
  for (const cand of candidates) {
    const partial = normalized.find((h) => h.low.includes(cand));
    if (partial) return partial.raw;
  }
  return null;
}

function parseTikTokDateToYmd(raw: string): string | null {
  const s = (raw || '').trim();
  if (!s) return null;

  // Format YYYY-MM-DD HH:mm:ss atau YYYY/MM/DD
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Format DD/MM/YYYY HH:mm:ss
  const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const p1 = parseInt(dmyMatch[1], 10);
    const p2 = parseInt(dmyMatch[2], 10);
    const y = dmyMatch[3];
    const day = p2 > 12 ? p2 : p1;
    const month = p2 > 12 ? p1 : p2;
    return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

function parseNum(val: unknown): number {
  const str = (val ?? '').toString().replace(/[^0-9.-]+/g, '');
  const n = parseFloat(str);
  return Number.isFinite(n) ? n : 0;
}

export interface IngestOrderError {
  row: number;
  orderId: string;
  reason: string;
}

export async function ingestAffiliateOrdersCsv(
  input: { fileName: string; csvText: string; source?: string },
  profile: WaAuthProfile
) {
  const fileName = (input.fileName || 'affiliate_orders.csv').trim();
  const source = (input.source || 'orders-export-extension').trim();

  // Buat batch log awal
  const batchRows = asRows<{ id: number }>(
    await db.execute(sql`
      INSERT INTO orders_ingest_batches (
        profile_id, pic_name, pic_email, source, file_name, status
      )
      VALUES (
        ${profile.id}::uuid,
        ${profile.nama},
        ${profile.email},
        ${source},
        ${fileName},
        'processing'
      )
      RETURNING id
    `)
  );
  const batchId = Number(batchRows[0].id);

  try {
    const parsed = Papa.parse<Record<string, unknown>>(input.csvText || '', {
      header: true,
      skipEmptyLines: true,
    });

    const rows = parsed.data || [];
    const headers = parsed.meta?.fields || (rows[0] ? Object.keys(rows[0]) : []);

    const colOrderId = findHeader(headers, ['order id', 'id pesanan']);
    const colProductId = findHeader(headers, ['product id', 'id produk']);
    const colUsername = findHeader(headers, ['creator username', 'creator', 'kreator', 'username']);
    const colTime = findHeader(headers, [
      'time created',
      'created time',
      'waktu pesanan',
      'waktu dibuat',
      'order creation time',
      'waktu pembuatan pesanan',
      'paid time',
      'waktu dibayar',
    ]);
    const colPrice = findHeader(headers, ['price', 'harga']);
    const colQty = findHeader(headers, ['quantity', 'jumlah']);
    const colCommGmv = findHeader(headers, ['commission gmv', 'est. base commission', 'commission base', 'base commission']);
    const colRefund = findHeader(headers, ['fully returned or refunded', 'refund', 'pengembalian']);
    const colTtCampId = findHeader(headers, ['partner campaign id', 'campaign id']);
    const colShopCode = findHeader(headers, ['shop code', 'shop id']);
    const colContentId = findHeader(headers, ['content id', 'live id', 'live stream id', 'livestream id']);
    const colContentType = findHeader(headers, ['content type', 'tipe konten']);
    const colOrderStatus = findHeader(headers, ['order settlement status', 'order status', 'status pesanan']);
    const colCommRate = findHeader(headers, ['standard affiliate partner commission rate', 'commission rate']);
    const colAttrType = findHeader(headers, ['attribution type']);

    if (!colOrderId || !colProductId || !colTime) {
      const msg = `Header CSV wajib (Order ID / Product ID / Time Created) tidak lengkap. Ditemukan: ${headers.slice(0, 8).join(', ')}`;
      await db.execute(sql`
        UPDATE orders_ingest_batches
        SET status = 'failed', error_count = 1, error_details = ${JSON.stringify([{ row: 0, orderId: '-', reason: msg }])}::jsonb, finished_at = NOW()
        WHERE id = ${batchId}
      `);
      throw new Error(msg);
    }

    // Muat mapping product_id -> sku_id, campaign_id
    const skuRows = asRows<{ id: number; campaign_id: number; product_id: string }>(
      await db.execute(sql`
        SELECT id, campaign_id, TRIM(product_id) AS product_id
        FROM skus
        WHERE product_id IS NOT NULL AND TRIM(product_id) != ''
      `)
    );
    const skuMap = new Map<string, { skuId: number; campaignId: number }>();
    for (const s of skuRows) {
      skuMap.set(s.product_id, { skuId: Number(s.id), campaignId: Number(s.campaign_id) });
    }

    const errors: IngestOrderError[] = [];
    const dedupedMap = new Map<
      string,
      {
        order_id: string;
        sku_id: number | null;
        campaign_id: number | null;
        creator_username: string;
        content_uid: string | null;
        product_id: string;
        tanggal: string;
        price: number;
        quantity: number;
        gmv: number;
        is_refund: boolean;
        content_type: string;
        order_status: string | null;
        commission_rate: string | null;
        attribution_type: string | null;
        tiktok_campaign_id: string | null;
        shop_code: string | null;
        raw_data: Record<string, unknown>;
      }
    >();

    let skippedCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const orderIdRaw = (r[colOrderId] ?? '').toString().trim();
      const rawProductId = (r[colProductId] ?? '').toString().trim();
      const tanggal = parseTikTokDateToYmd((r[colTime] ?? '').toString());

      if (!orderIdRaw || !rawProductId || !tanggal) {
        errors.push({
          row: i + 2,
          orderId: orderIdRaw || '-',
          reason: !orderIdRaw ? 'Order ID kosong' : !rawProductId ? 'Product ID kosong' : 'Format tanggal tidak valid',
        });
        continue;
      }

      const price = Math.round(colPrice ? parseNum(r[colPrice]) : 0);
      const quantity = Math.round(colQty ? parseNum(r[colQty]) : 0);
      const rawEstBase = colCommGmv ? parseNum(r[colCommGmv]) : 0;
      let gmv = 0;
      if (rawEstBase > 0) {
        gmv = quantity > 1 && rawEstBase < price * quantity * 0.7 ? Math.round(rawEstBase * quantity) : Math.round(rawEstBase);
      } else {
        gmv = Math.round(price * quantity);
      }

      const refundStr = colRefund ? (r[colRefund] ?? '').toString().trim().toLowerCase() : 'no';
      const isRefund = refundStr === 'yes';

      let creatorUsername = colUsername ? (r[colUsername] ?? '').toString().trim().replace(/^@/, '').toLowerCase() : '';
      if (['-', '--', 'n/a', 'null', 'undefined'].includes(creatorUsername)) creatorUsername = '';

      const orderId = `${orderIdRaw}_${rawProductId}`;
      const mapped = skuMap.get(rawProductId) || null;

      if (dedupedMap.has(orderId)) {
        skippedCount++;
      }

      dedupedMap.set(orderId, {
        order_id: orderId,
        sku_id: mapped?.skuId ?? null,
        campaign_id: mapped?.campaignId ?? null,
        creator_username: creatorUsername,
        content_uid: colContentId ? (r[colContentId] ?? '').toString().trim() || null : null,
        product_id: rawProductId,
        tanggal,
        price,
        quantity,
        gmv,
        is_refund: isRefund,
        content_type: colContentType ? (r[colContentType] ?? '').toString().trim() || 'Video' : 'Video',
        order_status: colOrderStatus ? (r[colOrderStatus] ?? '').toString().trim() || null : null,
        commission_rate: colCommRate ? (r[colCommRate] ?? '').toString().trim() || null : null,
        attribution_type: colAttrType ? (r[colAttrType] ?? '').toString().trim() || null : null,
        tiktok_campaign_id: colTtCampId ? (r[colTtCampId] ?? '').toString().trim() || null : null,
        shop_code: colShopCode ? (r[colShopCode] ?? '').toString().trim() || null : null,
        raw_data: r,
      });
    }

    const validSales = Array.from(dedupedMap.values());
    let insertedCount = 0;
    let updatedCount = 0;
    const unmappedCount = validSales.filter((s) => !s.campaign_id).length;

    if (validSales.length > 0) {
      const allOrderIds = validSales.map((s) => s.order_id);
      const existingSet = new Set<string>();
      for (let idx = 0; idx < allOrderIds.length; idx += 500) {
        const chunkIds = allOrderIds.slice(idx, idx + 500);
        const exRows = asRows<{ order_id: string }>(
          await db.execute(sql`SELECT order_id FROM sales WHERE order_id IN ${sqlInList(chunkIds)}`)
        );
        for (const er of exRows) existingSet.add(er.order_id);
      }

      for (const s of validSales) {
        if (existingSet.has(s.order_id)) updatedCount++;
        else insertedCount++;
      }

      const CHUNK = 250;
      for (let idx = 0; idx < validSales.length; idx += CHUNK) {
        const chunk = validSales.slice(idx, idx + CHUNK);
        const tuples = chunk.map(
          (row) => sql`(
            ${row.order_id},
            ${row.sku_id},
            ${row.campaign_id},
            ${row.creator_username},
            ${row.content_uid},
            ${row.product_id},
            ${row.tanggal}::date,
            ${row.price},
            ${row.quantity},
            ${row.gmv},
            ${row.is_refund},
            ${row.content_type},
            ${row.order_status},
            ${row.commission_rate},
            ${row.attribution_type},
            ${row.tiktok_campaign_id},
            ${row.shop_code},
            ${JSON.stringify(row.raw_data)}::jsonb
          )`
        );

        await db.execute(sql`
          INSERT INTO sales (
            order_id, sku_id, campaign_id, creator_username, content_uid, product_id,
            tanggal, price, quantity, gmv, is_refund, content_type, order_status,
            commission_rate, attribution_type, tiktok_campaign_id, shop_code, raw_data
          ) VALUES ${sql.join(tuples, sql`, `)}
          ON CONFLICT (order_id) DO UPDATE SET
            sku_id = COALESCE(EXCLUDED.sku_id, sales.sku_id),
            campaign_id = COALESCE(EXCLUDED.campaign_id, sales.campaign_id),
            creator_username = COALESCE(NULLIF(EXCLUDED.creator_username, ''), sales.creator_username),
            content_uid = COALESCE(EXCLUDED.content_uid, sales.content_uid),
            product_id = COALESCE(EXCLUDED.product_id, sales.product_id),
            tanggal = EXCLUDED.tanggal,
            price = EXCLUDED.price,
            quantity = EXCLUDED.quantity,
            gmv = EXCLUDED.gmv,
            is_refund = EXCLUDED.is_refund,
            content_type = EXCLUDED.content_type,
            order_status = EXCLUDED.order_status,
            commission_rate = EXCLUDED.commission_rate,
            attribution_type = EXCLUDED.attribution_type,
            tiktok_campaign_id = EXCLUDED.tiktok_campaign_id,
            shop_code = EXCLUDED.shop_code,
            raw_data = EXCLUDED.raw_data
        `);
      }
    }

    const finalStatus =
      errors.length === 0 ? 'success' : validSales.length > 0 ? 'partial_error' : 'failed';

    await db.execute(sql`
      UPDATE orders_ingest_batches
      SET
        total_rows = ${rows.length},
        inserted_count = ${insertedCount},
        updated_count = ${updatedCount},
        unmapped_count = ${unmappedCount},
        skipped_count = ${skippedCount},
        error_count = ${errors.length},
        status = ${finalStatus},
        error_details = ${JSON.stringify(errors.slice(0, 50))}::jsonb,
        finished_at = NOW()
      WHERE id = ${batchId}
    `);

    return {
      batchId,
      fileName,
      totalRows: rows.length,
      insertedCount,
      updatedCount,
      unmappedCount,
      skippedCount,
      errorCount: errors.length,
      status: finalStatus,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal memproses CSV.';
    await db.execute(sql`
      UPDATE orders_ingest_batches
      SET status = 'failed', error_count = GREATEST(error_count, 1),
          error_details = ${JSON.stringify([{ row: 0, orderId: '-', reason: msg }])}::jsonb,
          finished_at = NOW()
      WHERE id = ${batchId} AND status = 'processing'
    `).catch(() => {});
    throw err;
  }
}

export async function fetchOrdersIngestHistory(limit = 30) {
  const safeLimit = Math.min(Math.max(Number(limit || 30), 1), 100);
  return asRows<{
    id: number;
    pic_name: string;
    pic_email: string | null;
    source: string;
    file_name: string;
    total_rows: number;
    inserted_count: number;
    updated_count: number;
    unmapped_count: number;
    skipped_count: number;
    error_count: number;
    status: string;
    error_details: unknown;
    created_at: string;
    finished_at: string | null;
  }>(
    await db.execute(sql`
      SELECT
        id, pic_name, pic_email, source, file_name,
        total_rows, inserted_count, updated_count, unmapped_count, skipped_count, error_count,
        status, error_details, created_at::text AS created_at, finished_at::text AS finished_at
      FROM orders_ingest_batches
      ORDER BY id DESC
      LIMIT ${safeLimit}
    `)
  );
}
