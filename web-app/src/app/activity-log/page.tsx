"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/providers/AuthProvider";
import { Card, CardContent } from "@/components/ui/Card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/Table";
import { Button } from "@/components/ui/Button";
import { exportToCSV } from "@/utils/exportCsv";
import {
  fetchActivityLogsAction,
  fetchVpsMonitorDataAction,
  triggerCreatorUidBatchAction,
  stopCreatorUidBatchAction,
  type UnifiedVpsJobItem,
} from "@/app/actions/activityActions";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Loader2,
  PauseCircle,
  Play,
  RefreshCw,
  Square,
  XCircle,
  Sparkles,
  FileSpreadsheet,
  UserCheck,
  Terminal,
  ExternalLink,
  Check,
} from "lucide-react";

const ALLOWED_VIEW_ROLES = new Set(["manager", "executive", "admin", "finance"]);
const ALLOWED_CONTROL_ROLES = new Set(["manager", "executive", "admin"]);

const JOB_TYPE_META: Record<
  UnifiedVpsJobItem["job_type"],
  { label: string; badgeClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  creator_uid_sync: {
    label: "UID Kreator",
    badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200",
    icon: UserCheck,
  },
  public_metrics_sync: {
    label: "Sync Metrik Publik",
    badgeClass: "bg-sky-50 text-sky-700 border-sky-200",
    icon: RefreshCw,
  },
  video_ai_sync: {
    label: "AI Konsep",
    badgeClass: "bg-purple-50 text-purple-700 border-purple-200",
    icon: Sparkles,
  },
  orders_ingest: {
    label: "Orders Auto-Sync",
    badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
    icon: FileSpreadsheet,
  },
  system: {
    label: "Sistem",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    icon: Terminal,
  },
};

const STATUS_META: Record<
  UnifiedVpsJobItem["status"],
  { label: string; badgeClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  running: {
    label: "Berjalan",
    badgeClass: "bg-blue-100 text-blue-700 border-blue-200",
    icon: Loader2,
  },
  completed: {
    label: "Selesai",
    badgeClass: "bg-emerald-100 text-emerald-700 border-emerald-200",
    icon: CheckCircle2,
  },
  partial: {
    label: "Ada Warning",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
    icon: AlertTriangle,
  },
  paused: {
    label: "Dijeda",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-300",
    icon: PauseCircle,
  },
  failed: {
    label: "Gagal",
    badgeClass: "bg-rose-100 text-rose-700 border-rose-200",
    icon: XCircle,
  },
};

