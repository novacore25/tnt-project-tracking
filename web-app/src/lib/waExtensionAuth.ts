import crypto from 'crypto';
import { db } from '@/db';
import { sql } from 'drizzle-orm';
import { auth } from '@/auth';
import { AuthError } from '@/lib/guards';

const GLOBAL_ROLES = ['admin', 'manager', 'finance', 'executive'];

export interface WaAuthProfile {
  id: string;
  email: string;
  nama: string;
  role: string;
  status: string | null;
}

export interface WaExtensionAuthResult {
  profile: WaAuthProfile;
  authMethod: 'token' | 'session';
}

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export function hashExtensionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function generateExtensionToken(): {
  rawToken: string;
  tokenHash: string;
  tokenPrefix: string;
} {
  const randomHex = crypto.randomBytes(24).toString('hex');
  const rawToken = `tnt_wa_${randomHex}`;
  const tokenHash = hashExtensionToken(rawToken);
  const tokenPrefix = rawToken.slice(0, 15) + '...';
  return { rawToken, tokenHash, tokenPrefix };
}

/**
 * Guard autentikasi untuk endpoint API /api/wa-extension/*.
 * 1. Prioritaskan header `Authorization: Bearer <token>` (untuk multi-profile Chrome).
 * 2. Fallback ke sesi cookie NextAuth jika berada di browser yang sama.
 */
export async function requireWaExtensionAuth(request: Request): Promise<WaExtensionAuthResult> {
  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');

  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const rawToken = authHeader.slice(7).trim();
    if (!rawToken) {
      throw new AuthError('Token ekstensi kosong.', 401);
    }

    const tokenHash = hashExtensionToken(rawToken);
    const rows = asRows<WaAuthProfile & { token_id: number }>(
      await db.execute(sql`
        SELECT
          et.id AS token_id,
          p.id::text AS id,
          p.email,
          COALESCE(NULLIF(TRIM(p.nama), ''), p.email) AS nama,
          p.role,
          p.status
        FROM extension_tokens et
        JOIN profiles p ON p.id = et.profile_id
        WHERE et.token_hash = ${tokenHash}
          AND et.revoked_at IS NULL
        LIMIT 1
      `)
    );

    const match = rows[0];
    if (!match) {
      throw new AuthError('Token ekstensi tidak valid atau sudah dicabut.', 401);
    }

    // Perbarui last_used_at secara non-blocking
    db.execute(sql`
      UPDATE extension_tokens
      SET last_used_at = NOW()
      WHERE id = ${match.token_id}
    `).catch((err) => console.error('[waExtensionAuth] gagal update last_used_at:', err));

    return {
      profile: {
        id: match.id,
        email: match.email,
        nama: match.nama,
        role: match.role,
        status: match.status,
      },
      authMethod: 'token',
    };
  }

  // Fallback: sesi browser NextAuth
  const session = await auth();
  if (!session?.user?.email) {
    throw new AuthError('Anda harus login atau memasukkan Token PIC di pengaturan ekstensi.', 401);
  }

  const profileRows = asRows<WaAuthProfile>(
    await db.execute(sql`
      SELECT
        id::text AS id,
        email,
        COALESCE(NULLIF(TRIM(nama), ''), email) AS nama,
        role,
        status
      FROM profiles
      WHERE LOWER(email) = ${session.user.email.toLowerCase()}
      LIMIT 1
    `)
  );

  const profile = profileRows[0];
  if (!profile) {
    throw new AuthError('Profil TNT tidak ditemukan. Hubungi admin.', 403);
  }

  return { profile, authMethod: 'session' };
}

/**
 * Mengembalikan daftar campaign_id yang boleh diakses user (atau null jika akses global).
 */
export async function getAccessibleCampaignIds(profile: WaAuthProfile): Promise<number[] | null> {
  if (GLOBAL_ROLES.includes(profile.role)) {
    return null;
  }

  const rows = asRows<{ campaign_id: number | null; all_campaigns: boolean | null }>(
    await db.execute(sql`
      SELECT campaign_id, all_campaigns
      FROM user_campaigns
      WHERE user_id::text = ${profile.id}
    `)
  );

  if (rows.some((r) => r.all_campaigns === true)) {
    return null;
  }

  return rows
    .map((r) => Number(r.campaign_id))
    .filter((id) => Number.isInteger(id) && id > 0);
}

export function isGlobalRole(role: string): boolean {
  return GLOBAL_ROLES.includes(role);
}
