import { NextResponse } from 'next/server';
import { db } from '@/db';
import { sql } from 'drizzle-orm';

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const code = (url.searchParams.get('code') || '').trim();
    if (!code) {
      return NextResponse.json({ success: false, error: 'Parameter code wajib diisi.' }, { status: 400 });
    }

    const rows = asRows<{
      id: number;
      status: string;
      raw_token: string | null;
      approved_email: string | null;
      approved_name: string | null;
    }>(
      await db.execute(sql`
        SELECT id, status, raw_token, approved_email, approved_name
        FROM wa_extension_pairing_sessions
        WHERE pairing_code = ${code}
          AND expires_at > NOW()
        LIMIT 1
      `)
    );

    const row = rows[0];
    if (!row) {
      return NextResponse.json({ success: true, status: 'expired' });
    }

    if (row.status === 'pending') {
      return NextResponse.json({ success: true, status: 'pending' });
    }

    if (row.status === 'approved' && row.raw_token) {
      return NextResponse.json({
        success: true,
        status: 'approved',
        token: row.raw_token,
        user: {
          email: row.approved_email,
          nama: row.approved_name,
        },
      });
    }

    return NextResponse.json({ success: true, status: row.status });
  } catch (err) {
    console.error('GET /api/wa-extension/pairing/status error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal memeriksa status pairing.' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const code = (body?.code || '').trim();
    if (!code) {
      return NextResponse.json({ success: false, error: 'Parameter code wajib diisi.' }, { status: 400 });
    }

    await db.execute(sql`
      UPDATE wa_extension_pairing_sessions
      SET
        status = 'consumed',
        raw_token = NULL,
        consumed_at = NOW()
      WHERE pairing_code = ${code}
        AND status = 'approved'
    `);

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('POST /api/wa-extension/pairing/status ack error:', err);
    return NextResponse.json({ success: false, error: 'Gagal menyelesaikan pairing.' }, { status: 500 });
  }
}
