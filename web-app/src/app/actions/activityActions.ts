'use server';

import { db } from '@/db';
import { sql } from 'drizzle-orm';
import { requireUser, requireRole } from '@/lib/guards';
import {
  ensureVpsJobLogsTable,
  startVpsJob,
  finishVpsJob,
  type VpsJobLogEntry,
} from '@/lib/vpsJobLogger';
import {
  getCreatorUidStats,
  getCreatorUidWorkerRuntime,
  startCreatorUidBatch,
  stopCreatorUidWorker,
} from '@/lib/creatorUidWorker';

const MONITOR_ROLES = ['manager', 'executive', 'admin', 'finance'] as const;
const CONTROL_ROLES = ['manager', 'executive', 'admin'] as const;

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

export interface UnifiedVpsJobItem {
  key: string;
  source: 'vps_job_logs' | 'video_ai_jobs' | 'orders_ingest_batches';
  id: number;
  job_type: 'creator_uid_sync' | 'public_metrics_sync' | 'video_ai_sync' | 'orders_ingest' | 'system';
  title: string;
  campaign_id: number | null;
  campaign_nama: string | null;
  status: 'running' | 'completed' | 'partial' | 'paused' | 'failed';
  total_count: number;
  processed_count: number;
  success_count: number;
  skipped_count: number;
  failed_count: number;
  warning_count: number;
  started_by: string | null;
  current_step: string | null;
  last_error: string | null;
  summary: Record<string, unknown>;
  activity_logs: VpsJobLogEntry[];
  started_at: string;
  finished_at: string | null;
}

export async function fetchActivityLogsAction(limit: number = 500) {
  await requireRole(...MONITOR_ROLES);
  const rows = await db.execute(sql`
    SELECT *
    FROM audit_logs
    ORDER BY created_at DESC
    LIMIT ${Math.min(1000, Math.max(10, Number(limit) || 500))}
  `);
  return asRows<any>(rows);
}

