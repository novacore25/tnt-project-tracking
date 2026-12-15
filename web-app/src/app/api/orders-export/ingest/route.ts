import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import { requireWaExtensionAuth } from '@/lib/waExtensionAuth';
import { ingestAffiliateOrdersCsv } from '@/lib/ordersIngestService';

export async function POST(request: Request) {
  try {
    const { profile } = await requireWaExtensionAuth(request);
    const body = (await request.json()) as {
      fileName?: string;
      csvText?: string;
      source?: string;
    };

    if (!body?.csvText || typeof body.csvText !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Isi file CSV wajib dikirim.' },
        { status: 400 }
      );
    }

    const result = await ingestAffiliateOrdersCsv(
      {
        fileName: body.fileName || 'affiliate_orders.csv',
        csvText: body.csvText,
        source: body.source || 'orders-export-extension',
      },
      profile
    );

    return NextResponse.json({ success: true, result });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    const msg = err instanceof Error ? err.message : 'Gagal mengimpor CSV ke VPS.';
    console.error('POST /api/orders-export/ingest error:', err);
    return NextResponse.json({ success: false, error: msg }, { status: 400 });
  }
}
