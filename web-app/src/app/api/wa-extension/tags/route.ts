import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import { requireWaExtensionAuth } from '@/lib/waExtensionAuth';
import {
  upsertWaCampaignTag,
  deleteWaCampaignTag,
  lookupCreatorContextByPhones,
  type WaFollowupStatus,
} from '@/lib/waFollowupService';

export async function POST(request: Request) {
  try {
    const { profile } = await requireWaExtensionAuth(request);
    const body = (await request.json()) as {
      phone?: string;
      campaignId?: number;
      statusFollowup?: WaFollowupStatus;
      notes?: string | null;
      waAccount?: string | null;
      lastChatDirection?: 'in' | 'out' | null;
      lastChatAt?: string | null;
    };

    if (!body?.phone || !body?.campaignId || !body?.statusFollowup) {
      return NextResponse.json(
        { success: false, error: 'Nomor WA, campaign, dan status wajib diisi.' },
        { status: 400 }
      );
    }

    const saved = await upsertWaCampaignTag(
      {
        phone: body.phone,
        campaignId: Number(body.campaignId),
        statusFollowup: body.statusFollowup,
        notes: body.notes,
        waAccount: body.waAccount,
        lastChatDirection: body.lastChatDirection,
        lastChatAt: body.lastChatAt,
      },
      profile
    );

    const contexts = await lookupCreatorContextByPhones([body.phone]);
    const context = Object.values(contexts)[0] ?? null;

    return NextResponse.json({
      success: true,
      tag: saved,
      context,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Gagal menyimpan tag campaign WA.';
    console.error('POST /api/wa-extension/tags error:', err);
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    await requireWaExtensionAuth(request);
    const url = new URL(request.url);
    const idParam = Number(url.searchParams.get('id') || 0);
    const phoneParam = url.searchParams.get('phone') || undefined;
    const campaignIdParam = Number(url.searchParams.get('campaignId') || 0);

    await deleteWaCampaignTag({
      id: idParam > 0 ? idParam : undefined,
      phone: phoneParam,
      campaignId: campaignIdParam > 0 ? campaignIdParam : undefined,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error('DELETE /api/wa-extension/tags error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal menghapus tag WA.' },
      { status: 500 }
    );
  }
}
