import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { db } from '@/db';
import { sql } from 'drizzle-orm';
import {
  startCreatorUidBatch,
  stopCreatorUidWorker,
  getCreatorUidStats,
  getCreatorUidWorkerRuntime,
} from '@/lib/creatorUidWorker';

export const dynamic = 'force-dynamic';

const ALLOWED_ROLES = new Set(['manager', 'executive', 'admin']);

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

async function authorizeRequest(req: NextRequest): Promise<{ ok: boolean; startedBy: string; status?: number; error?: string }> {
  // 1. Jalur cron terjadwal via header Authorization: Bearer <CRON_SECRET> (tanpa fallback literal!)
  const cronSecret = process.env.CRON_SECRET?.trim();
  const authHeader = req.headers.get('authorization') || '';
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    return { ok: true, startedBy: 'Cron VPS (Otomatis)' };
  }

  // 2. Jalur manual dari UI /activity-log (wajib login role manager/executive/admin)
  const session = await auth().catch(() => null);
  if (!session?.user?.email) {
    return { ok: false, startedBy: '', status: 401, error: 'Anda harus login.' };
  }
  const profRes = await db.execute(sql`
    SELECT nama, role FROM profiles WHERE LOWER(email) = LOWER(${session.user.email}) LIMIT 1
  `);
  const prof = asRows<{ nama: string; role: string }>(profRes)[0];
  if (!prof || !ALLOWED_ROLES.has(String(prof.role || '').toLowerCase())) {
    return { ok: false, startedBy: '', status: 403, error: 'Hanya Manager, Executive, atau Admin yang dapat menjalankan worker.' };
  }
  return { ok: true, startedBy: prof.nama || session.user.email };
}

export async function GET(req: NextRequest) {
  const gate = await authorizeRequest(req);
  if (!gate.ok) {
    return NextResponse.json({ success: false, error: gate.error }, { status: gate.status || 401 });
  }
  try {
    const [stats, runtime] = await Promise.all([
      getCreatorUidStats(),
      Promise.resolve(getCreatorUidWorkerRuntime()),
    ]);
    return NextResponse.json({ success: true, stats, runtime });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message || 'Gagal membaca status worker.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const gate = await authorizeRequest(req);
  if (!gate.ok) {
    return NextResponse.json({ success: false, error: gate.error }, { status: gate.status || 401 });
  }
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: 'start' | 'stop';
      batchSize?: number;
      renameCheckCount?: number;
    };

    if (body.action === 'stop') {
      const stopRes = stopCreatorUidWorker();
      return NextResponse.json({ success: true, ...stopRes });
    }

    const res = await startCreatorUidBatch({
      batchSize: body.batchSize ?? 25,
      renameCheckCount: body.renameCheckCount ?? 5,
      startedBy: gate.startedBy,
    });
    return NextResponse.json({ success: true, ...res });
  } catch (err: any) {
    console.error('POST /api/cron/creator-uid-sync error:', err);
    return NextResponse.json({ success: false, error: err?.message || 'Gagal menjalankan worker UID.' }, { status: 500 });
  }
}
