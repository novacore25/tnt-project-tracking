import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import { requireWaExtensionAuth } from '@/lib/waExtensionAuth';
import { resolveTikTokVideoInfo } from '@/lib/waFollowupService';

export async function POST(request: Request) {
  try {
    await requireWaExtensionAuth(request);
    const body = (await request.json()) as { url?: string };

    if (!body?.url || typeof body.url !== 'string') {
      return NextResponse.json(
        { success: false, error: 'URL TikTok wajib diisi.' },
        { status: 400 }
      );
    }

    const info = await resolveTikTokVideoInfo(body.url);
    return NextResponse.json({ success: true, info });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Gagal mengurai link TikTok.';
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}
