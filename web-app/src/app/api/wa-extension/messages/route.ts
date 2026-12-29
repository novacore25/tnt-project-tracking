import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import { requireWaExtensionAuth } from '@/lib/waExtensionAuth';
import {
  syncWaMessagesBatch,
  lookupCreatorContextByPhones,
  type IncomingWaMessageInput,
} from '@/lib/waFollowupService';

export async function POST(request: Request) {
  try {
    const { profile } = await requireWaExtensionAuth(request);
    const body = (await request.json()) as {
      phone?: string;
      waAccount?: string;
      messages?: IncomingWaMessageInput[];
      onlyRegistered?: boolean;
    };

    if (!body?.phone || !Array.isArray(body?.messages)) {
      return NextResponse.json(
        { success: false, error: 'Parameter phone dan messages wajib diisi.' },
        { status: 400 }
      );
    }

    const syncResult = await syncWaMessagesBatch(
      {
        phone: body.phone,
        waAccount: body.waAccount || 'WA Web',
        messages: body.messages,
        onlyRegistered: body.onlyRegistered !== false,
      },
      profile
    );

    let context = null;
    if (!syncResult.skipped) {
      const contexts = await lookupCreatorContextByPhones([body.phone]);
      context = Object.values(contexts)[0] ?? null;
    }

    return NextResponse.json({
      success: true,
      ...syncResult,
      context,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Gagal menyinkronkan pesan WA.';
    console.error('POST /api/wa-extension/messages error:', err);
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}
