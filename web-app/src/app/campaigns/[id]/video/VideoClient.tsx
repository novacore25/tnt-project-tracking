"use client";

import React, { useState, useEffect } from "react";
import { useDatabaseStore } from "@/store/useDatabaseStore";
// Replaced standard UI imports
import { getCreatorType } from "@/utils/computed";
import { formatDateTime, formatDateTimeShort, formatDate } from "@/utils/formatters";
import {
  getConceptOptionValue,
  resolveMasterConcept,
  getConceptSelectValue,
  doesVideoMatchConcept,
  getConceptOptionLabel,
} from "@/utils/conceptMatching";
import { useParams } from "next/navigation";
import Link from "next/link";
import { AlertCircle, Link as LinkIcon, Save, Edit2, Loader2, ChevronDown, ChevronRight, Plus, PlayCircle, X, Download, ExternalLink, CheckCircle2, Clock, Film, FileVideo, RotateCw, Calendar, Info, History, Lock, Trash2, Check, Copy, Search, AlertTriangle, ShieldCheck, Sparkles } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/Dialog";
import { useAuth } from "@/providers/AuthProvider";
import { useCampaignFilter } from "@/providers/CampaignFilterProvider";
import { useFeedback } from "@/components/ui/FeedbackProvider";
import { getInternalVideoData } from "../../actions/videoActions";
import {
  fetchCampaignConceptsAction,
  fetchRevisionNotesAction,
  upsertRevisionNoteAction,
  upsertVideoAction,
  deleteVideosAction,
  fetchVideosByCcIdsAction,
  insertCreatorsAndCcAction,
  bulkInsertVideosAction,
  updateExistingVideosScrapedMetricsAction
} from "@/app/actions/campaignPageActions";
import {
  getCampaignVideoAiStatusAction,
  startCampaignVideoAiSyncAction,
  pauseCampaignVideoAiSyncAction,
  recordHumanConceptOverrideAction,
  analyzeSingleVideoAiAction,
  markVideosUnavailableAction,
} from "@/app/actions/videoAiActions";
import type { VideoAiInsightRow } from "@/lib/videoAiWorker";
import { recordPublicMetricsSyncLogAction } from "@/app/actions/activityActions";
import * as XLSX from "xlsx";