export async function fetchVpsMonitorDataAction(limitPerSource: number = 60) {
  await requireRole(...MONITOR_ROLES);
  await ensureVpsJobLogsTable();

  const lim = Math.min(200, Math.max(10, Number(limitPerSource) || 60));

  const [vpsRes, aiRes, ordRes, uidStats, uidRuntime] = await Promise.all([
    db.execute(sql`
      SELECT
        j.*,
        c.nama AS campaign_nama
      FROM vps_job_logs j
      LEFT JOIN campaigns c ON c.id = j.campaign_id
      ORDER BY j.started_at DESC
      LIMIT ${lim}
    `).catch((err) => {
      console.error('fetchVpsMonitorDataAction vps_job_logs error:', err);
      return [];
    }),
    db.execute(sql`
      SELECT
        j.id, j.campaign_id, j.status, j.total_count, j.processed_count,
        j.success_count, j.failed_count, j.started_by, j.last_error,
        j.started_at, j.finished_at, j.current_step, j.activity_logs,
        c.nama AS campaign_nama
      FROM video_ai_jobs j
      LEFT JOIN campaigns c ON c.id = j.campaign_id
      ORDER BY j.started_at DESC
      LIMIT ${lim}
    `).catch((err) => {
      console.error('fetchVpsMonitorDataAction video_ai_jobs error:', err);
      return [];
    }),
    db.execute(sql`
      SELECT
        id, pic_name, pic_email, source, file_name,
        total_rows, inserted_count, updated_count, unmapped_count,
        skipped_count, error_count, status, error_details,
        created_at, finished_at
      FROM orders_ingest_batches
      ORDER BY created_at DESC
      LIMIT ${lim}
    `).catch((err) => {
      console.error('fetchVpsMonitorDataAction orders_ingest_batches error:', err);
      return [];
    }),
    getCreatorUidStats().catch((err) => {
      console.error('fetchVpsMonitorDataAction getCreatorUidStats error:', err);
      return { totalCreators: 0, hasUid: 0, hasCid: 0, eligibleRemaining: 0, eligibleTotal: 0, profileOnly: 0 };
    }),
    Promise.resolve(getCreatorUidWorkerRuntime()),
  ]);

  const jobs: UnifiedVpsJobItem[] = [];

  for (const r of asRows<any>(vpsRes)) {
    const rawLogs = Array.isArray(r.activity_logs) ? r.activity_logs : [];
    jobs.push({
      key: `vps_${r.id}`,
      source: 'vps_job_logs',
      id: Number(r.id),
      job_type: r.job_type || 'system',
      title: String(r.title || 'Job VPS'),
      campaign_id: r.campaign_id ? Number(r.campaign_id) : null,
      campaign_nama: r.campaign_nama || null,
      status: r.status || 'completed',
      total_count: Number(r.total_count || 0),
      processed_count: Number(r.processed_count || 0),
      success_count: Number(r.success_count || 0),
      skipped_count: Number(r.skipped_count || 0),
      failed_count: Number(r.failed_count || 0),
      warning_count: Number(r.warning_count || 0),
      started_by: r.started_by || 'System',
      current_step: r.current_step || null,
      last_error: r.last_error || null,
      summary: (r.summary && typeof r.summary === 'object') ? r.summary : {},
      activity_logs: rawLogs.map((l: any) => ({
        ts: String(l?.ts || ''),
        level: (['info', 'ok', 'warn', 'error'].includes(l?.level) ? l.level : 'info') as VpsJobLogEntry['level'],
        msg: String(l?.msg || l || ''),
      })),
      started_at: r.started_at ? new Date(r.started_at).toISOString() : new Date().toISOString(),
      finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    });
  }

  for (const r of asRows<any>(aiRes)) {
    const rawLogs = Array.isArray(r.activity_logs) ? r.activity_logs : [];
    const normalizedLogs: VpsJobLogEntry[] = rawLogs.map((l: any) => {
      if (typeof l === 'string') {
        const isErr = /gagal|error|fail/i.test(l);
        const isOk = /✓|berhasil|selesai/i.test(l);
        return { ts: '', level: isErr ? 'error' : isOk ? 'ok' : 'info', msg: l };
      }
      return {
        ts: String(l?.time || l?.ts || ''),
        level: /gagal|error|fail/i.test(String(l?.text || l?.msg || '')) ? 'error' : 'info',
        msg: String(l?.text || l?.msg || JSON.stringify(l)),
      };
    });

    const mappedStatus: UnifiedVpsJobItem['status'] =
      r.status === 'running' ? 'running'
        : r.status === 'paused' ? 'paused'
          : r.status === 'failed' ? 'failed'
            : Number(r.failed_count || 0) > 0 ? 'partial' : 'completed';

    jobs.push({
      key: `ai_${r.id}`,
      source: 'video_ai_jobs',
      id: Number(r.id),
      job_type: 'video_ai_sync',
      title: `Analisis AI Konsep — ${r.campaign_nama || `Campaign #${r.campaign_id}`}`,
      campaign_id: r.campaign_id ? Number(r.campaign_id) : null,
      campaign_nama: r.campaign_nama || null,
      status: mappedStatus,
      total_count: Number(r.total_count || 0),
      processed_count: Number(r.processed_count || 0),
      success_count: Number(r.success_count || 0),
      skipped_count: 0,
      failed_count: Number(r.failed_count || 0),
      warning_count: 0,
      started_by: r.started_by || 'System',
      current_step: r.current_step || null,
      last_error: r.last_error || null,
      summary: {},
      activity_logs: normalizedLogs.slice(-150),
      started_at: r.started_at ? new Date(r.started_at).toISOString() : new Date().toISOString(),
      finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    });
  }

  for (const r of asRows<any>(ordRes)) {
    const rawErrs = Array.isArray(r.error_details) ? r.error_details : [];
    const logs: VpsJobLogEntry[] = rawErrs.slice(0, 100).map((e: any) => ({
      ts: '',
      level: 'error' as const,
      msg: typeof e === 'string' ? e : `${e?.row ? `Baris ${e.row}: ` : ''}${e?.message || e?.error || JSON.stringify(e)}`,
    }));
    const mappedStatus: UnifiedVpsJobItem['status'] =
      r.status === 'processing' ? 'running'
        : r.status === 'failed' ? 'failed'
          : r.status === 'partial_error' ? 'partial'
            : Number(r.unmapped_count || 0) > 0 ? 'partial' : 'completed';

    jobs.push({
      key: `ord_${r.id}`,
      source: 'orders_ingest_batches',
      id: Number(r.id),
      job_type: 'orders_ingest',
      title: `Sync Affiliate Orders — ${r.file_name}`,
      campaign_id: null,
      campaign_nama: null,
      status: mappedStatus,
      total_count: Number(r.total_rows || 0),
      processed_count: Number(r.total_rows || 0),
      success_count: Number(r.inserted_count || 0) + Number(r.updated_count || 0),
      skipped_count: Number(r.skipped_count || 0),
      failed_count: Number(r.error_count || 0),
      warning_count: Number(r.unmapped_count || 0),
      started_by: r.pic_name || r.pic_email || 'Orders Exporter',
      current_step: `+${Number(r.inserted_count || 0)} baru, ${Number(r.updated_count || 0)} update, ${Number(r.unmapped_count || 0)} unmapped`,
      last_error: logs[0]?.msg || null,
      summary: {
        inserted: Number(r.inserted_count || 0),
        updated: Number(r.updated_count || 0),
        unmapped: Number(r.unmapped_count || 0),
        skipped: Number(r.skipped_count || 0),
      },
      activity_logs: logs,
      started_at: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
      finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    });
  }

  jobs.sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime());

  return {
    jobs: jobs.slice(0, 120),
    uidStats,
    uidRuntime,
  };
}

