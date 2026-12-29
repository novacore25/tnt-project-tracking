import { NextResponse } from 'next/server';
import { db } from '@/db';
import { sql } from 'drizzle-orm';
import { AuthError } from '@/lib/guards';
import {
  requireWaExtensionAuth,
  getAccessibleCampaignIds,
} from '@/lib/waExtensionAuth';
import { WA_FOLLOWUP_STATUSES } from '@/lib/waFollowupService';

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export async function GET(request: Request) {
  try {
    const { profile, authMethod } = await requireWaExtensionAuth(request);
    const accessibleIds = await getAccessibleCampaignIds(profile);

    // Semua campaign aktif/selesai TNT untuk dropdown tag WA
    const allCampaigns = asRows<{
      id: number;
      nama: string;
      status: string;
      brand_nama: string | null;
    }>(
      await db.execute(sql`
        SELECT
          c.id,
          c.nama,
          c.status,
          b.nama AS brand_nama
        FROM campaigns c
        LEFT JOIN brands b ON b.id = c.brand_id
        ORDER BY
          CASE WHEN c.status = 'aktif' THEN 0 ELSE 1 END,
          c.created_at DESC,
          c.id DESC
      `)
    );

    // Dropdown tarik antrean hanya campaign yang boleh diakses user
    const queueCampaigns =
      accessibleIds === null
        ? allCampaigns
        : accessibleIds.length === 0
        ? []
        : allCampaigns.filter((c) => accessibleIds.includes(Number(c.id)));

    return NextResponse.json({
      success: true,
      authMethod,
      latestExtensionVersion: '1.5.0',
      latestReleaseDate: '29 Des 2026',
      user: {
        id: profile.id,
        nama: profile.nama,
        email: profile.email,
        role: profile.role,
      },
      targetDb: 'TNT DB (campaign.tntkreatif.com)',
      statuses: WA_FOLLOWUP_STATUSES,
      campaigns: allCampaigns.map((c) => ({
        id: Number(c.id),
        nama: c.nama,
        status: c.status,
        brand_nama: c.brand_nama,
      })),
      queueCampaigns: queueCampaigns.map((c) => ({
        id: Number(c.id),
        nama: c.nama,
        status: c.status,
        brand_nama: c.brand_nama,
      })),
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error('GET /api/wa-extension/me error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal memverifikasi koneksi ke server TNT.' },
      { status: 500 }
    );
  }
}
