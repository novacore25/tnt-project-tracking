import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/guards';
import {
  requireWaExtensionAuth,
  getAccessibleCampaignIds,
} from '@/lib/waExtensionAuth';
import { fetchCampaignQueueCreators } from '@/lib/waFollowupService';

export async function GET(request: Request) {
  try {
    const { profile } = await requireWaExtensionAuth(request);
    const url = new URL(request.url);
    const campaignId = Number(url.searchParams.get('campaignId') || 0);
    const approval = url.searchParams.get('approval') || 'all';
    const vtFilterRaw = url.searchParams.get('vtFilter') || 'all';
    const claimModeRaw = url.searchParams.get('claimMode') || 'all';
    const cooldownHours = Number(url.searchParams.get('cooldownHours') || 0);
    const tagStatusFilter = url.searchParams.get('tagStatusFilter') || 'all';
    const replyFilterRaw = url.searchParams.get('replyFilter') || 'all';

    const vtFilter = (['incomplete', '0', '1', 'all'].includes(vtFilterRaw)
      ? vtFilterRaw
      : 'all') as 'incomplete' | '0' | '1' | 'all';
    const claimMode = (['all', 'unclaimed', 'mine'].includes(claimModeRaw)
      ? claimModeRaw
      : 'all') as 'all' | 'unclaimed' | 'mine';
    const replyFilter = (replyFilterRaw === 'needs_reply' ? 'needs_reply' : 'all') as
      | 'all'
      | 'needs_reply';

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

    const items = await fetchCampaignQueueCreators(campaignId, {
      approvalFilter: approval,
      vtFilter,
      claimMode,
      cooldownHours: Number.isFinite(cooldownHours) && cooldownHours > 0 ? cooldownHours : 0,
      tagStatusFilter,
      replyFilter,
      profileId: profile.id,
    });
    return NextResponse.json({
      success: true,
      campaignId,
      items,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error('GET /api/wa-extension/campaign-queue error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal menarik daftar kreator campaign.' },
      { status: 500 }
    );
  }
}
