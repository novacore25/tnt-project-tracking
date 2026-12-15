import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import { requireWaExtensionAuth } from '@/lib/waExtensionAuth';
import { fetchOrdersIngestHistory } from '@/lib/ordersIngestService';

export async function GET(request: Request) {
  try {
    await requireWaExtensionAuth(request);
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get('limit') || 30);
    const items = await fetchOrdersIngestHistory(limit);
    return NextResponse.json({ success: true, items });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error('GET /api/orders-export/history error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal memuat riwayat sync orders.' },
      { status: 500 }
    );
  }
}