function formatDateTimeId(iso: string | null) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDuration(startIso: string, endIso: string | null) {
  const s = Date.parse(startIso);
  const e = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return "-";
  const sec = Math.round((e - s) / 1000);
  if (sec < 60) return `${sec} dtk`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min} mnt ${rem} dtk`;
}

interface AuditLogRow {
  id: number | string;
  created_at: string;
  user_name?: string | null;
  action: string;
  table_name: string;
  description?: string | null;
}

export default function ActivityLogPage() {
  const { profile, isLoading: authLoading } = useAuth();

  // Semua React Hook wajib dideklarasikan di paling atas (aturan AGENTS.md #26)
  const [activeTab, setActiveTab] = useState<"vps" | "audit">("vps");
  const [jobs, setJobs] = useState<UnifiedVpsJobItem[]>([]);
  const [nowMs, setNowMs] = useState<number>(0);
  const [uidStats, setUidStats] = useState({
    totalCreators: 0,
    hasUid: 0,
    hasCid: 0,
    eligibleRemaining: 0,
    eligibleTotal: 0,
    profileOnly: 0,
  });
  const [uidRuntime, setUidRuntime] = useState<{
    running: boolean;
    activeJobId: number | null;
    cooldownUntil: string | null;
  }>({ running: false, activeJobId: null, cooldownUntil: null });
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [filterType, setFilterType] = useState<string>("all");
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [batchSize, setBatchSize] = useState<number>(25);
  const [workerActionMsg, setWorkerActionMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [workerBusy, setWorkerBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const role = String(profile?.role || "").toLowerCase();
  const canView = ALLOWED_VIEW_ROLES.has(role);
  const canControl = ALLOWED_CONTROL_ROLES.has(role);

  const loadMonitor = useCallback(async (silent = false) => {
    if (!silent) setIsRefreshing(true);
    try {
      const data = await fetchVpsMonitorDataAction(60);
      setJobs(data.jobs || []);
      setNowMs(Date.now());
      setUidStats(data.uidStats);
      setUidRuntime(data.uidRuntime);
    } catch (err) {
      console.error("Error loading VPS monitor:", err);
    } finally {
      if (!silent) setIsRefreshing(false);
    }
  }, []);

  const loadAudit = useCallback(async () => {
    try {
      const data = await fetchActivityLogsAction(500);
      setAuditLogs(data || []);
    } catch (err) {
      console.error("Error loading audit logs:", err);
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!canView) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    Promise.all([loadMonitor(true), loadAudit()]).finally(() => setIsLoading(false));
  }, [authLoading, canView, loadMonitor, loadAudit]);

  const hasRunningJob = useMemo(
    () => uidRuntime.running || jobs.some((j) => j.status === "running"),
    [uidRuntime.running, jobs]
  );

  // Auto-refresh setiap 3 detik selama ada job VPS yang sedang berjalan
  useEffect(() => {
    if (!canView || !hasRunningJob) return;
    const timer = setInterval(() => {
      loadMonitor(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [canView, hasRunningJob, loadMonitor]);

  const filteredJobs = useMemo(() => {
    return jobs.filter((j) => {
      if (filterType !== "all" && j.job_type !== filterType) return false;
      if (filterStatus !== "all" && j.status !== filterStatus) return false;
      return true;
    });
  }, [jobs, filterType, filterStatus]);

  const kpi = useMemo(() => {
    const cutoff = nowMs > 0 ? nowMs - 24 * 60 * 60 * 1000 : 0;
    const recent = cutoff > 0 ? jobs.filter((j) => Date.parse(j.started_at) >= cutoff) : [];
    return {
      running: jobs.filter((j) => j.status === "running").length,
      completed24h: recent.filter((j) => j.status === "completed").length,
      warning24h: recent.filter((j) => j.status === "partial" || j.status === "paused").length,
      failed24h: recent.filter((j) => j.status === "failed").length,
    };
  }, [jobs, nowMs]);

  const uidProgressPct = useMemo(() => {
    if (uidStats.eligibleTotal <= 0) return 0;
    const done = Math.max(0, uidStats.eligibleTotal - uidStats.eligibleRemaining);
    return Math.min(100, Math.round((done / uidStats.eligibleTotal) * 100));
  }, [uidStats]);

  if (authLoading || isLoading) {
    return (
      <div className="p-8 flex flex-col items-center justify-center gap-2 text-slate-500">
        <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
        <span className="text-sm">Memuat Monitor VPS &amp; Activity Log...</span>
      </div>
    );
  }

  if (!canView) {
    return (
      <div className="p-8 text-center text-rose-600 font-bold">
        Akses Ditolak. Hanya Manager, Executive, Finance, atau Admin yang dapat melihat halaman ini.
      </div>
    );
  }

  const handleStartUidBatch = async () => {
    setWorkerBusy(true);
    setWorkerActionMsg(null);
    try {
      const res = await triggerCreatorUidBatchAction(batchSize, 5);
      setWorkerActionMsg({ ok: res.started, text: res.message });
      await loadMonitor(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Gagal menjalankan worker UID.";
      setWorkerActionMsg({ ok: false, text: msg });
    } finally {
      setWorkerBusy(false);
    }
  };

  const handleStopUidBatch = async () => {
    setWorkerBusy(true);
    try {
      await stopCreatorUidBatchAction();
      setWorkerActionMsg({ ok: true, text: "Perintah berhenti dikirim. Worker akan berhenti setelah kreator aktif selesai." });
      await loadMonitor(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Gagal menghentikan worker.";
      setWorkerActionMsg({ ok: false, text: msg });
    } finally {
      setWorkerBusy(false);
    }
  };

  const handleCopyJobLog = async (job: UnifiedVpsJobItem) => {
    const lines = [
      `=== LOG JOB VPS #${job.id} (${job.source}) ===`,
      `Judul   : ${job.title}`,
      `Status  : ${job.status}`,
      `Mulai   : ${formatDateTimeId(job.started_at)}`,
      `Selesai : ${formatDateTimeId(job.finished_at)}`,
      `PIC/By  : ${job.started_by || "System"}`,
      `Hitungan: Total=${job.total_count} | Proses=${job.processed_count} | Berhasil=${job.success_count} | Dilewati=${job.skipped_count} | Warning=${job.warning_count} | Gagal=${job.failed_count}`,
      job.last_error ? `Last Err: ${job.last_error}` : null,
      "----------------------------------------",
      ...job.activity_logs.map((l, idx) => `${idx + 1}. [${l.level.toUpperCase()}] ${l.ts ? `[${l.ts}] ` : ""}${l.msg}`),
    ].filter(Boolean);

    const txt = lines.join("\n");
    try {
      await navigator.clipboard.writeText(txt);
      setCopiedKey(job.key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      prompt("Salin log di bawah ini:", txt);
    }
  };

  const handleExportAudit = () => {
    const exportData = auditLogs.map((l) => ({
      Tanggal: new Date(l.created_at).toLocaleString("id-ID"),
      User: l.user_name || "System",
      Aksi: l.action,
      Tabel: l.table_name,
      Deskripsi: l.description || "-",
    }));
    exportToCSV(exportData, "activity_logs");
  };

  return (
    <div className="p-6 space-y-5 w-full mx-auto">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <Activity className="w-6 h-6 text-indigo-600" />
            Monitor VPS &amp; Activity Log
            {hasRunningJob && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-700 border border-blue-200 animate-pulse">
                <span className="w-2 h-2 rounded-full bg-blue-600" />
                Live
              </span>
            )}
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Pantau seluruh proses background VPS (Update UID Kreator, Sync Metrik Publik, Analisis AI Konsep, Orders Auto-Sync) beserta error &amp; audit user.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => (activeTab === "vps" ? loadMonitor(false) : loadAudit())}
            disabled={isRefreshing}
          >
            <RefreshCw className={`w-4 h-4 mr-1.5 ${isRefreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {activeTab === "audit" && (
            <Button variant="outline" onClick={handleExportAudit}>Export CSV</Button>
          )}
        </div>
      </div>

      {/* KPI Ringkas */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-xs font-semibold text-slate-500">Sedang Berjalan</div>
            <div className="text-2xl font-bold text-blue-600 mt-1">{kpi.running}</div>
            <div className="text-[11px] text-slate-400 mt-0.5">Auto-refresh tiap 3 dtk saat aktif</div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-xs font-semibold text-slate-500">Sukses (24 Jam)</div>
            <div className="text-2xl font-bold text-emerald-600 mt-1">{kpi.completed24h}</div>
            <div className="text-[11px] text-slate-400 mt-0.5">Selesai tanpa error</div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-xs font-semibold text-slate-500">Warning / Sebagian (24 Jam)</div>
            <div className="text-2xl font-bold text-amber-600 mt-1">{kpi.warning24h}</div>
            <div className="text-[11px] text-slate-400 mt-0.5">Ada skip / salah produk / rename</div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardContent className="p-4">
            <div className="text-xs font-semibold text-slate-500">Gagal / Error (24 Jam)</div>
            <div className="text-2xl font-bold text-rose-600 mt-1">{kpi.failed24h}</div>
            <div className="text-[11px] text-slate-400 mt-0.5">Klik baris untuk detail &amp; salin log</div>
          </CardContent>
        </Card>
      </div>

      {/* Panel Kontrol Backfill tiktok_uid Kreator */}
      <Card className="border-indigo-200 bg-gradient-to-r from-indigo-50/70 via-white to-sky-50/60">
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-indigo-600" />
                <span className="font-bold text-sm text-indigo-950">
                  Worker Background: Update UID &amp; Username Kreator
                </span>
                {uidRuntime.running && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-700 border border-blue-200">
                    Sedang Jalan #{uidRuntime.activeJobId}
                  </span>
                )}
                {uidRuntime.cooldownUntil && !uidRuntime.running && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                    Cooldown s/d {new Date(uidRuntime.cooldownUntil).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600">
                Terisi <strong>{uidStats.hasUid.toLocaleString("id-ID")}</strong> UID publik permanen
                {" • "}Sisa kreator ber-video: <strong>{uidStats.eligibleRemaining.toLocaleString("id-ID")}</strong> / {uidStats.eligibleTotal.toLocaleString("id-ID")}
                {" • "}<span className="text-slate-500">Tanpa video: {uidStats.profileOnly.toLocaleString("id-ID")} (menunggu upload / scrape Chrome)</span>
                {" • "}<span className="text-slate-500">Affiliate CID: {uidStats.hasCid.toLocaleString("id-ID")}</span>
              </p>
            </div>

            {canControl && (
              <div className="flex items-center gap-2">
                <select
                  className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5 bg-white font-semibold text-slate-700"
                  value={batchSize}
                  onChange={(e) => setBatchSize(Number(e.target.value))}
                  disabled={uidRuntime.running || workerBusy}
                >
                  <option value={10}>Batch 10 kreator</option>
                  <option value={25}>Batch 25 kreator</option>
                  <option value={50}>Batch 50 kreator</option>
                  <option value={100}>Batch 100 kreator</option>
                </select>
                {uidRuntime.running ? (
                  <Button variant="outline" onClick={handleStopUidBatch} disabled={workerBusy} className="border-rose-300 text-rose-700 hover:bg-rose-50">
                    <Square className="w-3.5 h-3.5 mr-1.5 fill-current" />
                    Stop Worker
                  </Button>
                ) : (
                  <Button onClick={handleStartUidBatch} disabled={workerBusy} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                    <Play className="w-3.5 h-3.5 mr-1.5 fill-current" />
                    Jalankan 1 Batch
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Progress Bar Backfill */}
          <div className="space-y-1">
            <div className="w-full h-2 bg-slate-200/80 rounded-full overflow-hidden">
              <div
                className="h-full bg-indigo-600 rounded-full transition-all duration-500"
                style={{ width: `${uidProgressPct}%` }}
              />
            </div>
            <div className="flex justify-between text-[11px] text-slate-500">
              <span>Progres kreator ber-video: <strong>{uidProgressPct}%</strong></span>
              <span>Otomatis jeda 1,5–2 dtk/kreator + auto-cooldown 15 mnt jika kena 3× limit/CAPTCHA</span>
            </div>
          </div>

          {workerActionMsg && (
            <div
              className={`text-xs px-3 py-2 rounded-md border ${
                workerActionMsg.ok
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : "bg-amber-50 text-amber-800 border-amber-200"
              }`}
            >
              {workerActionMsg.text}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("vps")}
            className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
              activeTab === "vps"
                ? "bg-indigo-600 text-white shadow-xs"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            Log Background VPS ({jobs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("audit")}
            className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
              activeTab === "audit"
                ? "bg-indigo-600 text-white shadow-xs"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            Riwayat Audit User ({auditLogs.length})
          </button>
        </div>

        {activeTab === "vps" && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-slate-700"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
            >
              <option value="all">Semua Jenis Job</option>
              <option value="creator_uid_sync">UID Kreator</option>
              <option value="public_metrics_sync">Sync Metrik Publik</option>
              <option value="video_ai_sync">AI Konsep</option>
              <option value="orders_ingest">Orders Auto-Sync</option>
            </select>
            <select
              className="text-xs border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-slate-700"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
            >
              <option value="all">Semua Status</option>
              <option value="running">Berjalan</option>
              <option value="completed">Selesai</option>
              <option value="partial">Ada Warning</option>
              <option value="paused">Dijeda</option>
              <option value="failed">Gagal</option>
            </select>
          </div>
        )}
      </div>

      {/* TAB 1: LOG BACKGROUND VPS */}
      {activeTab === "vps" && (
        <Card className="overflow-hidden border-slate-200">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-50">
                    <TableHead className="w-8"></TableHead>
                    <TableHead>Waktu &amp; Durasi</TableHead>
                    <TableHead>Jenis</TableHead>
                    <TableHead>Proses / Detail</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-center">Hasil (OK / Skip / Warn / Err)</TableHead>
                    <TableHead>Dijalankan Oleh</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredJobs.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-10 text-slate-500 text-sm">
                        Belum ada log job VPS yang cocok dengan filter.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredJobs.map((job) => {
                      const isExpanded = Boolean(expandedKeys[job.key]);
                      const tMeta = JOB_TYPE_META[job.job_type] || JOB_TYPE_META.system;
                      const sMeta = STATUS_META[job.status] || STATUS_META.completed;
                      const TypeIcon = tMeta.icon;
                      const StatusIcon = sMeta.icon;

                      return (
                        <React.Fragment key={job.key}>
                          <TableRow
                            className={`cursor-pointer transition-colors ${
                              isExpanded ? "bg-indigo-50/50" : "hover:bg-slate-50"
                            }`}
                            onClick={() =>
                              setExpandedKeys((prev) => ({ ...prev, [job.key]: !prev[job.key] }))
                            }
                          >
                            <TableCell className="align-top pt-3.5">
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4 text-indigo-600" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-slate-400" />
                              )}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-xs align-top">
                              <div className="font-semibold text-slate-700">{formatDateTimeId(job.started_at)}</div>
                              <div className="text-[11px] text-slate-400 mt-0.5">
                                {formatDuration(job.started_at, job.finished_at)}
                              </div>
                            </TableCell>
                            <TableCell className="align-top whitespace-nowrap">
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${tMeta.badgeClass}`}>
                                <TypeIcon className="w-3 h-3" />
                                {tMeta.label}
                              </span>
                            </TableCell>
                            <TableCell className="align-top min-w-[260px]">
                              <div className="font-semibold text-sm text-slate-800 flex items-center gap-1.5 flex-wrap">
                                <span>{job.title}</span>
                                {job.campaign_id && (
                                  <Link
                                    href={`/campaigns/${job.campaign_id}/video`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="text-indigo-600 hover:underline inline-flex items-center text-[11px] font-normal"
                                  >
                                    Buka <ExternalLink className="w-3 h-3 ml-0.5" />
                                  </Link>
                                )}
                              </div>
                              {job.current_step && (
                                <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">
                                  {job.current_step}
                                </div>
                              )}
                              {job.last_error && job.status === "failed" && (
                                <div className="text-xs text-rose-600 mt-0.5 font-medium line-clamp-1">
                                  Error: {job.last_error}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="align-top whitespace-nowrap">
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${sMeta.badgeClass}`}>
                                <StatusIcon className={`w-3 h-3 ${job.status === "running" ? "animate-spin" : ""}`} />
                                {sMeta.label}
                              </span>
                            </TableCell>
                            <TableCell className="align-top text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1 text-[11px] font-bold">
                                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700" title="Berhasil">
                                  {job.success_count}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600" title="Dilewati">
                                  {job.skipped_count}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700" title="Warning">
                                  {job.warning_count}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700" title="Gagal / Error">
                                  {job.failed_count}
                                </span>
                              </div>
                              {job.total_count > 0 && (
                                <div className="text-[10px] text-slate-400 mt-0.5">
                                  {job.processed_count} / {job.total_count}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="align-top text-xs text-slate-600 whitespace-nowrap">
                              {job.started_by || "System"}
                            </TableCell>
                          </TableRow>

                          {isExpanded && (
                            <TableRow className="bg-slate-900 text-slate-100 hover:bg-slate-900">
                              <TableCell colSpan={7} className="p-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                                  <div className="text-xs font-bold text-slate-200 flex items-center gap-2">
                                    <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                                    Detail Log ({job.activity_logs.length} baris) — Sumber: {job.source} #{job.id}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyJobLog(job)}
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700"
                                  >
                                    {copiedKey === job.key ? (
                                      <>
                                        <Check className="w-3 h-3 text-emerald-400" /> Tersalin
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3 h-3" /> Salin Log
                                      </>
                                    )}
                                  </button>
                                </div>

                                {job.last_error && (
                                  <div className="mb-2.5 text-xs bg-rose-950/70 border border-rose-700/60 text-rose-200 px-3 py-2 rounded font-mono">
                                    Last Error: {job.last_error}
                                  </div>
                                )}

                                <div className="max-h-72 overflow-y-auto space-y-1 font-mono text-[11px] bg-slate-950 rounded-md p-3 border border-slate-800">
                                  {job.activity_logs.length === 0 ? (
                                    <div className="text-slate-500 italic">Tidak ada baris log detail tersimpan untuk job ini.</div>
                                  ) : (
                                    job.activity_logs.map((entry, idx) => (
                                      <div
                                        key={idx}
                                        className={
                                          entry.level === "error"
                                            ? "text-rose-400"
                                            : entry.level === "warn"
                                              ? "text-amber-300"
                                              : entry.level === "ok"
                                                ? "text-emerald-400"
                                                : "text-slate-300"
                                        }
                                      >
                                        {entry.ts ? `[${entry.ts}] ` : ""}
                                        {entry.msg}
                                      </div>
                                    ))
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* TAB 2: AUDIT LOG USER */}
      {activeTab === "audit" && (
        <Card className="border-slate-200">
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow className="bg-slate-50">
                  <TableHead>Waktu</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Aksi</TableHead>
                  <TableHead>Modul</TableHead>
                  <TableHead>Deskripsi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {auditLogs.length > 0 ? (
                  auditLogs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="whitespace-nowrap text-sm">
                        {new Date(log.created_at).toLocaleString("id-ID")}
                      </TableCell>
                      <TableCell className="font-medium text-sm">{log.user_name || "System"}</TableCell>
                      <TableCell>
                        <span
                          className={`px-2 py-1 rounded text-xs font-medium ${
                            log.action === "UPDATE"
                              ? "bg-blue-100 text-blue-700"
                              : log.action === "CREATE"
                                ? "bg-green-100 text-green-700"
                                : log.action === "DELETE"
                                  ? "bg-red-100 text-red-700"
                                  : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {log.action}
                        </span>
                      </TableCell>
                      <TableCell className="text-sm">{log.table_name}</TableCell>
                      <TableCell className="text-sm">{log.description || "-"}</TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-slate-500">
                      Belum ada riwayat aktivitas.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