async function resolveDisplayName(profileId: string, email: string): Promise<string> {
  try {
    const res = await db.execute(sql`SELECT nama FROM profiles WHERE id = ${profileId}::uuid LIMIT 1`);
    const nama = asRows<{ nama: string }>(res)[0]?.nama;
    return nama?.trim() || email;
  } catch {
    return email;
  }
}

export async function triggerCreatorUidBatchAction(batchSize: number = 25, renameCheckCount: number = 5) {
  const { profile } = await requireRole(...CONTROL_ROLES);
  const startedBy = await resolveDisplayName(profile.id, profile.email);
  return startCreatorUidBatch({
    batchSize,
    renameCheckCount,
    startedBy,
  });
}

export async function stopCreatorUidBatchAction() {
  await requireRole(...CONTROL_ROLES);
  return stopCreatorUidWorker();
}

export async function recordPublicMetricsSyncLogAction(payload: {
  campaignId: number;
  campaignName?: string;
  totalTarget: number;
  updated: number;
  skipped: number;
  failed: number;
  stoppedEarly?: boolean;
  logs: Array<{ timestamp?: string; status: string; username?: string; reason: string }>;
}) {
  try {
    const { profile } = await requireUser();
    const startedBy = await resolveDisplayName(profile.id, profile.email);
    const mappedLogs: VpsJobLogEntry[] = (payload.logs || [])
      .slice(-150)
      .map((l) => ({
        ts: String(l.timestamp || ''),
        level:
          l.status === 'failed' ? 'error'
            : l.status === 'skipped' ? 'warn'
              : /SALAH PRODUK|⚠️/.test(l.reason) ? 'warn'
                : 'ok',
        msg: `${l.username ? `@${l.username}: ` : ''}${String(l.reason || '').slice(0, 300)}`,
      }));
    const warnings = mappedLogs.filter((l) => l.level === 'warn').length;
    const status = payload.stoppedEarly
      ? 'paused'
      : payload.failed > 0 && payload.updated === 0
        ? 'failed'
        : payload.failed > 0 || warnings > 0
          ? 'partial'
          : 'completed';
    const firstErr = mappedLogs.find((l) => l.level === 'error')?.msg || null;

    const jobId = await startVpsJob({
      jobType: 'public_metrics_sync',
      title: `Sync Metrik Publik — ${payload.campaignName || `Campaign #${payload.campaignId}`}`,
      campaignId: payload.campaignId,
      totalCount: payload.totalTarget,
      startedBy,
      currentStep: 'Menyimpan ringkasan...',
    });
    if (jobId) {
      await finishVpsJob(jobId, {
        status,
        totalCount: payload.totalTarget,
        processedCount: payload.updated + payload.skipped + payload.failed,
        successCount: payload.updated,
        skippedCount: payload.skipped,
        failedCount: payload.failed,
        warningCount: warnings,
        lastError: firstErr,
        currentStep: `Berhasil ${payload.updated} | Dilewati ${payload.skipped} | Gagal ${payload.failed}${payload.stoppedEarly ? ' (Dihentikan)' : ''}`,
        summary: {
          updated: payload.updated,
          skipped: payload.skipped,
          failed: payload.failed,
          warnings,
          stoppedEarly: Boolean(payload.stoppedEarly),
        },
        logs: mappedLogs,
      });
    }
    return { success: true, jobId };
  } catch (err: any) {
    console.error('recordPublicMetricsSyncLogAction error:', err);
    return { success: false, error: err?.message };
  }
}
