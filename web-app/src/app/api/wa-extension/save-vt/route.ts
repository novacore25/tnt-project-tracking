import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import {
  requireWaExtensionAuth,
  getAccessibleCampaignIds,
} from '@/lib/waExtensionAuth';
import {
  saveTikTokVideoToCampaign,
  lookupCreatorContextByPhones,
} from '@/lib/waFollowupService';

export async function POST(request: Request) {
  try {
    const { profile } = await requireWaExtensionAuth(request);
    const body = (await request.json()) as {
      campaignId?: number;
      campaignCreatorId?: number | null;
      phone?: string | null;
      linkVideo?: string;
      contentUid?: string | null;
    };

    const campaignId = Number(body?.campaignId || 0);
    if (!Number.isInteger(campaignId) || campaignId <= 0 || !body?.linkVideo) {
      return NextResponse.json(
        { success: false, error: 'campaignId dan linkVideo wajib diisi.' },
        { status: 400 }
      );
    }

    const accessibleIds = await getAccessibleCampaignIds(profile);
    if (accessibleIds !== null && !accessibleIds.includes(campaignId)) {
      return NextResponse.json(
        { success: false, error: 'Anda tidak memiliki akses ke campaign ini.' },
        { status: 403 }
      );
    }

    const saved = await saveTikTokVideoToCampaign(
      {
        campaignId,
        campaignCreatorId: body.campaignCreatorId ?? null,
        phone: body.phone ?? null,
        linkVideo: body.linkVideo,
        contentUid: body.contentUid ?? null,
      },
      profile
    );

    let context = null;
    if (body.phone) {
      const contexts = await lookupCreatorContextByPhones([body.phone]);
      context = Object.values(contexts)[0] ?? null;
    }

    return NextResponse.json({
      success: true,
      ...saved,
      context,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : 'Gagal menyimpan VT ke campaign.';
    console.error('POST /api/wa-extension/save-vt error:', err);
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}
