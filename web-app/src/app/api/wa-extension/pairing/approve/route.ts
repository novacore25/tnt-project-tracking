import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { db } from '@/db';
import { sql } from 'drizzle-orm';
import { generateExtensionToken } from '@/lib/waExtensionAuth';

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.email) {
      return NextResponse.json(
        { success: false, error: 'Anda harus login dengan akun Google TNT terlebih dahulu.' },
        { status: 401 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const code = (body?.code || '').trim();
    if (!code) {
      return NextResponse.json({ success: false, error: 'Kode pairing tidak ditemukan.' }, { status: 400 });
    }

    const profileRows = asRows<{ id: string; email: string; nama: string; status: string | null }>(
      await db.execute(sql`
        SELECT id::text AS id, email, COALESCE(NULLIF(TRIM(nama), ''), email) AS nama, status
        FROM profiles
        WHERE LOWER(email) = ${session.user.email.toLowerCase()}
        LIMIT 1
      `)
    );
    const profile = profileRows[0];
    if (!profile) {
      return NextResponse.json({ success: false, error: 'Profil TNT tidak ditemukan.' }, { status: 403 });
    }
    if (profile.status && !['approved', 'active'].includes(profile.status.toLowerCase())) {
      return NextResponse.json({ success: false, error: 'Akun TNT Anda belum aktif.' }, { status: 403 });
    }

    const sessionRows = asRows<{ id: number; status: string }>(
      await db.execute(sql`
        SELECT id, status
        FROM wa_extension_pairing_sessions
        WHERE pairing_code = ${code}
          AND expires_at > NOW()
        LIMIT 1
      `)
    );
    const pairing = sessionRows[0];
    if (!pairing) {
      return NextResponse.json(
        { success: false, error: 'Link login sudah kedaluwarsa atau tidak valid. Silakan salin link baru dari ekstensi.' },
        { status: 404 }
      );
    }
    if (pairing.status !== 'pending') {
      return NextResponse.json(
        { success: false, error: 'Link login ini sudah pernah digunakan.' },
        { status: 409 }
      );
    }

    const { rawToken, tokenHash, tokenPrefix } = generateExtensionToken();
    await db.execute(sql`
      INSERT INTO extension_tokens (profile_id, token_hash, token_prefix, label)
      VALUES (${profile.id}::uuid, ${tokenHash}, ${tokenPrefix}, 'Pairing Link Ekstensi WA')
    `);

    await db.execute(sql`
      UPDATE wa_extension_pairing_sessions
      SET
        status = 'approved',
        approved_profile_id = ${profile.id}::uuid,
        approved_email = ${profile.email},
        approved_name = ${profile.nama},
        raw_token = ${rawToken},
        approved_at = NOW()
      WHERE id = ${pairing.id}
    `);

    return NextResponse.json({
      success: true,
      user: { email: profile.email, nama: profile.nama },
    });
  } catch (err) {
    console.error('POST /api/wa-extension/pairing/approve error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal menghubungkan ekstensi WA.' },
      { status: 500 }
    );
  }
}
