import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import { requireWaExtensionAuth } from '@/lib/waExtensionAuth';
import { lookupCreatorContextByPhones } from '@/lib/waFollowupService';

export async function POST(request: Request) {
  try {
    await requireWaExtensionAuth(request);

    const body = (await request.json()) as { phones?: unknown };
    const rawPhones = Array.isArray(body?.phones)
      ? body.phones.filter((p): p is string => typeof p === 'string').slice(0, 250)
      : [];

    const contexts = await lookupCreatorContextByPhones(rawPhones);
    return NextResponse.json({
      success: true,
      contexts,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error('POST /api/wa-extension/lookup error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal mencocokkan nomor WA ke database TNT.' },
      { status: 500 }
    );
  }
}
