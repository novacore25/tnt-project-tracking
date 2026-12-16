import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { sql } from 'drizzle-orm';

export async function POST(request: Request) {
  try {
    const pairingCode = crypto.randomBytes(20).toString('hex');
    const url = new URL(request.url);
    const forwardedProto = request.headers.get('x-forwarded-proto') || url.protocol.replace(':', '');
    const forwardedHost = request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host;
    const origin = `${forwardedProto}://${forwardedHost}`;

    // Bersihkan session pairing yang sudah expired > 1 jam
    await db.execute(sql`
      DELETE FROM wa_extension_pairing_sessions
      WHERE expires_at < NOW() - INTERVAL '1 hour'
    `).catch(() => {});

    await db.execute(sql`
      INSERT INTO wa_extension_pairing_sessions (pairing_code, status, expires_at)
      VALUES (${pairingCode}, 'pending', NOW() + INTERVAL '10 minutes')
    `);

    return NextResponse.json({
      success: true,
      code: pairingCode,
      loginUrl: `${origin}/ext-login?code=${pairingCode}`,
      expiresInSeconds: 600,
    });
  } catch (err) {
    console.error('POST /api/wa-extension/pairing/create error:', err);
    return NextResponse.json(
      { success: false, error: 'Gagal membuat link login ekstensi.' },
      { status: 500 }
    );
  }
}
