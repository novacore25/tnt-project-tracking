import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import {
  requireWaExtensionAuth,
  getAccessibleCampaignIds,
} from '@/lib/waExtensionAuth';
import {
  claimCampaignQueueBatch,
  releaseCampaignQueueClaim,
} from '@/lib/waFollowupService';

export async function POST(request: Request) {
  try {
    const { profile } = await requireWaExtensionAuth(request);
    const body = (await request.json()) as {
      action?: 'claim' | 'release';
      campaignId?: number;
      limit?: number;
      approval?: string;
      vtFilter?: 'incomplete' | '0' | '1' | 'all';
      cooldownHours?: number;
      tagStatusFilter?: string;
      replyFilter?: 'all' | 'needs_reply';
      campaignCreatorIds?: number[];
    };

    const campaignId = Number(body?.campaignId || 0);
    if (!Number.isInteger(campaignId) || campaignId <= 0) {
      return NextResponse.json(
        { success: false, error: 'campaignId tidak valid.' },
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

    if (body?.action === 'release') {
      const res = await releaseCampaignQueueClaim(
        {
          campaignId,
          campaignCreatorIds: body.campaignCreatorIds,
        },
        profile
      );
      return NextResponse.json({ success: true, ...res });
    }

    const res = await claimCampaignQueueBatch(
      {
        campaignId,
        limit: body?.limit,
        approvalFilter: body?.approval,
        vtFilter: body?.vtFilter,
        cooldownHours: body?.cooldownHours,
        tagStatusFilter: body?.tagStatusFilter,
        replyFilter: body?.replyFilter,
        campaignCreatorIds: body?.campaignCreatorIds,
      },
      profile
    );

    return NextResponse.json({ success: true, ...res });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error('POST /api/wa-extension/claim error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal memproses claim antrean.' },
      { status: 500 }
    );
  }
}
