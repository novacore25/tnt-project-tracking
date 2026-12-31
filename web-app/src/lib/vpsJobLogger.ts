import { db } from '@/db';
import { sql } from 'drizzle-orm';

export type VpsJobType =
  | 'creator_uid_sync'
  | 'public_metrics_sync'
  | 'video_ai_sync'
  | 'orders_ingest'
  | 'system';

export type VpsJobStatus = 'running' | 'completed' | 'partial' | 'paused' | 'failed';

export interface VpsJobLogEntry {
  ts: string;
  level: 'info' | 'ok' | 'warn' | 'error';
  msg: string;
}

function asRows<T = Record<string, unknown>>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] } | null | undefined)?.rows ?? []) as T[];
}

function nowWibShort(): string {
  return new Date().toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

let tableEnsured = false;

export async function ensureVpsJobLogsTable(): Promise<void> {
  if (tableEnsured) return;
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS vps_job_logs (
        id bigserial PRIMARY KEY,
        job_type text NOT NULL,
        title text NOT NULL,
        campaign_id integer REFERENCES campaigns(id) ON DELETE SET NULL,
        status text NOT NULL DEFAULT 'running'
          CHECK (status IN ('running', 'completed', 'partial', 'paused', 'failed')),
        total_count integer NOT NULL DEFAULT 0,
        processed_count integer NOT NULL DEFAULT 0,
        success_count integer NOT NULL DEFAULT 0,
        skipped_count integer NOT NULL DEFAULT 0,
        failed_count integer NOT NULL DEFAULT 0,
        warning_count integer NOT NULL DEFAULT 0,
        started_by text,
        current_step text,
        last_error text,
        summary jsonb NOT NULL DEFAULT '{}'::jsonb,
        activity_logs jsonb NOT NULL DEFAULT '[]'::jsonb,
        started_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz
      )
    `);
    tableEnsured = true;
  } catch (err) {
    console.error('[vpsJobLogger] ensureVpsJobLogsTable error:', err);
  }
}

export async function startVpsJob(params: {
  jobType: VpsJobType;
  title: string;
  campaignId?: number | null;
  totalCount?: number;
  startedBy?: string | null;
  currentStep?: string | null;
  initialLog?: string;
}): Promise<number> {
  try {
    await ensureVpsJobLogsTable();
    const initialLogs: VpsJobLogEntry[] = params.initialLog
      ? [{ ts: nowWibShort(), level: 'info', msg: params.initialLog }]
      : [];
    const res = await db.execute(sql`
      INSERT INTO vps_job_logs (
        job_type, title, campaign_id, status, total_count,
        started_by, current_step, activity_logs
      )
      VALUES (
        ${params.jobType},
        ${params.title},
        ${params.campaignId ?? null},
        'running',
        ${Math.max(0, Math.round(params.totalCount || 0))},
        ${params.startedBy || 'System'},
        ${params.currentStep || 'Memulai proses...'},
        ${JSON.stringify(initialLogs)}::jsonb
      )
      RETURNING id
    `);
    return Number(asRows<{ id: number }>(res)[0]?.id || 0);
  } catch (err) {
    console.error('[vpsJobLogger] startVpsJob error:', err);
    return 0;
  }
}

export async function updateVpsJobProgress(
  jobId: number,
  params: {
    processedCount?: number;
    successCount?: number;
    skippedCount?: number;
    failedCount?: number;
    warningCount?: number;
    currentStep?: string | null;
    lastError?: string | null;
    summary?: Record<string, unknown>;
    log?: { level: VpsJobLogEntry['level']; msg: string };
  }
): Promise<void> {
  if (!jobId) return;
  try {
    const newEntryJson = params.log
      ? JSON.stringify([{ ts: nowWibShort(), level: params.log.level, msg: params.log.msg.slice(0, 400) }])
      : null;

    await db.execute(sql`
      UPDATE vps_job_logs
      SET
        processed_count = COALESCE(${params.processedCount ?? null}, processed_count),
        success_count = COALESCE(${params.successCount ?? null}, success_count),
        skipped_count = COALESCE(${params.skippedCount ?? null}, skipped_count),
        failed_count = COALESCE(${params.failedCount ?? null}, failed_count),
        warning_count = COALESCE(${params.warningCount ?? null}, warning_count),
        current_step = COALESCE(${params.currentStep ?? null}, current_step),
        last_error = COALESCE(${params.lastError ?? null}, last_error),
        summary = CASE WHEN ${Boolean(params.summary)} THEN ${JSON.stringify(params.summary || {})}::jsonb ELSE summary END,
        activity_logs = CASE
          WHEN ${Boolean(newEntryJson)} THEN (
            SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
            FROM (
              SELECT elem
              FROM jsonb_array_elements(COALESCE(vps_job_logs.activity_logs, '[]'::jsonb) || ${newEntryJson || '[]'}::jsonb)
                WITH ORDINALITY AS t(elem, ord)
              ORDER BY ord DESC
              LIMIT 200
            ) sub
          )
          ELSE activity_logs
        END
      WHERE id = ${jobId}
    `);
  } catch (err) {
    console.error('[vpsJobLogger] updateVpsJobProgress error:', err);
  }
}

export async function finishVpsJob(
  jobId: number,
  params: {
    status: VpsJobStatus;
    totalCount?: number;
    processedCount?: number;
    successCount?: number;
    skippedCount?: number;
    failedCount?: number;
    warningCount?: number;
    currentStep?: string | null;
    lastError?: string | null;
    summary?: Record<string, unknown>;
    logs?: VpsJobLogEntry[];
    finalLog?: { level: VpsJobLogEntry['level']; msg: string };
  }
): Promise<void> {
  if (!jobId) return;
  try {
    const appendEntries: VpsJobLogEntry[] = params.finalLog
      ? [{ ts: nowWibShort(), level: params.finalLog.level, msg: params.finalLog.msg.slice(0, 400) }]
      : [];

    if (Array.isArray(params.logs) && params.logs.length > 0) {
      const cappedLogs = [...params.logs.slice(-199), ...appendEntries].slice(-200);
      await db.execute(sql`
        UPDATE vps_job_logs
        SET
          status = ${params.status},
          total_count = COALESCE(${params.totalCount ?? null}, total_count),
          processed_count = COALESCE(${params.processedCount ?? null}, processed_count),
          success_count = COALESCE(${params.successCount ?? null}, success_count),
          skipped_count = COALESCE(${params.skippedCount ?? null}, skipped_count),
          failed_count = COALESCE(${params.failedCount ?? null}, failed_count),
          warning_count = COALESCE(${params.warningCount ?? null}, warning_count),
          current_step = ${params.currentStep || 'Selesai'},
          last_error = COALESCE(${params.lastError ?? null}, last_error),
          summary = CASE WHEN ${Boolean(params.summary)} THEN ${JSON.stringify(params.summary || {})}::jsonb ELSE summary END,
          activity_logs = ${JSON.stringify(cappedLogs)}::jsonb,
          finished_at = NOW()
        WHERE id = ${jobId}
      `);
      return;
    }

    const tailJson = appendEntries.length > 0 ? JSON.stringify(appendEntries) : null;
    await db.execute(sql`
      UPDATE vps_job_logs
      SET
        status = ${params.status},
        total_count = COALESCE(${params.totalCount ?? null}, total_count),
        processed_count = COALESCE(${params.processedCount ?? null}, processed_count),
        success_count = COALESCE(${params.successCount ?? null}, success_count),
        skipped_count = COALESCE(${params.skippedCount ?? null}, skipped_count),
        failed_count = COALESCE(${params.failedCount ?? null}, failed_count),
        warning_count = COALESCE(${params.warningCount ?? null}, warning_count),
        current_step = ${params.currentStep || 'Selesai'},
        last_error = COALESCE(${params.lastError ?? null}, last_error),
        summary = CASE WHEN ${Boolean(params.summary)} THEN ${JSON.stringify(params.summary || {})}::jsonb ELSE summary END,
        activity_logs = CASE
          WHEN ${Boolean(tailJson)} THEN (COALESCE(activity_logs, '[]'::jsonb) || ${tailJson || '[]'}::jsonb)
          ELSE activity_logs
        END,
        finished_at = NOW()
      WHERE id = ${jobId}
    `);
  } catch (err) {
    console.error('[vpsJobLogger] finishVpsJob error:', err);
  }
}
