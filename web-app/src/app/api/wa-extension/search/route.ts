import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import { requireWaExtensionAuth } from '@/lib/waExtensionAuth';
import { searchCreatorsForWaExtension } from '@/lib/waFollowupService';

export async function GET(request: Request) {
  try {
    await requireWaExtensionAuth(request);
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') || '').trim();

    if (q.length < 2) {
      return NextResponse.json({ success: true, items: [] });
    }

    const items = await searchCreatorsForWaExtension(q);
    return NextResponse.json({ success: true, items });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error('GET /api/wa-extension/search error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal mencari kreator.' },
      { status: 500 }
    );
  }
}