const extractGDriveId = (url: string) => {
  if (!url) return null;
  const match = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || url.match(/id=([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
};

const KNOWN_FAKE_UID_PATTERNS = new Set([
  '182736450918', '847295016384', '501827463920', '019283746501',
  '392017465839', '492018374659', '384726150938', '940581726394',
  '591827364501', '203847162539', '627384950162', '726193048572',
  '263940518273', '049582736401', '738495016273', '928374650192',
  '859173628495', '638190472851', '192047563829', '940571638492',
]);

function detectInvalidTikTokVideoId(rawVidId: string | null | undefined): string | null {
  const clean = String(rawVidId || '').replace(/^video_/, '').trim();
  if (!clean) return 'ID Video TikTok tidak ditemukan pada link';
  if (!/^\d{15,22}$/.test(clean)) return `Format ID Video tidak valid (${clean.length} karakter)`;
  if (clean.length >= 16 && KNOWN_FAKE_UID_PATTERNS.has(clean.slice(3, 15))) {
    return 'ID Video terdeteksi pola angka palsu / tidak valid di TikTok';
  }
  try {
    const tsMs = Number(BigInt(clean) >> BigInt(32)) * 1000;
    const minTs = 1451606400000; // 2016-01-01
    const maxTs = Date.now() + 2 * 24 * 60 * 60 * 1000;
    if (tsMs > maxTs) {
      const yr = new Date(tsMs).getUTCFullYear();
      return `ID Video tidak valid (timestamp masa depan tahun ${yr})`;
    }
    if (tsMs < minTs) {
      return 'ID Video tidak valid (timestamp di luar rentang TikTok)';
    }
  } catch {
    return 'ID Video gagal diparsing';
  }
  return null;
}

/**
 * Resolusi metrik video dengan prioritas mutlak pada data resmi TikTok (`organic_videos`),
 * dan fallback ke metrik publik sementara (`videos.scraped_*`) jika belum terkoneksi.
 */
function resolveVideoDisplayMetrics(v: any, vStats: any[], dynamicContentUid: string | null | undefined) {
  const rawUid = dynamicContentUid ? String(dynamicContentUid).replace(/^video_/, '').trim() : '';
  const matchingStat = rawUid
    ? vStats.find((s: any) => {
        const sUid = s?.content_uid ? String(s.content_uid).replace(/^video_/, '').trim() : '';
        return s?.content_uid === dynamicContentUid || sUid === rawUid;
      })
    : undefined;

  const gmv = Number(matchingStat?.gmv) || 0;
  const organicViews = Number(matchingStat?.views) || 0;
  const organicLikes = Number(matchingStat?.likes) || 0;
  const isOfficialOrganic = Boolean(
    matchingStat && (matchingStat.in_organic || organicViews > 0 || organicLikes > 0)
  );

  const scrapedViews = Number(v?.scraped_views) || 0;
  const scrapedLikes = Number(v?.scraped_likes) || 0;
  const scrapedComments = Number(v?.scraped_comments) || 0;
  const scrapedShares = Number(v?.scraped_shares) || 0;

  return {
    matchingStat,
    gmv,
    views: isOfficialOrganic ? organicViews : scrapedViews,
    likes: isOfficialOrganic ? organicLikes : scrapedLikes,
    comments: scrapedComments,
    shares: scrapedShares,
    durationStr: matchingStat?.duration_str || v?.scraped_duration || null,
    isOfficialOrganic,
    isPublicFallback: !isOfficialOrganic && (scrapedViews > 0 || scrapedLikes > 0 || scrapedComments > 0 || scrapedShares > 0),
    isConnectedOfficial: Boolean(matchingStat && (isOfficialOrganic || gmv > 0)),
  };
}

interface AnchorProductItem {
  id: string;
  title: string;
}

type AnchorValidationStatus = 'official' | 'matched' | 'mismatch' | 'no_anchor' | 'unchecked';

/**
 * Validasi keranjang kuning (product_id):
 * 1. Jika video sudah ada di data resmi TikTok (`organic_videos`) campaign ini -> otomatis dianggap cocok (0 request).
 * 2. Jika belum ada, gunakan hasil cek `scraped_anchor_products` dari Sync Metrik Publik.
 */
function resolveVideoAnchorValidation(
  v: any,
  resolvedMetrics: ReturnType<typeof resolveVideoDisplayMetrics>,
  campaignSkuProductIdSet: Set<string>
): {
  status: AnchorValidationStatus;
  matched: AnchorProductItem[];
  mismatched: AnchorProductItem[];
} {
  if (resolvedMetrics.isOfficialOrganic) {
    return { status: 'official', matched: [], mismatched: [] };
  }
  const statPid = resolvedMetrics.matchingStat?.product_id ? String(resolvedMetrics.matchingStat.product_id).trim() : '';
  if (statPid && (campaignSkuProductIdSet.size === 0 || campaignSkuProductIdSet.has(statPid))) {
    return { status: 'official', matched: [{ id: statPid, title: statPid }], mismatched: [] };
  }
  if (!v?.scraped_anchor_checked_at) {
    return { status: 'unchecked', matched: [], mismatched: [] };
  }
  const rawAnchors: AnchorProductItem[] = Array.isArray(v?.scraped_anchor_products)
    ? v.scraped_anchor_products
        .filter((a: any) => a && a.id)
        .map((a: any) => ({ id: String(a.id).trim(), title: String(a.title || a.id).trim() }))
    : [];
  if (rawAnchors.length === 0) {
    return { status: 'no_anchor', matched: [], mismatched: [] };
  }
  if (campaignSkuProductIdSet.size === 0) {
    return { status: 'matched', matched: rawAnchors, mismatched: [] };
  }
  const matched = rawAnchors.filter(a => campaignSkuProductIdSet.has(a.id));
  const mismatched = rawAnchors.filter(a => !campaignSkuProductIdSet.has(a.id));
  if (matched.length > 0) {
    return { status: 'matched', matched, mismatched };
  }
  return { status: 'mismatch', matched: [], mismatched };
}

const extractCampaignSnapshot = (creator: any, campaignCreatedAt?: string) => {
  const snaps = creator?.creator_snapshots || [];
  if (snaps.length === 0) return {};
  
  const sortedSnaps = [...snaps].sort((a:any, b:any) => {
    const tDiff = new Date(b.tanggal_update || b.created_at || 0).getTime() - new Date(a.tanggal_update || a.created_at || 0).getTime();
    if (tDiff !== 0) return tDiff;
    return b.id - a.id;
  });

  let targetSnaps = sortedSnaps;
  if (campaignCreatedAt) {
    const cTime = new Date(campaignCreatedAt).getTime();
    const gracePeriod = 86400000; // 24 hours grace period
    const targetSnap = sortedSnaps.find((s: any) => {
      const sTime = new Date(s.tanggal_update || s.created_at || 0).getTime();
      return sTime <= cTime + gracePeriod;
    });
    const baseSnap = targetSnap || sortedSnaps[sortedSnaps.length - 1];
    targetSnaps = sortedSnaps.slice(sortedSnaps.indexOf(baseSnap));
  }

  return targetSnaps.reduce((acc: any, curr: any) => ({
    followers: acc.followers ?? curr.followers,
    tier: acc.tier ?? curr.tier,
    audience_age: acc.audience_age ?? curr.audience_age,
    level: acc.level ?? curr.level,
    ratecard: acc.ratecard ?? curr.ratecard,
    gmv_30d: acc.gmv_30d ?? curr.gmv_30d,
  }), { followers: null, tier: null, audience_age: null, level: null, ratecard: null, gmv_30d: null } as any);
};

// Algoritma Snowflake TikTok - Akurat 100% tanpa API
function extractTikTokUploadDate(videoId: string): string | null {
  try {
    const id = BigInt(videoId);
    const timestamp = Number(id >> BigInt(32)) * 1000;
    // Guard anti-time-travel: TikTok didirikan 2016, dan video tidak mungkin di masa depan
    const minTs = 1451606400000; // 2016-01-01
    const maxTs = Date.now() + (2 * 24 * 60 * 60 * 1000); // Now + toleransi 2 hari
    if (timestamp < minTs || timestamp > maxTs) return null;

    const date = new Date(timestamp);
    if (isNaN(date.getTime())) return null;
    return date.toISOString();
  } catch {
    return null;
  }
}

function extractTikTokUploadDateWib(videoId: string): string | null {
  try {
    const cleanId = String(videoId).trim();
    if (!/^\d{15,22}$/.test(cleanId)) return null;
    const id = BigInt(cleanId);
    const timestamp = Number(id >> BigInt(32)) * 1000;
    const minTs = 1451606400000; // 2016-01-01
    const maxTs = Date.now() + (2 * 24 * 60 * 60 * 1000);
    if (timestamp < minTs || timestamp > maxTs) return null;

    const d = new Date(timestamp);
    if (isNaN(d.getTime())) return null;
    const wibTime = new Date(d.getTime() + (7 * 60 * 60 * 1000));
    return wibTime.toISOString().substring(0, 10);
  } catch {
    return null;
  }
}

export default function CampaignVideoPage({
  initialListingData,
  initialVideos,
  initialRevisionNotes
}: {
  initialListingData: any[],
  initialVideos: any[],
  initialRevisionNotes?: Record<string, any>
}) {
  const { id } = useParams();
  const campaignId = Number(id);
  
  const { 
    creators, 
    campaign_creators,
    videos,
    sales,
    skus,
    fetchData,
    campaigns
  } = useDatabaseStore();

  const { canEditCampaign, profile, isManager, isExecutive } = useAuth();
  const hasAccess = canEditCampaign(campaignId);
  const canManageRevisionNotes = isManager || isExecutive;
  const { isCreatorVisible } = useCampaignFilter();
  const { toast, confirm } = useFeedback();

  const campaign = campaigns.find(c => c.id === campaignId);

  const isAwareness = campaign?.tipe_campaign === 'awareness';

  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const [localVideos, setLocalVideos] = useState<any[]>(initialVideos || []);
  const [listingData, setListingData] = useState<any[]>(initialListingData || []);

  // Clean up any stale draft_videos_campaign from localStorage to prevent cache corruption
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(`draft_videos_campaign_${campaignId}`);
      } catch {}
    }
  }, [campaignId]);
  const [isLoading, setIsLoading] = useState(false);
  const [aiSyncStatus, setAiSyncStatus] = useState<{
    isRunning: boolean;
    latestJob: {
      id: number;
      status: string;
      total_count: number;
      processed_count: number;
      success_count: number;
      failed_count: number;
      last_error: string | null;
      started_at?: string | null;
      current_step: string | null;
      activity_logs: Array<{ ts: string; line: string }>;
    } | null;
    summary: {
      totalWithLink: number;
      analyzedCount: number;
      failedCount: number;
      pendingCount: number;
      pendingFilledCount?: number;
      mismatchCount: number;
    };
    insightsByVideoId: Record<number, VideoAiInsightRow>;
  } | null>(null);
  const [aiSyncStarting, setAiSyncStarting] = useState(false);
  const [aiLogOpen, setAiLogOpen] = useState(false);
  const [analyzingVideoIds, setAnalyzingVideoIds] = useState<Record<number, boolean>>({});
  const wasAiRunningRef = React.useRef(false);

  const loadAiSyncStatus = React.useCallback(async () => {
    if (!campaignId || isNaN(campaignId)) return;
    try {
      const res = await getCampaignVideoAiStatusAction(campaignId);
      setAiSyncStatus(res);
      if (wasAiRunningRef.current && !res.isRunning) {
        const refreshed = await getInternalVideoData(campaignId, "");
        if (refreshed?.allVideos) setLocalVideos(refreshed.allVideos);
        if (refreshed?.listingData) setListingData(refreshed.listingData);
      }
      wasAiRunningRef.current = res.isRunning;
    } catch {
      // ignore background poll error
    }
  }, [campaignId]);

  useEffect(() => {
    void loadAiSyncStatus();
  }, [loadAiSyncStatus]);

  useEffect(() => {
    if (!aiSyncStatus?.isRunning) return;
    const timer = setInterval(() => {
      void loadAiSyncStatus();
    }, 4000);
    return () => clearInterval(timer);
  }, [aiSyncStatus?.isRunning, loadAiSyncStatus]);

  const handleAnalyzeSingleVideo = React.useCallback(async (videoId: number) => {
    if (!campaignId || !videoId) return;
    setAnalyzingVideoIds((prev) => ({ ...prev, [videoId]: true }));
    try {
      const res = await analyzeSingleVideoAiAction(campaignId, videoId);
      if (res.status !== 'done') {
        alert(res.errorMessage || 'Video tidak tersedia untuk dianalisis.');
      } else if (res.top1ConceptVal) {
        setLocalVideos((prev: any[]) =>
          prev.map((item) =>
            Number(item.id) === videoId
              ? {
                  ...item,
                  concept:
                    !item.concept || item.concept === 'Auto-detected'
                      ? res.top1ConceptVal
                      : item.concept,
                  concept_updated_by:
                    !item.concept || item.concept === 'Auto-detected'
                      ? 'AI Auto-Tag'
                      : item.concept_updated_by,
                }
              : item
          )
        );
      }
      await loadAiSyncStatus();
    } catch (err: any) {
      alert(err?.message || 'Gagal menganalisis video dengan AI');
    } finally {
      setAnalyzingVideoIds((prev) => {
        const next = { ...prev };
        delete next[videoId];
        return next;
      });
    }
  }, [campaignId, loadAiSyncStatus]);
  const [expandingLinks, setExpandingLinks] = useState<Record<string, boolean>>({});
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [bulkInput, setBulkInput] = useState('');
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [bulkProgress, setBulkProgress] = useState(0);
  const [bulkTotal, setBulkTotal] = useState(0);
  const [bulkResults, setBulkResults] = useState<any[]>([]);
  const [bulkMinimized, setBulkMinimized] = useState(false);

  const [isSyncingPublic, setIsSyncingPublic] = useState(false);
  const [publicUnreachableMap, setPublicUnreachableMap] = useState<Record<number, string>>({});
  const [syncPublicProgress, setSyncPublicProgress] = useState({
    current: 0,
    total: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    currentLabel: ''
  });
  const [syncPublicSummary, setSyncPublicSummary] = useState<{
    stoppedEarly: boolean;
    totalTarget: number;
    updated: number;
    skipped: number;
    failed: number;
    startedAt: string;
    finishedAt: string;
  } | null>(null);
  const syncStopRef = React.useRef(false);
  const [syncLogs, setSyncLogs] = useState<Array<{
    id: string;
    timestamp: string;
    videoDbId: number;
    username: string;
    contentUid: string | null;
    linkUrl: string;
    status: 'pending_save' | 'success' | 'skipped' | 'failed';
    source?: string | null;
    reason: string;
  }>>([]);
  const [syncLogOpen, setSyncLogOpen] = useState(false);
  const [syncLogFilter, setSyncLogFilter] = useState<'all' | 'failed' | 'success' | 'skipped'>('all');
  const [copiedSyncLog, setCopiedSyncLog] = useState<'all' | 'failed' | null>(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');
  const previewRef = React.useRef<HTMLDivElement>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyPage, setHistoryPage] = useState(0);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<Set<number>>(new Set());
  const [deletingHistory, setDeletingHistory] = useState(false);

  useEffect(() => {
    if (!previewOpen || !previewUrl) return;
    const existingScript = document.querySelector('script[src="https://www.tiktok.com/embed.js"]');
    if (existingScript) existingScript.remove();
    const timer = setTimeout(() => {
      const script = document.createElement('script');
      script.src = 'https://www.tiktok.com/embed.js';
      script.async = true;
      document.body.appendChild(script);
    }, 100);
    return () => clearTimeout(timer);
  }, [previewOpen, previewUrl]);

  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  
  // New Filters & Sort states
    const [dateSortBy, setDateSortBy] = useState<'latest'|'oldest'|'gmv_desc'|'views_desc'>('latest');
  const [expandedDates, setExpandedDates] = useState<string[]>([]);
  const toggleDateExpanded = (d: string) => {
    setExpandedDates(prev => prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d]);
  };
  const [filterSow, setFilterSow] = useState('all');
  const [filterSales, setFilterSales] = useState('all');
  const [filterSku, setFilterSku] = useState('all');
  const [filterAnchorStatus, setFilterAnchorStatus] = useState<'all' | 'mismatch' | 'no_anchor' | 'matched' | 'unchecked'>('all');
  const [filterConcept, setFilterConcept] = useState('');
  const [sortBy, setSortBy] = useState('latest_post');
  const [expandedGroups, setExpandedGroups] = useState<Set<number>>(new Set());
  const [clientPage, setClientPage] = useState(1);
  const [viewMode, setViewMode] = useState<'creator' | 'video' | 'draft' | 'date' | 'audit'>('creator');
  const [auditFilterStatus, setAuditFilterStatus] = useState<'all' | 'connected' | 'unconnected' | 'unopenable' | 'wrong_author' | 'pending' | 'anomali'>('all');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditPage, setAuditPage] = useState(0);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [isFiltering, setIsFiltering] = useState(false);

  // Draft Video specific states
  const [filterDraftApproval, setFilterDraftApproval] = useState<'all' | 'pending' | 'approved' | 'revisi'>('all');
  const [filterDraftLink, setFilterDraftLink] = useState<'all' | 'has_draft' | 'no_draft'>('all');
  const [filterDraftTiktok, setFilterDraftTiktok] = useState<'all' | 'uploaded' | 'not_uploaded'>('all');
  const [playingDriveId, setPlayingDriveId] = useState<string | null>(null);
  const [masterConcepts, setMasterConcepts] = useState<any[]>([]);
  const [selectedConcept, setSelectedConcept] = useState<any | null>(null);

  // Draft Video Revision Notes states
  const [revisionNotes, setRevisionNotes] = useState<Record<string, any>>(initialRevisionNotes || {});
  const [savingFields, setSavingFields] = useState<Record<string, boolean>>({});
  const [revisionModalState, setRevisionModalState] = useState<{
    open: boolean;
    video: any | null;
    noteText: string;
    isSaving: boolean;
  }>({
    open: false,
    video: null,
    noteText: '',
    isSaving: false
  });

  // Posting Date Range Filter states (specifically for 'video' viewMode)
  const [postDateStart, setPostDateStart] = useState<string>('');
  const [postDateEnd, setPostDateEnd] = useState<string>('');
  const [datePreset, setDatePreset] = useState<string>('all');

  const handleApplyDatePreset = (preset: string) => {
    const today = new Date();
    const formatDateStr = (d: Date) => {
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    };

    if (preset === 'all') {
      setPostDateStart('');
      setPostDateEnd('');
      setDatePreset('all');
      return;
    }

    if (preset === '3d') {
      const start = new Date(today);
      start.setDate(today.getDate() - 2);
      setPostDateStart(formatDateStr(start));
      setPostDateEnd(formatDateStr(today));
      setDatePreset('3d');
      return;
    }

    if (preset === '7d') {
      const start = new Date(today);
      start.setDate(today.getDate() - 6);
      setPostDateStart(formatDateStr(start));
      setPostDateEnd(formatDateStr(today));
      setDatePreset('7d');
      return;
    }

    if (preset === '14d') {
      const start = new Date(today);
      start.setDate(today.getDate() - 13);
      setPostDateStart(formatDateStr(start));
      setPostDateEnd(formatDateStr(today));
      setDatePreset('14d');
      return;
    }

    if (preset === '30d') {
      const start = new Date(today);
      start.setDate(today.getDate() - 29);
      setPostDateStart(formatDateStr(start));
      setPostDateEnd(formatDateStr(today));
      setDatePreset('30d');
      return;
    }

    if (preset === 'this_month') {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      setPostDateStart(formatDateStr(start));
      setPostDateEnd(formatDateStr(today));
      setDatePreset('this_month');
      return;
    }

    if (preset === 'campaign_period' && campaign?.start_date) {
      setPostDateStart(campaign.start_date.substring(0, 10));
      if (campaign.end_date) {
        setPostDateEnd(campaign.end_date.substring(0, 10));
      } else {
        setPostDateEnd(formatDateStr(today));
      }
      setDatePreset('campaign_period');
      return;
    }
  };

  const handleResetDateFilter = () => {
    setPostDateStart('');
    setPostDateEnd('');
    setDatePreset('all');
  };

  const formatDateInputDisplay = (dateStr: string) => {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    return dateStr;
  };

  // Fetch master concepts for this campaign
  useEffect(() => {
    if (!campaignId) return;
    fetchCampaignConceptsAction(campaignId).then(res => {
      if (res.success && res.data) {
        const sorted = [...res.data].sort((a: any, b: any) => (Number(a.no_konsep) || 0) - (Number(b.no_konsep) || 0));
        setMasterConcepts(sorted);
      }
    });
  }, [campaignId]);

  // Fetch draft revision notes for creators in this campaign
  useEffect(() => {
    if (!campaignId || listingData.length === 0) return;
    const ccIds = listingData.map((cc: any) => cc.id).filter(Boolean);
    if (ccIds.length === 0) return;

    fetchRevisionNotesAction(ccIds).then(res => {
      if (res.success && res.data) {
        const map: Record<string, any> = {};
        res.data.forEach((n: any) => {
          const match = n.role.match(/^draft_revisi_(\d+)$/);
          if (match) {
            const urutan = parseInt(match[1]);
            map[`${n.campaign_creator_id}_${urutan}`] = n;
          }
        });
        setRevisionNotes(prev => ({ ...prev, ...map }));
      }
    });
  }, [campaignId, listingData.length]);

  // Auto-switch to audit view & status filter if URL parameters are set (e.g. from Performa anomaly badge)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const view = sp.get('view');
      const status = sp.get('status');
      if (view === 'audit') {
        setViewMode('audit');
        if (status === 'anomali') {
          setAuditFilterStatus('anomali');
        }
      }
    }
  }, []);

  // Reset clientPage when filters change
  useEffect(() => {
    setIsFiltering(true);
    setClientPage(1);
    const timer = setTimeout(() => setIsFiltering(false), 300);
    return () => clearTimeout(timer);
  }, [debouncedSearch, filterSow, filterSales, filterSku, filterAnchorStatus, filterConcept, sortBy, viewMode, filterDraftApproval, filterDraftLink, filterDraftTiktok, postDateStart, postDateEnd]);
  const CLIENT_PAGE_SIZE = 50;

  useEffect(() => {
    setClientPage(1);
  }, [filterSow, filterSales, filterSku, filterAnchorStatus, filterConcept, sortBy, debouncedSearch, viewMode, filterDraftApproval, filterDraftLink, filterDraftTiktok, postDateStart, postDateEnd]);
  
  const toggleGroup = (id: number) => {
    setExpandedGroups(prev => {
      const newSet = new Set(prev);
      if (newSet.has(id)) newSet.delete(id);
      else newSet.add(id);
      return newSet;
    });
  };
  
  const PAGE_SIZE = 50;

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 500);
    return () => clearTimeout(handler);
  }, [searchQuery]);



  const fetchApprovedCreators = async (pageNum: number, isReset: boolean = false) => {
    setIsLoading(true);
    try {
      const data = await getInternalVideoData(campaignId, debouncedSearch);
      if (data) {
        setHasMore(false);
        setListingData(data.listingData);
        
        if (isReset) {
          setLocalVideos(data.allVideos);
        } else {
          setLocalVideos((prev: any[]) => {
            const existingIds = new Set(prev.map(p => p.id));
            return [...prev, ...data.allVideos.filter((v: any) => !existingIds.has(v.id))];
          });
        }
      }
    } catch (err) {
      console.error("Error fetching video data:", err);
    } finally {
      setIsLoading(false);
    }
  };

  // Sync state if initialListingData arrives or updates from SSR
  useEffect(() => {
    if (initialListingData && initialListingData.length > 0) {
      setListingData(initialListingData);
    }
  }, [initialListingData]);

  useEffect(() => {
    if (initialVideos && initialVideos.length > 0) {
      setLocalVideos(initialVideos);
    }
  }, [initialVideos]);

  const [isFirstMount, setIsFirstMount] = useState(true);

  useEffect(() => {
    if (isFirstMount) {
      setIsFirstMount(false);
      // If initialListingData or initialVideos is empty, auto-fetch on mount to self-heal
      if ((!initialListingData || initialListingData.length === 0 || !initialVideos || initialVideos.length === 0) && campaignId) {
        setPage(0);
        fetchApprovedCreators(0, true);
      }
      return;
    }
    if (campaignId) {
      setPage(0);
      fetchApprovedCreators(0, true);
    }
  }, [debouncedSearch]);

  const handleManualRefresh = () => {
    if (campaignId && !isLoading) {
      setPage(0);
      fetchApprovedCreators(0, true);
    }
  };

  const handleLoadMore = () => {
    const next = page + 1;
    setPage(next);
    fetchApprovedCreators(next, false);
  };

  const handleVideoChange = (ccId: number, urutan: number, field: string, value: string) => {
    setLocalVideos((prev: any[]) => {
      const exists = prev.find(v => v.campaign_creator_id === ccId && v.urutan === urutan);

      if (exists) {
        return prev.map(v => {
          if (v.campaign_creator_id === ccId && v.urutan === urutan) {
            if (field === 'concept') {
              return { 
                ...v, 
                [field]: value,
                concept_updated_at: new Date().toISOString(),
                concept_updated_by: profile?.nama || 'System'
              };
            }
            return { ...v, [field]: value };
          }
          return v;
        });
      } else {
        const newObj: any = {
          campaign_creator_id: ccId,
          urutan: urutan,
          [field]: value
        };
        if (field === 'concept') {
          newObj.concept_updated_at = new Date().toISOString();
          newObj.concept_updated_by = profile?.nama || 'System';
        }
        return [...prev, newObj];
      }
    });
  };

  const isShortLink = (link: string) => {
    return link && (link.includes('vt.tiktok.com') || link.includes('vm.tiktok.com'));
  };

  const convertShortLink = async (ccId: number, urutan: number, shortUrl: string, expectedUsername: string) => {
    if (!isShortLink(shortUrl)) return;
    
    const key = `${ccId}_${urutan}`;
    setExpandingLinks(prev => ({ ...prev, [key]: true }));
    
    try {
      const res = await fetch('/api/expand-tiktok', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shortUrl })
      });
      const data = await res.json();
      
      if (res.ok && data.expandedUrl) {
        const expanded = data.expandedUrl;
        const usernameMatch = expanded.match(/@([^\/]+)/);
        if (usernameMatch && usernameMatch[1].toLowerCase() !== expectedUsername.toLowerCase()) {
           alert(`Peringatan: Video ini milik kreator @${usernameMatch[1]}, bukan @${expectedUsername}!\nLink tidak akan disimpan untuk mencegah salah input.`);
           handleVideoChange(ccId, urutan, 'link_video', '');
        } else {
           handleVideoChange(ccId, urutan, 'link_video', expanded);
        }
      } else {
        alert('Gagal mengekspansi link: ' + (data.error || 'Unknown error'));
      }
    } catch (err: any) {
       alert('Gagal menghubungi server untuk ekspansi link');
    } finally {
       setExpandingLinks(prev => ({ ...prev, [key]: false }));
    }
  };

  const [isExporting, setIsExporting] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [copiedShortfallLabel, setCopiedShortfallLabel] = useState<string | null>(null);

  const handleCopyShortfallWa = async () => {
    try {
      const lines: string[] = [];
      for (const cc of finalListingData) {
        const creator = cc.creators || {};
        const sowVt = Number(cc.qty_vt) || 0;
        if (sowVt <= 0) continue;

        let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
        if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
          creatorVideos = cc.videos;
        }
        const m = metricsMap.get(cc.id);
        const uploadedCount = Math.max(
          creatorVideos.filter((v: any) => (v.link_video && String(v.link_video).trim()) || (v.content_uid && String(v.content_uid).trim())).length,
          Number(m?.uploadedVtCount || 0)
        );
        if (uploadedCount >= sowVt) continue;

        const rawWa =
          creator.creator_contacts?.find((c: any) => c.status === 'aktif')?.nomor ||
          creator.creator_contacts?.[0]?.nomor ||
          '';
        const cleanWa = String(rawWa).trim();
        if (!cleanWa) continue;
        lines.push(`${creator.username || '-'}\t${cleanWa}`);
      }

      if (lines.length === 0) {
        alert("Tidak ada kreator yang masih kurang VT (atau nomor WA-nya belum terisi) pada filter saat ini.");
        return;
      }

      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedShortfallLabel(`Tersalin (${lines.length})`);
      setTimeout(() => setCopiedShortfallLabel(null), 2800);
    } catch (err: any) {
      alert("Gagal menyalin ke clipboard: " + (err?.message || 'Coba ulangi'));
    }
  };

  const handleExportPerCreator = () => {
    setShowExportMenu(false);
    try {
      if (finalListingData.length === 0) {
        alert("Belum ada data kreator untuk diekspor");
        return;
      }
      setIsExporting(true);

      const prepared = finalListingData.map((cc: any) => {
        const creator = cc.creators || {};
        const noWa =
          creator.creator_contacts?.find((c: any) => c.status === 'aktif')?.nomor ||
          creator.creator_contacts?.[0]?.nomor ||
          '-';

        let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
        if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
          creatorVideos = cc.videos;
        }

        const validLinks = [...creatorVideos]
          .filter((v: any) => (v.link_video && String(v.link_video).trim()) || (v.content_uid && String(v.content_uid).trim()))
          .sort((a: any, b: any) => (Number(a.urutan) || 9999) - (Number(b.urutan) || 9999))
          .map((v: any) => {
            if (v.link_video && String(v.link_video).trim()) return String(v.link_video).trim();
            if (v.content_uid && creator.username) {
              return `https://www.tiktok.com/@${creator.username}/video/${v.content_uid}`;
            }
            return String(v.content_uid || '-');
          });

        const sowVt = Number(cc.qty_vt) || 0;
        const m = metricsMap.get(cc.id);
        const uploadedCount = Math.max(validLinks.length, Number(m?.uploadedVtCount || 0));
        const kurangVt = Math.max(0, sowVt - uploadedCount);

        return {
          username: creator.username ? `@${creator.username}` : '-',
          namaAsli: creator.nama_asli || '-',
          noWa,
          tier: cc.tier || '-',
          sowVt,
          uploadedCount,
          kurangVt,
          statusSow: sowVt === 0 ? 'Tanpa SOW' : kurangVt === 0 ? 'Lengkap' : `Kurang ${kurangVt} VT`,
          totalGmv: Number(m?.totalGmv || 0),
          totalViews: Number(m?.totalViews || 0),
          links: validLinks,
        };
      });

      const maxVtCols = Math.max(
        1,
        ...prepared.map(r => Math.max(r.sowVt, r.links.length))
      );

      const formattedRows = prepared.map((r, idx) => {
        const row: Record<string, any> = {
          'No': idx + 1,
          'Username': r.username,
          'Nama Asli': r.namaAsli,
          'No WA': r.noWa,
          'Tier': r.tier,
          'SOW VT': r.sowVt,
          'Total VT Dibuat': r.uploadedCount,
          'Kekurangan VT': r.kurangVt,
          'Status SOW': r.statusSow,
          'Total GMV': r.totalGmv,
          'Total Views': r.totalViews,
        };
        for (let i = 0; i < maxVtCols; i++) {
          row[`VT ${i + 1}`] = r.links[i] || '';
        }
        return row;
      });

      const ws = XLSX.utils.json_to_sheet(formattedRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Per Kreator");
      XLSX.writeFile(wb, `Export_Per_Kreator_Campaign_${campaignId}_${new Date().toISOString().split('T')[0]}.xlsx`);
    } catch (err: any) {
      console.error("Export Per Kreator Error:", err);
      alert("Gagal melakukan export per kreator: " + err.message);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExport = () => {
    setShowExportMenu(false);
    try {
      if (viewMode === 'draft') {
        if (processedDraftsData.length === 0) {
          alert("Belum ada draft video untuk diekspor");
          return;
        }
        setIsExporting(true);

        const formattedDraftData = processedDraftsData.map((d: any, idx: number) => {
          const matchedConcept = resolveMasterConcept(d.concept, masterConcepts, d.sku_id);
          
          return {
            'No': idx + 1,
            'Creator Name': d.creatorUsername ? `@${d.creatorUsername}` : '-',
            'Tier': d.creatorTier || '-',
            'No WA': d.creatorContact || '-',
            'Urutan VT': d.urutan || '-',
            'Konsep #': matchedConcept?.no_konsep ?? (d.concept || '-'),
            'Judul Konsep': matchedConcept?.judul_konsep || '-',
            'Link Draft Video (GDrive)': d.link_draft || '-',
            'Status Draft': d.link_draft ? 'Sudah Setor' : 'Belum Setor',
            'Link Video (TikTok)': d.link_video || '-',
            'Status VT Approval': d.vt_approval || 'pending',
            'Notes Revisi': revisionNotes[`${d.ccId}_${d.urutan}`]?.isi || '-',
            'Disetujui Oleh': d.vt_approved_by || '-',
            'Tanggal Approval': d.vt_approved_at ? new Date(d.vt_approved_at).toLocaleString('id-ID') : '-'
          };
        });

        const ws = XLSX.utils.json_to_sheet(formattedDraftData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "Draft Videos");
        XLSX.writeFile(wb, `Export_Draft_Video_Campaign_${campaignId}_${new Date().toISOString().split('T')[0]}.xlsx`);
        return;
      }

      if (processedVideosData.length === 0) {
        alert("Belum ada video untuk diekspor");
        return;
      }
      setIsExporting(true);

      const formattedData = processedVideosData.map((v: any) => {
        const cc = listingData.find(c => c.id === v.ccId);
        const creator = cc?.creators || {};
        const noWa = creator.creator_contacts?.find((c: any) => c.status === 'aktif')?.nomor || creator.creator_contacts?.[0]?.nomor || '-';
        
        const sku: any = skus.find(s => s.id === v.sku_id) || {};
        
        let postTime = '-';
        if (v.post_time) {
          const d = new Date(v.post_time);
          postTime = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
        } else if (v.content_uid) {
           const extractedDate = extractTikTokUploadDate(v.content_uid);
           if (extractedDate) {
              // TikTok format: YYYY-MM-DD HH:mm:ss
              const d = new Date(extractedDate);
              postTime = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
           }
        }
        
        return {
          'Video ID': v.content_uid || '-',
          'Creator Name': v.creatorUsername || '-',
          'No WA': noWa,
          'Product ID': sku.product_id || '-',
          'Product Name': sku.nama_produk || '-',
          'Campaign ID': campaignId,
          'Post Time': postTime,
          'Video Views': v.vidViews || 0,
          'Video Likes': v.vidLikes || 0,
          'Duration': '-', 
          'Video Product RPM': v.rpm ? Number(v.rpm.toFixed(2)) : 0,
          'GMV': v.vidGmv || 0 // Added as bonus since they previously requested GMV
        };
      });

      const ws = XLSX.utils.json_to_sheet(formattedData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Videos");
      const dateRangeSuffix = (postDateStart || postDateEnd) ? `_${postDateStart || 'start'}_sd_${postDateEnd || 'end'}` : '';
      XLSX.writeFile(wb, `Export_Video_Campaign_${campaignId}${dateRangeSuffix}_${new Date().toISOString().split('T')[0]}.xlsx`);

    } catch (err: any) {
      console.error("Export Error:", err);
      alert("Gagal melakukan export: " + err.message);
    } finally {
      setIsExporting(false);
    }
  };

  const handleSaveVT = async (ccId: number) => {
    setSaving(prev => ({ ...prev, [ccId]: true }));
    try {
      const creatorVideos = localVideos.filter(vid => vid.campaign_creator_id === ccId);
      
      // Validasi semua link sebelum save
      for (const v of creatorVideos) {
        if (v.link_video) {
          if (isShortLink(v.link_video)) {
             alert('Sistem tidak bisa menyimpan link pendek (vt.tiktok.com). Harap copy link panjang dari PC.');
             setSaving(prev => ({ ...prev, [ccId]: false }));
             return;
          }
          
          const match = v.link_video.match(/video\/(\d+)/);
          if (!match) {
             alert(`Format link tidak valid: ${v.link_video}\\nHarap gunakan format: https://www.tiktok.com/@username/video/123456789`);
             setSaving(prev => ({ ...prev, [ccId]: false }));
             return;
          }
        }
      }

      const cc = listingData.find(c => c.id === ccId);
      const vStats = cc?._videoStats || [];

      for (const v of creatorVideos) {
        let finalContentUid = v.content_uid;
        if (v.link_video) {
           const match = v.link_video.match(/video\/(\d+)/);
           if (match) finalContentUid = match[1];
        }

        let finalSkuId = v.sku_id ? Number(v.sku_id) : null;
        if (!finalSkuId && finalContentUid) {
          const rawUid = String(finalContentUid).replace(/^video_/, '');
          const matchingStat = vStats.find((s: any) => {
            const sUid = s.content_uid ? String(s.content_uid).replace(/^video_/, '') : '';
            return String(s.content_uid) === String(finalContentUid) || sUid === rawUid;
          });
          if (matchingStat?.product_id) {
            const matchedSku = skus.find((s: any) => String(s.product_id) === String(matchingStat.product_id) && s.campaign_id === campaignId);
            if (matchedSku) {
              finalSkuId = matchedSku.id;
            }
          }
        }

        if (v.id && typeof v.id === 'number') {
          await upsertVideoAction({
            id: v.id,
            campaign_creator_id: ccId,
            urutan: v.urutan,
            concept: v.concept,
            concept_updated_at: v.concept_updated_at,
            concept_updated_by: v.concept_updated_by,
            link_draft: v.link_draft || null,
            link_video: v.link_video,
            vt_approval: v.vt_approval || 'pending',
            vt_approved_by: v.vt_approved_by || null,
            vt_approved_at: v.vt_approved_at || null,
            content_uid: finalContentUid,
            sku_id: finalSkuId,
            added_by: v.link_video ? (profile?.nama || profile?.email?.split('@')[0] || 'PIC') : undefined
          });
        } else {
          await upsertVideoAction({
            campaign_creator_id: ccId,
            urutan: v.urutan,
            concept: v.concept,
            concept_updated_at: v.concept_updated_at,
            concept_updated_by: v.concept_updated_by,
            link_draft: v.link_draft || null,
            link_video: v.link_video,
            content_uid: finalContentUid,
            sku_id: finalSkuId,
            // PENTING (6 Okt 2026): default WAJIB 'pending', bukan 'approved'.
            // Sebelumnya baris ini 'approved', jadi slot video baru yang disimpan
            // pertama kali LANGSUNG lolos review tanpa pernah dilihat PIC/Manajer.
            // Cabang update (baris 633) sudah pakai 'pending' - hanya insert yang
            // tidak konsisten.
            vt_approval: v.vt_approval || 'pending',
            vt_approved_by: v.vt_approved_by || null,
            vt_approved_at: v.vt_approved_at || null,
            added_by: v.link_video ? (profile?.nama || profile?.email?.split('@')[0] || 'PIC') : undefined
          });
        }
      }
      
      await fetchData(); 
      
      // Ambil ulang data video dari DB untuk kreator ini agar ID terupdate
      const vidRes = await fetchVideosByCcIdsAction([ccId]);
      const updatedDbVideos = vidRes.data || [];
      
      // Update local storage dengan data segar dari DB (termasuk ID asli dari auto-detect yang baru disave)
      setLocalVideos((prev: any[]) => {
         const others = prev.filter(v => v.campaign_creator_id !== ccId);
         return [...others, ...(updatedDbVideos || [])];
      });
      
      alert('Perubahan berhasil disimpan');
    } catch (error) {
      console.error('Error saving videos:', error);
      alert('Gagal menyimpan video');
    } finally {
      setSaving(prev => ({ ...prev, [ccId]: false }));
    }
  };

  // Fast single-video updater (optimistic + background DB persistence)
  const handleUpdateSingleVideoField = async (
    ccId: number, 
    video: any, 
    fields: Record<string, any>
  ) => {
    const realNumericId = typeof video.id === 'number' ? video.id : null;
    const saveKey = `${ccId}_${video.urutan}`;
    setSavingFields(prev => ({ ...prev, [saveKey]: true }));
    
    // 1. Optimistic update in localVideos
    setLocalVideos((prev: any[]) => {
      const exists = prev.some(v => v.campaign_creator_id === ccId && v.urutan === video.urutan);
      if (exists) {
        return prev.map(v => {
          if (v.campaign_creator_id === ccId && v.urutan === video.urutan) {
            return { ...v, ...fields };
          }
          return v;
        });
      } else {
        return [...prev, {
          ...video,
          campaign_creator_id: ccId,
          urutan: video.urutan,
          concept: video.concept || '',
          link_draft: video.link_draft || null,
          link_video: video.link_video || null,
          vt_approval: video.vt_approval || 'pending',
          ...fields
        }];
      }
    });

    // 2. Persist to DB
    try {
      const cleanFields: Record<string, any> = {};
      const allowedKeys = [
        'concept', 'concept_updated_at', 'concept_updated_by',
        'link_draft', 'link_draft_updated_by', 'link_draft_updated_at',
        'link_video', 'content_uid', 'sku_id',
        'vt_approval', 'vt_approved_by', 'vt_approved_at',
        'revision_notes', 'revision_notes_updated_by', 'revision_notes_updated_at',
        'added_by'
      ];
      for (const k of allowedKeys) {
        if (k in fields && fields[k] !== undefined) {
          cleanFields[k] = fields[k];
        }
      }
      if (fields.link_video && !cleanFields.added_by) {
        cleanFields.added_by = profile?.nama || profile?.email?.split('@')[0] || 'PIC';
      }

      const res = await upsertVideoAction({
        id: realNumericId || undefined,
        campaign_creator_id: ccId,
        urutan: video.urutan,
        ...cleanFields
      });

      if (!res.success) {
        console.error('Failed to update video:', res.error);
        alert('Gagal menyimpan perubahan video ke database: ' + (res.error || 'Unknown error'));
      } else if (res.data) {
        if ('concept' in cleanFields && res.data.id) {
          void recordHumanConceptOverrideAction(campaignId, Number(res.data.id), String(cleanFields.concept || '')).then(() => {
            void loadAiSyncStatus();
          });
        }
        setLocalVideos((prev: any[]) => {
          const exists = prev.some(v => v.campaign_creator_id === ccId && v.urutan === video.urutan);
          if (exists) {
            return prev.map(v => {
              if (v.campaign_creator_id === ccId && v.urutan === video.urutan) {
                return { ...v, ...res.data };
              }
              return v;
            });
          } else {
            return [...prev, res.data];
          }
        });

        // Also sync listingData cc.videos
        setListingData((prevList: any[]) => {
          return prevList.map(cc => {
            if (cc.id === ccId) {
              const prevVids = cc.videos || [];
              const vExists = prevVids.some((v: any) => v.urutan === video.urutan);
              const nextVids = vExists
                ? prevVids.map((v: any) => v.urutan === video.urutan ? { ...v, ...res.data } : v)
                : [...prevVids, res.data];
              return { ...cc, videos: nextVids };
            }
            return cc;
          });
        });
      }
    } catch (err: any) {
      console.error('Background sync video field error:', err);
      alert('Gagal menyimpan video: ' + (err?.message || 'Error'));
    } finally {
      setSavingFields(prev => ({ ...prev, [saveKey]: false }));
    }
  };

  const handleOpenRevisionModal = (video: any) => {
    if (!canManageRevisionNotes) {
      alert('Hanya Manager dan Eksekutif yang memiliki hak akses untuk mengedit catatan revisi.');
      return;
    }
    const ccId = Number(video.campaign_creator_id || video.ccId || video.cc?.id);
    const urutan = Number(video.urutan || 1);
    const existingNote = revisionNotes[`${ccId}_${urutan}`]?.isi || revisionNotes[`${video.ccId}_${urutan}`]?.isi || '';
    setRevisionModalState({
      open: true,
      video: { ...video, campaign_creator_id: ccId, ccId, urutan },
      noteText: existingNote,
      isSaving: false
    });
  };

  const handleVtApprovalChange = (video: any, newStatus: string) => {
    if (!canManageRevisionNotes) {
      alert('Hanya Manager dan Eksekutif yang dapat mengubah status approval video.');
      return;
    }
    const ccId = Number(video.campaign_creator_id || video.ccId || video.cc?.id);
    const urutan = Number(video.urutan || 1);
    const fields: Record<string, any> = {
      vt_approval: newStatus,
      vt_approved_by: profile?.nama || (isExecutive ? 'Executive' : 'Manager'),
      vt_approved_at: new Date().toISOString()
    };
    handleUpdateSingleVideoField(ccId, { ...video, campaign_creator_id: ccId, urutan }, fields);

    if (newStatus === 'revisi') {
      const existingNote = revisionNotes[`${ccId}_${urutan}`]?.isi || revisionNotes[`${video.ccId}_${urutan}`]?.isi || '';
      setRevisionModalState({
        open: true,
        video: { ...video, campaign_creator_id: ccId, ccId, urutan },
        noteText: existingNote,
        isSaving: false
      });
    }
  };

  const handleSaveRevisionNote = async () => {
    if (!canManageRevisionNotes) {
      alert('Hanya Manager dan Eksekutif yang memiliki hak akses untuk menyimpan catatan revisi.');
      return;
    }
    if (!revisionModalState.video) return;
    const { video, noteText } = revisionModalState;
    const ccId = Number(video.campaign_creator_id || video.ccId || video.cc?.id);
    const urutan = Number(video.urutan || 1);
    const existing = revisionNotes[`${ccId}_${urutan}`] || revisionNotes[`${video.ccId}_${urutan}`];

    setRevisionModalState(prev => ({ ...prev, isSaving: true }));
    setSavingFields(prev => ({ ...prev, [`${ccId}_${urutan}_note`]: true }));

    try {
      const res = await upsertRevisionNoteAction({
        existingId: existing?.id,
        ccId,
        urutan,
        noteText,
        authorId: profile?.id,
        authorName: profile?.nama || (isExecutive ? 'Executive' : 'Manager'),
      });

      if (!res.success) throw new Error(res.error);
      if (res.data) {
        setRevisionNotes(prev => ({ 
          ...prev, 
          [`${ccId}_${urutan}`]: res.data,
          [`${video.ccId}_${urutan}`]: res.data 
        }));

        // Immediately update localVideos and listingData state
        setLocalVideos((prev: any[]) => {
          return prev.map(v => {
            const vCcId = Number(v.campaign_creator_id || v.ccId);
            if (vCcId === ccId && v.urutan === urutan) {
              return {
                ...v,
                revision_notes: noteText,
                revision_notes_updated_by: res.data.author_name,
                revision_notes_updated_at: res.data.updated_at,
              };
            }
            return v;
          });
        });

        setListingData((prevList: any[]) => {
          return prevList.map(cc => {
            if (cc.id === ccId) {
              const prevVids = cc.videos || [];
              const nextVids = prevVids.map((v: any) => {
                if (v.urutan === urutan) {
                  return {
                    ...v,
                    revision_notes: noteText,
                    revision_notes_updated_by: res.data.author_name,
                    revision_notes_updated_at: res.data.updated_at,
                  };
                }
                return v;
              });
              return { ...cc, videos: nextVids };
            }
            return cc;
          });
        });
      }
      setRevisionModalState(prev => ({ ...prev, open: false, isSaving: false }));
    } catch (err: any) {
      console.error("Error saving revision note:", err);
      alert("Gagal menyimpan catatan revisi: " + (err?.message || 'Error'));
      setRevisionModalState(prev => ({ ...prev, isSaving: false }));
    } finally {
      setSavingFields(prev => ({ ...prev, [`${ccId}_${urutan}_note`]: false }));
    }
  };

  const handleAddVideoRow = (ccId: number) => {
    setLocalVideos((prev: any[]) => {
      const creatorVideos = prev.filter(v => v.campaign_creator_id === ccId);
      const nextUrutan = creatorVideos.length > 0 ? Math.max(...creatorVideos.map(v => v.urutan)) + 1 : 1;
      return [...prev, {
        campaign_creator_id: ccId,
        urutan: nextUrutan,
        concept: '',
        link_video: '',
        vt_approval: 'pending'
      }];
    });
  };

  const handleProcessBulk = async () => {
    if (!bulkInput.trim()) return;
    setBulkProcessing(true);
    setBulkResults([]);
    
    // Deduplicate input lines first
    const lines = Array.from(new Set(bulkInput.split('\n').map(l => l.trim()).filter(Boolean)));
    const results: any[] = [];
    
    setBulkTotal(lines.length);
    setBulkProgress(0);

    const assignedLinks = new Set(localVideos.map(v => v.link_video).filter(Boolean));
    const assignedVids = new Set(localVideos.map(v => v.content_uid).filter(Boolean));
    
    let currentProgress = 0;
    const BATCH_SIZE = 3; // Kurangi dari 10 jadi 3 biar ga kena rate limit TikTok
    
    // Fungsi pembantu untuk jeda
    const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

    for (let i = 0; i < lines.length; i += BATCH_SIZE) {
      const chunk = lines.slice(i, i + BATCH_SIZE);
      
      const chunkPromises = chunk.map(async (link) => {
        const usernameMatchInitial = link.match(/@([^\/]+)/);
        const videoIdMatchInitial = link.match(/video\/(\d+)/);
        let initialUsername = usernameMatchInitial ? usernameMatchInitial[1].toLowerCase() : undefined;
        let initialVideoId = videoIdMatchInitial ? videoIdMatchInitial[1] : undefined;

        if (assignedLinks.has(link)) {
          return { original: link, username: initialUsername, videoId: initialVideoId, status: 'duplicate', message: 'Link sudah terdaftar di sistem' };
        }
        
        let finalLink = link;
        let isShort = isShortLink(link);
        
        if (isShort) {
          try {
            const res = await fetch('/api/expand-tiktok', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ shortUrl: link })
            });
            const data = await res.json();
            if (res.ok && data.expandedUrl) {
              finalLink = data.expandedUrl;
            } else {
              return { original: link, status: 'error', message: 'Gagal konversi link pendek' };
            }
          } catch (err) {
            return { original: link, status: 'error', message: 'Koneksi gagal saat konversi' };
          }
        }

        const usernameMatch = finalLink.match(/@([^\/]+)/);
        const videoIdMatch = finalLink.match(/video\/(\d+)/);
        const username = usernameMatch ? usernameMatch[1].toLowerCase() : undefined;
        const videoId = videoIdMatch ? videoIdMatch[1] : undefined;

        if (assignedLinks.has(finalLink)) {
          return { original: link, expanded: finalLink, username, videoId, status: 'duplicate', message: 'Link sudah terdaftar di sistem' };
        }
        
        if (!username || !videoId) {
          return { original: link, expanded: finalLink, status: 'error', message: 'Format link panjang tidak valid' };
        }
        
        if (assignedVids.has(videoId)) {
          return { original: link, expanded: finalLink, username, videoId, status: 'duplicate', message: 'Video ID sudah terdaftar di sistem' };
        }
        
        const creatorMatch = finalListingData.find((cc: any) => cc.creators?.username.toLowerCase() === username);
        
        if (creatorMatch) {
          return { original: link, expanded: finalLink, username, videoId, status: 'valid', ccId: creatorMatch.id, message: 'Siap ditambahkan' };
        } else {
          return { original: link, expanded: finalLink, username, videoId, status: 'valid_new_creator', message: 'Otomatis Ditambah (Auto-Detect)' };
        }
      });
      
      const chunkResults = await Promise.all(chunkPromises);
      
      for (const res of chunkResults) {
        if (res.status === 'valid' || res.status === 'valid_new_creator') {
          if (res.expanded) assignedLinks.add(res.expanded);
          if (res.videoId) assignedVids.add(res.videoId);
        }
        results.push(res);
      }
      
      currentProgress += chunk.length;
      setBulkProgress(currentProgress);
      
      // Kasih jeda 1 detik tiap batch biar TikTok ga nge-block IP server (Error 429)
      if (i + BATCH_SIZE < lines.length) {
         await delay(1000);
      }
    }
    
    setBulkResults(results);
    setBulkProcessing(false);
  };

  const handleSaveBulk = async () => {
    const validExisting = bulkResults.filter(r => r.status === 'valid');
    const validNewCreator = bulkResults.filter(r => r.status === 'valid_new_creator');
    
    if (validExisting.length === 0 && validNewCreator.length === 0) return;
    
    setBulkProcessing(true);
    const newDbEntries: any[] = [];
    const ccIdGroups: Record<number, any[]> = {};
    
    validExisting.forEach(r => {
       if (!ccIdGroups[r.ccId]) ccIdGroups[r.ccId] = [];
       ccIdGroups[r.ccId].push(r);
    });

    if (validNewCreator.length > 0) {
      try {
        const newUsernames = Array.from(new Set(validNewCreator.map(r => r.username)));
        const creatorPayloads = newUsernames.map(u => ({
          username: u,
          link_account: `https://www.tiktok.com/@${u}`,
          added_by: profile?.id
        }));
        const ccPayloads = newUsernames.map(u => ({
          username: u,
          tier: 'Nano',
          price: 0,
          qty_vt: validNewCreator.filter(r => r.username === u).length,
          qty_live: 0,
          content_type: 'Video',
          pic_assist: profile?.nama || '-',
          client_approval: 'not_required',
          added_by: profile?.id,
          hasSnapshot: false
        }));

        await insertCreatorsAndCcAction(campaignId, creatorPayloads, ccPayloads);
        await fetchData();
      } catch (err) {
        console.error('Error creating new creators:', err);
      }
    }
    
    for (const ccIdStr of Object.keys(ccIdGroups)) {
       const ccId = Number(ccIdStr);
       const creatorVideos = localVideos.filter(v => v.campaign_creator_id === ccId);
       let nextUrutan = creatorVideos.length > 0 ? Math.max(...creatorVideos.map(v => v.urutan)) + 1 : 1;
       
       for (const r of ccIdGroups[ccId]) {
          newDbEntries.push({
            campaign_creator_id: ccId,
            urutan: nextUrutan,
            concept: '',
            link_video: r.expanded,
            content_uid: r.videoId,
            vt_approval: r.status === 'valid_new_creator' ? 'pending' : 'approved',
            added_by: profile?.nama || profile?.email?.split('@')[0] || 'PIC'
          });
          nextUrutan++;
       }
    }
    
    try {
      if (newDbEntries.length > 0) {
        await bulkInsertVideosAction(newDbEntries);
        await fetchData();
        const ccIds = Object.keys(ccIdGroups).map(Number);
        const vidRes = await fetchVideosByCcIdsAction(ccIds);
        const updatedDbVideos = vidRes.data || [];
        
        setLocalVideos((prev: any[]) => {
           const others = prev.filter(v => !ccIds.includes(v.campaign_creator_id));
           return [...others, ...updatedDbVideos];
        });
        
        alert(`Berhasil menyimpan ${newDbEntries.length} video baru!`);
        setBulkImportOpen(false);
        setBulkInput('');
        setBulkResults([]);
      }
    } catch (err: any) {
      alert('Gagal menyimpan massal: ' + err.message);
    } finally {
      setBulkProcessing(false);
    }
  };

  const handleDeleteHistoryBatch = async () => {
    if (selectedHistoryIds.size === 0) return;
    if (!confirm(`Yakin ingin menghapus ${selectedHistoryIds.size} video dari database? Tindakan ini tidak dapat dibatalkan.`)) return;

    setDeletingHistory(true);
    try {
      const idsToDelete = Array.from(selectedHistoryIds);
      const res = await deleteVideosAction(idsToDelete);
      
      if (!res.success) throw new Error(res.error);
      
      // 1. Update localVideos
      setLocalVideos(prev => prev.filter(v => !selectedHistoryIds.has(v.id)));
      
      // 2. Update listingData agar tabel luar langsung bersih seketika
      setListingData(prev => prev.map(cc => ({
        ...cc,
        videos: (cc.videos || []).filter((v: any) => !selectedHistoryIds.has(v.id))
      })));

      // 3. Fetch data segar dari DB
      await fetchData();

      setSelectedHistoryIds(new Set());
      alert(`Berhasil menghapus ${idsToDelete.length} video.`);
    } catch (err: any) {
      alert('Gagal menghapus video: ' + err.message);
    } finally {
      setDeletingHistory(false);
    }
  };

  const handleDeleteSingleVideo = async (vidId: number) => {
    if (!confirm('Yakin ingin menghapus video ini dari database? Tindakan ini tidak dapat dibatalkan.')) return;

    setDeletingHistory(true);
    try {
      const res = await deleteVideosAction([vidId]);
      if (!res.success) throw new Error(res.error);

      setLocalVideos(prev => prev.filter(v => v.id !== vidId));
      setListingData(prev => prev.map(cc => ({
        ...cc,
        videos: (cc.videos || []).filter((v: any) => v.id !== vidId)
      })));
      await fetchData();

      setSelectedHistoryIds(prev => {
        const next = new Set(prev);
        next.delete(vidId);
        return next;
      });
      alert('Video berhasil dihapus.');
    } catch (err: any) {
      alert('Gagal menghapus video: ' + err.message);
    } finally {
      setDeletingHistory(false);
    }
  };

  const handleResetSearch = () => {
    setSearchQuery('');
    setPage(0);
    setListingData([]);
  };

  const processedListingData = React.useMemo(() => {
    let data = [...listingData];
    
    // Apply Global Creator Filter
    data = data.filter((cc: any) => isCreatorVisible(cc.creators?.username));

    const metricsMap = new Map();
    data.forEach(cc => {
       const creator = cc.creators;
       if (!creator) return;
       
       let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
       if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
          creatorVideos = cc.videos;
       }
       // TOTAL VT = jumlah video UNIK, bukan jumlah baris.
        // Versi lama memakai `creatorVideos.filter(v => v.link_video).length`
        // yang menghitung baris, sehingga satu video yang terinput dua kali
        // terhitung dua kali. Baris berstatus 'reject' juga ikut terhitung
        // padahal sudah ditolak.
        const uniqueVideoKeys = new Set<string>();
        creatorVideos.forEach((v: any) => {
           if (!v.link_video) return;
           if (v.vt_approval === 'reject') return;
           const uid = v.content_uid
              || v.link_video.match(/video\/(\d+)/)?.[1]
              || v.link_video;
           uniqueVideoKeys.add(uid);
        });
        const uploadedVtCount = uniqueVideoKeys.size;
        const targetVt = cc.qty_vt || 0;
       
       const vStats = cc._videoStats || [];
       let totalGmv = 0;
       let videoGmv = 0;
       let liveGmv = 0;
       let totalViews = 0;
       let totalLikes = 0;

       vStats.forEach((s: any) => {
          // SEMUA _videoStats untuk kreator ini sudah di-scope di server:
          // hanya baris organic_videos/sales milik campaign ini dan kreator ini
          // (videoActions.ts). Versi lama masih memfilter dengan
          // `validContentUids`, yaitu hanya menghitung GMV yang punya baris di
          // tabel `videos`. Akibatnya GMV dari video yang ter-sync otomatis
          // tapi belum pernah diisi PIC hilang seluruhnya.
          //
          // Live tidak masuk views/likes, sama seperti halaman Performa
          // (PerformaClient.tsx:179-186). GMV live tetap dihitung karena
          // order dari livestream adalah penjualan nyata.
          const itemGmv = (s.gmv || 0);
          totalGmv += itemGmv;
          if (s.is_live) {
             liveGmv += itemGmv;
          } else {
             videoGmv += itemGmv;
             totalViews += (s.views || 0);
             totalLikes += (s.likes || 0);
          }
       });

       metricsMap.set(cc.id, {
          uploadedVtCount,
          targetVt,
          totalGmv,
          videoGmv,
          liveGmv,
          totalViews,
          totalLikes
       });
    });

    if (filterSow !== 'all') {
      data = data.filter(cc => {
         const m = metricsMap.get(cc.id);
         if (!m) return false;
         if (filterSow === 'done') return m.uploadedVtCount >= m.targetVt && m.targetVt > 0;
         if (filterSow === 'pending') return m.uploadedVtCount < m.targetVt;
         return true;
      });
    }

    if (filterSales !== 'all') {
      data = data.filter(cc => {
         const m = metricsMap.get(cc.id);
         if (!m) return false;
         if (filterSales === 'pecah') return m.totalGmv > 0;
         if (filterSales === 'nol') return m.totalGmv === 0;
         return true;
      });
    }

    if (filterSku !== 'all') {
       data = data.filter(cc => {
          const vStats = cc._videoStats || [];
          return vStats.some((s: any) => s.product_id === filterSku);
       });
    }

    const campSkuIds = new Set<string>(
      (skus || [])
        .filter((s: any) => s.campaign_id === campaignId && s.product_id)
        .map((s: any) => String(s.product_id).trim())
    );

    if (filterAnchorStatus !== 'all') {
       data = data.filter(cc => {
          let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
          if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
             creatorVideos = cc.videos;
          }
          return creatorVideos.some(v => {
             if (!v?.link_video || !String(v.link_video).includes('tiktok.com')) return false;
             const match = String(v.link_video).match(/video\/(\d+)/);
             const dynUid = match ? match[1] : v.content_uid;
             const rm = resolveVideoDisplayMetrics(v, cc._videoStats || [], dynUid);
             const av = resolveVideoAnchorValidation(v, rm, campSkuIds);
             if (filterAnchorStatus === 'matched') return av.status === 'official' || av.status === 'matched';
             return av.status === filterAnchorStatus;
          });
       });
    }

    if (filterConcept) {
       data = data.filter(cc => {
          let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
          if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
             creatorVideos = cc.videos;
          }
          return creatorVideos.some(v => doesVideoMatchConcept(v.concept, filterConcept, masterConcepts, v.sku_id));
       });
    }

    if (sortBy !== 'none') {
       data.sort((a, b) => {
          const ma = metricsMap.get(a.id);
          const mb = metricsMap.get(b.id);
          
          if (sortBy === 'latest_post') {
             const getMaxDate = (ccItem: any) => {
                let vids = localVideos.filter(v => v.campaign_creator_id === ccItem.id && v.content_uid);
                if (vids.length === 0 && ccItem.videos && ccItem.videos.length > 0) {
                   vids = ccItem.videos.filter((v: any) => v.content_uid);
                }
                let maxT = 0;
                vids.forEach((v: any) => {
                   let t = 0;
                   if (v.post_time) {
                     t = new Date(v.post_time).getTime();
                   } else {
                     const d = extractTikTokUploadDate(v.content_uid);
                     if (d) t = new Date(d).getTime();
                   }
                   if (t > maxT) maxT = t;
                });
                return maxT;
             };
             return getMaxDate(b) - getMaxDate(a);
          }

          switch(sortBy) {
             case 'gmv_desc': return (mb?.totalGmv || 0) - (ma?.totalGmv || 0);
             case 'gmv_asc': return (ma?.totalGmv || 0) - (mb?.totalGmv || 0);
             case 'vt_desc': return (mb?.uploadedVtCount || 0) - (ma?.uploadedVtCount || 0);
             case 'vt_asc': return (ma?.uploadedVtCount || 0) - (mb?.uploadedVtCount || 0);
             case 'views_desc': return (mb?.totalViews || 0) - (ma?.totalViews || 0);
             case 'views_asc': return (ma?.totalViews || 0) - (mb?.totalViews || 0);
             case 'likes_desc': return (mb?.totalLikes || 0) - (ma?.totalLikes || 0);
             case 'likes_asc': return (ma?.totalLikes || 0) - (mb?.totalLikes || 0);
             default: return 0;
          }
       });
    }

    return { data, metricsMap };
  }, [listingData, localVideos, skus, campaignId, filterSow, filterSales, filterSku, filterAnchorStatus, filterConcept, sortBy, isCreatorVisible]);

  const { data: finalListingData, metricsMap } = processedListingData;
  const visibleData = finalListingData.slice(0, clientPage * CLIENT_PAGE_SIZE);
  const hasMoreClient = finalListingData.length > visibleData.length;

  const processedVideosData = React.useMemo(() => {
    let allVids: any[] = [];
    
    const sourceVideos = localVideos.length > 0 ? localVideos : (initialVideos && initialVideos.length > 0 ? initialVideos : listingData.flatMap(c => c.videos || []));

    sourceVideos.forEach(v => {
       const cc = listingData.find(c => c.id === v.campaign_creator_id);
       if (!cc || !cc.creators || !isCreatorVisible(cc.creators.username)) return;

       const creator = cc.creators;
       const vStats = cc._videoStats || [];

       let dynamicContentUid = (v.content_uid && v.content_uid !== '') ? v.content_uid : null;
       if (!dynamicContentUid && v.link_video) {
         const match = v.link_video.match(/video\/(\d+)/);
         if (match) {
           dynamicContentUid = match[1];
         }
       }

       // KELUARKAN livestream dari menu Video (keputusan owner 2 Okt 2026):
       // "kalo video yaa harusnya menghitung video aja, kalo live ya menghitung
       //  live aja... ada menu live stream"
       //
       // 654 baris tabel `videos` ternyata livestream (docs/sql/58), dan halaman
       // ini sebelumnya menampilkannya tanpa cek. Sumber kebenaran =
       // `organic_videos.content_type` via `_videoStats`. Link video tidak bisa
       // jadi patokan karena 0 link mengandung '/live/'.
       if (dynamicContentUid) {
         const rawUid = String(dynamicContentUid).replace(/^video_/, '');
         // `_videoStats` sudah punya flag `is_live` yang dihitung dari
         // `organic_videos.content_type` (videoActions.ts:195). Pakai itu,
         // jangan baca `content_type` -- field itu tidak ada di objek ini.
         const liveStat = vStats.find((s: any) => {
           if (!s?.content_uid || !s?.is_live) return false;
           const su = String(s.content_uid).replace(/^video_/, '');
           return s.content_uid === dynamicContentUid || su === rawUid;
         });
         if (liveStat) return;
       }

        const hasContentUid = Boolean(dynamicContentUid);
        
        const resolvedMetrics = resolveVideoDisplayMetrics(v, vStats, dynamicContentUid);
        const vidGmv = resolvedMetrics.gmv;
        const vidViews = resolvedMetrics.views;
        const vidLikes = resolvedMetrics.likes;
        let resolvedSkuId = v.sku_id;
        let isProductLocked = Boolean(v.is_product_locked);

        if (resolvedMetrics.matchingStat?.product_id) {
          const matchedSku = skus.find((s: any) => String(s.product_id) === String(resolvedMetrics.matchingStat.product_id) && s.campaign_id === campaignId);
          if (matchedSku) {
            resolvedSkuId = matchedSku.id;
            isProductLocked = true;
          }
        }

        if (!resolvedSkuId && cc.assigned_sku_ids && cc.assigned_sku_ids.length === 1) {
          resolvedSkuId = cc.assigned_sku_ids[0];
        }

        let cleanConcept = v.concept;
        if (typeof cleanConcept === 'string' && cleanConcept.includes('Auto-detected')) {
          cleanConcept = null;
        }
        
        const rpm = vidViews > 0 ? (vidGmv / vidViews) * 1000 : 0;
        
        // Filter out empty rows that haven't been filled
        if (!v.link_video && !dynamicContentUid && !v.concept) return;

        let effectivePostTime = v.post_time || v.scraped_post_time || null;
        if (!effectivePostTime && dynamicContentUid) {
          effectivePostTime = extractTikTokUploadDate(dynamicContentUid);
        }

        const campSkuIdsForVid = new Set<string>(
          (skus || [])
            .filter((s: any) => s.campaign_id === campaignId && s.product_id)
            .map((s: any) => String(s.product_id).trim())
        );
        const anchorValidation = resolveVideoAnchorValidation(v, resolvedMetrics, campSkuIdsForVid);

        allVids.push({
           ...v,
           concept: cleanConcept,
           sku_id: resolvedSkuId || v.sku_id || null,
           is_product_locked: isProductLocked,
           post_time: effectivePostTime,
           creatorUsername: creator.username,
           creatorTier: cc.tier,
           creatorId: creator.id,
           ccId: cc.id,
           vidGmv,
           vidViews,
           vidLikes,
           vidComments: resolvedMetrics.comments,
           vidShares: resolvedMetrics.shares,
           vidDurationStr: resolvedMetrics.durationStr,
           isPublicFallback: resolvedMetrics.isPublicFallback,
           anchorValidation,
           rpm,
           hasContentUid,
           dynamicContentUid
        });
     });

    // 1. Posting Date Range Filter (Khusus Tampilan: Semua Video)
    if (postDateStart || postDateEnd) {
       let effectiveStart = postDateStart;
       let effectiveEnd = postDateEnd;
       if (postDateStart && postDateEnd && postDateStart > postDateEnd) {
          effectiveStart = postDateEnd;
          effectiveEnd = postDateStart;
       }

       const startTime = effectiveStart ? new Date(`${effectiveStart}T00:00:00`).getTime() : null;
       const endTime = effectiveEnd ? new Date(`${effectiveEnd}T23:59:59.999`).getTime() : null;

       allVids = allVids.filter(v => {
          let vidTime: number | null = null;
          if (v.post_time) {
             vidTime = new Date(v.post_time).getTime();
          } else if (v.dynamicContentUid) {
             const d = extractTikTokUploadDate(v.dynamicContentUid);
             if (d) vidTime = new Date(d).getTime();
          }
          if (vidTime === null || isNaN(vidTime)) return false;
          if (startTime !== null && vidTime < startTime) return false;
          if (endTime !== null && vidTime > endTime) return false;
          return true;
       });
    }

    if (debouncedSearch) {
       const term = debouncedSearch.toLowerCase().trim();
       allVids = allVids.filter(v => 
          v.creatorUsername?.toLowerCase().includes(term) ||
          v.link_video?.toLowerCase().includes(term) ||
          String(v.content_uid || '').includes(term) ||
          String(v.dynamicContentUid || '').includes(term)
       );
    }

    if (filterSow !== 'all') {
       allVids = allVids.filter(v => {
          const m = metricsMap.get(v.ccId);
          if (!m) return false;
          if (filterSow === 'done') return m.uploadedVtCount >= m.targetVt && m.targetVt > 0;
          if (filterSow === 'pending') return m.uploadedVtCount < m.targetVt;
          return true;
       });
    }

    if (filterSales !== 'all') {
       allVids = allVids.filter(v => {
          if (filterSales === 'pecah') return v.vidGmv > 0;
          if (filterSales === 'nol') return v.vidGmv === 0;
          return true;
       });
    }

    if (filterSku !== 'all') {
       allVids = allVids.filter(v => {
          const skuObj = skus.find(s => s.product_id === filterSku);
          if (skuObj && v.sku_id === skuObj.id) return true;
          if (v.product_id === filterSku) return true;
          if (String(v.sku_id) === String(filterSku)) return true;
          return false;
       });
    }

    if (filterAnchorStatus !== 'all') {
       allVids = allVids.filter(v => {
          const st = v.anchorValidation?.status || 'unchecked';
          if (filterAnchorStatus === 'matched') return st === 'official' || st === 'matched';
          return st === filterAnchorStatus;
       });
    }

    if (filterConcept) {
       allVids = allVids.filter(v => doesVideoMatchConcept(v.concept, filterConcept, masterConcepts, v.sku_id));
    }

    if (sortBy !== 'none') {
       allVids.sort((a, b) => {
          if (sortBy === 'latest_post') {
             let timeA = 0;
             let timeB = 0;
             if (a.post_time) timeA = new Date(a.post_time).getTime();
             else if (a.dynamicContentUid) {
               const dateA = extractTikTokUploadDate(a.dynamicContentUid);
               if (dateA) timeA = new Date(dateA).getTime();
             }
             if (b.post_time) timeB = new Date(b.post_time).getTime();
             else if (b.dynamicContentUid) {
               const dateB = extractTikTokUploadDate(b.dynamicContentUid);
               if (dateB) timeB = new Date(dateB).getTime();
             }
             return timeB - timeA;
          }
          switch(sortBy) {
             case 'gmv_desc': return b.vidGmv - a.vidGmv;
             case 'gmv_asc': return a.vidGmv - b.vidGmv;
             case 'vt_desc': 
             case 'views_desc': return b.vidViews - a.vidViews;
             case 'vt_asc':
             case 'views_asc': return a.vidViews - b.vidViews;
             case 'likes_desc': return b.vidLikes - a.vidLikes;
             case 'likes_asc': return a.vidLikes - b.vidLikes;
             default: return 0;
          }
       });
    }

    return allVids;
  }, [localVideos, initialVideos, listingData, metricsMap, debouncedSearch, filterSow, filterSales, filterSku, filterAnchorStatus, filterConcept, sortBy, isCreatorVisible, skus, postDateStart, postDateEnd]);

  const visibleVideosData = processedVideosData.slice(0, clientPage * CLIENT_PAGE_SIZE);
  const hasMoreVideosClient = processedVideosData.length > visibleVideosData.length;

  // Processed draft videos for 'draft' viewMode
  const processedDraftsData = React.useMemo(() => {
    if (viewMode !== 'draft') return [];

    const drafts: any[] = [];

    listingData.forEach(cc => {
      const creator = cc.creators;
      if (!creator) return;
      if (!isCreatorVisible(creator.username)) return;

      // Filter debouncedSearch
      if (debouncedSearch && !creator.username.toLowerCase().includes(debouncedSearch.toLowerCase())) {
        return;
      }

      let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
      if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
        creatorVideos = cc.videos;
      }
      const target = cc.qty_vt || 0;
      
      const vids = [...creatorVideos];
      
      // Pad phantom slots up to target SOW
      if (vids.length < target) {
        const diff = target - vids.length;
        let nextUrutan = vids.length > 0 ? Math.max(...vids.map(v => v.urutan || 0)) + 1 : 1;
        for (let i = 0; i < diff; i++) {
          vids.push({
            id: `phantom_${cc.id}_${nextUrutan}`,
            campaign_creator_id: cc.id,
            urutan: nextUrutan,
            concept: '',
            concept_updated_at: null,
            concept_updated_by: null,
            link_video: '',
            link_draft: '',
            vt_approval: 'pending',
            vt_approved_by: null,
            vt_approved_at: null
          });
          nextUrutan++;
        }
      }

      if (vids.length === 0) {
        vids.push({
          id: `phantom_${cc.id}_1`,
          campaign_creator_id: cc.id,
          urutan: 1,
          concept: '',
          concept_updated_at: null,
          concept_updated_by: null,
          link_video: '',
          link_draft: '',
          vt_approval: 'pending',
          vt_approved_by: null,
          vt_approved_at: null
        });
      }

      vids.sort((a, b) => (a.urutan || 0) - (b.urutan || 0));

      vids.forEach(v => {
        drafts.push({
          ...v,
          creatorUsername: creator.username,
          creatorTier: cc.tier,
          creatorId: creator.id,
          creatorContact: creator.creator_contacts?.find((c: any) => c.status === 'aktif')?.nomor || null,
          creatorLink: creator.link_account || `https://www.tiktok.com/@${creator.username}`,
          ccId: cc.id,
          cc
        });
      });
    });

    let filtered = drafts;

    if (filterDraftApproval !== 'all') {
      filtered = filtered.filter(d => (d.vt_approval || 'pending') === filterDraftApproval);
    }

    if (filterDraftLink !== 'all') {
      if (filterDraftLink === 'has_draft') {
        filtered = filtered.filter(d => Boolean(d.link_draft && d.link_draft.trim() !== ''));
      } else if (filterDraftLink === 'no_draft') {
        filtered = filtered.filter(d => !d.link_draft || d.link_draft.trim() === '');
      }
    }

    if (filterDraftTiktok !== 'all') {
      if (filterDraftTiktok === 'uploaded') {
        filtered = filtered.filter(d => Boolean(d.link_video && d.link_video.trim() !== ''));
      } else if (filterDraftTiktok === 'not_uploaded') {
        filtered = filtered.filter(d => !d.link_video || d.link_video.trim() === '');
      }
    }

    if (filterConcept) {
      filtered = filtered.filter(d => doesVideoMatchConcept(d.concept, filterConcept, masterConcepts, d.sku_id));
    }

    return filtered;
  }, [viewMode, listingData, localVideos, debouncedSearch, filterDraftApproval, filterDraftLink, filterDraftTiktok, filterConcept, isCreatorVisible, masterConcepts]);

  const draftSummaryMetrics = React.useMemo(() => {
    let total = 0;
    let readyForReview = 0;
    let approved = 0;
    let revisi = 0;
    let noDraft = 0;

    listingData.forEach(cc => {
      const creator = cc.creators;
      if (!creator) return;
      if (!isCreatorVisible(creator.username)) return;

      let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
      if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
        creatorVideos = cc.videos;
      }
      const target = cc.qty_vt || 0;
      const count = Math.max(target, creatorVideos.length, 1);
      
      const vids = [...creatorVideos];
      if (vids.length < count) {
        for (let i = vids.length; i < count; i++) {
          vids.push({ link_draft: '', vt_approval: 'pending' });
        }
      }

      vids.forEach(v => {
        total++;
        const hasDraft = Boolean(v.link_draft && v.link_draft.trim() !== '');
        const approval = v.vt_approval || 'pending';

        if (hasDraft && approval === 'pending') {
          readyForReview++;
        }
        if (approval === 'approved') {
          approved++;
        } else if (approval === 'revisi') {
          revisi++;
        }
        if (!hasDraft) {
          noDraft++;
        }
      });
    });

    return { total, readyForReview, approved, revisi, noDraft };
  }, [listingData, localVideos, isCreatorVisible]);

  
  const aggregatedByDate = React.useMemo(() => {
    const grouped = new Map<string, any[]>();
    processedVideosData.forEach(v => {
      if (!v.post_time) return;
      const d = new Date(v.post_time);
      if (isNaN(d.getTime())) return;
      
      const pad = (n: number) => n.toString().padStart(2, '0');
      const dateKey = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
      
      if (!grouped.has(dateKey)) grouped.set(dateKey, []);
      grouped.get(dateKey)!.push(v);
    });

    const result = Array.from(grouped.entries()).map(([dateStr, vids]) => {
      const creatorsSet = new Set(vids.map(v => (v.creatorUsername || '').toLowerCase()));
      const totalCreators = creatorsSet.size;
      const totalVideos = vids.length;
      const totalViews = vids.reduce((acc, v) => acc + (Number(v.vidViews) || 0), 0);
      const totalLikes = vids.reduce((acc, v) => acc + (Number(v.vidLikes) || 0), 0);
      const totalGmv = vids.reduce((acc, v) => acc + (Number(v.vidGmv) || 0), 0);
      
      return {
        dateStr,
        dateObj: new Date(dateStr),
        totalCreators,
        totalVideos,
        totalViews,
        totalLikes,
        totalGmv,
        vids: vids.sort((a, b) => new Date(a.post_time).getTime() - new Date(b.post_time).getTime())
      };
    });

    result.sort((a, b) => {
      if (dateSortBy === 'latest') return b.dateObj.getTime() - a.dateObj.getTime();
      if (dateSortBy === 'oldest') return a.dateObj.getTime() - b.dateObj.getTime();
      if (dateSortBy === 'gmv_desc') return b.totalGmv - a.totalGmv;
      if (dateSortBy === 'views_desc') return b.totalViews - a.totalViews;
      return 0;
    });
    
    return result;
  }, [processedVideosData, dateSortBy]);

  const visibleDraftsData = processedDraftsData.slice(0, clientPage * CLIENT_PAGE_SIZE);
  const hasMoreDrafts = processedDraftsData.length > visibleDraftsData.length;

  const historyVideos = React.useMemo(() => {
    const sourceVids = localVideos.length > 0 ? localVideos : (initialVideos && initialVideos.length > 0 ? initialVideos : listingData.flatMap(c => c.videos || []));
    
    // Hanya video yang memiliki ID, created_at, dan link_video terisi (bukan slot draft kosong)
    const videos = sourceVids.filter(v => typeof v.id === 'number' && v.created_at && Boolean(v.link_video));
    videos.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    
    return videos.map(v => {
      // 1. Cari dari listingData
      let cc = listingData.find(c => c.id === v.campaign_creator_id);
      let username = cc?.creators?.username;
      let namaAsli = cc?.creators?.nama_asli;
      let approval = cc?.approval || 'pending';
      let picAssist = cc?.pic_assist || '-';

      // 2. Fallback: Cari dari initialListingData jika ada
      if (!username && Array.isArray(initialListingData)) {
        const initCc = initialListingData.find(c => c.id === v.campaign_creator_id);
        if (initCc) {
          username = initCc.creators?.username;
          namaAsli = initCc.creators?.nama_asli;
          approval = initCc.approval || approval;
          picAssist = initCc.pic_assist || picAssist;
        }
      }

      // 3. Fallback: Cari dari store campaign_creators & creators
      if (!username && Array.isArray(campaign_creators)) {
        const storeCc = campaign_creators.find(c => c.id === v.campaign_creator_id);
        if (storeCc && Array.isArray(creators)) {
          const storeCreator = creators.find(cr => cr.id === storeCc.creator_id);
          if (storeCreator) {
            username = storeCreator.username;
            namaAsli = storeCreator.nama_asli;
            approval = storeCc.approval || approval;
            picAssist = storeCc.pic_assist || picAssist;
          }
        }
      }

      // 4. Cari performa TikTok dari cc._videoStats (prioritas data resmi, fallback scraped_* saat belum terkoneksi)
      const vStats = cc?._videoStats || [];
      const cUid = v.content_uid ? String(v.content_uid).trim() : '';
      const cUidClean = cUid.replace(/^video_/, '');
      const linkMatch = v.link_video ? v.link_video.match(/video\/(\d+)/) : null;
      const parsedUid = linkMatch ? linkMatch[1] : '';

      const resolvedAudit = resolveVideoDisplayMetrics(v, vStats, cUid || parsedUid);
      const views = resolvedAudit.views;
      const likes = resolvedAudit.likes;
      const gmv = resolvedAudit.gmv;
      const isConnected = resolvedAudit.isConnectedOfficial;

      // Cek anomali & penyesuaian tanggal ke tanggal input PIC
      const campaignStartStr = campaign?.start_date ? String(campaign.start_date).substring(0, 10) : null;
      const rawVidId = parsedUid || cUid;
      const uploadDateWib = rawVidId ? extractTikTokUploadDateWib(rawVidId) : null;
      const isInvalidId = rawVidId ? !/^\d{19}$/.test(rawVidId) : true;
      const isSnowflakeBeforeStart = Boolean(uploadDateWib && campaignStartStr && uploadDateWib < campaignStartStr);

      const inputDateWib = v.created_at ? new Date(new Date(v.created_at).getTime() + 7 * 3600 * 1000).toISOString().substring(0, 10) : null;
      const isNormalizedToInputDate = (isSnowflakeBeforeStart || isInvalidId) && Boolean(inputDateWib && (!campaignStartStr || inputDateWib >= campaignStartStr));

      const aiInsightAudit = v.id ? aiSyncStatus?.insightsByVideoId?.[Number(v.id)] : undefined;
      const aiUnopenableReason = aiInsightAudit?.status === 'unavailable'
        ? (aiInsightAudit.error_message || 'Video tidak ditemukan / tidak bisa dibuka saat Sync AI')
        : null;
      const publicUnopenableReason = v.id ? (publicUnreachableMap[Number(v.id)] || null) : null;
      const invalidUidReason = !isConnected && !resolvedAudit.isPublicFallback
        ? detectInvalidTikTokVideoId(rawVidId)
        : null;
      const unopenableReason = !isConnected && !resolvedAudit.isPublicFallback
        ? (aiUnopenableReason || publicUnopenableReason || invalidUidReason)
        : null;
      const isLinkUnopenable = Boolean(unopenableReason);

      const isAnomali = !isLinkUnopenable && !isNormalizedToInputDate && (isSnowflakeBeforeStart || isInvalidId);

      // Identifikasi pemilik asli video di TikTok (hasil Sync Metrik Publik / organic_videos / URL)
      const scrapedAuthor = v.scraped_author_username ? String(v.scraped_author_username).replace(/^@/, '').trim() : '';
      const scrapedAuthorUid = v.scraped_author_uid ? String(v.scraped_author_uid).trim() : '';
      const organicAuthor = resolvedAudit.matchingStat?.creator_username ? String(resolvedAudit.matchingStat.creator_username).replace(/^@/, '').trim() : '';
      const urlUserMatch = v.link_video ? String(v.link_video).match(/tiktok\.com\/@([^/?#]+)/i) : null;
      const urlAuthor = urlUserMatch && urlUserMatch[1] && urlUserMatch[1] !== '_' ? urlUserMatch[1].trim() : '';

      const verifiedAuthorUsername = scrapedAuthor || organicAuthor || null;
      const slotUsernameLower = (username || '').replace(/^@/, '').trim().toLowerCase();
      const isVerifiedAuthorMismatch = Boolean(
        verifiedAuthorUsername && slotUsernameLower && verifiedAuthorUsername.toLowerCase() !== slotUsernameLower
      );
      const isUrlAuthorMismatch = Boolean(
        !verifiedAuthorUsername && urlAuthor && slotUsernameLower && urlAuthor.toLowerCase() !== slotUsernameLower
      );
      const isAuthorMismatch = !isLinkUnopenable && (isVerifiedAuthorMismatch || isUrlAuthorMismatch);

      // Diagnosa status koneksi TikTok, link tidak bisa dibuka, beda pemilik & anomali
      let diagnosa = '';
      let diagnosaType: 'success' | 'warning' | 'error' | 'info' = 'info';

      if (isLinkUnopenable) {
        const detailMsg = unopenableReason?.includes('Url parsing is failed')
          ? 'Link tidak bisa dibuka di TikTok (URL tidak valid / video tidak ditemukan)'
          : `Link tidak bisa dibuka di TikTok (${unopenableReason})`;
        diagnosa = `❌ ${detailMsg}. Silakan cek kembali link atau hapus dari daftar video.`;
        diagnosaType = 'error';
      } else if (isVerifiedAuthorMismatch) {
        diagnosa = `⚠️ Video aslinya di TikTok milik @${verifiedAuthorUsername} (slot kreator di DB: @${username}). Cek apakah kreator ganti username atau salah tempel link milik orang lain.`;
        diagnosaType = 'warning';
      } else if (isUrlAuthorMismatch) {
        diagnosa = `⚠️ Link tertulis milik @${urlAuthor} (beda dengan slot @${username}). Jalankan Sync Metrik Publik untuk memastikan pemilik asli video di TikTok.`;
        diagnosaType = 'warning';
      } else if (isNormalizedToInputDate) {
        diagnosa = `ℹ️ Tanggal upload TikTok (${uploadDateWib || 'format tidak standar'}) disesuaikan ke tanggal input PIC (${inputDateWib}) agar tetap terhitung.`;
        diagnosaType = 'info';
      } else if (isSnowflakeBeforeStart) {
        diagnosa = `⚠️ Di-upload ${uploadDateWib} (sebelum campaign dimulai: ${campaignStartStr}). Tidak dihitung ke target video campaign.`;
        diagnosaType = 'warning';
      } else if (isInvalidId) {
        diagnosa = `⚠️ Format ID Video tidak valid (${rawVidId ? rawVidId.length + ' digit' : 'kosong'}). Tidak dapat diverifikasi TikTok & tidak dihitung ke target.`;
        diagnosaType = 'error';
      } else if (isConnected) {
        diagnosa = 'Terkoneksi dengan data TikTok (Views / Sales aktif)';
        diagnosaType = 'success';
      } else {
        if (approval.toLowerCase() !== 'approved') {
          diagnosa = `Kreator masih '${approval}' di listingan (belum di-approve)`;
          diagnosaType = 'warning';
        } else if (!cUid && !parsedUid) {
          diagnosa = 'Format Link tidak valid (ID Video TikTok tidak terbaca)';
          diagnosaType = 'error';
        } else {
          diagnosa = 'Belum ada data di laporan TikTok (tunggu sync Excel / AutoSync atau belum ada views/penjualan)';
          diagnosaType = 'info';
        }
      }

      return {
        ...v,
        creatorUsername: username || '-',
        creatorName: namaAsli || '-',
        approval,
        picAssist: v.added_by || picAssist,
        views,
        likes,
        gmv,
        isConnected,
        isPublicFallback: resolvedAudit.isPublicFallback,
        isLinkUnopenable,
        unopenableReason,
        verifiedAuthorUsername,
        verifiedAuthorUid: scrapedAuthorUid || null,
        urlAuthorUsername: urlAuthor || null,
        isAuthorMismatch,
        isVerifiedAuthorMismatch,
        isAnomali,
        isNormalizedToInputDate: isLinkUnopenable ? false : isNormalizedToInputDate,
        uploadDateWib: isNormalizedToInputDate && !isLinkUnopenable ? inputDateWib : uploadDateWib,
        diagnosa,
        diagnosaType,
        extractedUid: cUid || parsedUid || '-'
      };
    });
  }, [localVideos, initialVideos, listingData, initialListingData, campaign_creators, creators, campaign, aiSyncStatus, publicUnreachableMap]);

  const filteredAuditVideos = React.useMemo(() => {
    let list = historyVideos;

    if (auditFilterStatus === 'connected') {
      list = list.filter(v => v.isConnected && !v.isAnomali);
    } else if (auditFilterStatus === 'unconnected') {
      list = list.filter(v => !v.isConnected && !v.isAnomali);
    } else if (auditFilterStatus === 'unopenable') {
      list = list.filter(v => v.isLinkUnopenable);
    } else if (auditFilterStatus === 'wrong_author') {
      list = list.filter(v => v.isAuthorMismatch);
    } else if (auditFilterStatus === 'pending') {
      list = list.filter(v => v.approval.toLowerCase() !== 'approved' && !v.isAnomali);
    } else if (auditFilterStatus === 'anomali') {
      list = list.filter(v => v.isAnomali);
    }

    if (auditSearch.trim()) {
      const q = auditSearch.toLowerCase().trim();
      list = list.filter(v => 
        v.creatorUsername?.toLowerCase().includes(q) ||
        v.creatorName?.toLowerCase().includes(q) ||
        v.link_video?.toLowerCase().includes(q) ||
        String(v.extractedUid).includes(q) ||
        String(v.picAssist).toLowerCase().includes(q) ||
        String(v.verifiedAuthorUsername || '').toLowerCase().includes(q) ||
        String(v.urlAuthorUsername || '').toLowerCase().includes(q)
      );
    }

    return list;
  }, [historyVideos, auditFilterStatus, auditSearch]);

  const auditSummaryStats = React.useMemo(() => {
    const total = historyVideos.length;
    const unopenable = historyVideos.filter(v => v.isLinkUnopenable).length;
    const wrongAuthor = historyVideos.filter(v => v.isAuthorMismatch).length;
    const anomali = historyVideos.filter(v => v.isAnomali).length;
    const nonAnomali = historyVideos.filter(v => !v.isAnomali);
    const connected = nonAnomali.filter(v => v.isConnected).length;
    const unconnected = nonAnomali.filter(v => !v.isConnected).length;
    const pending = nonAnomali.filter(v => v.approval.toLowerCase() !== 'approved').length;
    return { total, connected, unconnected, unopenable, wrongAuthor, pending, anomali };
  }, [historyVideos]);

  // Target sinkronisasi metrik publik untuk video yang BELUM terkoneksi data resmi TikTok (`organic_videos`)
  const syncPublicTargets = React.useMemo(() => {
    const sourceVids = localVideos.length > 0
      ? localVideos
      : (initialVideos && initialVideos.length > 0 ? initialVideos : listingData.flatMap(c => c.videos || []));

    const ccStatsMap = new Map<number, any[]>();
    const ccUsernameMap = new Map<number, string>();
    const addCcMeta = (list: any[]) => {
      if (!Array.isArray(list)) return;
      for (const c of list) {
        if (c?.id && !ccStatsMap.has(c.id)) {
          ccStatsMap.set(c.id, c._videoStats || []);
        }
        if (c?.id && c?.creators?.username && !ccUsernameMap.has(c.id)) {
          ccUsernameMap.set(c.id, String(c.creators.username).toLowerCase());
        }
      }
    };
    addCcMeta(listingData);
    addCcMeta(initialListingData);

    const seenDbIds = new Set<number>();
    const unscrapedTargets: Array<{ videoDbId: number; username: string; linkUrl: string; contentUid: string | null }> = [];
    const allUnconnectedTargets: Array<{ videoDbId: number; username: string; linkUrl: string; contentUid: string | null }> = [];

    for (const v of sourceVids) {
      if (typeof v?.id !== 'number' || seenDbIds.has(v.id)) continue;
      const linkUrl = v?.link_video ? String(v.link_video).trim() : '';
      if (!linkUrl || !linkUrl.includes('tiktok.com') || linkUrl.includes('/photo/')) continue;

      seenDbIds.add(v.id);
      const cUid = v.content_uid ? String(v.content_uid).replace(/^video_/, '').trim() : '';
      const linkMatch = linkUrl.match(/video\/(\d+)/);
      const parsedUid = linkMatch ? linkMatch[1] : '';
      const resolvedUid = cUid || parsedUid;

      const vStats = ccStatsMap.get(v.campaign_creator_id) || [];
      const resolved = resolveVideoDisplayMetrics(v, vStats, resolvedUid);
      if (resolved.isOfficialOrganic) continue;

      const urlUserMatch = linkUrl.match(/@([a-zA-Z0-9_.-]+)/);
      const username = ccUsernameMap.get(v.campaign_creator_id) || (urlUserMatch?.[1]?.toLowerCase() ?? '-');

      const item = {
        videoDbId: v.id,
        username,
        linkUrl,
        contentUid: resolvedUid || null
      };
      allUnconnectedTargets.push(item);
      if (!v.scraped_at || !v.scraped_post_time || !v.scraped_anchor_checked_at) {
        unscrapedTargets.push(item);
      }
    }

    return { unscrapedTargets, allUnconnectedTargets };
  }, [localVideos, initialVideos, listingData, initialListingData]);

  const formatWibTimeNow = () =>
    new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

  const formatSyncLogReportText = (mode: 'all' | 'failed') => {
    const campName = campaign?.nama || `Campaign #${campaignId}`;
    const filtered = mode === 'failed'
      ? syncLogs.filter(l => l.status === 'failed')
      : syncLogs;
    const header = [
      `=== LOG SYNC METRIK PUBLIK ===`,
      `Campaign : ${campName} (ID: ${campaignId})`,
      `Mode Log : ${mode === 'failed' ? 'HANYA GAGAL' : 'SEMUA'}`,
      syncPublicSummary
        ? `Waktu    : ${syncPublicSummary.startedAt} s/d ${syncPublicSummary.finishedAt} WIB`
        : `Waktu    : ${formatWibTimeNow()} WIB (sedang berjalan)`,
      syncPublicSummary
        ? `Ringkasan: Target=${syncPublicSummary.totalTarget} | Berhasil=${syncPublicSummary.updated} | Dilewati=${syncPublicSummary.skipped} | Gagal=${syncPublicSummary.failed}${syncPublicSummary.stoppedEarly ? ' (Dihentikan manual)' : ''}`
        : `Progress : ${syncPublicProgress.current}/${syncPublicProgress.total} | Berhasil=${syncPublicProgress.updated} | Dilewati=${syncPublicProgress.skipped} | Gagal=${syncPublicProgress.failed}`,
      `Jumlah Baris Log: ${filtered.length}`,
      `----------------------------------------`,
    ];

    const lines = filtered.map((l, idx) => {
      const tag = l.status === 'success'
        ? 'BERHASIL'
        : l.status === 'failed'
          ? 'GAGAL'
          : l.status === 'skipped'
            ? 'DILEWATI'
            : 'MENYIMPAN';
      const srcStr = l.source ? ` | via=${l.source}` : '';
      return [
        `${idx + 1}. [${tag}] @${l.username} | dbId=${l.videoDbId} | uid=${l.contentUid || '-'}${srcStr} | ${l.timestamp}`,
        `   Link  : ${l.linkUrl}`,
        `   Detail: ${l.reason}`
      ].join('\n');
    });

    return [...header, ...lines].join('\n');
  };

  const handleCopySyncLogs = async (mode: 'all' | 'failed') => {
    const text = formatSyncLogReportText(mode);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSyncLog(mode);
      setTimeout(() => setCopiedSyncLog(null), 2500);
    } catch {
      prompt('Salin log sync di bawah ini:', text);
    }
  };

  const handleSyncPublicMetrics = async (mode: 'missing' | 'all') => {
    if (isSyncingPublic || !hasAccess) return;
    const targets = mode === 'missing'
      ? syncPublicTargets.unscrapedTargets
      : syncPublicTargets.allUnconnectedTargets;

    if (targets.length === 0) return;

    const confirmMsg = mode === 'missing'
      ? `Tarik views, likes, komen, share, durasi & tanggal post publik untuk ${targets.length} video yang belum punya metrik publik?\n\nVideo yang sudah terkoneksi TikTok resmi tidak akan diubah.`
      : `Perbarui metrik publik (views, likes, komen, share, durasi & tanggal post) untuk semua ${targets.length} video yang belum terkoneksi TikTok resmi?`;

    const confirmed = await confirm({
      title: 'Sync Metrik Publik TikTok',
      message: confirmMsg,
      confirmLabel: 'Mulai Sync',
      cancelLabel: 'Batal',
    });
    if (!confirmed) return;

    const startedAt = formatWibTimeNow();
    syncStopRef.current = false;
    setIsSyncingPublic(true);
    setSyncPublicSummary(null);
    setSyncLogs([]);
    setSyncLogFilter('all');
    setSyncPublicProgress({
      current: 0,
      total: targets.length,
      updated: 0,
      skipped: 0,
      failed: 0,
      currentLabel: 'Memulai sinkronisasi metrik publik...'
    });

    const BATCH_SIZE = 3;
    const BASE_DELAY_MS = 450;
    const MAX_DELAY_MS = 10000;
    let currentDelay = BASE_DELAY_MS;
    let cleanChunks = 0;

    let totalUpdated = 0;
    let totalSkipped = 0;
    let totalFailed = 0;

    type PendingMetricUpdate = {
      logId: string;
      videoDbId: number;
      contentUid?: string | null;
      authorUid?: string | null;
      authorUsername?: string | null;
      scrapedViews: number;
      scrapedLikes: number;
      scrapedComments: number;
      scrapedShares: number;
      scrapedCollectCount?: number;
      scrapedDuration?: string | null;
      scrapedPostTime?: string | null;
      anchorChecked?: boolean;
      anchorProducts?: AnchorProductItem[] | null;
    };
    let pendingUpdates: PendingMetricUpdate[] = [];
    let pendingUnavailable: Array<{ videoId: number; contentUid?: string | null; reason: string }> = [];
    const collectedVpsLogs: Array<{ id: string; timestamp?: string; status: string; username?: string; reason: string }> = [];

    const flushPendingUnavailable = async () => {
      if (pendingUnavailable.length === 0) return;
      const batch = [...pendingUnavailable];
      pendingUnavailable = [];
      try {
        await markVideosUnavailableAction(campaignId, batch);
      } catch (err) {
        console.warn('Gagal menandai video unavailable:', err);
      }
    };

    const appendSyncLogs = (entries: Array<{
      id: string;
      timestamp: string;
      videoDbId: number;
      username: string;
      contentUid: string | null;
      linkUrl: string;
      status: 'pending_save' | 'success' | 'skipped' | 'failed';
      source?: string | null;
      reason: string;
    }>) => {
      if (entries.length === 0) return;
      for (const e of entries) {
        collectedVpsLogs.push({ id: e.id, timestamp: e.timestamp, status: e.status, username: e.username, reason: e.reason });
      }
      setSyncLogs(prev => [...prev, ...entries]);
    };

    const flushPendingUpdates = async () => {
      if (pendingUpdates.length === 0) return;
      const batchToSave = [...pendingUpdates];
      pendingUpdates = [];
      const batchLogIds = new Set(batchToSave.map(b => b.logId));

      try {
        const res = await updateExistingVideosScrapedMetricsAction(
          campaignId,
          batchToSave.map(({ logId: _logId, ...payload }) => payload)
        );
        if (res.success) {
          totalUpdated += res.updatedCount;
          totalSkipped += Number(res.skippedConnectedCount || 0);

          const skippedIdSet = new Set<number>(Array.isArray((res as any).skippedVideoIds) ? (res as any).skippedVideoIds : []);
          const renamedMap = new Map<number, { oldUsername: string; newUsername: string; tiktokUid: string }>(
            Array.isArray((res as any).renamedCreators)
              ? (res as any).renamedCreators.map((r: any) => [Number(r.videoDbId), r])
              : []
          );
          const authorWarnMap = new Map<number, string>(
            Array.isArray((res as any).authorWarnings)
              ? (res as any).authorWarnings.map((w: any) => [Number(w.videoDbId), String(w.message)])
              : []
          );

          for (const b of batchToSave) {
            const cEntry = collectedVpsLogs.find((x) => x.id === b.logId);
            if (!cEntry) continue;
            if (skippedIdSet.has(b.videoDbId)) {
              cEntry.status = 'skipped';
              cEntry.reason = 'Dilewati saat simpan DB: video sudah terkoneksi laporan resmi TikTok (organic_videos)';
            } else {
              const renamed = renamedMap.get(b.videoDbId);
              const authorWarn = authorWarnMap.get(b.videoDbId);
              const extraNote = renamed
                ? ` | 🔁 RENAME @${renamed.oldUsername} → @${renamed.newUsername}`
                : authorWarn
                  ? ` | ⚠️ ${authorWarn}`
                  : '';
              cEntry.status = 'success';
              cEntry.reason = `${cEntry.reason.replace(' (menunggu simpan DB)', '')} -> Tersimpan ke DB${extraNote}`;
            }
          }

          setSyncLogs(prev => prev.map(entry => {
            if (!batchLogIds.has(entry.id)) return entry;
            if (skippedIdSet.has(entry.videoDbId)) {
              return {
                ...entry,
                status: 'skipped',
                reason: 'Dilewati saat simpan DB: video sudah terkoneksi laporan resmi TikTok (organic_videos)'
              };
            }
            const renamed = renamedMap.get(entry.videoDbId);
            const authorWarn = authorWarnMap.get(entry.videoDbId);
            const extraNote = renamed
              ? ` | 🔁 RENAME @${renamed.oldUsername} → @${renamed.newUsername}`
              : authorWarn
                ? ` | ⚠️ ${authorWarn}`
                : '';
            return {
              ...entry,
              status: 'success',
              reason: `${entry.reason.replace(' (menunggu simpan DB)', '')} -> Tersimpan ke DB${extraNote}`
            };
          }));

          // Optimistic patch ke state localVideos supaya angka langsung terlihat bertambah di tabel
          const patchMap = new Map(
            batchToSave
              .filter(u => !skippedIdSet.has(u.videoDbId))
              .map(u => [u.videoDbId, u])
          );
          const nowIso = new Date().toISOString();
          setLocalVideos((prev: any[]) => prev.map((v: any) => {
            const patch = patchMap.get(v.id);
            if (!patch) return v;
            return {
              ...v,
              content_uid: v.content_uid || patch.contentUid || v.content_uid,
              scraped_views: patch.scrapedViews,
              scraped_likes: patch.scrapedLikes,
              scraped_comments: patch.scrapedComments,
              scraped_shares: patch.scrapedShares,
              scraped_collect_count: Math.max(Number(patch.scrapedCollectCount || 0), Number(v.scraped_collect_count || 0)),
              scraped_duration: patch.scrapedDuration ?? v.scraped_duration,
              scraped_post_time: patch.scrapedPostTime ?? v.scraped_post_time,
              scraped_author_username: patch.authorUsername || v.scraped_author_username,
              scraped_author_uid: patch.authorUid || v.scraped_author_uid,
              scraped_anchor_products: patch.anchorChecked ? (patch.anchorProducts ?? []) : v.scraped_anchor_products,
              scraped_anchor_checked_at: patch.anchorChecked ? nowIso : v.scraped_anchor_checked_at,
              scraped_at: nowIso
            };
          }));
        } else {
          totalFailed += batchToSave.length;
          const dbErr = res.error || 'Gagal menyimpan batch ke database';
          for (const b of batchToSave) {
            const cEntry = collectedVpsLogs.find((x) => x.id === b.logId);
            if (!cEntry) continue;
            cEntry.status = 'failed';
            cEntry.reason = `${cEntry.reason.replace(' (menunggu simpan DB)', '')} | Gagal simpan DB: ${dbErr}`;
          }

          setSyncLogs(prev => prev.map(entry => {
            if (!batchLogIds.has(entry.id)) return entry;
            return {
              ...entry,
              status: 'failed',
              reason: `${entry.reason.replace(' (menunggu simpan DB)', '')} | Gagal simpan DB: ${dbErr}`
            };
          }));
        }
      } catch (err: any) {
        totalFailed += batchToSave.length;
        const rawErr = err?.message || 'Gagal memanggil server action simpan DB';
        const friendlyErr = /server action/i.test(rawErr)
          ? 'Versi halaman di browser kedaluwarsa setelah update server. Silakan hard refresh (Ctrl+F5) lalu jalankan ulang Sync.'
          : rawErr;
        setSyncLogs(prev => prev.map(entry => {
          if (!batchLogIds.has(entry.id)) return entry;
          return {
            ...entry,
            status: 'failed',
            reason: `${entry.reason.replace(' (menunggu simpan DB)', '')} | Error simpan DB: ${friendlyErr}`
          };
        }));
      }
    };

    try {
      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        if (syncStopRef.current) break;

        const chunk = targets.slice(i, i + BATCH_SIZE);
        let chunkHadRateLimit = false;
        const chunkLogs: Array<{
          id: string;
          timestamp: string;
          videoDbId: number;
          username: string;
          contentUid: string | null;
          linkUrl: string;
          status: 'pending_save' | 'success' | 'skipped' | 'failed';
          source?: string | null;
          reason: string;
        }> = [];

        await Promise.all(
          chunk.map(async (target) => {
            if (syncStopRef.current) return;
            const logId = `${target.videoDbId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            const ts = formatWibTimeNow();
            const invalidReason = detectInvalidTikTokVideoId(target.contentUid);
            if (invalidReason) {
              totalFailed += 1;
              pendingUnavailable.push({ videoId: target.videoDbId, contentUid: target.contentUid, reason: invalidReason });
              setPublicUnreachableMap(prev => ({ ...prev, [target.videoDbId]: invalidReason }));
              chunkLogs.push({
                id: logId,
                timestamp: ts,
                videoDbId: target.videoDbId,
                username: target.username,
                contentUid: target.contentUid,
                linkUrl: target.linkUrl,
                status: 'failed',
                source: 'validator',
                reason: `Link tidak bisa dibuka: ${invalidReason}`
              });
              return;
            }
            try {
              const res = await fetch('/api/expand-tiktok', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: target.linkUrl, fetchMetrics: true })
              });
              const data = await res.json().catch(() => null);
              if (res.status === 429 || res.status === 504 || data?.rateLimited) {
                chunkHadRateLimit = true;
              }
              if (!res.ok || !data?.metrics) {
                totalFailed += 1;
                const isTransient = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504 || Boolean(data?.rateLimited);
                const reasonText = !res.ok
                  ? `HTTP ${res.status}: ${data?.error || 'Respons server gagal'}`
                  : (data?.metricsError || data?.error || 'Video tidak ditemukan / private / link tidak bisa dibuka');
                if (!isTransient) {
                  pendingUnavailable.push({ videoId: target.videoDbId, contentUid: target.contentUid, reason: reasonText });
                  setPublicUnreachableMap(prev => ({ ...prev, [target.videoDbId]: reasonText }));
                }
                chunkLogs.push({
                  id: logId,
                  timestamp: ts,
                  videoDbId: target.videoDbId,
                  username: target.username,
                  contentUid: target.contentUid,
                  linkUrl: target.linkUrl,
                  status: 'failed',
                  source: data?.metricsSource || null,
                  reason: reasonText
                });
                return;
              }
              const m = data.metrics;
              const expandedUidMatch = data.expandedUrl ? String(data.expandedUrl).match(/video\/(\d+)/) : null;
              const finalUid = target.contentUid || expandedUidMatch?.[1] || null;
              const postStr = m.postTime
                ? new Date(m.postTime).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })
                : 'Tgl kosong';

              const anchorProducts: AnchorProductItem[] = Array.isArray(m.anchorProducts)
                ? m.anchorProducts
                    .filter((a: any) => a && a.id)
                    .map((a: any) => ({ id: String(a.id).trim(), title: String(a.title || a.id).trim() }))
                : [];
              const anchorChecked = Boolean(m.anchorChecked);
              const campSkuSetLog = new Set<string>(
                (skus || [])
                  .filter((s: any) => s.campaign_id === campaignId && s.product_id)
                  .map((s: any) => String(s.product_id).trim())
              );
              let anchorLogText = '';
              if (anchorChecked) {
                if (anchorProducts.length === 0) {
                  anchorLogText = ' | Keranjang: KOSONG';
                } else if (campSkuSetLog.size > 0) {
                  const matchedCnt = anchorProducts.filter(a => campSkuSetLog.has(a.id)).length;
                  if (matchedCnt > 0) {
                    anchorLogText = ` | Keranjang: COCOK (${matchedCnt}/${anchorProducts.length})`;
                  } else {
                    anchorLogText = ` | SALAH PRODUK: ${anchorProducts.map(a => a.title).slice(0, 2).join(', ')}`;
                  }
                } else {
                  anchorLogText = ` | Keranjang: ${anchorProducts.length} produk`;
                }
              }

              pendingUpdates.push({
                logId,
                videoDbId: target.videoDbId,
                contentUid: finalUid,
                authorUid: m.authorUid || null,
                authorUsername: m.username || null,
                scrapedViews: Number(m.views || 0),
                scrapedLikes: Number(m.likes || 0),
                scrapedComments: Number(m.comments || 0),
                scrapedShares: Number(m.shares || 0),
                scrapedCollectCount: Number(m.collectCount || 0),
                scrapedDuration: m.durationStr || null,
                scrapedPostTime: m.postTime || null,
                anchorChecked,
                anchorProducts: anchorChecked ? anchorProducts : null
              });
              chunkLogs.push({
                id: logId,
                timestamp: ts,
                videoDbId: target.videoDbId,
                username: target.username,
                contentUid: finalUid,
                linkUrl: target.linkUrl,
                status: 'pending_save',
                source: data.metricsSource || 'tiktok',
                reason: `Views ${Number(m.views || 0).toLocaleString('id-ID')} | Likes ${Number(m.likes || 0).toLocaleString('id-ID')} | Komen ${Number(m.comments || 0).toLocaleString('id-ID')} | Share ${Number(m.shares || 0).toLocaleString('id-ID')}${m.durationStr ? ` | Durasi ${m.durationStr}` : ''} | Post ${postStr}${anchorLogText} (menunggu simpan DB)`
              });
            } catch (err: any) {
              totalFailed += 1;
              chunkLogs.push({
                id: logId,
                timestamp: ts,
                videoDbId: target.videoDbId,
                username: target.username,
                contentUid: target.contentUid,
                linkUrl: target.linkUrl,
                status: 'failed',
                reason: `Network/Fetch error: ${err?.message || 'Gagal menghubungi API /api/expand-tiktok'}`
              });
            }
          })
        );

        appendSyncLogs(chunkLogs);

        if (chunkHadRateLimit) {
          cleanChunks = 0;
          currentDelay = Math.min(currentDelay * 2, MAX_DELAY_MS);
        } else {
          cleanChunks++;
          if (cleanChunks >= 3 && currentDelay > BASE_DELAY_MS) {
            currentDelay = BASE_DELAY_MS;
            cleanChunks = 0;
          }
        }

        const processedSoFar = Math.min(i + BATCH_SIZE, targets.length);
        // Langsung commit tiap chunk yang berhasil supaya status log langsung berubah menjadi BERHASIL (Tersimpan ke DB)
        if (pendingUpdates.length > 0) {
          await flushPendingUpdates();
        }
        if (pendingUnavailable.length >= 10) {
          await flushPendingUnavailable();
        }

        setSyncPublicProgress({
          current: processedSoFar,
          total: targets.length,
          updated: totalUpdated,
          skipped: totalSkipped,
          failed: totalFailed,
          currentLabel: chunkHadRateLimit
            ? `TikTok membatasi request, jeda dinaikkan ke ${Math.round(currentDelay / 1000)} dtk...`
            : `Mengambil metrik publik (${processedSoFar}/${targets.length})...`
        });

        if (i + BATCH_SIZE < targets.length && !syncStopRef.current) {
          await new Promise(resolve => setTimeout(resolve, currentDelay));
        }
      }

      await flushPendingUpdates();
      await flushPendingUnavailable();
      if (totalFailed > 0) {
        loadAiSyncStatus();
      }
      toast.info(`Sync Metrik Publik selesai: ${totalUpdated} berhasil, ${totalFailed} tidak bisa dibuka/gagal.`);
    } finally {
      const stoppedEarly = syncStopRef.current;
      const finishedAt = formatWibTimeNow();
      setIsSyncingPublic(false);
      setSyncPublicSummary({
        stoppedEarly,
        totalTarget: targets.length,
        updated: totalUpdated,
        skipped: totalSkipped,
        failed: totalFailed,
        startedAt,
        finishedAt
      });
      if (totalFailed > 0) {
        setSyncLogOpen(true);
      }
      // Catat ringkasan & log ke /activity-log (Monitor VPS terpusat)
      recordPublicMetricsSyncLogAction({
        campaignId,
        campaignName: campaign?.nama || `Campaign #${campaignId}`,
        totalTarget: targets.length,
        updated: totalUpdated,
        skipped: totalSkipped,
        failed: totalFailed,
        stoppedEarly,
        logs: collectedVpsLogs.map((l) => ({
          timestamp: l.timestamp,
          status: l.status,
          username: l.username,
          reason: l.reason,
        })),
      }).catch(() => {});
      await fetchApprovedCreators(0, true);
    }
  };

  const AUDIT_PAGE_SIZE = 20;
  const paginatedAuditVideos = filteredAuditVideos.slice(auditPage * AUDIT_PAGE_SIZE, (auditPage + 1) * AUDIT_PAGE_SIZE);
  const totalAuditPages = Math.max(1, Math.ceil(filteredAuditVideos.length / AUDIT_PAGE_SIZE));

  return (
    <>
      <div className="space-y-[24px]">
      <div className="flex justify-between items-center mb-[24px] gap-[16px] flex-wrap">
        <div>
          <h2 className="text-[20px] font-bold">Video & VT</h2>
          <p className="text-[13px] text-text-soft">Kelola konsep, link video, dan approval VT untuk kreator yang di-approve.</p>
          <div className="mt-[12px] bg-blue-50/80 border border-blue-200/80 p-[12px] rounded-[8px] text-[12px] text-blue-800 flex gap-[10px] items-start max-w-3xl">
            <span className="text-[16px] leading-none mt-0.5">💡</span>
            <div>
              <strong className="text-blue-900">Penting: Format Link Video TikTok</strong><br/>
              Agar performa (GMV) video dapat ditarik secara otomatis oleh sistem, <strong>wajib</strong> memasukkan link TikTok versi panjang yang mengandung <i>username</i> dan <i>ID Video</i>.<br/>
              <div className="mt-2 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-green-600 font-bold">✅ BENAR</span>
                  <code className="bg-white px-2 py-0.5 rounded border border-blue-100 text-blue-900 text-[11px] font-mono">https://www.tiktok.com/@username/video/1234567890</code>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-red-600 font-bold">❌ SALAH</span>
                  <code className="bg-white px-2 py-0.5 rounded border border-red-100 text-red-900 text-[11px] font-mono">https://vt.tiktok.com/ZSxxxx/</code>
                  <span className="text-blue-700 italic text-[11px] ml-1">(link dari tombol "Copy Link" di HP tidak akan terbaca sistem)</span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div>
          <div className="flex flex-col gap-4 bg-slate-50 p-4 border border-line rounded-lg">
              <div className="flex justify-between items-start gap-4">
                <div className="flex bg-white rounded-md border border-slate-200 overflow-hidden w-fit h-fit">
                   <button 
                     onClick={() => setViewMode('creator')}
                     className={`px-4 py-2 text-sm font-semibold transition-colors ${viewMode === 'creator' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50'}`}
                   >
                     Tampilan: Per Kreator
                   </button>
                   <div className="w-[1px] bg-slate-200"></div>
                   <button 
                     onClick={() => setViewMode('video')}
                     className={`px-4 py-2 text-sm font-semibold transition-colors ${viewMode === 'video' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50'}`}
                   >
                     Tampilan: Semua Video
                   </button>
                     <div className="w-[1px] bg-slate-200"></div>
                     <button 
                       onClick={() => setViewMode('date')}
                       className={`px-4 py-2 text-sm font-semibold transition-colors ${viewMode === 'date' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50'}`}
                     >
                       Tampilan: Per Tanggal
                     </button>
                   <div className="w-[1px] bg-slate-200"></div>
                   <button 
                     onClick={() => setViewMode('draft')}
                     className={`px-4 py-2 text-sm font-semibold transition-colors flex items-center gap-1.5 ${viewMode === 'draft' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50'}`}
                   >
                     <Film className="w-4 h-4" />
                     Draft Video
                     {draftSummaryMetrics.readyForReview > 0 && (
                       <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 ml-1">
                         {draftSummaryMetrics.readyForReview}
                       </span>
                     )}
                   </button>
                    <div className="w-[1px] bg-slate-200"></div>
                    <button 
                      onClick={() => {
                        setViewMode('audit');
                        setSelectedHistoryIds(new Set());
                      }}
                      className={`px-4 py-2 text-sm font-semibold transition-colors flex items-center gap-1.5 ${viewMode === 'audit' ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50'}`}
                    >
                      <History className="w-4 h-4" />
                      Riwayat & Audit Import
                      {auditSummaryStats.unopenable > 0 ? (
                        <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 ml-1 flex items-center gap-1" title={`${auditSummaryStats.unopenable} link video tidak bisa dibuka di TikTok`}>
                          <AlertCircle className="w-3 h-3 text-rose-600 inline" />
                          {auditSummaryStats.unopenable}
                        </span>
                      ) : auditSummaryStats.anomali > 0 ? (
                        <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 ml-1 flex items-center gap-1" title={`${auditSummaryStats.anomali} video di luar periode campaign`}>
                          <AlertTriangle className="w-3 h-3 text-amber-600 inline" />
                          {auditSummaryStats.anomali}
                        </span>
                      ) : auditSummaryStats.unconnected > 0 ? (
                        <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 ml-1" title={`${auditSummaryStats.unconnected} video belum terkoneksi data TikTok`}>
                          {auditSummaryStats.unconnected}
                        </span>
                      ) : null}
                    </button>
                 </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  <button 
                    onClick={handleManualRefresh} 
                    disabled={isLoading || isSyncingPublic} 
                    className="btn bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center gap-2 whitespace-nowrap h-fit"
                    title="Muat ulang data terbaru"
                  >
                    <RotateCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-primary' : ''}`} />
                    <span className="hidden sm:inline">Refresh</span>
                  </button>
                      <button
                        type="button"
                        onClick={handleCopyShortfallWa}
                        className="btn bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100 flex items-center gap-1.5 whitespace-nowrap h-fit text-xs font-semibold"
                        title="Salin daftar Username + No WA kreator yang masih kurang VT (siap paste ke Mini-Excel WA Extension)"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>{copiedShortfallLabel || 'Salin WA Kurang VT'}</span>
                      </button>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        if (viewMode === 'draft') {
                          handleExport();
                        } else {
                          setShowExportMenu(prev => !prev);
                        }
                      }}
                      disabled={isExporting}
                      className="btn bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center gap-2 whitespace-nowrap h-fit"
                    >
                      {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                      <span>Export</span>
                      {viewMode !== 'draft' && <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
                    </button>
                    {showExportMenu && viewMode !== 'draft' && (
                      <>
                        <div className="fixed inset-0 z-30" onClick={() => setShowExportMenu(false)} />
                        <div className="absolute right-0 mt-1.5 w-64 bg-white border border-slate-200 rounded-xl shadow-lg z-40 py-1.5 text-left">
                          <button
                            type="button"
                            onClick={handleExportPerCreator}
                            className="w-full px-3.5 py-2.5 text-left hover:bg-indigo-50 transition-colors flex flex-col gap-0.5 cursor-pointer"
                          >
                            <span className="text-xs font-bold text-slate-800">👥 Export Per Kreator (Cek SOW VT)</span>
                            <span className="text-[11px] text-slate-500">1 baris = 1 kreator, kolom VT 1..N melebar + kolom Kekurangan VT</span>
                          </button>
                          <div className="border-t border-slate-100 my-1" />
                          <button
                            type="button"
                            onClick={handleExport}
                            className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 transition-colors flex flex-col gap-0.5 cursor-pointer"
                          >
                            <span className="text-xs font-bold text-slate-800">🎬 Export Per Video</span>
                            <span className="text-[11px] text-slate-500">1 baris = 1 video (Views, Likes, RPM, GMV)</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                  {hasAccess && syncPublicTargets.allUnconnectedTargets.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        handleSyncPublicMetrics(
                          syncPublicTargets.unscrapedTargets.length > 0 ? 'missing' : 'all'
                        )
                      }
                      disabled={isSyncingPublic || isLoading}
                      className="btn bg-cyan-50 border border-cyan-200 text-cyan-800 hover:bg-cyan-100 disabled:opacity-50 flex items-center gap-2 whitespace-nowrap h-fit font-semibold"
                      title="Ambil views, likes, komen, share & tanggal post dari TikTok publik untuk video yang belum terkoneksi laporan TikTok resmi"
                    >
                      {isSyncingPublic ? (
                        <Loader2 className="w-4 h-4 animate-spin text-cyan-700" />
                      ) : (
                        <Sparkles className="w-4 h-4 text-cyan-600" />
                      )}
                      <span>
                        {syncPublicTargets.unscrapedTargets.length > 0
                          ? `Sync Metrik Publik (${syncPublicTargets.unscrapedTargets.length})`
                          : `Refresh Metrik Publik (${syncPublicTargets.allUnconnectedTargets.length})`}
                      </span>
                    </button>
                  )}
                  {hasAccess && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (aiSyncStarting || aiSyncStatus?.isRunning) return;
                        setAiSyncStarting(true);
                        try {
                          const r = await startCampaignVideoAiSyncAction(campaignId, 'sync_missing');
                          if (!r.started) alert(r.message);
                          await loadAiSyncStatus();
                        } catch (err: any) {
                          alert(err?.message || 'Gagal memulai Sync AI Konsep');
                        } finally {
                          setAiSyncStarting(false);
                        }
                      }}
                      disabled={aiSyncStarting || aiSyncStatus?.isRunning || isLoading || (aiSyncStatus?.summary?.pendingCount === 0)}
                      className="btn bg-violet-50 border border-violet-200 text-violet-800 hover:bg-violet-100 disabled:opacity-50 flex items-center gap-2 whitespace-nowrap h-fit font-semibold"
                      title="Analisis video (visual, audio, teks layar & produk) lalu auto-fill Top 1 konsep berdasarkan prioritas GMV tertinggi lalu Views tertinggi"
                    >
                      {aiSyncStarting || aiSyncStatus?.isRunning ? (
                        <Loader2 className="w-4 h-4 animate-spin text-violet-700" />
                      ) : (
                        <Sparkles className="w-4 h-4 text-violet-600" />
                      )}
                      <span>
                        {aiSyncStatus?.isRunning
                          ? `Sync AI (${aiSyncStatus.latestJob?.processed_count || 0}/${aiSyncStatus.latestJob?.total_count || 0})`
                          : `Sync AI Konsep (${aiSyncStatus?.summary?.pendingCount ?? '...'})`}
                      </span>
                    </button>
                  )}
                  {hasAccess && !aiSyncStatus?.isRunning && (aiSyncStatus?.summary?.pendingFilledCount || 0) > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (aiSyncStarting) return;
                        setAiSyncStarting(true);
                        try {
                          const r = await startCampaignVideoAiSyncAction(campaignId, 'sync_filled');
                          if (!r.started) alert(r.message);
                          await loadAiSyncStatus();
                        } catch (err: any) {
                          alert(err?.message || 'Gagal memulai Sync AI video berkonsep');
                        } finally {
                          setAiSyncStarting(false);
                        }
                      }}
                      disabled={aiSyncStarting || isLoading}
                      className="btn bg-white border border-violet-200 text-violet-700 hover:bg-violet-50 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap h-fit text-xs font-semibold"
                      title="Opsional: Analisis video yang sudah punya konsep manual untuk melengkapi bank data transkrip & hook AI"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Sync Berkonsep ({aiSyncStatus?.summary?.pendingFilledCount})</span>
                    </button>
                  )}
                  {hasAccess && !aiSyncStatus?.isRunning && (aiSyncStatus?.summary?.analyzedCount || 0) > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (aiSyncStarting) return;
                        setAiSyncStarting(true);
                        try {
                          const r = await startCampaignVideoAiSyncAction(campaignId, 'reclassify');
                          if (!r.started) alert(r.message);
                          await loadAiSyncStatus();
                        } catch (err: any) {
                          alert(err?.message || 'Gagal menjalankan re-klasifikasi konsep AI');
                        } finally {
                          setAiSyncStarting(false);
                        }
                      }}
                      disabled={aiSyncStarting || isLoading}
                      className="btn bg-white border border-violet-200 text-violet-700 hover:bg-violet-50 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap h-fit text-xs font-semibold"
                      title="Klasifikasi ulang Top 3 konsep memakai data transkrip & visual yang sudah tersimpan (tanpa download ulang video)"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>Re-klasifikasi AI</span>
                    </button>
                  )}
                  {hasAccess && (
                    <Link href={`/campaigns/${campaignId}/video/import`} className="btn btn-primary flex items-center gap-2 whitespace-nowrap h-fit">
                       <Plus className="w-4 h-4" /> Bulk Import Link
                    </Link>
                  )}
                </div>
              </div>

              {aiSyncStatus?.isRunning && aiSyncStatus.latestJob && (
                <div className="bg-violet-50/90 border border-violet-200 rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-violet-900 min-w-0 flex-1">
                      <Loader2 className="w-4 h-4 animate-spin text-violet-600 shrink-0" />
                      <span className="truncate font-mono text-[11px]" title={aiSyncStatus.latestJob.current_step || ''}>
                        {aiSyncStatus.latestJob.current_step || 'AI sedang menganalisis video (prioritas GMV tertinggi → Views tertinggi)...'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-violet-800 font-semibold">
                        {aiSyncStatus.latestJob.processed_count}/{aiSyncStatus.latestJob.total_count}
                        {' '}({aiSyncStatus.latestJob.success_count} sukses, {aiSyncStatus.latestJob.failed_count} gagal)
                      </span>
                      {(() => {
                        const startedMs = aiSyncStatus.latestJob.started_at ? new Date(aiSyncStatus.latestJob.started_at).getTime() : 0;
                        const processed = aiSyncStatus.latestJob.processed_count || 0;
                        const remaining = Math.max(0, (aiSyncStatus.latestJob.total_count || 0) - processed);
                        if (!startedMs || isNaN(startedMs)) return null;
                        const elapsedSec = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
                        const fmt = (sec: number) => {
                          const h = Math.floor(sec / 3600);
                          const m = Math.floor((sec % 3600) / 60);
                          const s = sec % 60;
                          if (h > 0) return `${h}j ${m}m`;
                          if (m > 0) return `${m}m ${s}d`;
                          return `${s}d`;
                        };
                        const etaSec = processed > 0 ? Math.round((elapsedSec / processed) * remaining) : 0;
                        return (
                          <span className="font-mono text-[11px] text-violet-700 bg-violet-100/80 px-2 py-0.5 rounded">
                            Berjalan: {fmt(elapsedSec)}
                            {processed > 0 && remaining > 0 ? ` · ETA: ~${fmt(etaSec)}` : ''}
                          </span>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => setAiLogOpen((prev) => !prev)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white border border-violet-300 text-violet-800 hover:bg-violet-100 rounded-md transition-colors"
                      >
                        {aiLogOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        <span>Log ({aiSyncStatus.latestJob.activity_logs?.length || 0})</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await pauseCampaignVideoAiSyncAction(campaignId);
                          await loadAiSyncStatus();
                        }}
                        className="px-2.5 py-1 text-[11px] font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-md transition-colors"
                      >
                        Hentikan
                      </button>
                    </div>
                  </div>
                  <div className="w-full h-2 bg-violet-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-violet-600 transition-all duration-300"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round(
                            ((aiSyncStatus.latestJob.processed_count || 0) /
                              Math.max(1, aiSyncStatus.latestJob.total_count || 1)) *
                              100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                  {aiLogOpen && (
                    <div className="bg-slate-950 text-emerald-300 font-mono text-[11px] leading-[1.45] rounded-lg p-2.5 max-h-[205px] overflow-y-auto border border-slate-800 space-y-0.5">
                      {(aiSyncStatus.latestJob.activity_logs?.length || 0) === 0 ? (
                        <div className="text-slate-400 italic">Menunggu log aktivitas AI...</div>
                      ) : (
                        [...(aiSyncStatus.latestJob.activity_logs || [])].reverse().map((entry, idx) => (
                          <div key={idx} className="whitespace-pre-wrap break-words">
                            <span className="text-slate-500">[{entry.ts}]</span>{' '}
                            <span className={entry.line.includes('✗') ? 'text-rose-400' : entry.line.includes('✓') ? 'text-emerald-300' : 'text-sky-300'}>
                              {entry.line}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}

              {!aiSyncStatus?.isRunning && aiSyncStatus?.latestJob && (aiSyncStatus.latestJob.activity_logs?.length || 0) > 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 space-y-2">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 text-slate-700 min-w-0 flex-1">
                      <Sparkles className="w-3.5 h-3.5 text-violet-600 shrink-0" />
                      <span className="truncate font-mono text-[11px]" title={aiSyncStatus.latestJob.current_step || ''}>
                        {aiSyncStatus.latestJob.current_step || `Sync AI ${aiSyncStatus.latestJob.status}: ${aiSyncStatus.latestJob.success_count} sukses, ${aiSyncStatus.latestJob.failed_count} gagal`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAiLogOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-md transition-colors shrink-0"
                    >
                      {aiLogOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      <span>Log Terminal ({aiSyncStatus.latestJob.activity_logs.length})</span>
                    </button>
                  </div>
                  {aiLogOpen && (
                    <div className="bg-slate-950 text-emerald-300 font-mono text-[11px] leading-[1.45] rounded-lg p-2.5 max-h-[205px] overflow-y-auto border border-slate-800 space-y-0.5">
                      {[...aiSyncStatus.latestJob.activity_logs].reverse().map((entry, idx) => (
                        <div key={idx} className="whitespace-pre-wrap break-words">
                          <span className="text-slate-500">[{entry.ts}]</span>{' '}
                          <span className={entry.line.includes('✗') ? 'text-rose-400' : entry.line.includes('✓') ? 'text-emerald-300' : 'text-sky-300'}>
                            {entry.line}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {isSyncingPublic && (
                <div className="bg-cyan-50/90 border border-cyan-200 rounded-lg p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-semibold text-cyan-900">
                      <Loader2 className="w-4 h-4 animate-spin text-cyan-600" />
                      <span>{syncPublicProgress.currentLabel}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-cyan-800 font-semibold">
                        {syncPublicProgress.current}/{syncPublicProgress.total}
                      </span>
                      {syncLogs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSyncLogOpen(prev => !prev)}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-cyan-300 text-cyan-800 hover:bg-cyan-100 rounded-md transition-colors"
                        >
                          {syncLogOpen ? 'Sembunyikan Log' : `Lihat Log (${syncLogs.length})`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => { syncStopRef.current = true; }}
                        className="px-2.5 py-1 text-[11px] font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-md transition-colors"
                      >
                        Hentikan
                      </button>
                    </div>
                  </div>
                  <div className="w-full h-2 bg-cyan-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-cyan-600 transition-all duration-300"
                      style={{
                        width: `${syncPublicProgress.total > 0 ? Math.round((syncPublicProgress.current / syncPublicProgress.total) * 100) : 0}%`
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-cyan-800">
                    <span>Tersimpan: <strong>{syncPublicProgress.updated}</strong></span>
                    {syncPublicProgress.skipped > 0 && <span>Dilewati (sudah TikTok resmi): <strong>{syncPublicProgress.skipped}</strong></span>}
                    {syncPublicProgress.failed > 0 && <span className="text-rose-700">Gagal/Private/ID invalid: <strong>{syncPublicProgress.failed}</strong></span>}
                  </div>
                </div>
              )}

              {!isSyncingPublic && syncPublicSummary && (
                <div className={`border rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
                  syncPublicSummary.failed > 0
                    ? 'bg-amber-50/90 border-amber-200 text-amber-950'
                    : 'bg-emerald-50/90 border-emerald-200 text-emerald-900'
                }`}>
                  <div className="flex items-center gap-2">
                    {syncPublicSummary.failed > 0 ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    )}
                    <span>
                      {syncPublicSummary.stoppedEarly ? 'Sync metrik publik dihentikan: ' : 'Sync metrik publik selesai: '}
                      <strong>{syncPublicSummary.updated} berhasil</strong>
                      {syncPublicSummary.skipped > 0 ? `, ${syncPublicSummary.skipped} dilewati (TikTok resmi)` : ''}
                      {syncPublicSummary.failed > 0 ? `, ${syncPublicSummary.failed} gagal` : ''}
                      <span className="text-[11px] opacity-80 ml-1.5">({syncPublicSummary.startedAt}–{syncPublicSummary.finishedAt} WIB)</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {syncLogs.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleCopySyncLogs('all')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-md transition-colors"
                        >
                          {copiedSyncLog === 'all' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedSyncLog === 'all' ? 'Log Tersalin!' : 'Salin Log'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSyncLogOpen(prev => !prev)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-md transition-colors"
                        >
                          {syncLogOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          <span>{syncLogOpen ? 'Tutup Log' : `Detail Log (${syncLogs.length})`}</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setSyncPublicSummary(null);
                        setSyncLogOpen(false);
                      }}
                      className="p-1 text-slate-500 hover:bg-white/70 rounded"
                      title="Tutup notifikasi"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {syncLogOpen && syncLogs.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs">
                  <div className="px-3 py-2 bg-slate-100/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-slate-700 mr-1">Log Sync Metrik Publik:</span>
                      {(['all', 'failed', 'success', 'skipped'] as const).map(fKey => {
                        const cnt = fKey === 'all'
                          ? syncLogs.length
                          : syncLogs.filter(l => l.status === fKey).length;
                        const labelMap: Record<typeof fKey, string> = {
                          all: 'Semua',
                          failed: 'Gagal',
                          success: 'Berhasil',
                          skipped: 'Dilewati'
                        };
                        return (
                          <button
                            key={fKey}
                            type="button"
                            onClick={() => setSyncLogFilter(fKey)}
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors ${
                              syncLogFilter === fKey
                                ? fKey === 'failed'
                                  ? 'bg-rose-600 text-white'
                                  : fKey === 'success'
                                    ? 'bg-emerald-600 text-white'
                                    : fKey === 'skipped'
                                      ? 'bg-amber-600 text-white'
                                      : 'bg-indigo-600 text-white'
                                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            {labelMap[fKey]} ({cnt})
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {syncLogs.some(l => l.status === 'failed') && (
                        <button
                          type="button"
                          onClick={() => handleCopySyncLogs('failed')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 rounded transition-colors"
                        >
                          {copiedSyncLog === 'failed' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedSyncLog === 'failed' ? 'Tersalin!' : 'Salin yg Gagal'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleCopySyncLogs('all')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 rounded transition-colors"
                      >
                        {copiedSyncLog === 'all' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedSyncLog === 'all' ? 'Tersalin!' : 'Salin Semua Log'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSyncLogOpen(false)}
                        className="p-1 text-slate-500 hover:bg-slate-200 rounded"
                        title="Tutup Panel Log"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 text-[11px]">
                    {syncLogs
                      .filter(l => syncLogFilter === 'all' || l.status === syncLogFilter)
                      .map((entry, idx) => (
                        <div key={entry.id} className="px-3 py-2 flex flex-col gap-0.5 hover:bg-slate-50/80">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-slate-400 font-mono">#{idx + 1}</span>
                              {entry.status === 'success' && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                  BERHASIL
                                </span>
                              )}
                              {entry.status === 'failed' && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 font-bold text-[10px]">
                                  GAGAL
                                </span>
                              )}
                              {entry.status === 'skipped' && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold text-[10px]">
                                  DILEWATI
                                </span>
                              )}
                              {entry.status === 'pending_save' && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-bold text-[10px]">
                                  MENYIMPAN
                                </span>
                              )}
                              <span className="font-semibold text-slate-800">@{entry.username}</span>
                              <span className="text-slate-400 font-mono">dbId:{entry.videoDbId}</span>
                              {entry.contentUid && (
                                <span className="text-slate-400 font-mono">uid:{entry.contentUid}</span>
                              )}
                              {entry.source && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px]">
                                  via:{entry.source}
                                </span>
                              )}
                            </div>
                            <span className="text-slate-400 font-mono text-[10px]">{entry.timestamp}</span>
                          </div>
                          <a
                            href={entry.linkUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-indigo-600 hover:underline truncate font-mono text-[10px]"
                          >
                            {entry.linkUrl}
                          </a>
                          <div className={entry.status === 'failed' ? 'text-rose-700 font-medium' : entry.status === 'skipped' ? 'text-amber-700' : 'text-slate-600'}>
                            {entry.reason}
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* Filter Rentang Tanggal Posting (Paling Atas, Khusus Tampilan: Semua Video) */}
              {(viewMode === 'video' || viewMode === 'date') && (
                <div className="bg-white p-3.5 rounded-lg border border-indigo-100 shadow-xs flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                        <Calendar className="w-4 h-4 text-indigo-600" />
                        <span>Rentang Tanggal Posting:</span>
                      </div>
                      
                      {(postDateStart || postDateEnd) ? (
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          <span>
                            {postDateStart ? formatDateInputDisplay(postDateStart) : 'Awal'} — {postDateEnd ? formatDateInputDisplay(postDateEnd) : 'Sekarang'}
                          </span>
                          <button 
                            type="button"
                            onClick={handleResetDateFilter}
                            className="hover:bg-indigo-200/60 p-0.5 rounded-full transition-colors text-indigo-600 hover:text-indigo-900"
                            title="Reset ke All Time"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs font-medium text-slate-400 bg-slate-100 px-2.5 py-0.5 rounded-full border border-slate-200">
                          All Time (Semua Waktu)
                        </span>
                      )}
                    </div>

                    {/* Ringkasan metrik video pada rentang tanggal aktif */}
                    <div className="flex items-center gap-2 sm:gap-3 text-xs text-slate-600 flex-wrap">
                      <span className="bg-slate-50 px-2.5 py-1 rounded-md border border-slate-200">
                        Total Video: <strong className="text-slate-800">{processedVideosData.length}</strong>
                      </span>
                      <span className="bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200 text-emerald-800">
                        Total GMV: <strong>Rp {processedVideosData.reduce((acc, v) => acc + (v.vidGmv || 0), 0).toLocaleString('id-ID')}</strong>
                      </span>
                      <span className="bg-indigo-50 px-2.5 py-1 rounded-md border border-indigo-200 text-indigo-800">
                        Total Views: <strong>{processedVideosData.reduce((acc, v) => acc + (v.vidViews || 0), 0).toLocaleString('id-ID')}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Tombol Preset & Input Tanggal Kustom */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mr-1">Preset:</span>
                      <button
                        type="button"
                        onClick={() => handleApplyDatePreset('all')}
                        className={`px-2.5 py-1 text-xs rounded-md font-medium transition-colors ${datePreset === 'all' && !postDateStart && !postDateEnd ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                      >
                        Semua Waktu
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyDatePreset('3d')}
                        className={`px-2.5 py-1 text-xs rounded-md font-medium transition-colors ${datePreset === '3d' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                      >
                        3 Hari Terakhir
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyDatePreset('7d')}
                        className={`px-2.5 py-1 text-xs rounded-md font-medium transition-colors ${datePreset === '7d' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                      >
                        7 Hari (1 Minggu)
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyDatePreset('14d')}
                        className={`px-2.5 py-1 text-xs rounded-md font-medium transition-colors ${datePreset === '14d' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                      >
                        14 Hari
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyDatePreset('30d')}
                        className={`px-2.5 py-1 text-xs rounded-md font-medium transition-colors ${datePreset === '30d' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                      >
                        30 Hari
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyDatePreset('this_month')}
                        className={`px-2.5 py-1 text-xs rounded-md font-medium transition-colors ${datePreset === 'this_month' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                      >
                        Bulan Ini
                      </button>
                      {campaign?.start_date && (
                        <button
                          type="button"
                          onClick={() => handleApplyDatePreset('campaign_period')}
                          className={`px-2.5 py-1 text-xs rounded-md font-medium transition-colors ${datePreset === 'campaign_period' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                        >
                          Periode Campaign
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2 ml-auto flex-wrap">
                      <span className="text-xs text-slate-500 font-medium">Pilih Tanggal:</span>
                      <div className="flex items-center gap-1.5 bg-slate-50 p-1 rounded-md border border-slate-200">
                        <input
                          type="date"
                          className="px-2 py-1 bg-white border border-slate-300 rounded text-xs focus:ring-1 focus:ring-indigo-500 text-slate-700"
                          value={postDateStart}
                          onChange={(e) => {
                            setPostDateStart(e.target.value);
                            setDatePreset('custom');
                          }}
                          placeholder="Dari"
                          title="Tanggal Mulai Posting"
                        />
                        <span className="text-xs text-slate-400 font-medium">s/d</span>
                        <input
                          type="date"
                          className="px-2 py-1 bg-white border border-slate-300 rounded text-xs focus:ring-1 focus:ring-indigo-500 text-slate-700"
                          value={postDateEnd}
                          onChange={(e) => {
                            setPostDateEnd(e.target.value);
                            setDatePreset('custom');
                          }}
                          placeholder="Sampai"
                          title="Tanggal Akhir Posting"
                        />
                      </div>
                      {(postDateStart || postDateEnd) && (
                        <button
                          type="button"
                          onClick={handleResetDateFilter}
                          className="btn bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs py-1 px-2.5 h-auto flex items-center gap-1 font-medium"
                          title="Reset ke All Time"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Reset Tanggal</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-4 items-end">
                 <div className="space-y-2 flex-1 min-w-[200px]">
                    <label className="text-xs font-semibold text-text-soft">
                       {(viewMode === 'video' || viewMode === 'date') ? 'Pencarian Kreator / Link / UID' : 'Pencarian Kreator'}
                    </label>
                    <input 
                       type="text" 
                       placeholder={(viewMode === 'video' || viewMode === 'date') ? "Cari username, link tiktok, atau UID..." : "Cari username..."} 
                       className="input w-full"
                       value={searchQuery}
                       onChange={e => setSearchQuery(e.target.value)}
                    />
                 </div>

                 {viewMode === 'draft' ? (
                   <>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Status VT Approval</label>
                        <select className="select w-full" value={filterDraftApproval} onChange={e => setFilterDraftApproval(e.target.value as any)}>
                           <option value="all">Semua Status Approval</option>
                           <option value="pending">Pending (Menunggu Review)</option>
                           <option value="approved">Approved</option>
                           <option value="revisi">Revisi</option>
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Status Draft GDrive</label>
                        <select className="select w-full" value={filterDraftLink} onChange={e => setFilterDraftLink(e.target.value as any)}>
                           <option value="all">Semua Status Draft</option>
                           <option value="has_draft">Ada Link Draft</option>
                           <option value="no_draft">Belum Ada Draft</option>
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Upload TikTok (Final)</label>
                        <select className="select w-full" value={filterDraftTiktok} onChange={e => setFilterDraftTiktok(e.target.value as any)}>
                           <option value="all">Semua Status Final</option>
                           <option value="uploaded">Sudah Upload TikTok</option>
                           <option value="not_uploaded">Belum Upload TikTok</option>
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Filter Konsep</label>
                        <select className="select w-full max-w-[150px]" value={filterConcept} onChange={e => setFilterConcept(e.target.value)}>
                           <option value="">Semua Konsep</option>
                           {masterConcepts && masterConcepts.length > 0 ? (
                              [...masterConcepts]
                                .sort((a: any, b: any) => (Number(a.no_konsep) || 0) - (Number(b.no_konsep) || 0))
                                .map((c: any) => (
                                   <option key={c.id || c.no_konsep} value={getConceptOptionValue(c)}>
                                      {getConceptOptionLabel(c, skus)}
                                   </option>
                                ))
                           ) : (
                              Array.from({length: 20}, (_, i) => (
                                 <option key={i+1} value={`${i+1}`}>Konsep {i+1}</option>
                              ))
                           )}
                        </select>
                     </div>
                   </>
                 ) : (
                   <>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Status SOW</label>
                        <select className="select w-full" value={filterSow} onChange={e => setFilterSow(e.target.value)}>
                           <option value="all">Semua SOW</option>
                           <option value="done">Sudah Upload (Memenuhi Target)</option>
                           <option value="pending">Belum Upload / Kurang Target</option>
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Status Penjualan</label>
                        <select className="select w-full" value={filterSales} onChange={e => setFilterSales(e.target.value)}>
                           <option value="all">Semua Status</option>
                           <option value="pecah">Sudah Pecah Telur (GMV &gt; 0)</option>
                           <option value="nol">Belum Ada Penjualan</option>
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Filter Produk</label>
                        <select className="select w-full max-w-[200px]" value={filterSku} onChange={e => setFilterSku(e.target.value)}>
                           <option value="all">Semua Produk Campaign</option>
                           {skus.filter(s => s.campaign_id === campaignId).map(sku => (
                              <option key={sku.id} value={sku.product_id}>{sku.nama_produk || sku.product_id}</option>
                           ))}
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Keranjang Kuning</label>
                        <select
                          className="select w-full max-w-[190px]"
                          value={filterAnchorStatus}
                          onChange={e => setFilterAnchorStatus(e.target.value as any)}
                        >
                           <option value="all">Semua Status Keranjang</option>
                           <option value="mismatch">🚨 Salah Produk</option>
                           <option value="no_anchor">⚪ Tanpa Keranjang</option>
                           <option value="matched">✅ Cocok (TikTok / Sync)</option>
                           <option value="unchecked">Belum Dicek</option>
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Filter Konsep</label>
                        <select className="select w-full max-w-[150px]" value={filterConcept} onChange={e => setFilterConcept(e.target.value)}>
                           <option value="">Semua Konsep</option>
                           {masterConcepts && masterConcepts.length > 0 ? (
                              [...masterConcepts]
                                .sort((a: any, b: any) => (Number(a.no_konsep) || 0) - (Number(b.no_konsep) || 0))
                                .map((c: any) => (
                                   <option key={c.id || c.no_konsep} value={getConceptOptionValue(c)}>
                                      {getConceptOptionLabel(c, skus)}
                                   </option>
                                ))
                           ) : (
                              Array.from({length: 20}, (_, i) => (
                                 <option key={i+1} value={`${i+1}`}>Konsep {i+1}</option>
                              ))
                           )}
                        </select>
                     </div>
                     <div className="space-y-2">
                        <label className="text-xs font-semibold text-text-soft">Urutkan (Sort)</label>
                        <select className="select w-full font-semibold" value={sortBy} onChange={e => setSortBy(e.target.value)}>
                           <option value="none">Tanpa Pengurutan</option>
                           <option value="latest_post">Terbaru Diposting</option>
                           <optgroup label="Berdasarkan GMV">
                              <option value="gmv_desc">Total GMV (Tertinggi)</option>
                              <option value="gmv_asc">Total GMV (Terendah)</option>
                           </optgroup>
                           <optgroup label="Berdasarkan Upload">
                              <option value="vt_desc">Jumlah Video (Terbanyak)</option>
                              <option value="vt_asc">Jumlah Video (Terdikit)</option>
                           </optgroup>
                           <optgroup label="Berdasarkan Views & Likes">
                              <option value="views_desc">Total Views (Tertinggi)</option>
                              <option value="views_asc">Total Views (Terendah)</option>
                              <option value="likes_desc">Total Likes (Tertinggi)</option>
                              <option value="likes_asc">Total Likes (Terendah)</option>
                           </optgroup>
                        </select>
                     </div>
                   </>
                 )}
              </div>
           </div>
        </div>
      </div>

      <div className="ccard p-[24px]">
        {isLoading ? (
          <div className="text-center py-[48px] text-text-soft flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
            <span>Memuat data creator & video...</span>
          </div>
        ) : listingData.length === 0 ? (
          <div className="text-center py-[48px] text-text-soft flex flex-col items-center justify-center gap-3">
            <p>Belum ada creator yang berstatus "Approved" di campaign ini atau data sedang dimuat.</p>
            <button 
              onClick={handleManualRefresh}
              className="btn btn-outline flex items-center gap-2 text-xs"
            >
              <RotateCw className="w-3.5 h-3.5" /> Muat Ulang Data
            </button>
          </div>
        ) : viewMode === 'creator' ? (
          <div className={isFiltering ? "opacity-50 transition-opacity space-y-[48px] pb-[24px]" : "transition-opacity space-y-[48px] pb-[24px]"}>
            {visibleData.map(cc => {
              const creator = cc.creators;
              if (!creator) return null;
              
              let creatorVideos = localVideos.filter(v => v.campaign_creator_id === cc.id);
              if (creatorVideos.length === 0 && cc.videos && cc.videos.length > 0) {
                 creatorVideos = cc.videos;
              }
              
              // Re-assign urutan for auto videos so they appear at the bottom sequentially
              let maxUrutan = Math.max(0, ...creatorVideos.filter(v => typeof v.id === 'number').map(v => v.urutan));
              creatorVideos = creatorVideos.map(v => {
                if (typeof v.id === 'string' && v.id.startsWith('auto_')) {
                   maxUrutan++;
                   return { ...v, urutan: maxUrutan };
                }
                return v;
              });

              creatorVideos.sort((a, b) => a.urutan - b.urutan);
              if (creatorVideos.length === 0) {
                creatorVideos = [{ campaign_creator_id: cc.id, urutan: 1, concept: '', link_video: '', vt_approval: 'pending' }];
              }

              const isExpanded = expandedGroups.has(cc.id);
              const m = metricsMap.get(cc.id);

              return (
                <div key={cc.id} className="border border-line rounded-[12px] overflow-hidden bg-white">
                  <div 
                    className="bg-slate-50 p-[16px] border-b border-line flex flex-wrap justify-between items-center gap-[16px] cursor-pointer hover:bg-slate-100 transition-colors"
                    onClick={() => toggleGroup(cc.id)}
                  >
                    <div className="flex items-center gap-4 flex-1">
                      <div className={`p-2 rounded-full ${isExpanded ? 'bg-indigo-100 text-indigo-600' : 'bg-slate-200 text-slate-500'}`}>
                        {isExpanded ? <ChevronDown className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
                      </div>
                      <div onClick={(e) => e.stopPropagation()} className="flex flex-wrap items-center gap-2">
                        <Link href={`/creator-pool/${creator.id}`} className="font-bold text-[16px] hover:text-indigo-600 hover:underline transition-colors">
                          @{creator.username}
                        </Link>
                        {(() => {
                          const sowVal = Number(cc.qty_vt) || 0;
                          const doneVal = Number(m?.uploadedVtCount ?? creatorVideos.filter((v: any) => v.link_video).length);
                          if (sowVal <= 0) return null;
                          const kurang = Math.max(0, sowVal - doneVal);
                          return kurang === 0 ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              ✓ SOW Lengkap
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                              Kurang {kurang} VT
                            </span>
                          );
                        })()}
                      </div>
                      
                      {/* Summary Metrics */}
                      <div className="ml-auto hidden md:flex items-center gap-4 lg:gap-6 text-sm">
                        <div className="text-center px-2 lg:px-4 border-l border-slate-200">
                          <p className="text-[10px] text-slate-500 font-medium">SOW VT</p>
                          <p className="font-bold text-slate-700">{cc.qty_vt}</p>
                        </div>
                        <div className="text-center px-2 lg:px-4 border-l border-slate-200">
                          <p className="text-[10px] text-slate-500 font-medium">TOTAL VT</p>
                          <p className="font-bold text-slate-700">{m?.uploadedVtCount ?? creatorVideos.filter((v: any) => v.link_video).length}</p>
                        </div>
                        <div className="text-center px-2 lg:px-4 border-l border-slate-200">
                          <p className="text-[10px] text-emerald-600 font-medium">TOTAL GMV</p>
                          <p className="font-bold text-emerald-700">Rp {m?.totalGmv?.toLocaleString('id-ID') || 0}</p>
                          <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-500 font-normal mt-0.5 whitespace-nowrap">
                            <span>VT: <strong className="text-emerald-700">Rp {m?.videoGmv?.toLocaleString('id-ID') || 0}</strong></span>
                            <span className="text-slate-300">•</span>
                            <span>Live: <strong className="text-indigo-600">Rp {m?.liveGmv?.toLocaleString('id-ID') || 0}</strong></span>
                          </div>
                        </div>
                        <div className="text-center px-2 lg:px-4 border-l border-slate-200">
                          <p className="text-[10px] text-slate-500 font-medium">TOTAL VIEWS</p>
                          <p className="font-bold text-slate-700">{m?.totalViews?.toLocaleString('id-ID') || 0}</p>
                        </div>
                        <div className="text-center px-2 lg:px-4 border-l border-slate-200">
                          <p className="text-[10px] text-slate-500 font-medium">TOTAL LIKES</p>
                          <p className="font-bold text-slate-700">{m?.totalLikes?.toLocaleString('id-ID') || 0}</p>
                          {m?.totalViews > 0 && (
                            <p className="text-[10px] text-rose-600 font-semibold mt-0.5" title="Like Engagement Rate: (Total Likes / Total Views) * 100">
                              ER: {((m.totalLikes / m.totalViews) * 100).toFixed(2)}%
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                    
                    <div className="flex items-center gap-[10px]" onClick={e => e.stopPropagation()}>
                      {hasAccess && (
                        <>
                          <button 
                            onClick={(e) => { e.stopPropagation(); handleAddVideoRow(cc.id); if(!isExpanded) toggleGroup(cc.id); }}
                            className="btn btn-outline"
                          >
                            + Tambah Baris
                          </button>
                          <button 
                            onClick={(e) => { e.stopPropagation(); handleSaveVT(cc.id); }}
                            disabled={saving[cc.id]}
                            className="btn btn-primary"
                          >
                            {saving[cc.id] ? <Loader2 className="ico animate-spin" /> : <Save className="ico" />}
                            {saving[cc.id] ? 'Menyimpan...' : 'Simpan Perubahan'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  
                  {isExpanded && (
                    <div className="p-[16px]">
                      <div className="tbl-wrap">

                      <table className="w-full">
                        <thead>
                          <tr>
                            <th className="w-16 text-center">Urutan</th>
                            <th className={isAwareness ? "w-1/3" : "w-1/4"}>{isAwareness ? "Konsep / Ide SOW" : "Konsep / Ide"}</th>
                            <th className="p-3 font-semibold text-slate-500 text-xs w-32 text-center">Tanggal Posting</th>
                            <th className={isAwareness ? "w-1/3" : "w-1/4"}>Link Video TikTok</th>
                            <th>Performa</th>
                            <th>Produk</th>
                          </tr>
                        </thead>
                        <tbody>
                          {creatorVideos.map((v) => {
                            const warningShortLink = !isAwareness && isShortLink(v.link_video);
                            const extractedMatch = v.link_video?.match(/video\/(\d+)/);
                            const dynamicContentUid = extractedMatch ? extractedMatch[1] : v.content_uid;
                            const hasContentUid = !!dynamicContentUid;

                            // Calculate metrics for this specific video (prioritas TikTok resmi, fallback scraped_* jika belum terkoneksi)
                            const resolvedCreatorMetrics = resolveVideoDisplayMetrics(v, cc._videoStats || [], dynamicContentUid);
                            const vidGmv = resolvedCreatorMetrics.gmv;
                            const vidViews = resolvedCreatorMetrics.views;
                            const vidLikes = resolvedCreatorMetrics.likes;
                            const isPublicFallback = resolvedCreatorMetrics.isPublicFallback;

                            const rpm = vidViews > 0 ? (vidGmv / vidViews) * 1000 : 0;
                            const erLikes = vidViews > 0 ? Number(((vidLikes / vidViews) * 100).toFixed(2)) : 0;
                            let cleanConcept = v.concept;
                            if (typeof cleanConcept === 'string' && cleanConcept.includes('Auto-detected')) {
                              cleanConcept = null;
                            }

                            let resolvedCreatorSkuId = v.sku_id;
                            let isProductLocked = Boolean(v.is_product_locked);

                            if (resolvedCreatorMetrics.matchingStat?.product_id) {
                              const matchedSku = skus.find((s: any) => String(s.product_id) === String(resolvedCreatorMetrics.matchingStat.product_id) && s.campaign_id === campaignId);
                              if (matchedSku) {
                                resolvedCreatorSkuId = matchedSku.id;
                                isProductLocked = true;
                              }
                            }
                            if (!resolvedCreatorSkuId && cc.assigned_sku_ids && cc.assigned_sku_ids.length === 1) {
                              resolvedCreatorSkuId = cc.assigned_sku_ids[0];
                            }

                            const matchedConcept = resolveMasterConcept(cleanConcept, masterConcepts, resolvedCreatorSkuId);
                            const conceptSelectVal = getConceptSelectValue(cleanConcept, masterConcepts, resolvedCreatorSkuId);
                            const isConceptError = cleanConcept && !matchedConcept && masterConcepts.length > 0;
                            const aiInsight = v.id ? aiSyncStatus?.insightsByVideoId?.[Number(v.id)] : undefined;
                            const aiTopConcepts = aiInsight?.top_concepts || [];

                            return (
                              <tr key={v.urutan}>
                                <td className="font-semibold text-center">{v.urutan}</td>
                                <td>
                                  <div className="flex flex-col gap-1.5 pr-2 min-w-[220px] max-w-[320px]">
                                    {masterConcepts.length === 0 ? (
                                      <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-tight flex items-start gap-1.5 shadow-sm">
                                        <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                                        <div className="flex flex-col gap-0.5">
                                          <span className="font-medium">Belum ada konsep di master konsep campaign ini.</span>
                                          <Link 
                                            href={`/campaigns/${campaignId}/concepts`}
                                            className="text-indigo-600 font-bold hover:underline inline-flex items-center gap-1"
                                          >
                                            + Tambah di Menu Konsep
                                          </Link>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="flex items-center gap-1.5">
                                        <div className="relative flex-1">
                                          <select
                                            className={`select select-sm w-full text-[12px] font-medium rounded-lg border shadow-sm transition-all focus:ring-1 ${
                                              isConceptError 
                                                ? 'border-red-400 bg-red-50 text-red-900 focus:ring-red-400' 
                                                : matchedConcept 
                                                  ? 'border-indigo-200 bg-indigo-50/50 text-slate-800 focus:border-indigo-400 focus:ring-indigo-400' 
                                                  : 'border-slate-200 bg-white text-slate-600 focus:border-slate-400'
                                            }`}
                                            value={conceptSelectVal}
                                            onChange={(e) => handleVideoChange(cc.id, v.urutan, 'concept', e.target.value)}
                                            disabled={!hasAccess || v.vt_approval === 'approved'}
                                            title={v.vt_approval === 'approved' ? "Tidak bisa diubah karena VT sudah di-approve" : "Pilih konsep"}
                                          >
                                            <option value="">- (Belum Dipilih)</option>
                                            {cleanConcept && !matchedConcept && (
                                              <option value={cleanConcept}>
                                                [Custom] {cleanConcept}
                                              </option>
                                            )}
                                            {[...masterConcepts]
                                              .sort((a: any, b: any) => (Number(a.no_konsep) || 0) - (Number(b.no_konsep) || 0))
                                              .map((c: any) => (
                                                  <option key={c.id || c.no_konsep} value={getConceptOptionValue(c)}>
                                                    {getConceptOptionLabel(c, skus)}
                                                  </option>
                                              ))}
                                          </select>
                                        </div>

                                        {matchedConcept && (
                                          <button
                                            type="button"
                                            className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg border border-slate-200 hover:border-indigo-200 transition-colors shrink-0 shadow-sm"
                                            onClick={() => setSelectedConcept(matchedConcept)}
                                            title="Lihat Detail Brief Konsep"
                                          >
                                            <Info className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                      </div>
                                    )}

                                    {isConceptError && (
                                      <p className="text-[10px] text-red-500 font-medium leading-tight">
                                        Konsep belum ada di master konsep campaign ini.
                                      </p>
                                    )}

                                    {aiInsight?.status === 'done' && (
                            <div className="flex flex-wrap items-center gap-1 mt-0.5">
                              {v.concept_updated_by === 'AI Auto-Tag' && aiInsight.ai_top1_confidence != null && (
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-violet-100 text-violet-800 border border-violet-200"
                                  title={aiTopConcepts[0]?.reason || 'Dipilih otomatis oleh AI'}
                                >
                                  <Sparkles className="w-2.5 h-2.5" />
                                  AI {aiInsight.ai_top1_confidence}%
                                </span>
                              )}
                              {aiInsight.product_match === true && (
                                <span
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  title={aiInsight.visual_product_evidence || 'Produk cocok dengan SKU'}
                                >
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  Produk Cocok
                                </span>
                              )}
                              {aiInsight.product_match === false && (
                                <span
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                                  title={aiInsight.visual_product_evidence || 'Produk tidak sesuai target SKU'}
                                >
                                  <AlertTriangle className="w-2.5 h-2.5" />
                                  Cek Produk
                                </span>
                              )}
                            </div>
                          )}

                          {v.concept && v.concept_updated_at && v.concept_updated_by ? (
                                      <p className="text-[10px] text-slate-400 leading-tight">
                                        Diinput pd {formatDateTimeShort(v.concept_updated_at)} <br/>
                                        Oleh: <span className="font-medium text-slate-500">{v.concept_updated_by}</span>
                                      </p>
                                    ) : null}
                                  </div>
                                </td>
                                <td className="p-3 align-middle text-center">
                                  {v.post_time ? (
                                    <span className="text-[13px] font-medium text-slate-700 whitespace-nowrap">{formatDateTimeShort(v.post_time)}</span>
                                  ) : (
                                    <span className="text-slate-400 italic text-[12px]">-</span>
                                  )}
                                </td>
                                <td>
                                  <div className="space-y-[8px]">
                                    <div className="flex items-center gap-2">
                                      <button 
                                        className={`btn btn-soft p-0 flex items-center justify-center h-10 w-10 flex-shrink-0 ${v.link_video ? 'text-indigo-600 hover:bg-indigo-100' : 'text-slate-400'}`}
                                        title={v.link_video ? "Tonton Video" : "Link video belum diisi"}
                                        disabled={!v.link_video}
                                        onClick={() => {
                                          if(v.link_video) {
                                            setPreviewUrl(v.link_video);
                                            setPreviewOpen(true);
                                          }
                                        }}
                                      >
                                        <PlayCircle className="w-5 h-5" />
                                      </button>
                                      <a
                                        href={v.link_video || '#'}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className={`btn btn-soft p-0 flex items-center justify-center h-10 w-10 flex-shrink-0 ${v.link_video ? 'text-indigo-600 hover:bg-indigo-100' : 'text-slate-400 pointer-events-none'}`}
                                        title={v.link_video ? "Buka di Tab Baru" : "Link video belum diisi"}
                                      >
                                        <ExternalLink className="w-4 h-4" />
                                      </a>
                                      <div className="relative flex-grow">
                                        <LinkIcon className="w-4 h-4 absolute left-[10px] top-[10px] text-text-soft" />
                                        <input 
                                          type="text"
                                          className={`input !pl-[34px] ${warningShortLink ? 'border-amber-400 bg-amber-50' : ''}`}
                                          placeholder={isAwareness ? "https://..." : "https://www.tiktok.com/@..."}
                                          value={v.link_video || ''}
                                          onChange={(e) => {
                                            const val = e.target.value;
                                            handleVideoChange(cc.id, v.urutan, 'link_video', val);
                                            if (isShortLink(val)) {
                                              convertShortLink(cc.id, v.urutan, val, cc.creators.username);
                                            }
                                          }}
                                          disabled={!hasAccess || expandingLinks[`${cc.id}_${v.urutan}`]}
                                        />
                                        {expandingLinks[`${cc.id}_${v.urutan}`] && <Loader2 className="w-4 h-4 absolute right-[10px] top-[10px] animate-spin text-indigo-500" />}
                                      </div>
                                    </div>
                                    {warningShortLink && (
                                      <p className="text-[11px] text-amber-600 flex items-start gap-[4px]">
                                        <AlertCircle className="w-3 h-3 shrink-0 mt-[2px]" />
                                        Sistem tidak bisa melacak GMV dari link pendek (vt.tiktok.com). Harap buka link ini di PC lalu copy link panjangnya.
                                      </p>
                                    )}
                                    {v.link_video && !warningShortLink && !hasContentUid && !isAwareness && (
                                      <p className="text-[11px] text-red-500 flex items-start gap-[4px]">
                                        <AlertCircle className="w-3 h-3 shrink-0 mt-[2px]" />
                                        Format link salah. Content ID (19 digit) tidak ditemukan.
                                      </p>
                                    )}
                                    {hasContentUid && !isAwareness && (
                                      <div className="flex flex-col gap-[4px]">
                                        <p className="text-[11px] text-green-600 flex items-center gap-[4px]">
                                          ✓ Terhubung dengan Content ID: {dynamicContentUid}
                                        </p>
                                      </div>
                                    )}
                                    {hasContentUid && (() => {
                                      const campSkuSetBadge = new Set<string>(
                                        (skus || [])
                                          .filter((s: any) => s.campaign_id === campaignId && s.product_id)
                                          .map((s: any) => String(s.product_id).trim())
                                      );
                                      const anchorVal = resolveVideoAnchorValidation(v, resolvedCreatorMetrics, campSkuSetBadge);
                                      if (anchorVal.status === 'official') {
                                        return (
                                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold w-fit">
                                            ✅ Produk Cocok (Data TikTok)
                                          </span>
                                        );
                                      }
                                      if (anchorVal.status === 'matched') {
                                        return (
                                          <span
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold w-fit"
                                            title={`Produk cocok: ${anchorVal.matched.map(a => `${a.title} (${a.id})`).join(', ')}`}
                                          >
                                            ✅ Keranjang Cocok ({anchorVal.matched.length})
                                          </span>
                                        );
                                      }
                                      if (anchorVal.status === 'mismatch') {
                                        return (
                                          <span
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-300 text-[10px] font-bold w-fit max-w-full truncate"
                                            title={`Produk nyasar: ${anchorVal.mismatched.map(a => `${a.title} (${a.id})`).join(', ')}`}
                                          >
                                            🚨 Salah Produk: {anchorVal.mismatched[0]?.title || anchorVal.mismatched[0]?.id}
                                          </span>
                                        );
                                      }
                                      if (anchorVal.status === 'no_anchor') {
                                        return (
                                          <span
                                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-semibold w-fit"
                                            title="Hasil Sync Metrik Publik: video tidak menautkan produk keranjang kuning"
                                          >
                                            ⚪ Tanpa Keranjang
                                          </span>
                                        );
                                      }
                                      return null;
                                    })()}
                                    {hasContentUid && (
                                      <div className="mt-2 space-y-1">
                                        {isPublicFallback && (
                                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-sky-700">
                                            <span
                                              className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 font-semibold"
                                              title="Metrik publik sementara saat bulk import; otomatis diganti angka resmi TikTok saat report masuk"
                                            >
                                              Publik (Sementara)
                                            </span>
                                            {(resolvedCreatorMetrics.comments > 0 || resolvedCreatorMetrics.shares > 0 || resolvedCreatorMetrics.durationStr) && (
                                              <span className="text-slate-500">
                                                {resolvedCreatorMetrics.comments.toLocaleString('id-ID')} komen • {resolvedCreatorMetrics.shares.toLocaleString('id-ID')} share
                                                {resolvedCreatorMetrics.durationStr ? ` • ${resolvedCreatorMetrics.durationStr}` : ''}
                                              </span>
                                            )}
                                          </div>
                                        )}
                                        <div className="grid grid-cols-5 gap-1 bg-slate-50 border border-slate-200 p-2 rounded-md text-xs">
                                           <div className="text-center">
                                              <div className="text-slate-400 text-[10px]">Views</div>
                                              <div className="font-semibold text-slate-700">{vidViews.toLocaleString('id-ID')}</div>
                                           </div>
                                           <div className="text-center border-l border-slate-200">
                                              <div className="text-slate-400 text-[10px]">Likes</div>
                                              <div className="font-semibold text-slate-700">{vidLikes.toLocaleString('id-ID')}</div>
                                           </div>
                                           <div className="text-center border-l border-slate-200">
                                              <div className="text-slate-400 text-[10px]">GMV</div>
                                              <div className="font-semibold text-emerald-600 truncate" title={`Rp ${vidGmv.toLocaleString('id-ID')}`}>Rp {vidGmv.toLocaleString('id-ID')}</div>
                                           </div>
                                           <div className="text-center border-l border-slate-200" title="GMV Per Mille (Per 1000 Views)">
                                              <div className="text-slate-400 text-[10px]">GPM</div>
                                              <div className="font-semibold text-indigo-600 truncate" title={`Rp ${Math.round(rpm).toLocaleString('id-ID')}`}>Rp {Math.round(rpm).toLocaleString('id-ID')}</div>
                                           </div>
                                           <div className="text-center border-l border-slate-200" title="Engagement Rate Likes: (Total Likes / Views) * 100">
                                              <div className="text-slate-400 text-[10px]">ER Likes</div>
                                              <div className="font-semibold text-rose-600">{erLikes}%</div>
                                           </div>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  <div className="font-semibold text-[15px] text-emerald-600">
                                    {hasContentUid ? (
                                      `Rp ${vidGmv.toLocaleString('id-ID')}`
                                    ) : (
                                      <span className="text-text-soft text-[13px] font-normal">Belum ada GMV</span>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  <div className="relative flex items-center">
                                    <select 
                                      className={`select w-full ${isProductLocked ? 'bg-slate-100 text-slate-700 cursor-not-allowed pr-8 border-slate-300 font-medium' : ''}`}
                                      value={v.sku_id || resolvedCreatorSkuId || ''}
                                      onChange={(e) => handleVideoChange(cc.id, v.urutan, 'sku_id', e.target.value)}
                                      disabled={!hasAccess || isProductLocked}
                                      title={isProductLocked ? "Terkunci otomatis sesuai Produk di Video TikTok" : "Pilih produk"}
                                    >
                                      <option value="">Pilih Produk...</option>
                                      {skus.filter(s => s.campaign_id === campaignId).map(s => (
                                        <option key={s.id} value={s.id}>{s.nama_produk || s.product_id}</option>
                                      ))}
                                    </select>
                                    {isProductLocked && (
                                      <div 
                                        className="absolute right-3 pointer-events-none text-slate-400 flex items-center" 
                                        title="Terkunci otomatis sesuai Video TikTok"
                                      >
                                        <Lock className="w-3.5 h-3.5 text-slate-500" />
                                      </div>
                                    )}
                                  </div>
                                  {isProductLocked && (
                                    <p className="text-[10px] text-emerald-600 mt-1 flex items-center gap-1 font-medium">
                                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                                      Terkunci otomatis dari TikTok
                                    </p>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  )}
                </div>
              );
            })}
            
            {hasMoreClient && (
              <div className="flex justify-center mt-[24px]">
                <button onClick={() => setClientPage(p => p + 1)} className="btn btn-outline">
                  <ChevronDown className="ico" />
                  Tampilkan Lebih Banyak
                </button>
              </div>
            )}
          </div>
        ) : (viewMode === 'video' || viewMode === 'date') ? (
          <div className="overflow-x-auto pb-[24px]">
            <table className="w-full text-left border-collapse min-w-[800px]">
              <thead>
                <tr>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">Kreator</th>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">Konsep</th>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 text-center">Tanggal Posting</th>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 w-[300px]">Link Video TikTok</th>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">Produk</th>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">GMV & GPM</th>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">Views & Likes</th>
                  <th className="p-4 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 rounded-tr-xl">Aksi</th>
                </tr>
              </thead>
              <tbody className={isFiltering ? "opacity-50 transition-opacity" : "transition-opacity"}>
                {visibleVideosData.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-text-soft">
                      Tidak ada video yang ditemukan.
                    </td>
                  </tr>
                ) : (
                  visibleVideosData.map(v => {
                    const warningShortLink = v.link_video?.includes('vt.tiktok.com');
                    const matchedConcept = resolveMasterConcept(v.concept, masterConcepts, v.sku_id);
                    const conceptSelectVal = getConceptSelectValue(v.concept, masterConcepts, v.sku_id);
                    const isConceptError = v.concept && !matchedConcept && masterConcepts.length > 0;
                    const aiInsight = v.id ? aiSyncStatus?.insightsByVideoId?.[Number(v.id)] : undefined;
                    const aiTopConcepts = aiInsight?.top_concepts || [];
                    return (
                    <tr key={v.id} className="border-b border-slate-100 hover:bg-slate-50/50">
                      <td className="p-4 align-top">
                        <div>
                          <Link href={`/creator-pool/${v.creatorId}`} className="font-bold text-sm hover:text-indigo-600 hover:underline transition-colors">
                            @{v.creatorUsername}
                          </Link>
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 bg-slate-100 w-fit px-2 py-0.5 rounded mt-1">{v.creatorTier || 'Tier -'}</div>
                      </td>
                      <td className="p-4 align-top">
                        <div className="flex flex-col gap-1.5 pr-2 min-w-[220px] max-w-[300px]">
                          {masterConcepts.length === 0 ? (
                            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-tight flex items-start gap-1.5 shadow-sm">
                              <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                              <div className="flex flex-col gap-0.5">
                                <span className="font-medium">Belum ada konsep di master konsep campaign ini.</span>
                                <Link 
                                  href={`/campaigns/${campaignId}/concepts`}
                                  className="text-indigo-600 font-bold hover:underline inline-flex items-center gap-1"
                                >
                                  + Tambah di Menu Konsep
                                </Link>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <div className="relative flex-1">
                                <select
                                  className={`select select-sm w-full text-[12px] font-medium rounded-lg border shadow-sm transition-all focus:ring-1 ${
                                    isConceptError 
                                      ? 'border-red-400 bg-red-50 text-red-900 focus:ring-red-400' 
                                      : matchedConcept 
                                        ? 'border-indigo-200 bg-indigo-50/50 text-slate-800 focus:border-indigo-400 focus:ring-indigo-400' 
                                        : 'border-slate-200 bg-white text-slate-600 focus:border-slate-400'
                                  }`}
                                  value={conceptSelectVal}
                                  onChange={(e) => handleVideoChange(v.ccId, v.urutan, 'concept', e.target.value)}
                                  disabled={!hasAccess || v.vt_approval === 'approved'}
                                  title={v.vt_approval === 'approved' ? "Tidak bisa diubah karena VT sudah di-approve" : "Pilih konsep"}
                                >
                                  <option value="">- (Belum Dipilih)</option>
                                  {aiTopConcepts.length > 0 && (
                                    <optgroup label="Rekomendasi AI (Top 3)">
                                      {aiTopConcepts.slice(0, 3).map((tc, idx) => (
                                        <option
                                          key={`ai-${tc.concept_id}`}
                                          value={`id:${tc.concept_id}`}
                                        >
                                          {`[AI #${idx + 1} · ${tc.confidence}%] ${tc.no_konsep}. ${tc.judul}`}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                  {v.concept && !matchedConcept && (
                                    <option value={v.concept}>
                                      [Custom] {v.concept}
                                    </option>
                                  )}
                                  {[...masterConcepts]
                                    .sort((a: any, b: any) => (Number(a.no_konsep) || 0) - (Number(b.no_konsep) || 0))
                                    .map((c: any) => (
                                        <option key={c.id || c.no_konsep} value={getConceptOptionValue(c)}>
                                          {getConceptOptionLabel(c, skus)}
                                        </option>
                                    ))}
                                </select>
                              </div>

                              {matchedConcept && (
                                <button
                                  type="button"
                                  className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg border border-slate-200 hover:border-indigo-200 transition-colors shrink-0 shadow-sm"
                                  onClick={() => setSelectedConcept(matchedConcept)}
                                  title="Lihat Detail Brief Konsep"
                                >
                                  <Info className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {hasAccess && v.id && v.link_video && (
                                <button
                                  type="button"
                                  disabled={Boolean(analyzingVideoIds[Number(v.id)])}
                                  className="p-1.5 text-violet-600 hover:text-violet-800 hover:bg-violet-50 rounded-lg border border-violet-200 hover:border-violet-300 disabled:opacity-50 transition-colors shrink-0 shadow-sm"
                                  onClick={() => handleAnalyzeSingleVideo(Number(v.id))}
                                  title={aiInsight?.status === 'done' ? 'Analisis ulang konsep AI untuk video ini' : 'Analisis konsep AI untuk video ini'}
                                >
                                  {analyzingVideoIds[Number(v.id)] ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}
                            </div>
                          )}

                          {isConceptError && (
                            <p className="text-[10px] text-red-500 font-medium leading-tight">
                              Konsep belum ada di master konsep campaign ini.
                            </p>
                          )}

                          {aiInsight?.status === 'done' && (
                            <div className="flex flex-wrap items-center gap-1 mt-0.5">
                              {v.concept_updated_by === 'AI Auto-Tag' && aiInsight.ai_top1_confidence != null && (
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-violet-100 text-violet-800 border border-violet-200"
                                  title={aiTopConcepts[0]?.reason || 'Dipilih otomatis oleh AI'}
                                >
                                  <Sparkles className="w-2.5 h-2.5" />
                                  AI {aiInsight.ai_top1_confidence}%
                                </span>
                              )}
                              {aiInsight.product_match === true && (
                                <span
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  title={aiInsight.visual_product_evidence || 'Produk cocok dengan SKU'}
                                >
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  Produk Cocok
                                </span>
                              )}
                              {aiInsight.product_match === false && (
                                <span
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                                  title={aiInsight.visual_product_evidence || 'Produk tidak sesuai target SKU'}
                                >
                                  <AlertTriangle className="w-2.5 h-2.5" />
                                  Cek Produk
                                </span>
                              )}
                            </div>
                          )}

                          {v.concept && v.concept_updated_at && v.concept_updated_by ? (
                            <p className="text-[9px] text-slate-400 leading-tight">
                              Diinput pd {formatDateTimeShort(v.concept_updated_at)} <br/>
                              Oleh: <span className="font-medium text-slate-500">{v.concept_updated_by}</span>
                            </p>
                          ) : null}
                        </div>
                      </td>
                      <td className="p-4 align-middle text-center">
                        {v.post_time ? (
                          <div className="flex flex-col items-center">
                            <span className="text-[13px] font-medium text-slate-700 whitespace-nowrap">
                              {formatDate(v.post_time)}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {new Date(v.post_time).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400 italic text-[12px]">-</span>
                        )}
                      </td>
                      <td className="p-4 align-top">
                        <div className="flex flex-col gap-2">
                           <div className="flex gap-2">
                              <button 
                                className="btn-icon bg-slate-100 shrink-0 hover:bg-slate-200 transition-colors" 
                                title="Putar Video"
                                onClick={() => {
                                  if(v.link_video) {
                                    setPreviewUrl(v.link_video);
                                    setPreviewOpen(true);
                                  }
                                }}
                              >
                                <PlayCircle className="w-5 h-5 text-indigo-600" />
                              </button>
                              <a
                                href={v.link_video || '#'}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`btn-icon bg-slate-100 shrink-0 hover:bg-slate-200 transition-colors flex items-center justify-center ${!v.link_video ? 'pointer-events-none opacity-50' : ''}`}
                                title="Buka di Tab Baru"
                              >
                                <ExternalLink className="w-4 h-4 text-indigo-600" />
                              </a>
                              <div className="relative flex-grow">
                                <LinkIcon className="w-4 h-4 absolute left-[10px] top-[10px] text-text-soft" />
                                <input 
                                  type="text"
                                  className={`input !pl-[34px] w-full text-[13px] ${warningShortLink ? 'border-amber-400 bg-amber-50' : ''}`}
                                  placeholder="https://www.tiktok.com/@..."
                                  value={v.link_video || ''}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    handleVideoChange(v.ccId, v.urutan, 'link_video', val);
                                    if (isShortLink(val)) {
                                      convertShortLink(v.ccId, v.urutan, val, v.creatorUsername);
                                    }
                                  }}
                                  disabled={!hasAccess || expandingLinks[`${v.ccId}_${v.urutan}`]}
                                />
                                {expandingLinks[`${v.ccId}_${v.urutan}`] && <Loader2 className="w-4 h-4 absolute right-[10px] top-[10px] animate-spin text-indigo-500" />}
                              </div>
                           </div>
                           {warningShortLink && (
                              <p className="text-[11px] text-amber-600 flex items-start gap-[4px]">
                                <AlertCircle className="w-3 h-3 shrink-0 mt-[2px]" />
                                Sistem tidak bisa melacak GMV dari link pendek (vt.tiktok.com).
                              </p>
                           )}
                           {v.hasContentUid && (
                              <div className="flex flex-col gap-1">
                                <p className="text-[10px] text-emerald-600 font-medium">✓ Content ID: {v.dynamicContentUid}</p>
                              </div>
                           )}
                        </div>
                      </td>
                      <td className="p-4 align-top">
                        <div className="relative flex items-center">
                          <select 
                            className={`select w-full text-[13px] ${v.is_product_locked ? 'bg-slate-100 text-slate-700 cursor-not-allowed pr-8 border-slate-300 font-medium' : ''}`}
                            value={v.sku_id || ''}
                            onChange={(e) => handleVideoChange(v.ccId, v.urutan, 'sku_id', e.target.value)}
                            disabled={!hasAccess || v.is_product_locked}
                            title={v.is_product_locked ? "Terkunci otomatis sesuai Produk di Video TikTok" : "Pilih produk"}
                          >
                            <option value="">Pilih Produk...</option>
                            {skus.filter(s => s.campaign_id === campaignId).map(s => (
                              <option key={s.id} value={s.id}>{s.nama_produk || s.product_id}</option>
                            ))}
                          </select>
                          {v.is_product_locked && (
                            <div 
                              className="absolute right-3 pointer-events-none text-slate-400 flex items-center" 
                              title="Terkunci otomatis sesuai Video TikTok"
                            >
                              <Lock className="w-3.5 h-3.5 text-slate-500" />
                            </div>
                          )}
                        </div>
                        {v.is_product_locked && (
                          <p className="text-[10px] text-emerald-600 mt-1 flex items-center gap-1 font-medium">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            Terkunci otomatis dari TikTok
                          </p>
                        )}
                        {v.anchorValidation?.status === 'official' && !v.is_product_locked && (
                          <span className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                            ✅ Produk Cocok (Data TikTok)
                          </span>
                        )}
                        {v.anchorValidation?.status === 'matched' && (
                          <span
                            className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold"
                            title={`Produk cocok: ${v.anchorValidation.matched.map((a: AnchorProductItem) => `${a.title} (${a.id})`).join(', ')}`}
                          >
                            ✅ Keranjang Cocok ({v.anchorValidation.matched.length})
                          </span>
                        )}
                        {v.anchorValidation?.status === 'mismatch' && (
                          <span
                            className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-300 text-[10px] font-bold max-w-[210px] truncate"
                            title={`Produk nyasar: ${v.anchorValidation.mismatched.map((a: AnchorProductItem) => `${a.title} (${a.id})`).join(', ')}`}
                          >
                            🚨 Salah Produk: {v.anchorValidation.mismatched[0]?.title || v.anchorValidation.mismatched[0]?.id}
                          </span>
                        )}
                        {v.anchorValidation?.status === 'no_anchor' && (
                          <span
                            className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-semibold"
                            title="Hasil Sync Metrik Publik: video tidak menautkan produk keranjang kuning"
                          >
                            ⚪ Tanpa Keranjang
                          </span>
                        )}
                      </td>
                      <td className="p-4 align-top">
                        <div className="font-bold text-emerald-700 text-[15px]">Rp {v.vidGmv.toLocaleString('id-ID')}</div>
                        {v.rpm > 0 && <div className="text-[11px] font-semibold text-indigo-600 mt-1 bg-indigo-50 px-2 py-0.5 rounded w-fit border border-indigo-100">GPM: Rp {Math.round(v.rpm).toLocaleString('id-ID')}</div>}
                      </td>
                      <td className="p-4 align-top">
                        <div className="font-semibold text-slate-700 text-sm">
                          {v.vidViews.toLocaleString('id-ID')} <span className="text-[11px] font-normal text-slate-500">views</span>
                        </div>
                        <div className="text-[12px] text-slate-500 mt-0.5">{v.vidLikes.toLocaleString('id-ID')} <span className="text-[10px]">likes</span></div>
                        {v.isPublicFallback && (
                          <div className="mt-1 space-y-0.5">
                            <span
                              className="inline-block px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-semibold"
                              title="Metrik publik sementara saat bulk import; otomatis diganti angka resmi TikTok saat report masuk"
                            >
                              Publik (Sementara)
                            </span>
                            {(v.vidComments > 0 || v.vidShares > 0 || v.vidDurationStr) && (
                              <div className="text-[10px] text-slate-400">
                                {Number(v.vidComments || 0).toLocaleString('id-ID')} komen • {Number(v.vidShares || 0).toLocaleString('id-ID')} share
                                {v.vidDurationStr ? ` • ${v.vidDurationStr}` : ''}
                              </div>
                            )}
                          </div>
                        )}
                        {v.vidViews > 0 && (
                          <div className="text-[11px] font-semibold text-rose-600 mt-1 bg-rose-50 px-2 py-0.5 rounded w-fit border border-rose-100" title="Engagement Rate Likes: (Total Likes / Total Views) * 100">
                            ER: {((v.vidLikes / v.vidViews) * 100).toFixed(2)}%
                          </div>
                        )}
                      </td>
                      <td className="p-4 align-top">
                         {hasAccess && (
                           <button 
                             onClick={() => handleSaveVT(v.ccId)}
                             className="btn btn-primary text-xs w-full py-2 h-auto min-h-0 font-semibold shadow-sm"
                             disabled={saving[v.ccId]}
                           >
                             {saving[v.ccId] ? 'Menyimpan...' : 'Simpan'}
                           </button>
                        )}
                      </td>
                    </tr>
                  );
                }))}
              </tbody>
            </table>
            
            {hasMoreVideosClient && (
              <div className="flex justify-center mt-[24px]">
                <button onClick={() => setClientPage(p => p + 1)} className="btn btn-outline">
                  <ChevronDown className="ico" />
                  Tampilkan Lebih Banyak
                </button>
              </div>
            )}
          </div>
        ) : viewMode === 'audit' ? (
          <div className="space-y-6 pb-[24px]">
            {/* Summary Stat Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <button 
                onClick={() => { setAuditFilterStatus('all'); setAuditPage(0); }} 
                className={`p-4 rounded-xl border text-left transition-all ${auditFilterStatus === 'all' ? 'bg-indigo-50/80 border-indigo-300 ring-2 ring-indigo-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Video Diimport</div>
                <div className="text-2xl font-bold text-slate-800 mt-1">{auditSummaryStats.total}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">Semua link video yang terdaftar</div>
              </button>

              <button 
                onClick={() => { setAuditFilterStatus('connected'); setAuditPage(0); }} 
                className={`p-4 rounded-xl border text-left transition-all ${auditFilterStatus === 'connected' ? 'bg-emerald-50 border-emerald-300 ring-2 ring-emerald-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 uppercase tracking-wider">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Terkoneksi TikTok
                </div>
                <div className="text-2xl font-bold text-emerald-800 mt-1">{auditSummaryStats.connected}</div>
                <div className="text-[11px] text-emerald-600 mt-0.5">Sudah ada views/sales di TikTok</div>
              </button>

              <button 
                onClick={() => { setAuditFilterStatus('unconnected'); setAuditPage(0); }} 
                className={`p-4 rounded-xl border text-left transition-all ${auditFilterStatus === 'unconnected' ? 'bg-amber-50 border-amber-300 ring-2 ring-amber-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-700 uppercase tracking-wider">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  Belum Terkoneksi
                </div>
                <div className="text-2xl font-bold text-amber-800 mt-1">{auditSummaryStats.unconnected}</div>
                <div className="text-[11px] text-amber-600 mt-0.5">Belum ada metrik / bisa dihapus</div>
              </button>

              <button 
                onClick={() => { setAuditFilterStatus('unopenable'); setAuditPage(0); }} 
                className={`p-4 rounded-xl border text-left transition-all ${auditFilterStatus === 'unopenable' ? 'bg-rose-50 border-rose-400 ring-2 ring-rose-200' : 'bg-white border-rose-200 hover:bg-rose-50/40'}`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-700 uppercase tracking-wider">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                  Link Tdk Bisa Dibuka
                </div>
                <div className="text-2xl font-bold text-rose-800 mt-1">{auditSummaryStats.unopenable}</div>
                <div className="text-[11px] text-rose-600 mt-0.5">Gagal dibuka / ID tidak valid</div>
              </button>

              <button 
                onClick={() => { setAuditFilterStatus('pending'); setAuditPage(0); }} 
                className={`p-4 rounded-xl border text-left transition-all ${auditFilterStatus === 'pending' ? 'bg-rose-50 border-rose-300 ring-2 ring-rose-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-700 uppercase tracking-wider">
                  <Clock className="w-3.5 h-3.5 text-rose-600" />
                  Kreator Pending
                </div>
                <div className="text-2xl font-bold text-rose-800 mt-1">{auditSummaryStats.pending}</div>
                <div className="text-[11px] text-rose-600 mt-0.5">Belum di-approve di listingan</div>
              </button>

              <button 
                onClick={() => { setAuditFilterStatus('anomali'); setAuditPage(0); }} 
                className={`p-4 rounded-xl border text-left transition-all ${auditFilterStatus === 'anomali' ? 'bg-amber-50/90 border-amber-300 ring-2 ring-amber-300' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-700 uppercase tracking-wider">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  Di Luar Periode
                </div>
                <div className="text-2xl font-bold text-amber-800 mt-1">{auditSummaryStats.anomali}</div>
                <div className="text-[11px] text-amber-600 mt-0.5">Sebelum start / format salah</div>
              </button>
            </div>

            {/* Toolbar Filter & Batch Action */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3 flex-1 min-w-[280px]">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => { setAuditSearch(e.target.value); setAuditPage(0); }}
                    placeholder="Cari username, nama kreator, PIC, atau ID video..."
                    className="input w-full pl-9 text-xs"
                  />
                  {auditSearch && (
                    <button onClick={() => setAuditSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg text-xs font-medium">
                  <button 
                    onClick={() => { setAuditFilterStatus('all'); setAuditPage(0); }} 
                    className={`px-2.5 py-1 rounded-md transition-colors ${auditFilterStatus === 'all' ? 'bg-white text-slate-800 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Semua ({auditSummaryStats.total})
                  </button>
                  <button 
                    onClick={() => { setAuditFilterStatus('connected'); setAuditPage(0); }} 
                    className={`px-2.5 py-1 rounded-md transition-colors ${auditFilterStatus === 'connected' ? 'bg-white text-emerald-700 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Terkoneksi ({auditSummaryStats.connected})
                  </button>
                  <button 
                    onClick={() => { setAuditFilterStatus('unconnected'); setAuditPage(0); }} 
                    className={`px-2.5 py-1 rounded-md transition-colors ${auditFilterStatus === 'unconnected' ? 'bg-white text-amber-700 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Belum Konek ({auditSummaryStats.unconnected})
                  </button>
                  <button 
                    onClick={() => { setAuditFilterStatus('unopenable'); setAuditPage(0); }} 
                    className={`px-2.5 py-1 rounded-md transition-colors ${auditFilterStatus === 'unopenable' ? 'bg-white text-rose-700 shadow-xs font-semibold' : 'text-rose-600 hover:text-rose-800'}`}
                  >
                    Link Tdk Bisa Dibuka ({auditSummaryStats.unopenable})
                  </button>
                  {auditSummaryStats.wrongAuthor > 0 && (
                    <button 
                      onClick={() => { setAuditFilterStatus('wrong_author'); setAuditPage(0); }} 
                      className={`px-2.5 py-1 rounded-md transition-colors ${auditFilterStatus === 'wrong_author' ? 'bg-white text-orange-700 shadow-xs font-semibold' : 'text-orange-600 hover:text-orange-800'}`}
                    >
                      Beda Pemilik ({auditSummaryStats.wrongAuthor})
                    </button>
                  )}
                  <button 
                    onClick={() => { setAuditFilterStatus('pending'); setAuditPage(0); }} 
                    className={`px-2.5 py-1 rounded-md transition-colors ${auditFilterStatus === 'pending' ? 'bg-white text-rose-700 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Pending ({auditSummaryStats.pending})
                  </button>
                  <button 
                    onClick={() => { setAuditFilterStatus('anomali'); setAuditPage(0); }} 
                    className={`px-2.5 py-1 rounded-md transition-colors ${auditFilterStatus === 'anomali' ? 'bg-white text-amber-700 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    Di Luar Periode ({auditSummaryStats.anomali})
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-3">
                {selectedHistoryIds.size > 0 && (
                  <button 
                    onClick={handleDeleteHistoryBatch}
                    disabled={deletingHistory}
                    className="btn bg-rose-50 text-rose-600 hover:bg-rose-100 border border-rose-200 text-xs py-2 px-3 flex items-center gap-1.5 shadow-sm font-semibold"
                  >
                    {deletingHistory ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    Hapus Terpilih ({selectedHistoryIds.size})
                  </button>
                )}
                <Link href={`/campaigns/${campaignId}/video/import`} className="btn btn-primary text-xs flex items-center gap-1.5 py-2 px-3">
                  <Plus className="w-3.5 h-3.5" /> Bulk Import Link
                </Link>
              </div>
            </div>

            {/* Audit Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm border-collapse min-w-[950px]">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <tr>
                      <th className="p-3.5 w-12 text-center">
                        <input 
                          type="checkbox" 
                          className="rounded border-slate-300 text-primary focus:ring-primary"
                          title="Pilih semua video yang belum terkoneksi"
                          checked={
                            paginatedAuditVideos.filter(v => !v.isConnected).length > 0 &&
                            paginatedAuditVideos.filter(v => !v.isConnected).every(v => selectedHistoryIds.has(v.id))
                          }
                          onChange={(e) => {
                            const newSet = new Set(selectedHistoryIds);
                            const unconn = paginatedAuditVideos.filter(v => !v.isConnected);
                            if (e.target.checked) {
                              unconn.forEach(v => newSet.add(v.id));
                            } else {
                              unconn.forEach(v => newSet.delete(v.id));
                            }
                            setSelectedHistoryIds(newSet);
                          }}
                        />
                      </th>
                      <th className="p-3.5">Waktu & Diimport Oleh</th>
                      <th className="p-3.5">Kreator & Status Listing</th>
                      <th className="p-3.5">Slot & Link Video TikTok</th>
                      <th className="p-3.5">Status Koneksi TikTok</th>
                      <th className="p-3.5">Diagnosa & Keterangan</th>
                      <th className="p-3.5 text-right">Performa TikTok</th>
                      <th className="p-3.5 w-16 text-center">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedAuditVideos.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-10 text-center text-slate-500 italic">
                          Tidak ada data video yang sesuai dengan filter audit.
                        </td>
                      </tr>
                    ) : (
                      paginatedAuditVideos.map((v) => {
                        const isSelectable = !v.isConnected;
                        const isChecked = selectedHistoryIds.has(v.id);

                        return (
                          <tr key={v.id} className={`hover:bg-slate-50/70 transition-colors ${isChecked ? 'bg-indigo-50/30' : ''}`}>
                            {/* Checkbox */}
                            <td className="p-3.5 text-center align-top">
                              {isSelectable ? (
                                <input 
                                  type="checkbox" 
                                  className="rounded border-slate-300 text-primary focus:ring-primary mt-1"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    const next = new Set(selectedHistoryIds);
                                    if (e.target.checked) next.add(v.id);
                                    else next.delete(v.id);
                                    setSelectedHistoryIds(next);
                                  }}
                                />
                              ) : (
                                <span title="Terkunci: Video sudah memiliki data performa TikTok (views/sales) dan tidak dapat dihapus." className="inline-flex mt-1 text-slate-300 cursor-not-allowed">
                                  <Lock className="w-4 h-4 text-emerald-600" />
                                </span>
                              )}
                            </td>

                            {/* Waktu & PIC */}
                            <td className="p-3.5 align-top">
                              <div className="font-semibold text-slate-800 text-xs">
                                {new Date(v.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {new Date(v.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB
                              </div>
                              <div className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                                PIC: {v.picAssist}
                              </div>
                            </td>

                            {/* Kreator & Status Listing */}
                            <td className="p-3.5 align-top">
                              <div className="font-semibold text-slate-800 text-xs">{v.creatorName}</div>
                              <div className="text-[11px] text-indigo-600 font-mono">@{v.creatorUsername}</div>
                              <div className="mt-1">
                                {v.approval.toLowerCase() === 'approved' ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    <Check className="w-2.5 h-2.5" /> Approved
                                  </span>
                                ) : v.approval.toLowerCase() === 'pending' ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                    <Clock className="w-2.5 h-2.5" /> Listing Pending
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                                    {v.approval}
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* Slot & Link Video */}
                            <td className="p-3.5 align-top">
                              <div className="text-[11px] font-bold text-slate-700">Slot VT #{v.urutan}</div>
                              <div className="flex items-center gap-1.5 mt-1 max-w-[260px]">
                                <a 
                                  href={v.link_video} 
                                  target="_blank" 
                                  rel="noopener noreferrer" 
                                  className="font-mono text-[11px] text-blue-600 hover:underline break-all truncate"
                                  title={v.link_video}
                                >
                                  {v.link_video}
                                </a>
                                <button 
                                  onClick={() => {
                                    navigator.clipboard.writeText(v.link_video);
                                    setCopiedId(v.id);
                                    setTimeout(() => setCopiedId(null), 2000);
                                  }}
                                  className="text-slate-400 hover:text-slate-600 p-0.5 shrink-0"
                                  title="Salin Link"
                                >
                                  {copiedId === v.id ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                                </button>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400 font-mono mt-0.5">
                                <span>UID: {v.extractedUid}</span>
                                {v.extractedUid && /^\d{15,22}$/.test(String(v.extractedUid)) && (
                                  <a
                                    href={`https://www.tiktok.com/@_/video/${v.extractedUid}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-sans text-[10px] text-indigo-600 hover:underline inline-flex items-center gap-0.5"
                                    title="Buka video asli langsung via Video ID (fallback otomatis TikTok)"
                                  >
                                    <ExternalLink className="w-2.5 h-2.5" /> Video Asli
                                  </a>
                                )}
                              </div>
                              {v.verifiedAuthorUsername ? (
                                <div className="mt-1">
                                  <a
                                    href={v.verifiedAuthorUid ? `https://www.tiktok.com/share/user/${v.verifiedAuthorUid}` : `https://www.tiktok.com/@${v.verifiedAuthorUsername}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border transition-colors hover:underline ${v.isVerifiedAuthorMismatch ? 'bg-orange-50 text-orange-800 border-orange-300' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}
                                    title={v.isVerifiedAuthorMismatch ? `Pemilik asli video di TikTok adalah @${v.verifiedAuthorUsername}, berbeda dengan slot @${v.creatorUsername}` : `Terverifikasi di TikTok milik @${v.verifiedAuthorUsername}`}
                                  >
                                    {v.isVerifiedAuthorMismatch ? `⚠️ Aslinya milik @${v.verifiedAuthorUsername}` : `✓ Pemilik TikTok: @${v.verifiedAuthorUsername}`}
                                  </a>
                                </div>
                              ) : v.isAuthorMismatch && v.urlAuthorUsername ? (
                                <div className="mt-1">
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                    ⚠️ Link tertulis @{v.urlAuthorUsername} (beda slot)
                                  </span>
                                </div>
                              ) : null}
                            </td>

                            {/* Status Koneksi TikTok */}
                            <td className="p-3.5 align-top">
                              {v.isLinkUnopenable ? (
                                <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-300 shadow-xs" title={v.unopenableReason || 'Link tidak bisa dibuka di TikTok'}>
                                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                                  Link Tidak Bisa Dibuka ❌
                                </div>
                              ) : v.isAnomali ? (
                                <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-300 shadow-xs">
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                  Di Luar Periode ❌
                                </div>
                              ) : v.isNormalizedToInputDate ? (
                                <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 shadow-xs" title="Tanggal link disamakan dengan tanggal input PIC">
                                  <Clock className="w-3.5 h-3.5 text-blue-600" />
                                  Input PIC (Disesuaikan) ℹ️
                                </div>
                              ) : v.isConnected ? (
                                <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 shadow-xs">
                                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                                  Terkoneksi ✅
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200 shadow-xs">
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                  Belum Terkoneksi ⚠️
                                </div>
                              )}
                            </td>

                            {/* Diagnosa */}
                            <td className="p-3.5 align-top max-w-[240px]">
                              <p className={`text-xs leading-relaxed ${v.diagnosaType === 'success' ? 'text-emerald-700 font-medium' : v.diagnosaType === 'warning' ? 'text-amber-800 font-medium' : v.diagnosaType === 'error' ? 'text-rose-700 font-medium' : 'text-slate-600'}`}>
                                {v.diagnosa}
                              </p>
                            </td>

                            {/* Performa TikTok */}
                            <td className="p-3.5 align-top text-right">
                              {v.isConnected ? (
                                <div>
                                  <div className="font-bold text-slate-800 text-xs">
                                    {v.views.toLocaleString('id-ID')} <span className="font-normal text-[10px] text-slate-400">views</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    {v.likes.toLocaleString('id-ID')} <span className="text-[10px]">likes</span>
                                  </div>
                                  {v.gmv > 0 && (
                                    <div className="font-bold text-emerald-600 text-xs mt-0.5">
                                      Rp {v.gmv.toLocaleString('id-ID')}
                                    </div>
                                  )}
                                </div>
                              ) : v.isPublicFallback ? (
                                <div>
                                  <span className="inline-block px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[9px] font-semibold mb-0.5">
                                    Publik (Sementara)
                                  </span>
                                  <div className="font-semibold text-slate-700 text-xs">
                                    {v.views.toLocaleString('id-ID')} <span className="font-normal text-[10px] text-slate-400">views</span>
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    {v.likes.toLocaleString('id-ID')} <span className="text-[10px]">likes</span>
                                  </div>
                                </div>
                              ) : (
                                <span className="text-slate-400 italic text-xs">0 views</span>
                              )}
                            </td>

                            {/* Aksi Hapus */}
                            <td className="p-3.5 text-center align-top">
                              {isSelectable ? (
                                <button
                                  onClick={() => handleDeleteSingleVideo(v.id)}
                                  disabled={deletingHistory}
                                  title="Hapus video ini dari database"
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              ) : (
                                <div title="Terkunci: Video memiliki data performa TikTok" className="p-1.5 text-slate-300 flex justify-center cursor-not-allowed">
                                  <Lock className="w-4 h-4 text-emerald-600/70" />
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {totalAuditPages > 1 && (
                <div className="p-3.5 border-t border-slate-200 flex justify-between items-center bg-slate-50 text-xs">
                  <button 
                    disabled={auditPage === 0}
                    onClick={() => setAuditPage(p => p - 1)}
                    className="btn btn-outline text-xs py-1.5 px-3"
                  >
                    Sebelumnya
                  </button>
                  <span className="text-slate-600 font-medium">
                    Halaman {auditPage + 1} dari {totalAuditPages} ({filteredAuditVideos.length} total video)
                  </span>
                  <button 
                    disabled={auditPage >= totalAuditPages - 1}
                    onClick={() => setAuditPage(p => p + 1)}
                    className="btn btn-outline text-xs py-1.5 px-3"
                  >
                    Selanjutnya
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-6 pb-[24px]">
            {/* Summary Stat Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <button 
                onClick={() => { setFilterDraftApproval('all'); setFilterDraftLink('all'); setFilterDraftTiktok('all'); }} 
                className={`p-3 rounded-xl border text-left transition-all ${filterDraftApproval === 'all' && filterDraftLink === 'all' && filterDraftTiktok === 'all' ? 'bg-indigo-50/80 border-indigo-300 ring-2 ring-indigo-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Slot Video</div>
                <div className="text-xl font-bold text-slate-800 mt-1">{draftSummaryMetrics.total}</div>
                <div className="text-[10px] text-slate-400 mt-0.5">Semua slot SOW kreator</div>
              </button>

              <button 
                onClick={() => { setFilterDraftApproval('pending'); setFilterDraftLink('has_draft'); }} 
                className={`p-3 rounded-xl border text-left transition-all ${filterDraftApproval === 'pending' && filterDraftLink === 'has_draft' ? 'bg-amber-50 border-amber-300 ring-2 ring-amber-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-700 uppercase tracking-wider">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500"></span>
                  </span>
                  Siap Di-Review
                </div>
                <div className="text-xl font-bold text-amber-800 mt-1">{draftSummaryMetrics.readyForReview}</div>
                <div className="text-[10px] text-amber-600 mt-0.5">Ada draft & status pending</div>
              </button>

              <button 
                onClick={() => { setFilterDraftApproval('approved'); setFilterDraftLink('all'); }} 
                className={`p-3 rounded-xl border text-left transition-all ${filterDraftApproval === 'approved' && filterDraftLink === 'all' ? 'bg-emerald-50 border-emerald-300 ring-2 ring-emerald-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider">Approved</div>
                <div className="text-xl font-bold text-emerald-800 mt-1">{draftSummaryMetrics.approved}</div>
                <div className="text-[10px] text-emerald-600 mt-0.5">Siap di-upload kreator</div>
              </button>

              <button 
                onClick={() => { setFilterDraftApproval('revisi'); setFilterDraftLink('all'); }} 
                className={`p-3 rounded-xl border text-left transition-all ${filterDraftApproval === 'revisi' ? 'bg-rose-50 border-rose-300 ring-2 ring-rose-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="text-[11px] font-bold text-rose-700 uppercase tracking-wider">Perlu Revisi</div>
                <div className="text-xl font-bold text-rose-800 mt-1">{draftSummaryMetrics.revisi}</div>
                <div className="text-[10px] text-rose-600 mt-0.5">Harus diperbaiki kreator</div>
              </button>

              <button 
                onClick={() => { setFilterDraftApproval('all'); setFilterDraftLink('no_draft'); }} 
                className={`p-3 rounded-xl border text-left transition-all ${filterDraftLink === 'no_draft' ? 'bg-slate-100 border-slate-400 ring-2 ring-slate-200' : 'bg-white border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Belum Setor Draft</div>
                <div className="text-xl font-bold text-slate-700 mt-1">{draftSummaryMetrics.noDraft}</div>
                <div className="text-[10px] text-slate-400 mt-0.5">Menunggu input PIC</div>
              </button>
            </div>

            {/* Draft Video Table */}
            <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
              <table className="w-full text-left border-collapse min-w-[1000px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="p-4 w-12 text-center">#</th>
                    <th className="p-4 min-w-[180px]">Kreator</th>
                    <th className="p-4 w-28">Konsep</th>
                    <th className="p-4 min-w-[280px]">Link Draft Video (GDrive)</th>
                    <th className="p-4 min-w-[240px]">Link Final (TikTok)</th>
                    <th className="p-4 min-w-[180px]">VT Approval (Manager)</th>
                    <th className="p-4 min-w-[240px]">Notes Revisi</th>
                    <th className="p-4 w-28 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className={isFiltering ? "opacity-50 transition-opacity" : "transition-opacity"}>
                  {visibleDraftsData.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="text-center py-12 text-slate-400 italic">
                        Tidak ada draft video yang cocok dengan filter yang dipilih.
                      </td>
                    </tr>
                  ) : (
                    visibleDraftsData.map((v) => {
                      const hasDriveDraft = Boolean(v.link_draft && extractGDriveId(v.link_draft));
                      const matchedConcept = resolveMasterConcept(v.concept, masterConcepts, v.sku_id);
                      const conceptSelectVal = getConceptSelectValue(v.concept, masterConcepts, v.sku_id);
                      const isConceptError = v.concept && !matchedConcept && masterConcepts.length > 0;
                      const gdriveId = extractGDriveId(v.link_draft);
                      const aiInsight = v.id ? aiSyncStatus?.insightsByVideoId?.[Number(v.id)] : undefined;
                      const aiTopConcepts = aiInsight?.top_concepts || [];

                      return (
                        <tr key={`${v.ccId}_${v.urutan}`} className="border-b border-slate-100 hover:bg-slate-50/60 align-top transition-colors">
                          <td className="p-4 text-center">
                            <span className="inline-block px-2 py-0.5 bg-slate-100 text-slate-700 rounded text-xs font-bold">
                              #{v.urutan}
                            </span>
                          </td>
                          <td className="p-4">
                            <div className="flex items-center gap-2">
                              <Link href={`/creator-pool/${v.creatorId}`} className="font-bold text-sm text-indigo-700 hover:underline">
                                @{v.creatorUsername}
                              </Link>
                              {v.creatorTier && (
                                <span className="text-[10px] font-semibold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                                  {v.creatorTier}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 mt-1.5">
                              {v.creatorLink && (
                                <a href={v.creatorLink} target="_blank" rel="noopener noreferrer" className="hover:opacity-80 transition-opacity shrink-0" title="Buka Profil TikTok">
                                  <img src="/logo-tiktok-landscape-button.svg" alt="TikTok" className="h-[18px]" />
                                </a>
                              )}
                              {v.creatorContact && (
                                <a 
                                  href={`https://wa.me/${v.creatorContact.replace(/^0/, '62').replace(/\D/g, '')}`} 
                                  target="_blank" 
                                  rel="noopener noreferrer" 
                                  className="text-[10px] text-emerald-700 hover:underline flex items-center gap-1 font-medium bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200"
                                  title="Chat WhatsApp"
                                >
                                  WA: {v.creatorContact}
                                </a>
                              )}
                            </div>
                          </td>

                          {/* Konsep */}
                          <td className="p-4 align-top">
                            <div className="flex flex-col gap-1.5 pr-2 min-w-[220px] max-w-[300px]">
                              {masterConcepts.length === 0 ? (
                                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-tight flex items-start gap-1.5 shadow-sm">
                                  <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                                  <div className="flex flex-col gap-0.5">
                                    <span className="font-medium">Belum ada konsep di master konsep campaign ini.</span>
                                    <Link 
                                      href={`/campaigns/${campaignId}/concepts`}
                                      className="text-indigo-600 font-bold hover:underline inline-flex items-center gap-1"
                                    >
                                      + Tambah di Menu Konsep
                                    </Link>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5">
                                  <div className="relative flex-1">
                                    <select
                                      className={`select select-sm w-full text-[12px] font-medium rounded-lg border shadow-sm transition-all focus:ring-1 ${
                                        isConceptError 
                                          ? 'border-red-400 bg-red-50 text-red-900 focus:ring-red-400' 
                                          : matchedConcept 
                                            ? 'border-indigo-200 bg-indigo-50/50 text-slate-800 focus:border-indigo-400 focus:ring-indigo-400' 
                                            : 'border-slate-200 bg-white text-slate-600 focus:border-slate-400'
                                      }`}
                                      value={conceptSelectVal}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        if (hasAccess && val !== conceptSelectVal) {
                                          handleUpdateSingleVideoField(v.ccId, v, { 
                                            concept: val,
                                            concept_updated_at: new Date().toISOString(),
                                            concept_updated_by: profile?.nama || 'System'
                                          });
                                        }
                                      }}
                                      disabled={!hasAccess || v.vt_approval === 'approved'}
                                    >
                                      <option value="">- (Belum Dipilih)</option>
                                      {v.concept && !matchedConcept && (
                                        <option value={v.concept}>
                                          [Custom] {v.concept}
                                        </option>
                                      )}
                                      {[...masterConcepts]
                                        .sort((a: any, b: any) => (Number(a.no_konsep) || 0) - (Number(b.no_konsep) || 0))
                                        .map((c: any) => (
                                            <option key={c.id || c.no_konsep} value={getConceptOptionValue(c)}>
                                              {getConceptOptionLabel(c, skus)}
                                            </option>
                                        ))}
                                    </select>
                                  </div>

                                  {matchedConcept && (
                                    <button
                                      type="button"
                                      className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg border border-slate-200 hover:border-indigo-200 transition-colors shrink-0 shadow-sm"
                                      onClick={() => setSelectedConcept(matchedConcept)}
                                      title="Lihat Detail Brief Konsep"
                                    >
                                      <Info className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              )}

                              {isConceptError && (
                                <p className="text-[10px] text-red-500 font-medium leading-tight">
                                  Konsep belum ada di master konsep campaign ini.
                                </p>
                              )}

                              {aiInsight?.status === 'done' && (
                            <div className="flex flex-wrap items-center gap-1 mt-0.5">
                              {v.concept_updated_by === 'AI Auto-Tag' && aiInsight.ai_top1_confidence != null && (
                                <span
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-violet-100 text-violet-800 border border-violet-200"
                                  title={aiTopConcepts[0]?.reason || 'Dipilih otomatis oleh AI'}
                                >
                                  <Sparkles className="w-2.5 h-2.5" />
                                  AI {aiInsight.ai_top1_confidence}%
                                </span>
                              )}
                              {aiInsight.product_match === true && (
                                <span
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  title={aiInsight.visual_product_evidence || 'Produk cocok dengan SKU'}
                                >
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  Produk Cocok
                                </span>
                              )}
                              {aiInsight.product_match === false && (
                                <span
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                                  title={aiInsight.visual_product_evidence || 'Produk tidak sesuai target SKU'}
                                >
                                  <AlertTriangle className="w-2.5 h-2.5" />
                                  Cek Produk
                                </span>
                              )}
                            </div>
                          )}

                          {v.concept && v.concept_updated_at && v.concept_updated_by ? (
                                <p className="text-[9px] text-slate-400 leading-tight">
                                  {formatDateTimeShort(v.concept_updated_at)} ({v.concept_updated_by})
                                </p>
                              ) : null}
                            </div>
                          </td>

                          {/* Link Draft Video GDrive */}
                          <td className="p-4">
                            <div className="flex flex-col gap-1.5">
                              <div className="flex items-center gap-1.5">
                                {hasDriveDraft && (
                                  <button
                                    type="button"
                                    onClick={() => setPlayingDriveId(gdriveId)}
                                    className="p-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 rounded-md transition-colors shrink-0 flex items-center gap-1"
                                    title="Putar Video Draft di Aplikasi"
                                  >
                                    <PlayCircle className="w-4 h-4" />
                                    <span className="text-[11px] font-semibold">Tonton</span>
                                  </button>
                                )}
                                {v.link_draft && (
                                  <a 
                                    href={v.link_draft} 
                                    target="_blank" 
                                    rel="noopener noreferrer" 
                                    className="p-1.5 hover:bg-slate-100 text-slate-500 hover:text-slate-700 rounded-md transition-colors shrink-0" 
                                    title="Buka Link GDrive di Tab Baru"
                                  >
                                    <ExternalLink className="w-4 h-4" />
                                  </a>
                                )}
                                <div className="flex-1">
                                  {hasAccess && v.vt_approval !== 'approved' ? (
                                    <>
                                      <input 
                                        key={`draft_input_${v.ccId}_${v.urutan}_${v.id || 'new'}`}
                                        type="text" 
                                        className="input w-full !text-[12px] !p-1.5"
                                        placeholder="Tempel link GDrive..."
                                        defaultValue={v.link_draft || ''}
                                        onBlur={(e) => {
                                          const val = e.target.value.trim();
                                          if (val !== (v.link_draft || '')) {
                                            if (val && /tiktok\.com/i.test(val)) {
                                              alert("PERHATIAN: Link yang Anda masukkan adalah link TikTok!\n\nKolom ini KHUSUS untuk Link Draft Video (Google Drive).\nLink video TikTok harus diimpor melalui menu 'Import Video TikTok'.");
                                              e.target.value = v.link_draft || '';
                                              return;
                                            }
                                            handleUpdateSingleVideoField(v.ccId, v, { 
                                              link_draft: val,
                                              link_draft_updated_by: profile?.nama || (isExecutive ? 'Executive' : 'Manager'),
                                              link_draft_updated_at: new Date().toISOString()
                                            });
                                          }
                                        }}
                                        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                                      />
                                      {v.link_draft && v.link_draft.trim() !== '' && (
                                        <div className="text-[10px] text-slate-500 leading-tight mt-1 pl-0.5">
                                          {v.link_draft_updated_by ? (
                                            <>Oleh: <span className="font-semibold text-slate-700">{v.link_draft_updated_by}</span></>
                                          ) : null}
                                          {v.link_draft_updated_at && (
                                            <div className="text-[9px] text-slate-400">
                                              {new Date(v.link_draft_updated_at).toLocaleDateString('id-ID', {
                                                day: 'numeric',
                                                month: 'short',
                                                year: 'numeric',
                                                hour: '2-digit',
                                                minute: '2-digit'
                                              })}
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </>
                                  ) : (
                                    v.link_draft ? (
                                      <div>
                                        <a href={v.link_draft} target="_blank" rel="noreferrer" className="text-[12px] text-indigo-600 hover:underline break-all">
                                          {v.link_draft}
                                        </a>
                                        {(v.link_draft_updated_by || v.link_draft_updated_at) && (
                                          <div className="text-[10px] text-slate-500 leading-tight mt-1">
                                            {v.link_draft_updated_by && <>Oleh: <span className="font-semibold text-slate-700">{v.link_draft_updated_by}</span></>}
                                            {v.link_draft_updated_at && (
                                              <div className="text-[9px] text-slate-400">
                                                {new Date(v.link_draft_updated_at).toLocaleDateString('id-ID', {
                                                  day: 'numeric',
                                                  month: 'short',
                                                  year: 'numeric',
                                                  hour: '2-digit',
                                                  minute: '2-digit'
                                                })}
                                              </div>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    ) : <span className="text-slate-300 italic text-[12px]">- Belum diisi -</span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Link Final TikTok */}
                          <td className="p-4">
                            {v.link_video ? (
                              <div className="flex items-center gap-2">
                                <button 
                                  className="btn-icon bg-slate-100 shrink-0 hover:bg-slate-200 transition-colors" 
                                  title="Putar Video TikTok"
                                  onClick={() => {
                                    setPreviewUrl(v.link_video);
                                    setPreviewOpen(true);
                                  }}
                                >
                                  <PlayCircle className="w-4 h-4 text-indigo-600" />
                                </button>
                                <a
                                  href={v.link_video}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[12px] text-indigo-600 hover:underline break-all truncate max-w-[180px]"
                                  title={v.link_video}
                                >
                                  {v.link_video}
                                </a>
                              </div>
                            ) : (
                              <span className="text-slate-400 text-xs italic bg-slate-50 px-2 py-1 rounded border border-slate-100">
                                Belum upload
                              </span>
                            )}
                          </td>

                          {/* VT Approval (Manager & Executive) */}
                          <td className="p-4">
                            {canManageRevisionNotes ? (
                              <div className="flex flex-col gap-1">
                                <div className="flex items-center gap-1.5">
                                  <select 
                                    className={`select !p-1.5 w-[125px] font-bold !text-[12px] border rounded-md shadow-sm transition-colors ${
                                      v.vt_approval === 'approved' ? 'text-emerald-700 bg-emerald-50 border-emerald-300' :
                                      v.vt_approval === 'revisi' ? 'text-rose-700 bg-rose-50 border-rose-300' :
                                      'text-amber-700 bg-amber-50 border-amber-300'
                                    }`}
                                    value={v.vt_approval || 'pending'}
                                    disabled={savingFields[`${v.ccId}_${v.urutan}`]}
                                    onChange={(e) => handleVtApprovalChange(v, e.target.value)}
                                  >
                                    <option value="pending">⏳ Pending</option>
                                    <option value="approved">✅ Approved</option>
                                    <option value="revisi">🔄 Revisi</option>
                                  </select>
                                  {savingFields[`${v.ccId}_${v.urutan}`] && (
                                    <div className="flex items-center gap-1.5 text-[10px] text-indigo-700 font-semibold animate-pulse bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200 shrink-0">
                                      <Loader2 className="w-3 h-3 animate-spin text-indigo-600" />
                                      <span>Menyimpan ke database...</span>
                                    </div>
                                  )}
                                </div>
                                
                                {v.vt_approved_by ? (
                                  <div className="text-[10px] text-slate-500 leading-tight mt-0.5">
                                    Oleh: <span className="font-semibold text-slate-700">{v.vt_approved_by}</span>
                                    {v.vt_approved_at && (
                                      <div className="text-[9px] text-slate-400">
                                        {new Date(v.vt_approved_at).toLocaleDateString('id-ID', {
                                          day: 'numeric',
                                          month: 'short',
                                          year: 'numeric',
                                          hour: '2-digit',
                                          minute: '2-digit'
                                        })}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-[10px] text-slate-400 italic">Belum di-review</span>
                                )}
                              </div>
                            ) : (
                              <div className="flex flex-col gap-1">
                                <span className={`badge ${v.vt_approval === 'approved' ? 'b-success' : v.vt_approval === 'revisi' ? 'b-warning' : 'b-neutral'}`}>
                                  {v.vt_approval === 'approved' ? 'Approved' : v.vt_approval === 'revisi' ? 'Revisi' : 'Pending'}
                                </span>
                                {v.vt_approved_by && (
                                  <span className="text-[10px] text-slate-400">Oleh: {v.vt_approved_by}</span>
                                )}
                              </div>
                            )}
                          </td>

                          {/* Notes Revisi */}
                          <td className="p-4 align-top">
                            {(() => {
                              const isSavingNote = savingFields[`${v.ccId}_${v.urutan}_note`] || savingFields[`${v.campaign_creator_id}_${v.urutan}_note`];
                              const revNote = revisionNotes[`${v.ccId}_${v.urutan}`] || revisionNotes[`${v.campaign_creator_id}_${v.urutan}`];
                              const noteContent = revNote?.isi || revNote?.notes || v.revision_notes || '';
                              const noteAuthor = revNote?.author_name || revNote?.updated_by || v.revision_notes_updated_by || 'Manager';
                              const noteDate = revNote?.updated_at || revNote?.created_at || v.revision_notes_updated_at;
                              const isRevisiStatus = v.vt_approval === 'revisi';

                              if (isSavingNote) {
                                return (
                                  <div className="p-2.5 rounded-lg border border-rose-300 bg-rose-50 text-xs flex items-center gap-2 text-rose-700 font-semibold shadow-sm animate-pulse">
                                    <Loader2 className="w-4 h-4 animate-spin text-rose-600 shrink-0" />
                                    <span>Sedang menyimpan catatan ke database...</span>
                                  </div>
                                );
                              }

                              if (noteContent && noteContent.trim() !== '') {
                                return (
                                  <div className={`p-2.5 rounded-lg border text-xs shadow-sm transition-all ${
                                    isRevisiStatus 
                                      ? 'bg-rose-50/80 border-rose-200 text-rose-950' 
                                      : 'bg-amber-50/60 border-amber-200 text-slate-800'
                                  }`}>
                                    <div className="flex items-start justify-between gap-2 mb-1">
                                      <span className={`text-[10px] font-bold uppercase tracking-wider ${
                                        isRevisiStatus ? 'text-rose-700' : 'text-amber-700'
                                      }`}>
                                        {isRevisiStatus ? 'Catatan Revisi' : 'Riwayat Revisi'}
                                      </span>
                                      {canManageRevisionNotes && (
                                        <button
                                          type="button"
                                          onClick={() => handleOpenRevisionModal(v)}
                                          className="text-slate-400 hover:text-slate-700 p-0.5 hover:bg-white/80 rounded transition-colors"
                                          title="Edit Catatan Revisi (Manager / Eksekutif)"
                                        >
                                          <Edit2 className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                    <p className="whitespace-pre-wrap text-[12px] leading-relaxed break-words font-medium">
                                      {noteContent}
                                    </p>
                                    {(noteAuthor || noteDate) && (
                                      <div className="text-[9px] text-slate-500 mt-1.5 pt-1 border-t border-slate-200/60 flex items-center justify-between">
                                        <span>Oleh: <strong className="text-slate-700">{noteAuthor}</strong></span>
                                        {noteDate && <span>{formatDateTimeShort(noteDate)}</span>}
                                      </div>
                                    )}
                                  </div>
                                );
                              }

                              if (isRevisiStatus) {
                                return (
                                  <div>
                                    {canManageRevisionNotes ? (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenRevisionModal(v)}
                                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold rounded-lg border border-rose-200 transition-colors shadow-sm"
                                      >
                                        <Plus className="w-3.5 h-3.5" />
                                        <span>Tulis Catatan Revisi</span>
                                      </button>
                                    ) : (
                                      <span className="text-xs text-rose-600 italic">Menunggu catatan revisi manager</span>
                                    )}
                                  </div>
                                );
                              }

                              return (
                                <div className="flex items-center gap-2">
                                  <span className="text-slate-300 text-xs italic">-</span>
                                  {canManageRevisionNotes && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenRevisionModal(v)}
                                      className="opacity-0 hover:opacity-100 group-hover:opacity-100 text-slate-400 hover:text-slate-600 p-1 hover:bg-slate-100 rounded transition-opacity"
                                      title="Tambah Catatan Revisi"
                                    >
                                      <Plus className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              );
                            })()}
                          </td>

                          {/* Status */}
                          <td className="p-4 text-center">
                            {v.link_video ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                <CheckCircle2 className="w-3 h-3 text-emerald-600" /> Selesai
                              </span>
                            ) : v.vt_approval === 'approved' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200">
                                <Clock className="w-3 h-3 text-blue-600" /> Siap Post
                              </span>
                            ) : v.link_draft ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                                <Clock className="w-3 h-3 text-amber-600" /> Review
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                                Draft Kosong
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {hasMoreDrafts && (
              <div className="flex justify-center mt-[24px]">
                <button onClick={() => setClientPage(p => p + 1)} className="btn btn-outline">
                  <ChevronDown className="ico" />
                  Tampilkan Lebih Banyak ({visibleDraftsData.length} dari {processedDraftsData.length})
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-[400px] p-0 overflow-hidden bg-black/95 border-none">
          <div className="relative">
            <button 
              onClick={() => setPreviewOpen(false)}
              className="absolute top-2 right-2 z-50 p-2 bg-black/50 hover:bg-black text-white rounded-full transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="w-full min-h-[500px] flex items-center justify-center bg-black pt-12 pb-4 px-4 overflow-y-auto max-h-[85vh]" ref={previewRef}>
              {previewUrl && (() => {
                const match = previewUrl.match(/video\/(\d+)/);
                const videoId = match ? match[1] : '';
                return videoId ? (
                  <iframe 
                    src={`https://www.tiktok.com/player/v1/${videoId}?music_info=1&description=1`}
                    className="w-full h-[600px] max-w-[325px] rounded-lg"
                    allow="fullscreen"
                    title="TikTok Video Player"
                  ></iframe>
                ) : (
                  <p className="text-white text-sm">ID Video tidak valid</p>
                );
              })()}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkImportOpen} onOpenChange={setBulkImportOpen}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-hidden flex flex-col p-0">
          <div className="p-6 border-b border-line shrink-0">
            <h2 className="text-xl font-bold">Bulk Import Link Video</h2>
            <p className="text-sm text-text-soft mt-1">Paste puluhan link video (termasuk vt.tiktok.com) dari Excel. Sistem akan otomatis konversi dan deteksi pemilik video.</p>
          </div>
          
          <div className="p-6 overflow-y-auto flex-1 bg-slate-50 space-y-6">
            <div className="space-y-2">
              <label className="text-sm font-semibold">Paste Link di Sini (Satu baris per link)</label>
              <textarea 
                className="input w-full min-h-[150px] font-mono text-sm leading-relaxed" 
                placeholder="https://vt.tiktok.com/ZSxxxx/&#10;https://www.tiktok.com/@creator/video/123456789"
                value={bulkInput}
                onChange={e => setBulkInput(e.target.value)}
                disabled={bulkProcessing}
              />
            </div>
            
            <div className="flex justify-end">
              <button 
                onClick={handleProcessBulk} 
                disabled={!bulkInput.trim() || bulkProcessing}
                className="btn btn-primary"
              >
                {bulkProcessing && bulkResults.length === 0 ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                {bulkProcessing ? `Memproses ${bulkProgress}/${bulkTotal} Link...` : `Proses ${bulkInput.split('\n').filter(l => l.trim()).length} Link`}
              </button>
            </div>
            
            {bulkResults.length > 0 && (
              <div className="ccard !p-0 overflow-hidden bg-white border border-slate-200">
                <div className="p-4 border-b border-line flex justify-between items-center bg-slate-100">
                  <h3 className="font-semibold text-sm">Hasil Verifikasi</h3>
                  <div className="flex gap-4 text-xs font-medium">
                    <span className="text-emerald-600">✅ {bulkResults.filter(r => r.status === 'valid').length} Valid</span>
                    <span className="text-red-600">❌ {bulkResults.filter(r => r.status !== 'valid').length} Invalid/Duplikat</span>
                  </div>
                </div>
                <div className="max-h-[300px] overflow-y-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 sticky top-0 shadow-sm">
                      <tr>
                        <th className="p-3 font-semibold w-[40%]">Original Link</th>
                        <th className="p-3 font-semibold">Kreator</th>
                        <th className="p-3 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {bulkResults.map((r, i) => (
                        <tr key={i} className={r.status === 'valid' ? 'bg-emerald-50/30' : 'bg-red-50/30'}>
                          <td className="p-3">
                            <div className="font-mono text-[11px] truncate max-w-[300px] text-slate-700" title={r.original}>{r.original}</div>
                            {r.expanded && r.expanded !== r.original && (
                              <div className="font-mono text-[10px] text-text-soft truncate max-w-[300px] mt-1" title={r.expanded}>→ {r.expanded}</div>
                            )}
                          </td>
                          <td className="p-3">
                            {r.username ? <span className="font-medium text-[12px] text-slate-700">@{r.username}</span> : <span className="text-slate-400 italic text-[12px]">-</span>}
                          </td>
                          <td className="p-3">
                            {r.status === 'valid' ? (
                              <span className="text-emerald-600 font-medium text-[11px] flex items-center gap-1">
                                ✅ Siap ditambahkan
                              </span>
                            ) : (
                              <span className="text-red-600 font-medium text-[11px] flex items-center gap-1">
                                ❌ {r.message}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
          
          <div className="p-6 border-t border-line flex justify-between items-center bg-white shrink-0">
             <button onClick={() => setBulkImportOpen(false)} className="btn btn-outline">Tutup</button>
             {bulkResults.filter(r => r.status === 'valid').length > 0 && (
               <button 
                  onClick={handleSaveBulk} 
                  disabled={bulkProcessing}
                  className="btn btn-primary"
               >
                 {bulkProcessing ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                 Simpan {bulkResults.filter(r => r.status === 'valid').length} Link ke Database
               </button>
             )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog open={historyOpen} was converted to tab Riwayat & Audit Import */}

      {/* Modal Brief Konsep */}
      {selectedConcept && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto border border-line">
            <div className="sticky top-0 bg-white border-b border-line px-6 py-4 flex items-center justify-between z-10">
              <div>
                <h3 className="text-lg font-bold text-slate-800">Brief Konsep #{selectedConcept.no_konsep}</h3>
                <p className="text-sm text-slate-500">{selectedConcept.judul_konsep}</p>
              </div>
              <button 
                onClick={() => setSelectedConcept(null)}
                className="p-2 hover:bg-slate-100 text-slate-400 hover:text-slate-600 rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6">
              <table className="w-full text-sm text-left border border-line rounded-lg overflow-hidden">
                <tbody className="divide-y divide-line">
                  <tr className="bg-slate-50"><th className="px-4 py-3 w-1/4 font-semibold text-slate-600">Product</th><td className="px-4 py-3 bg-white">{skus.find(s => s.id === selectedConcept.sku_id)?.nama_produk || '-'}</td></tr>
                  <tr className="bg-slate-50"><th className="px-4 py-3 font-semibold text-slate-600">Tier</th><td className="px-4 py-3 bg-white"><span className="badge b-neutral">{selectedConcept.tier || '-'}</span></td></tr>
                  <tr className="bg-slate-50"><th className="px-4 py-3 font-semibold text-slate-600">Hook</th><td className="px-4 py-3 bg-white whitespace-pre-wrap">{selectedConcept.hook || '-'}</td></tr>
                  <tr className="bg-slate-50"><th className="px-4 py-3 font-semibold text-slate-600">Fitur / USP</th><td className="px-4 py-3 bg-white whitespace-pre-wrap">{selectedConcept.fitur_usp || '-'}</td></tr>
                  <tr className="bg-slate-50"><th className="px-4 py-3 font-semibold text-slate-600">CTA</th><td className="px-4 py-3 bg-white whitespace-pre-wrap">{selectedConcept.cta || '-'}</td></tr>
                </tbody>
              </table>
              <div className="mt-6 flex justify-end">
                <button 
                  onClick={() => setSelectedConcept(null)}
                  className="btn btn-primary"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Video Player (GDrive) */}
      {playingDriveId && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-slate-900/80 backdrop-blur-md">
          <div className="bg-black rounded-xl shadow-2xl w-full max-w-4xl h-[80vh] flex flex-col relative border border-slate-700">
            <div className="absolute -top-12 right-0 flex items-center gap-2">
              <a 
                href={`https://drive.google.com/file/d/${playingDriveId}/view`}
                target="_blank"
                rel="noreferrer"
                className="text-white/70 hover:text-white hover:bg-white/10 px-4 py-2 rounded-full transition-colors text-sm font-medium border border-white/20"
              >
                Buka di Tab Baru
              </a>
              <button 
                onClick={() => setPlayingDriveId(null)}
                className="text-white/70 hover:text-white hover:bg-white/10 px-4 py-2 rounded-full transition-colors flex items-center gap-2 text-sm font-medium border border-white/20"
              >
                Tutup <span className="text-xl leading-none">&times;</span>
              </button>
            </div>
            <div className="flex-1 w-full h-full rounded-xl overflow-hidden bg-black flex items-center justify-center relative">
              <iframe 
                src={`https://drive.google.com/file/d/${playingDriveId}/preview`} 
                className="absolute inset-0 w-full h-full border-0 bg-transparent"
                allow="autoplay; fullscreen; picture-in-picture"
                allowFullScreen
                referrerPolicy="no-referrer"
                title="Google Drive Video Player"
              ></iframe>
            </div>
          </div>
        </div>
      )}

      {/* Revision Note Modal */}
      <Dialog open={revisionModalState.open} onOpenChange={(open) => setRevisionModalState(prev => ({ ...prev, open }))}>
        <DialogContent className="max-w-[480px] p-6 bg-white rounded-2xl shadow-2xl border border-slate-100">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-rose-50 text-rose-600 rounded-xl">
                <RotateCw className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-800 text-base">Catatan Revisi Draft Video</h3>
                <p className="text-xs text-slate-500">
                  Kreator: <strong className="text-indigo-600">@{revisionModalState.video?.creatorUsername}</strong> (Slot #{revisionModalState.video?.urutan})
                </p>
              </div>
            </div>
            <button 
              onClick={() => setRevisionModalState(prev => ({ ...prev, open: false }))}
              className="p-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-full transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="py-4 space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Isi Catatan / Feedback Revisi:
              </label>
              <textarea
                rows={4}
                value={revisionModalState.noteText}
                onChange={(e) => setRevisionModalState(prev => ({ ...prev, noteText: e.target.value }))}
                placeholder="Tuliskan poin-poin yang perlu direvisi oleh kreator / PIC..."
                className="input w-full !p-3 text-sm resize-y min-h-[100px] border border-slate-200 focus:border-rose-400 focus:ring-1 focus:ring-rose-400"
                autoFocus
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Catatan ini akan tetap tersimpan ke database VPS dan dapat dilihat meskipun status video nantinya diubah menjadi Approved.
              </p>
            </div>

            {revisionModalState.isSaving && (
              <div className="flex items-center gap-2.5 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold animate-pulse shadow-sm">
                <Loader2 className="w-4 h-4 animate-spin text-rose-600 shrink-0" />
                <span>Sedang menyimpan catatan ke database VPS... Mohon tunggu sebentar.</span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setRevisionModalState(prev => ({ ...prev, open: false }))}
              className="btn btn-outline text-xs px-4 py-2"
              disabled={revisionModalState.isSaving}
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleSaveRevisionNote}
              className="btn bg-rose-600 hover:bg-rose-700 text-white text-xs px-4 py-2 flex items-center gap-1.5 shadow-sm"
              disabled={revisionModalState.isSaving}
            >
              {revisionModalState.isSaving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Menyimpan ke database...</span>
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  <span>Simpan Catatan</span>
                </>
              )}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
