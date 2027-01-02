"use client";

import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { TrendingUp, Video, Users, Package, Calendar, CheckCircle, CheckCircle2, XCircle, Activity, BarChart3, ChevronDown, ChevronUp, Search, ChevronLeft, ChevronRight, Filter, ArrowUp, ArrowDown, ArrowUpDown, Download, ShoppingCart, Loader2, Eye, ExternalLink, PlayCircle, FileText, X, Clock, Bookmark, ClipboardPaste, Printer } from "lucide-react";
import PortalTutorialModal from "./PortalTutorialModal";
import PortalDailyTrendSection from "./PortalDailyTrendSection";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/Table";
import { submitClientApproval, batchSubmitClientApproval, updateResiByClient, batchUpdateResiByClient, type BatchUpdateData, updateClientNotes } from "../actions/portalActions";
import { sumNum } from "@/utils/computed";
import { formatAbbreviated, formatDateTime, formatDateTimeShort } from "@/utils/formatters";
import WinningProductsShowcase from "@/components/WinningProductsShowcase";
import { useRouter } from "next/navigation";

const SortableHeader = ({ label, sortKey, currentSort, onSort, className = "" }: { label: string, sortKey: string, currentSort: {key: string, direction: 'asc'|'desc'} | null, onSort: (k: string) => void, className?: string }) => {
  return (
    <TableHead className={`py-[16px] cursor-pointer hover:bg-slate-50 transition-colors select-none group ${className}`} onClick={() => onSort(sortKey)}>
      <div className={`flex items-center gap-2 ${className.includes('text-right') ? 'justify-end' : className.includes('text-center') ? 'justify-center' : 'justify-start'}`}>
        {label}
        {currentSort?.key === sortKey ? (
          currentSort.direction === 'asc' ? <ArrowUp className="w-4 h-4 text-blue-600" /> : <ArrowDown className="w-4 h-4 text-blue-600" />
        ) : (
          <ArrowUpDown className="w-4 h-4 text-slate-400 transition-opacity" />
        )}
      </div>
    </TableHead>
  );
};

export default function PortalDashboardClient({ data, campaignId }: { data: any, campaignId: number }) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'performa' | 'approval' | 'sampel' | 'live' | 'video'>('performa');
  const [expandedVideos, setExpandedVideos] = useState<Record<string, boolean>>({});
  const [isApproving, setIsApproving] = useState<number | null>(null);
  const [editedSamples, setEditedSamples] = useState<Record<number, BatchUpdateData>>({});
  const [editedNotesClient, setEditedNotesClient] = useState<Record<number, string>>({});
  const [autoSavingItems, setAutoSavingItems] = useState<Record<number, boolean>>({});
  const [autoSavingNotes, setAutoSavingNotes] = useState<Record<number, boolean>>({});
  const [isSavingBatch, setIsSavingBatch] = useState(false);
  const [showTutorial, setShowTutorial] = useState(false);
  
  // Filter, Sort, & Pagination States
  const PAGE_SIZE = 50;
  
  type SortDirection = 'asc' | 'desc';
  const [performaSort, setPerformaSort] = useState<{key: string, direction: SortDirection}>({ key: 'total_gmv', direction: 'desc' });
  const [listingSort, setListingSort] = useState<{key: string, direction: SortDirection}>({ key: 'username', direction: 'asc' });
  const [sampleSort, setSampleSort] = useState<{key: string, direction: SortDirection}>({ key: 'tanggal_kirim', direction: 'desc' });
  const [liveSort, setLiveSort] = useState<{key: string, direction: SortDirection} | null>(null);
  const [videoSort, setVideoSort] = useState<{key: string, direction: SortDirection} | null>(null);

  const handleSort = (tab: 'performa' | 'listing' | 'sample' | 'live' | 'video', key: string) => {
    const setterMap = { performa: setPerformaSort, listing: setListingSort, sample: setSampleSort, live: setLiveSort, video: setVideoSort };
    // @ts-ignore
    setterMap[tab]((prev: any) => {
      if (prev?.key === key) {
        return { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' };
      }
      return { key, direction: 'asc' };
    });
  };
  const [performaSearch, setPerformaSearch] = useState('');
  const [performaPage, setPerformaPage] = useState(0);

  const [listingSearch, setListingSearch] = useState('');
  const [listingTypeFilter, setListingTypeFilter] = useState('all');
  const [listingStatusFilter, setListingStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [listingPage, setListingPage] = useState(0);
  const [selectedApprovalIds, setSelectedApprovalIds] = useState<Set<number>>(new Set());
  const [isBulkApproving, setIsBulkApproving] = useState(false);
  const [showPasteResiModal, setShowPasteResiModal] = useState(false);
  const [pasteResiText, setPasteResiText] = useState('');
  const [isSavingPasteResi, setIsSavingPasteResi] = useState(false);

  const [sampleSearch, setSampleSearch] = useState('');
  const [sampleStatusFilter, setSampleStatusFilter] = useState('all');
  const [samplePage, setSamplePage] = useState(0);

  const [liveSearch, setLiveSearch] = useState('');
  const [liveFilterType, setLiveFilterType] = useState('all');
  const [livePage, setLivePage] = useState(0);

  const [videoSearch, setVideoSearch] = useState('');
  const [videoPage, setVideoPage] = useState(0);
  const [videoFilterView, setVideoFilterView] = useState<'creator' | 'video'>('creator');
  const [isVideoFiltering, setIsVideoFiltering] = useState(false);

  // New States: Top 10 Leaderboard, Winning Concepts, & Winning Products
  const [top10Tab, setTop10Tab] = useState<'gmv' | 'views' | 'er' | 'itemsSold'>('gmv');
  const [expandedConcepts, setExpandedConcepts] = useState<Record<number, boolean>>({});
  const [selectedConcept, setSelectedConcept] = useState<any | null>(null);
  const toggleConceptExpand = (no: number) => {
    setExpandedConcepts(prev => ({ ...prev, [no]: !prev[no] }));
  };

  // Top 10 Creators Accordion States (Level 1: Creator -> Level 2: Produk -> Level 3: Video)
  const [expandedTopCreators, setExpandedTopCreators] = useState<Record<string, boolean>>({});
  const [expandedCreatorProducts, setExpandedCreatorProducts] = useState<Record<string, boolean>>({});

  const toggleTopCreatorExpand = (username: string) => {
    const key = String(username || '').toLowerCase().trim();
    setExpandedTopCreators(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleCreatorProductExpand = (key: string) => {
    setExpandedCreatorProducts(prev => ({ ...prev, [key]: !prev[key] }));
  };

  // Reset video page and show loading effect when filters change
  React.useEffect(() => {
    setIsVideoFiltering(true);
    setVideoPage(0);
    const timer = setTimeout(() => setIsVideoFiltering(false), 300);
    return () => clearTimeout(timer);
  }, [videoSearch, videoSort, videoFilterView]);

  const [isExporting, setIsExporting] = useState(false);

  // Reset page when tab changes
  React.useEffect(() => {
    setPerformaPage(0);
    setListingPage(0);
    setSamplePage(0);
    setLivePage(0);
    setVideoPage(0);
  }, [activeTab]);

  // Auto-save logic replaces batch save prompt requirement
  React.useEffect(() => {
    // No-op for beforeunload since we auto-save on blur/change
  }, []);

  const { 
    campaign, summary, ccData: approvalList, samples, schedules, videos, skus, 
    rpc, fastCountsData, fastVideoCountsData, initialTotalAdsGmv, 
    totalSales, totalAwareness, salesPerProduct, totalItemsSold,
    metrics, top10Creators, winningConcepts, winningProducts
  } = data;
  
  const isAwareness = campaign?.tipe_campaign === 'awareness' || campaign?.tipe_campaign === 'gmv_awareness';
  const approvedOnlyList = approvalList?.filter((cc: any) => cc.approval === 'approved' || cc.client_approval === 'approved') || [];

  // Map produk yang dipromosikan per kreator beserta performanya (untuk Accordion Top 10 Creators)
  const creatorProductsMap = React.useMemo(() => {
    const map = new Map<string, any[]>();
    (winningProducts || []).forEach((prod: any) => {
      (prod.creators || []).forEach((cr: any) => {
        const u = String(cr.username || '').toLowerCase().trim();
        if (!u) return;
        if (!map.has(u)) {
          map.set(u, []);
        }
        if ((cr.totalVt || cr.total_vt || 0) > 0 || (cr.gmv || 0) > 0 || (cr.itemsSold || cr.items_sold || 0) > 0 || (cr.totalViews || cr.total_views || 0) > 0) {
          map.get(u)!.push({
            product_id: prod.product_id,
            nama_produk: prod.nama_produk,
            gmv: cr.gmv || 0,
            items_sold: cr.itemsSold || cr.items_sold || 0,
            total_vt: cr.totalVt || cr.total_vt || 0,
            total_views: cr.totalViews || cr.total_views || 0,
            videos: cr.videos || [],
          });
        }
      });
    });

    for (const [u, prods] of map.entries()) {
      prods.sort((a, b) => (b.gmv - a.gmv) || (b.total_vt - a.total_vt) || (b.total_views - a.total_views));
    }

    return map;
  }, [winningProducts]);

  const totalApprovedCreators = fastCountsData ? fastCountsData.approved : (rpc?.total_approved_creators !== undefined ? Number(rpc.total_approved_creators) : 0);
  const totalPendingCreators = fastCountsData ? fastCountsData.pending : (rpc?.total_pending_creators !== undefined ? Number(rpc.total_pending_creators) : 0);
  const pendingCreatorsWithVideosCount = fastCountsData ? fastCountsData.pending_with_videos : 0;

  const totalApprovedVideos = fastVideoCountsData ? fastVideoCountsData.total_approved : 0;
  const totalPendingVideos = fastVideoCountsData ? fastVideoCountsData.total_pending : 0;
  const totalCampaignLivestreams = fastVideoCountsData ? fastVideoCountsData.total_livestream : 0;

  const totalOrganic = rpc?.organic_gmv !== undefined ? Number(rpc.organic_gmv) : 0;
  // Use initialTotalAdsGmv for global total consistency with internal dashboard & Ads Report
  const totalAdsGmv = initialTotalAdsGmv || 0; 
  const unattributedGmv = rpc?.unattributed_gmv !== undefined ? Number(rpc.unattributed_gmv) : 0;
  
  // In the Brand Portal, Total Achievement counts ONLY approved organic GMV + Ads GMV.
  const totalAllGmv = totalOrganic + totalAdsGmv;
  const percentGmv = campaign?.target_gmv ? Math.round((totalAllGmv / campaign.target_gmv) * 100) : 0;
  
  const trackedOrganic = totalOrganic;
  const attributionGap = 0; // Hidden in portal
  const gapPercentage = 0;

  const totalCampaignViews = rpc?.total_views !== undefined ? Number(rpc.total_views) : 0;
  const totalCampaignLikes = rpc?.total_likes !== undefined ? Number(rpc.total_likes) : 0;
  const totalCampaignVideos = rpc?.total_videos !== undefined ? Number(rpc.total_videos) : 0;
  
  const creatorsWithVideo = Number(totalSales?.creatorsWithVideo || 0);
  const creatorsWithLive = Number(totalSales?.creatorsWithLive || 0);

  const targetVideo = campaign?.target_video || 0;
  const percentVideo = targetVideo > 0 ? Math.round((totalCampaignVideos / targetVideo) * 100) : 0;
  
  const targetCreator = campaign?.target_creator || 0;
  const percentCapaiCreator = targetCreator > 0 ? Math.round((totalApprovedCreators / targetCreator) * 100) : 0;

  const formatCompactNumber = (num: number | undefined) => {
    if (num === undefined || isNaN(num)) return '0';
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return num.toLocaleString();
  };

  const [toastMessage, setToastMessage] = useState<{message: string, type: 'success' | 'error'} | null>(null);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToastMessage({ message, type });
    setTimeout(() => setToastMessage(null), 3000);
  };

  const getCreatorProfileUrl = (tiktokUid?: string | null, linkAccount?: string | null, username?: string | null) => {
    if (tiktokUid) return `https://www.tiktok.com/share/user/${tiktokUid}`;
    if (linkAccount) return linkAccount;
    const clean = (username || '').replace(/^@/, '').trim();
    return clean ? `https://www.tiktok.com/@${clean}` : '#';
  };

  const handleApproval = async (ccId: number, status: 'approved' | 'rejected') => {
    setIsApproving(ccId);
    try {
      await submitClientApproval(campaignId, ccId, status);
      router.refresh();
      showToast("Persetujuan berhasil disimpan!", "success");
    } catch (err) {
      showToast("Gagal menyimpan persetujuan. Silakan coba lagi.", "error");
    } finally {
      setIsApproving(null);
    }
  };

  const handleBulkApproval = async (status: 'approved' | 'rejected') => {
    const ids = Array.from(selectedApprovalIds);
    if (ids.length === 0) return;
    setIsBulkApproving(true);
    try {
      await batchSubmitClientApproval(campaignId, ids, status);
      setSelectedApprovalIds(new Set());
      router.refresh();
      showToast(`${ids.length} kreator berhasil di-${status === 'approved' ? 'setujui' : 'tolak'}!`, "success");
    } catch (err) {
      showToast("Gagal menyimpan persetujuan massal. Silakan coba lagi.", "error");
    } finally {
      setIsBulkApproving(false);
    }
  };

  const handleQueueUpdate = (addrId: number, field: keyof BatchUpdateData, value: string) => {
    setEditedSamples(prev => ({
      ...prev,
      [addrId]: {
        ...prev[addrId],
        addressId: addrId,
        [field]: value
      }
    }));
  };

  const handleAutoSave = async (addrId: number, field: keyof BatchUpdateData, value: string) => {
    handleQueueUpdate(addrId, field, value);
    setAutoSavingItems(prev => ({ ...prev, [addrId]: true }));
    try {
      await batchUpdateResiByClient(campaignId, [{ addressId: addrId, [field]: value }]);
      
      setEditedSamples(prev => {
        const next = { ...prev };
        if (next[addrId]) {
          delete next[addrId][field];
          if (Object.keys(next[addrId]).length <= 1) { // only addressId left or empty
            delete next[addrId];
          }
        }
        return next;
      });
      router.refresh();
      showToast("Perubahan berhasil disimpan!", "success");
    } catch (err) {
      console.error("Auto-save failed", err);
      showToast("Gagal menyimpan perubahan", "error");
    } finally {
      setAutoSavingItems(prev => ({ ...prev, [addrId]: false }));
    }
  };

  const handleNotesClientAutoSave = async (ccId: number, value: string) => {
    setAutoSavingNotes(prev => ({ ...prev, [ccId]: true }));
    try {
      await updateClientNotes(campaignId, ccId, value);
      router.refresh();
    } catch (err) {
      console.error("Failed to save client notes", err);
    } finally {
      setAutoSavingNotes(prev => ({ ...prev, [ccId]: false }));
    }
  };

  const handleBatchSave = async () => {
    const updates = Object.values(editedSamples);
    if (updates.length === 0) return;

    setIsSavingBatch(true);
    try {
      await batchUpdateResiByClient(campaignId, updates);
      setEditedSamples({});
      router.refresh();
      showToast("Semua perubahan berhasil disimpan!", "success");
    } catch (err) {
      showToast("Gagal menyimpan perubahan. Silakan coba lagi.", "error");
    } finally {
      setIsSavingBatch(false);
    }
  };

  // ============================
  // EXPORT TO EXCEL (EXCELJS) - LAPORAN LENGKAP, BERWARNA & BERGARIS UNTUK BRAND
  // ============================
  const handleExportExcel = async () => {
    setIsExporting(true);
    try {
      const ExcelJSModule = await import('exceljs');
      const ExcelJS = (ExcelJSModule as any).default || ExcelJSModule;
      const wb = new ExcelJS.Workbook();
      wb.creator = 'TNT Project Tracking System';
      wb.created = new Date();

      // Style definitions
      const thinBorder: any = {
        top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
        left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
        bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
        right: { style: 'thin', color: { argb: 'FFD1D5DB' } }
      };

      const headerBorder: any = {
        top: { style: 'thin', color: { argb: 'FF475569' } },
        left: { style: 'thin', color: { argb: 'FF475569' } },
        bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        right: { style: 'thin', color: { argb: 'FF475569' } }
      };

      const formatDateStr = (d: any) => {
        if (!d) return '-';
        try {
          return new Date(d).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
        } catch {
          return String(d);
        }
      };

      // Helper pembuat sheet tabel berdesain rapi
      const addStyledTableSheet = (
        sheetName: string,
        titleText: string,
        headerColorArgb: string,
        columns: {
          header: string;
          key: string;
          width?: number;
          align?: 'left' | 'center' | 'right';
          isCurrency?: boolean;
          isNumber?: boolean;
          isLink?: boolean;
        }[],
        rows: any[]
      ) => {
        const ws = wb.addWorksheet(sheetName, {
          views: [{ showGridLines: true }]
        });

        // 1. Title Banner
        const titleRow = ws.addRow([titleText]);
        titleRow.height = 30;
        titleRow.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F172A' } };
        titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };

        // 2. Subtitle info
        const subRow = ws.addRow([`Total: ${rows.length} Baris Data  |  Diexport: ${new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`]);
        subRow.height = 18;
        subRow.getCell(1).font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF64748B' } };
        subRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };

        ws.addRow([]); // Blank spacer

        // 3. Table Header
        const headerValues = columns.map(c => c.header);
        const headerRow = ws.addRow(headerValues);
        headerRow.height = 28;
        headerRow.eachCell((cell: any, colIdx: number) => {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: headerColorArgb }
          };
          cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
          cell.alignment = {
            vertical: 'middle',
            horizontal: columns[colIdx - 1]?.align || 'left',
            wrapText: true
          };
          cell.border = headerBorder;
        });

        // 4. Data Rows
        rows.forEach((rowData, rIdx) => {
          const rowValues = columns.map(c => rowData[c.key] ?? '-');
          const r = ws.addRow(rowValues);
          r.height = 22;
          const isEven = rIdx % 2 === 1;
          const rowBgColor = isEven ? 'FFF8FAFC' : 'FFFFFFFF';

          r.eachCell((cell: any, colIdx: number) => {
            const colDef = columns[colIdx - 1];
            cell.fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: rowBgColor }
            };
            cell.border = thinBorder;
            cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
            cell.alignment = {
              vertical: 'middle',
              horizontal: colDef?.align || 'left'
            };

            // Formatting
            if (colDef?.isCurrency && typeof cell.value === 'number') {
              cell.numFmt = '"Rp" #,##0';
              if (cell.value > 0) {
                cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
              }
            } else if (colDef?.isNumber && typeof cell.value === 'number') {
              cell.numFmt = '#,##0';
            } else if (colDef?.isLink && cell.value && String(cell.value).startsWith('http')) {
              const url = String(cell.value);
              cell.value = { text: 'Buka Video TikTok', hyperlink: url };
              cell.font = { name: 'Calibri', size: 10, underline: true, color: { argb: 'FF2563EB' } };
            }
          });
        });

        // 5. Auto Column Widths
        columns.forEach((col, idx) => {
          let maxLen = col.header.length;
          rows.forEach(r => {
            const val = r[col.key];
            const len = val != null ? String(val).length : 0;
            if (len > maxLen) maxLen = len;
          });
          ws.getColumn(idx + 1).width = Math.min(Math.max(maxLen + 4, col.width || 12), 65);
        });

        return ws;
      };

      // ─────────────────────────────────────────────
      // Sheet 1: Ringkasan Campaign (Executive Summary)
      // ─────────────────────────────────────────────
      const wsSummary = wb.addWorksheet('Ringkasan Campaign', {
        views: [{ showGridLines: true }]
      });

      // Title Banner
      const titleRow = wsSummary.addRow(['RINGKASAN PERFORMA CAMPAIGN']);
      titleRow.height = 32;
      titleRow.getCell(1).font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FF0F172A' } };
      titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };

      const subRow = wsSummary.addRow(['Portal Resmi Brand Tracking System']);
      subRow.height = 18;
      subRow.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF64748B' } };

      wsSummary.addRow([]); // Spacer

      // Campaign Info Table
      const infoData = [
        ['Nama Campaign', campaign?.nama || '-'],
        ['Tipe Campaign', (campaign?.tipe_campaign || '-').toUpperCase()],
        ['Status Campaign', (campaign?.status || 'aktif').toUpperCase()],
        ['Periode Campaign', `${campaign?.start_date ? formatDateStr(campaign.start_date) : '-'} s/d ${campaign?.end_date ? formatDateStr(campaign.end_date) : '-'}`],
        ['Waktu Export Data', new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })]
      ];

      infoData.forEach(([label, val]) => {
        const r = wsSummary.addRow([label, val]);
        r.height = 22;
        r.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
        r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        r.getCell(1).border = thinBorder;
        r.getCell(2).font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
        r.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
        r.getCell(2).border = thinBorder;
      });

      wsSummary.addRow([]); // Spacer

      // Section 1: KPI
      const kpiTitleRow = wsSummary.addRow(['INDIKATOR PENCAPAIAN UTAMA (KPI)']);
      kpiTitleRow.height = 24;
      kpiTitleRow.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1E3A8A' } };

      const kpiHeaderRow = wsSummary.addRow(['Indikator Metrik', 'Target Campaign', 'Realisasi Saat Ini', 'Persentase Capaian']);
      kpiHeaderRow.height = 28;
      kpiHeaderRow.eachCell((cell: any, cIdx: number) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.border = headerBorder;
        cell.alignment = { vertical: 'middle', horizontal: cIdx === 1 ? 'left' : (cIdx === 4 ? 'center' : 'right') };
      });

      const kpiItems = [
        { label: 'Total GMV Penjualan', target: Number(campaign?.target_gmv) || 0, realisasi: totalAllGmv, percent: `${percentGmv}%`, isCurrency: true },
        { label: 'GMV Penjualan Organik', target: null, realisasi: totalOrganic, percent: '-', isCurrency: true },
        { label: 'GMV Video Shopping Ads', target: null, realisasi: totalAdsGmv, percent: '-', isCurrency: true },
        { label: 'Total Capaian Video (VT)', target: Number(campaign?.target_video) || 0, realisasi: totalCampaignVideos, percent: `${percentVideo}%`, isNumber: true },
        { label: 'Total Kreator Approved', target: Number(campaign?.target_creator) || 0, realisasi: totalApprovedCreators, percent: `${percentCapaiCreator}%`, isNumber: true },
        { label: 'Total Livestream', target: Number(campaign?.target_live) || 0, realisasi: totalCampaignLivestreams, percent: '-', isNumber: true },
        { label: 'Total Video Views', target: Number(campaign?.target_views) || 0, realisasi: totalCampaignViews, percent: '-', isNumber: true },
        { label: 'Total Video Likes', target: null, realisasi: totalCampaignLikes, percent: '-', isNumber: true },
        { label: 'Total Item Terjual (Pcs)', target: null, realisasi: totalItemsSold || 0, percent: '-', isNumber: true }
      ];

      kpiItems.forEach((kpi, idx) => {
        const r = wsSummary.addRow([
          kpi.label,
          kpi.target !== null ? kpi.target : '-',
          kpi.realisasi,
          kpi.percent
        ]);
        r.height = 22;
        const rowBg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';

        r.eachCell((cell: any, colIdx: number) => {
          cell.border = thinBorder;
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
          cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
          cell.alignment = { vertical: 'middle', horizontal: colIdx === 1 ? 'left' : (colIdx === 4 ? 'center' : 'right') };

          if (kpi.isCurrency && typeof cell.value === 'number') {
            cell.numFmt = '"Rp" #,##0';
            if (colIdx === 3) {
              cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
            }
          } else if (kpi.isNumber && typeof cell.value === 'number') {
            cell.numFmt = '#,##0';
            if (colIdx === 3) {
              cell.font = { name: 'Calibri', size: 10, bold: true };
            }
          }
        });
      });

      wsSummary.addRow([]); // Spacer

      // Section 2: SKU Performance
      const skuTitleRow = wsSummary.addRow(['PERFORMA PENJUALAN PER PRODUK / SKU']);
      skuTitleRow.height = 24;
      skuTitleRow.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF334155' } };

      const skuHeaderRow = wsSummary.addRow(['No', 'Product ID', 'Nama Produk', 'Total GMV', 'Item Terjual (Pcs)']);
      skuHeaderRow.height = 28;
      skuHeaderRow.eachCell((cell: any, cIdx: number) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
        cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.border = headerBorder;
        cell.alignment = { vertical: 'middle', horizontal: cIdx === 1 ? 'center' : (cIdx === 4 || cIdx === 5 ? 'right' : 'left') };
      });

      (salesPerProduct || []).forEach((p: any, idx: number) => {
        const r = wsSummary.addRow([
          idx + 1,
          p.product_id || '-',
          p.nama_produk || '-',
          Number(p.gmv) || 0,
          Number(p.items_sold) || 0
        ]);
        r.height = 22;
        const rowBg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';

        r.eachCell((cell: any, colIdx: number) => {
          cell.border = thinBorder;
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
          cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
          if (colIdx === 1) cell.alignment = { vertical: 'middle', horizontal: 'center' };
          else if (colIdx === 2 || colIdx === 3) cell.alignment = { vertical: 'middle', horizontal: 'left' };
          else cell.alignment = { vertical: 'middle', horizontal: 'right' };

          if (colIdx === 4 && typeof cell.value === 'number') {
            cell.numFmt = '"Rp" #,##0';
            cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF047857' } };
          } else if (colIdx === 5 && typeof cell.value === 'number') {
            cell.numFmt = '#,##0';
          }
        });
      });

      wsSummary.columns = [
        { width: 28 },
        { width: 28 },
        { width: 45 },
        { width: 22 },
        { width: 20 }
      ];

      // ─────────────────────────────────────────────
      // Sheet 2: Performa Bulanan (Monthly Breakdown)
      // ─────────────────────────────────────────────
      const monthlyRows = (data.monthlyStats || []).map((m: any) => {
        let monthLabel = m.month || '-';
        try {
          const d = new Date(m.month + '-01');
          monthLabel = d.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
        } catch {}

        return {
          month: monthLabel,
          gmvTotal: Number(m.gmvTotal) || 0,
          gmvOrganic: Number(m.gmvOrganic) || 0,
          gmvAds: Number(m.gmvAds) || 0,
          totalVideos: Number(m.totalVideos) || 0,
          totalVideoCreators: Number(m.totalVideoCreators) || 0,
          totalLiveSessions: Number(m.totalLiveSessions) || 0
        };
      });

      addStyledTableSheet(
        'Performa Bulanan',
        'PERFORMA BULANAN CAMPAIGN',
        'FF3730A3', // Deep Indigo
        [
          { header: 'Bulan', key: 'month', width: 20, align: 'left' },
          { header: 'Total GMV', key: 'gmvTotal', width: 22, align: 'right', isCurrency: true },
          { header: 'Sales Organik', key: 'gmvOrganic', width: 22, align: 'right', isCurrency: true },
          { header: 'Video Shopping Ads', key: 'gmvAds', width: 22, align: 'right', isCurrency: true },
          { header: 'Video Diposting (VT)', key: 'totalVideos', width: 20, align: 'right', isNumber: true },
          { header: 'Kreator Aktif VT', key: 'totalVideoCreators', width: 18, align: 'right', isNumber: true },
          { header: 'Sesi Livestream', key: 'totalLiveSessions', width: 18, align: 'right', isNumber: true }
        ],
        monthlyRows
      );

      // ─────────────────────────────────────────────
      // Sheet 3: Listing Kreator (All & Approved)
      // ─────────────────────────────────────────────
      const creatorRows = (approvalList || []).map((cc: any, idx: number) => {
        const gmvOrg = Number(cc.gmv_organic) || 0;
        const gmvAds = Number(cc.gmv_ads) || 0;
        const totGmv = gmvOrg + gmvAds;
        return {
          no: idx + 1,
          username: cc.creators?.username || cc.username || 'Unknown',
          nama_asli: cc.creators?.nama_asli || cc.nama_asli || '-',
          tier: cc.tier || 'Nano',
          level: cc.level || '-',
          followers: Number(cc.followers) || 0,
          content_type: cc.content_type || '-',
          qty_vt: Number(cc.qty_vt) || 0,
          qty_live: Number(cc.qty_live) || 0,
          status_internal: cc.approval === 'approved' ? 'Approved' : (cc.approval === 'alternate' ? 'Alternate' : 'Pending'),
          status_client: cc.client_approval === 'approved' ? 'Approved' : (cc.client_approval === 'rejected' ? 'Rejected' : 'Pending Review'),
          total_gmv: totGmv,
          gmv_organic: gmvOrg,
          gmv_ads: gmvAds,
          items_sold: Number(cc.items_sold) || 0,
          total_vt: Number(cc.total_vt) || 0,
          total_livestreams: Number(cc.total_livestreams) || 0
        };
      });

      addStyledTableSheet(
        'Listing Kreator',
        'DAFTAR KREATOR & PERFORMA',
        'FF065F46', // Deep Emerald
        [
          { header: 'No', key: 'no', width: 8, align: 'center', isNumber: true },
          { header: 'Username Kreator', key: 'username', width: 24, align: 'left' },
          { header: 'Nama Lengkap', key: 'nama_asli', width: 24, align: 'left' },
          { header: 'Tier', key: 'tier', width: 12, align: 'center' },
          { header: 'Level', key: 'level', width: 10, align: 'center' },
          { header: 'Followers', key: 'followers', width: 16, align: 'right', isNumber: true },
          { header: 'Tipe Konten', key: 'content_type', width: 16, align: 'center' },
          { header: 'Target VT', key: 'qty_vt', width: 12, align: 'right', isNumber: true },
          { header: 'Target Live', key: 'qty_live', width: 12, align: 'right', isNumber: true },
          { header: 'Status Internal', key: 'status_internal', width: 16, align: 'center' },
          { header: 'Status Approval Brand', key: 'status_client', width: 20, align: 'center' },
          { header: 'Total GMV', key: 'total_gmv', width: 20, align: 'right', isCurrency: true },
          { header: 'GMV Organik', key: 'gmv_organic', width: 20, align: 'right', isCurrency: true },
          { header: 'GMV Ads', key: 'gmv_ads', width: 20, align: 'right', isCurrency: true },
          { header: 'Item Terjual', key: 'items_sold', width: 14, align: 'right', isNumber: true },
          { header: 'Total Video (VT)', key: 'total_vt', width: 16, align: 'right', isNumber: true },
          { header: 'Total Livestream', key: 'total_livestreams', width: 16, align: 'right', isNumber: true }
        ],
        creatorRows
      );

      // ─────────────────────────────────────────────
      // Sheet 4: Katalog Video & VT (All Videos)
      // ─────────────────────────────────────────────
      const videoRows: any[] = [];
      let vCounter = 1;
      (validVideos || []).forEach((creatorGroup: any) => {
        const crUsername = creatorGroup.creator_username || 'Unknown';
        (creatorGroup.videos || []).forEach((v: any) => {
          if (!v.link_video && !v.content_uid) return;
          let postDate = '-';
          if (v.post_time) {
            try {
              postDate = new Date(v.post_time).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            } catch {
              postDate = String(v.post_time);
            }
          } else if (v.created_at) {
            try {
              postDate = new Date(v.created_at).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
            } catch {
              postDate = String(v.created_at);
            }
          }

          videoRows.push({
            no: vCounter++,
            creator: crUsername,
            post_time: postDate,
            link_video: v.link_video || '-',
            content_uid: v.content_uid ? String(v.content_uid).replace(/^video_/, '') : '-',
            concept: v.concept || '-',
            views: Number(v.views) || 0,
            likes: Number(v.likes) || 0,
            gmv: Number(v.gmv) || 0,
            source: v.isAuto ? 'Auto-Sync TikTok' : 'Input Manual PIC'
          });
        });
      });

      addStyledTableSheet(
        'Katalog Video & VT',
        'KATALOG VIDEO TIKTOK & VT',
        'FF5B21B6', // Deep Violet
        [
          { header: 'No', key: 'no', width: 8, align: 'center', isNumber: true },
          { header: 'Kreator', key: 'creator', width: 24, align: 'left' },
          { header: 'Tanggal Posting', key: 'post_time', width: 22, align: 'center' },
          { header: 'Link Video TikTok', key: 'link_video', width: 35, align: 'left', isLink: true },
          { header: 'Video ID / UID', key: 'content_uid', width: 24, align: 'center' },
          { header: 'Konsep', key: 'concept', width: 18, align: 'left' },
          { header: 'Views', key: 'views', width: 16, align: 'right', isNumber: true },
          { header: 'Likes', key: 'likes', width: 14, align: 'right', isNumber: true },
          { header: 'Sales GMV', key: 'gmv', width: 20, align: 'right', isCurrency: true },
          { header: 'Sumber Data', key: 'source', width: 20, align: 'center' }
        ],
        videoRows
      );

      // ─────────────────────────────────────────────
      // Sheet 5: Sesi Livestream (Actual Lives)
      // ─────────────────────────────────────────────
      const liveRows = (data.actualLives || []).map((l: any, idx: number) => {
        const views = Number(l.video_views) || 0;
        const gmv = Number(l.gmv) || 0;
        const gpm = views > 0 ? Math.round((gmv / views) * 1000) : 0;
        let startTimeFormatted = '-';
        if (l.start_time) {
          try {
            startTimeFormatted = new Date(l.start_time).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
          } catch {
            startTimeFormatted = String(l.start_time);
          }
        }

        return {
          no: idx + 1,
          creator: l.creator_username || 'Unknown',
          name: l.livestream_name || '-',
          start_time: startTimeFormatted,
          duration: l.duration_str || '-',
          content_uid: l.content_uid || '-',
          views: views,
          likes: Number(l.video_likes) || 0,
          orders: Number(l.orders) || 0,
          gmv: gmv,
          gpm: gpm
        };
      });

      addStyledTableSheet(
        'Sesi Livestream',
        'SESI LIVESTREAM CAMPAIGN',
        'FF9F1239', // Dark Rose
        [
          { header: 'No', key: 'no', width: 8, align: 'center', isNumber: true },
          { header: 'Kreator', key: 'creator', width: 24, align: 'left' },
          { header: 'Judul Livestream', key: 'name', width: 30, align: 'left' },
          { header: 'Tanggal & Waktu', key: 'start_time', width: 22, align: 'center' },
          { header: 'Durasi', key: 'duration', width: 16, align: 'center' },
          { header: 'Room ID', key: 'content_uid', width: 24, align: 'center' },
          { header: 'Views', key: 'views', width: 16, align: 'right', isNumber: true },
          { header: 'Likes', key: 'likes', width: 14, align: 'right', isNumber: true },
          { header: 'Orders', key: 'orders', width: 12, align: 'right', isNumber: true },
          { header: 'GMV Live', key: 'gmv', width: 20, align: 'right', isCurrency: true },
          { header: 'GPM (GMV / 1K Views)', key: 'gpm', width: 24, align: 'right', isCurrency: true }
        ],
        liveRows
      );

      // ─────────────────────────────────────────────
      // Sheet 6: Sampel & Pengiriman (Logistik)
      // ─────────────────────────────────────────────
      const sampleRows = (samples || []).map((addr: any, idx: number) => {
        const cc = approvalList?.find((c: any) => c.id === addr.campaign_creator_id);
        const skuNames = (cc?.assigned_sku_ids || []).map((id: number) => {
          const sku = skus?.find((s: any) => s.id === id);
          return sku ? sku.nama_produk : '';
        }).filter(Boolean).join(', ');

        const tglKirim = addr.tanggal_kirim ? formatDateStr(addr.tanggal_kirim) : '-';

        const fullAddress = [
          addr.nama_jalan,
          addr.kelurahan ? `Kel. ${addr.kelurahan}` : '',
          addr.kecamatan ? `Kec. ${addr.kecamatan}` : '',
          addr.kabupaten_kota,
          addr.provinsi,
          addr.kode_pos
        ].filter(Boolean).join(', ');

        return {
          no: idx + 1,
          username: cc?.creators?.username || addr.creator_username || 'Unknown',
          nama_penerima: addr.nama_penerima || '-',
          no_whatsapp: cc?.no_whatsapp || addr.no_whatsapp || '-',
          skus: skuNames || '-',
          alamat_lengkap: fullAddress || '-',
          provinsi: addr.provinsi || '-',
          kabupaten_kota: addr.kabupaten_kota || '-',
          kecamatan: addr.kecamatan || '-',
          kelurahan: addr.kelurahan || '-',
          kode_pos: addr.kode_pos || '-',
          ekspedisi: addr.ekspedisi || '-',
          resi: addr.resi || '-',
          tanggal_kirim: tglKirim,
          proses: addr.proses || 'Belum diproses',
          notes: addr.notes || '-'
        };
      });

      addStyledTableSheet(
        'Sampel & Pengiriman',
        'LOGISTIK PENGIRIMAN SAMPEL',
        'FF334155', // Slate
        [
          { header: 'No', key: 'no', width: 8, align: 'center', isNumber: true },
          { header: 'Username Kreator', key: 'username', width: 22, align: 'left' },
          { header: 'Nama Penerima', key: 'nama_penerima', width: 22, align: 'left' },
          { header: 'No WhatsApp', key: 'no_whatsapp', width: 18, align: 'center' },
          { header: 'Produk / SKU', key: 'skus', width: 30, align: 'left' },
          { header: 'Alamat Lengkap', key: 'alamat_lengkap', width: 45, align: 'left' },
          { header: 'Provinsi', key: 'provinsi', width: 18, align: 'left' },
          { header: 'Kota / Kabupaten', key: 'kabupaten_kota', width: 20, align: 'left' },
          { header: 'Kecamatan', key: 'kecamatan', width: 18, align: 'left' },
          { header: 'Kelurahan', key: 'kelurahan', width: 18, align: 'left' },
          { header: 'Kode Pos', key: 'kode_pos', width: 12, align: 'center' },
          { header: 'Kurir Ekspedisi', key: 'ekspedisi', width: 16, align: 'center' },
          { header: 'Nomor Resi', key: 'resi', width: 24, align: 'center' },
          { header: 'Tanggal Kirim', key: 'tanggal_kirim', width: 16, align: 'center' },
          { header: 'Status Pengiriman', key: 'proses', width: 20, align: 'center' },
          { header: 'Catatan', key: 'notes', width: 24, align: 'left' }
        ],
        sampleRows
      );

      // Generate buffer & trigger browser download
      const cleanName = (campaign?.nama || 'Campaign').replace(/[\\/:*?"<>|]/g, '_').trim();
      const exportDate = new Date().toISOString().slice(0, 10);
      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `${cleanName}_Laporan_Lengkap_Portal_${exportDate}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(downloadUrl);

      showToast("Berhasil mengekspor Laporan Excel Berdesain Lengkap!", "success");

    } catch (err) {
      console.error("Failed to export excel:", err);
      showToast("Gagal mengekspor file Excel.", "error");
    } finally {
      setIsExporting(false);
    }
  };

  // ============================
  // DERIVED DATA FOR PAGINATION & SORTING
  // ============================

  const genericSort = (arr: any[], sortConfig: {key: string, direction: SortDirection}, getValue: (item: any) => any) => {
    return [...arr].sort((a, b) => {
      let valA = getValue(a);
      let valB = getValue(b);
      // Handle string comparison gracefully
      if (typeof valA === 'string') valA = valA.toLowerCase();
      if (typeof valB === 'string') valB = valB.toLowerCase();
      
      if (valA === valB) return 0;
      // Handle undefined/null (push them to the end)
      if (valA === undefined || valA === null) return 1;
      if (valB === undefined || valB === null) return -1;
      
      const comparison = valA > valB ? 1 : -1;
      return sortConfig.direction === 'asc' ? comparison : -comparison;
    });
  };

  // 1. Performa (Wajib match dengan Internal App: HANYA APPROVED CREATORS)
  let filteredPerforma = approvedOnlyList.filter((cc: any) => {
    if (performaSearch && !cc.creators?.username?.toLowerCase().includes(performaSearch.toLowerCase())) return false;
    return true;
  });
  filteredPerforma = genericSort(filteredPerforma, performaSort, (c) => {
    if (performaSort.key === 'username') return c.creators?.username;
    if (performaSort.key === 'total_vt') {
       return c.total_vt || 0;
    }
    if (performaSort.key === 'total_live') return c.total_livestreams || 0;
    if (performaSort.key === 'items_sold') return c.items_sold || 0;
    if (performaSort.key === 'gmv_organic') return c.gmv_organic || 0;
    if (performaSort.key === 'gmv_ads') return c.gmv_ads || 0;
    if (performaSort.key === 'total_gmv') return (c.gmv_organic || 0) + (c.gmv_ads || 0);
    return 0;
  });
  const performaTotalPages = Math.ceil(filteredPerforma.length / PAGE_SIZE) || 1;
  const paginatedPerforma = filteredPerforma.slice(performaPage * PAGE_SIZE, (performaPage + 1) * PAGE_SIZE);

  // 2. Listing (Wajib match dengan Internal App: HANYA APPROVED CREATORS)
  let filteredListing = approvalList.filter((cc: any) => {
    if (cc.approval !== 'approved') return false;
    if (listingSearch && !cc.creators?.username?.toLowerCase().includes(listingSearch.toLowerCase())) return false;
    if (listingTypeFilter !== 'all' && cc.content_type?.toLowerCase() !== listingTypeFilter.toLowerCase()) return false;
    if (campaign.require_client_approval && listingStatusFilter !== 'all') {
      const st = (cc.client_approval || 'pending').toLowerCase();
      if (st !== listingStatusFilter) return false;
    }
    return true;
  });
  filteredListing = genericSort(filteredListing, listingSort, (c) => {
    if (listingSort.key === 'username') return c.creators?.username;
    if (listingSort.key === 'followers') return c.followers || 0;
    if (listingSort.key === 'level') return c.level;
    if (listingSort.key === 'tier') return c.tier;
    if (listingSort.key === 'content_type') return c.content_type;
    if (listingSort.key === 'sample_progress') return c.sample_progress;
    if (listingSort.key === 'status_approval') return c.client_approval;
    return 0;
  });
  const listingTotalPages = Math.ceil(filteredListing.length / PAGE_SIZE) || 1;
  const paginatedListing = filteredListing.slice(listingPage * PAGE_SIZE, (listingPage + 1) * PAGE_SIZE);

  // 3. Sampel
  let filteredSamples = samples.filter((addr: any) => {
    const cc = approvalList.find((c: any) => c.id === addr.campaign_creator_id);
    
    // Only approved creators
    if (cc?.approval !== 'approved' && cc?.client_approval !== 'approved') return false;

    const username = cc?.creators?.username || '';
    const resiStr = (editedSamples[addr.id]?.resi ?? addr.resi) || '';
    const prosesStr = (editedSamples[addr.id]?.proses ?? addr.proses) || 'Belum diproses';

    if (sampleSearch && !username.toLowerCase().includes(sampleSearch.toLowerCase()) && !resiStr.toLowerCase().includes(sampleSearch.toLowerCase())) return false;
    
    if (sampleStatusFilter === 'resi_belum' && resiStr.trim() !== '') return false;
    if (sampleStatusFilter === 'resi_sudah' && resiStr.trim() === '') return false;
    if (sampleStatusFilter !== 'all' && sampleStatusFilter !== 'resi_belum' && sampleStatusFilter !== 'resi_sudah') {
      if (prosesStr.toLowerCase() !== sampleStatusFilter.toLowerCase()) return false;
    }
    
    return true;
  });
  filteredSamples = genericSort(filteredSamples, sampleSort, (addr) => {
    const cc = approvalList.find((c: any) => c.id === addr.campaign_creator_id);
    if (sampleSort.key === 'username') return cc?.creators?.username;
    if (sampleSort.key === 'proses') return addr.proses;
    if (sampleSort.key === 'tanggal_kirim') return new Date(addr.tanggal_kirim || 0).getTime();
    if (sampleSort.key === 'resi') return addr.resi;
    return 0;
  });
  const sampleTotalPages = Math.ceil(filteredSamples.length / PAGE_SIZE) || 1;
  const paginatedSamples = filteredSamples.slice(samplePage * PAGE_SIZE, (samplePage + 1) * PAGE_SIZE);

  const approvedSamplesAll = samples.filter((addr: any) => {
    const cc = approvalList.find((c: any) => c.id === addr.campaign_creator_id);
    return cc?.approval === 'approved' || cc?.client_approval === 'approved';
  });
  const sampleWithResiCount = approvedSamplesAll.filter((addr: any) => ((editedSamples[addr.id]?.resi ?? addr.resi) || '').trim() !== '').length;
  const sampleMissingResiCount = Math.max(0, approvedSamplesAll.length - sampleWithResiCount);

  // Parse paste resi dari Excel: format per baris -> username [TAB/koma/titik-koma] resi [opsional ekspedisi]
  const parsedPasteResiRows = (() => {
    if (!pasteResiText.trim()) return [];
    const addrByUsername = new Map<string, any>();
    for (const addr of approvedSamplesAll) {
      const cc = approvalList.find((c: any) => c.id === addr.campaign_creator_id);
      const u = (cc?.creators?.username || '').toLowerCase().replace(/^@/, '').trim();
      if (u && !addrByUsername.has(u)) addrByUsername.set(u, addr);
    }
    return pasteResiText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, idx) => {
        const cols = line.includes('\t') ? line.split('\t') : line.includes(';') ? line.split(';') : line.split(',');
        const rawUser = (cols[0] || '').replace(/^@/, '').trim();
        const resi = (cols[1] || '').trim();
        const ekspedisi = (cols[2] || '').trim();
        const matchedAddr = addrByUsername.get(rawUser.toLowerCase());
        return {
          rowNum: idx + 1,
          username: rawUser,
          resi,
          ekspedisi,
          addressId: matchedAddr?.id || null,
          matched: Boolean(matchedAddr && resi),
        };
      });
  })();

  const handleSubmitPasteResi = async () => {
    const matchedRows = parsedPasteResiRows.filter((r) => r.matched && r.addressId);
    if (matchedRows.length === 0) {
      showToast("Tidak ada baris valid yang cocok dengan daftar kreator sampel.", "error");
      return;
    }
    setIsSavingPasteResi(true);
    try {
      const updates: BatchUpdateData[] = matchedRows.map((r) => ({
        addressId: r.addressId!,
        resi: r.resi,
        proses: 'Dikirim',
        ...(r.ekspedisi ? { ekspedisi: r.ekspedisi } : {}),
      }));
      await batchUpdateResiByClient(campaignId, updates);
      setPasteResiText('');
      setShowPasteResiModal(false);
      router.refresh();
      showToast(`${updates.length} resi berhasil diupdate dan ditandai Dikirim!`, "success");
    } catch (err) {
      showToast("Gagal menyimpan batch resi. Silakan coba lagi.", "error");
    } finally {
      setIsSavingPasteResi(false);
    }
  };

  // 4. Live (based on Creators)
  const approvedCreatorsForLive = data.ccData.filter((cc: any) => 
    cc.approval === 'approved' || cc.client_approval === 'approved'
  );

  let filteredLive = approvedCreatorsForLive.filter((cc: any) => {
    if (liveSearch && !cc.creators?.username?.toLowerCase().includes(liveSearch.toLowerCase())) return false;
    return true;
  });
  // Calculate latest date, total sessions, and GMV for each creator for sorting
  filteredLive.forEach((cc: any) => {
      const username = cc.creators?.username;
      const creatorSchedules = schedules.filter((s: any) => s.campaign_creator_id === cc.id);
      const creatorLives = data.actualLives?.filter((l: any) => l.creator_username === username) || [];
      let latestTime = 0;
      let totalGmv = 0;
      creatorSchedules.forEach((s: any) => {
          const t = new Date(s.tanggal_live).getTime();
          if (t > latestTime) latestTime = t;
      });
      creatorLives.forEach((l: any) => {
          if (l.start_time) {
              const t = new Date(l.start_time).getTime();
              if (t > latestTime) latestTime = t;
          }
          totalGmv += (l.gmv || 0);
      });
      cc._latestLiveTime = latestTime;
      cc._totalLiveSessions = creatorLives.length;
      cc._totalLiveGmv = totalGmv;
  });

  if (liveFilterType === 'most_lives') {
      filteredLive.sort((a: any, b: any) => b._totalLiveSessions - a._totalLiveSessions);
  } else if (liveFilterType === 'highest_gmv') {
      filteredLive.sort((a: any, b: any) => b._totalLiveGmv - a._totalLiveGmv);
  } else if (!liveSort) {
      filteredLive.sort((a: any, b: any) => b._latestLiveTime - a._latestLiveTime);
  } else {
      filteredLive = genericSort(filteredLive, liveSort, (cc) => {
        if (liveSort.key === 'username') return cc.creators?.username;
        if (liveSort.key === 'tanggal_live') return cc._latestLiveTime;
        return 0;
      });
  }
  const liveTotalPages = Math.ceil(filteredLive.length / PAGE_SIZE) || 1;
  const paginatedLive = filteredLive.slice(livePage * PAGE_SIZE, (livePage + 1) * PAGE_SIZE);

  // 5. Video Processing
  const validCreatorUsernames = new Set(approvalList?.map((cc: any) => cc.creators?.username) || []);
  const validVideos = (videos || []).filter((v: any) => validCreatorUsernames.has(v.creator_username));
  
  // A. Creator View Processing
  let filteredVideo = validVideos.filter((v: any) => {
    if (videoSearch && !v.creator_username?.toLowerCase().includes(videoSearch.toLowerCase())) return false;
    return true;
  });
  
  if (!videoSort || videoSort.key === 'latest_post') {
      filteredVideo.sort((a: any, b: any) => {
          if (b.total_videos !== a.total_videos) return (b.total_videos || 0) - (a.total_videos || 0);
          return (b.total_views || 0) - (a.total_views || 0);
      });
  } else {
      filteredVideo = genericSort(filteredVideo, videoSort, (v) => {
        if (videoSort.key === 'username') return v.creator_username;
        if (videoSort.key === 'total_videos') return v.total_videos || 0;
        if (videoSort.key === 'total_views') return v.total_views || 0;
        if (videoSort.key === 'total_likes') return v.total_likes || 0;
        if (videoSort.key === 'total_gmv') return v.total_gmv || 0;
        return 0;
      });
  }
  const videoTotalPages = Math.ceil(filteredVideo.length / PAGE_SIZE) || 1;
  const paginatedVideo = filteredVideo.slice(videoPage * PAGE_SIZE, (videoPage + 1) * PAGE_SIZE);

  // B. Flat Video View Processing
  let flatVideos: any[] = [];
  validVideos.forEach((creatorGroup: any) => {
    if (creatorGroup.videos && Array.isArray(creatorGroup.videos)) {
      creatorGroup.videos.forEach((v: any) => {
        if (!v.content_uid && !v.link_video) return;
        flatVideos.push({
          ...v,
          creator_username: creatorGroup.creator_username
        });
      });
    }
  });

  if (videoSearch) {
    flatVideos = flatVideos.filter(v => v.creator_username?.toLowerCase().includes(videoSearch.toLowerCase()));
  }

  // Handle sorting for flat videos
  if (!videoSort || videoSort.key === 'latest_post') {
      flatVideos.sort((a, b) => {
          const timeA = a.post_time ? new Date(a.post_time).getTime() : 0;
          const timeB = b.post_time ? new Date(b.post_time).getTime() : 0;
          return timeB - timeA;
      });
  } else {
      flatVideos.sort((a, b) => {
         const multiplier = videoSort.direction === 'asc' ? 1 : -1;
         if (videoSort.key === 'views') return ((a.views || 0) - (b.views || 0)) * multiplier;
         if (videoSort.key === 'likes') return ((a.likes || 0) - (b.likes || 0)) * multiplier;
         if (videoSort.key === 'gmv') return ((a.gmv || 0) - (b.gmv || 0)) * multiplier;
         return 0;
      });
  }

  const flatVideoTotalPages = Math.ceil(flatVideos.length / PAGE_SIZE) || 1;
  const paginatedFlatVideo = flatVideos.slice(videoPage * PAGE_SIZE, (videoPage + 1) * PAGE_SIZE);

  return (
    <div className="w-full mx-auto p-4 md:p-8 space-y-8 print:p-2 print:space-y-4">
      <style>{`@media print { .portal-no-print { display: none !important; } body { background: #fff !important; } }`}</style>
      {/* Toast Notification */}
      {toastMessage && (
        <div className={`fixed bottom-6 right-6 px-4 py-3 rounded-lg shadow-[0_4px_20px_-4px_rgba(0,0,0,0.2)] text-white font-medium z-[100] flex items-center gap-3 animate-in slide-in-from-bottom-4 fade-in duration-300 ${toastMessage.type === 'success' ? 'bg-gradient-to-r from-emerald-500 to-green-600' : 'bg-gradient-to-r from-red-500 to-red-600'}`}>
          {toastMessage.type === 'success' ? <CheckCircle className="w-5 h-5 opacity-90" /> : <XCircle className="w-5 h-5 opacity-90" />}
          <span className="text-sm">{toastMessage.message}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white font-extrabold text-lg sm:text-xl flex items-center justify-center shadow-md shrink-0 select-none">
            {(campaign.brand_nama || campaign.nama || 'BR').trim().split(/\s+/).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <Badge variant="outline" className="border-blue-200 bg-blue-50 text-blue-700">Portal Brand Khusus</Badge>
              {campaign.brand_nama && (
                <Badge variant="outline" className="border-indigo-200 bg-indigo-50 text-indigo-700 font-semibold">
                  {campaign.brand_nama}
                </Badge>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">{campaign.nama}</h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500 mt-1">
              <span>
                Periode: {campaign.start_date ? new Date(campaign.start_date).toLocaleDateString('id-ID') : '-'} - {campaign.end_date ? new Date(campaign.end_date).toLocaleDateString('id-ID') : '-'}
              </span>
              {data.lastUpdatedAt && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                  <Clock className="w-3.5 h-3.5" />
                  Data diperbarui: {new Date(data.lastUpdatedAt).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })} WIB
                </span>
              )}
              {(data.totalSaves || 0) > 0 && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-0.5 rounded-full">
                  <Bookmark className="w-3.5 h-3.5" />
                  {Number(data.totalSaves).toLocaleString('id-ID')} Saves
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="text-left md:text-right flex flex-col items-start md:items-end gap-2">
          <div>
            <p className="text-sm text-slate-500">Status</p>
            <Badge variant={campaign.status === 'aktif' ? 'success' : 'secondary'} className="uppercase mt-1 text-sm">
              {campaign.status}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 portal-no-print">
            <button
              type="button"
              onClick={() => {
                if (activeTab !== 'performa') setActiveTab('performa');
                setTimeout(() => window.print(), 120);
              }}
              className="flex items-center gap-2 px-3.5 py-2 bg-white border border-slate-200 text-slate-700 hover:text-indigo-700 hover:border-indigo-300 hover:bg-indigo-50/50 text-sm font-medium rounded-lg transition-all shadow-sm hover:shadow cursor-pointer"
              title="Cetak atau simpan ringkasan eksekutif sebagai PDF"
            >
              <Printer className="w-4 h-4 text-indigo-600" />
              Cetak / PDF
            </button>
            <button
              onClick={() => setShowTutorial(true)}
              className="flex items-center gap-2 px-3.5 py-2 bg-white border border-slate-200 text-slate-700 hover:text-blue-600 hover:border-blue-300 hover:bg-blue-50/50 text-sm font-medium rounded-lg transition-all shadow-sm hover:shadow"
            >
              <PlayCircle className="w-4 h-4 text-blue-600" />
              Tonton Tutorial Penggunaan
            </button>
            <button 
              onClick={handleExportExcel}
              disabled={isExporting}
              className={`flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-emerald-500 to-green-600 text-white text-sm font-medium rounded-lg hover:from-emerald-600 hover:to-green-700 transition-all shadow-sm hover:shadow-md ${isExporting ? 'opacity-80 cursor-not-allowed' : ''}`}
            >
              {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              {isExporting ? 'Menyiapkan Data...' : 'Export Excel'}
            </button>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap space-x-2 border-b border-slate-200 portal-no-print">
        <button
          className={`py-3 px-4 md:px-6 text-sm font-medium border-b-2 transition-colors ${activeTab === 'performa' ? 'border-blue-500 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('performa')}
        >
          <div className="flex items-center gap-2"><TrendingUp className="w-4 h-4"/> Performa</div>
        </button>
        
        <button
          className={`py-3 px-4 md:px-6 text-sm font-medium border-b-2 transition-colors ${activeTab === 'approval' ? 'border-blue-500 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('approval')}
        >
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4"/> Listing Kreator
            {campaign.require_client_approval && approvalList.filter((cc: any) => cc.client_approval === 'pending').length > 0 && (
              <span className="bg-red-500 text-white text-xs px-2 py-0.5 rounded-full ml-1">
                {approvalList.filter((cc: any) => cc.client_approval === 'pending').length}
              </span>
            )}
          </div>
        </button>

        <button
          className={`py-3 px-4 md:px-6 text-sm font-medium border-b-2 transition-colors ${activeTab === 'sampel' ? 'border-blue-500 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('sampel')}
        >
          <div className="flex items-center gap-2"><Package className="w-4 h-4"/> Sampel & Resi</div>
        </button>
        <button
          className={`py-3 px-4 md:px-6 text-sm font-medium border-b-2 transition-colors ${activeTab === 'live' ? 'border-blue-500 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('live')}
        >
          <div className="flex items-center gap-2"><Calendar className="w-4 h-4"/> Jadwal Live</div>
        </button>
        <button
          className={`py-3 px-4 md:px-6 text-sm font-medium border-b-2 transition-colors ${activeTab === 'video' as any ? 'border-blue-500 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('video' as any)}
        >
          <div className="flex items-center gap-2"><Video className="w-4 h-4"/> Video & Konten</div>
        </button>
      </div>

      {/* Tab Content */}
      <div className="pt-4">
        {activeTab === 'performa' && (
          <div className="space-y-[32px] animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="flex justify-between items-center flex-wrap gap-[16px]">
              <div>
                <h2 className="text-[20px] font-bold">
                  {isAwareness ? "Performa Awareness Campaign" : "Performa Sales Campaign"}
                </h2>
                <p className="text-[13px] text-slate-500">Analitik pencapaian campaign secara <span className="font-bold text-green-600 border-b border-green-600">Real-Time</span>.</p>
              </div>
            </div>

            {/* Ringkasan Eksekutif, Pacing & Grafik Tren Harian */}
            <PortalDailyTrendSection
              campaign={campaign}
              dailyPerf={data.dailyPerf || []}
              totalGmv={totalAllGmv}
              totalOrganicGmv={totalOrganic}
              totalAdsGmv={totalAdsGmv}
              percentGmv={percentGmv}
              totalVt={totalCampaignVideos}
              percentVt={percentVideo}
              totalViews={totalCampaignViews}
              topSkuName={data.topSkus?.[0]?.nama_produk || null}
              topCreatorUsername={data.top10Creators?.byGmv?.[0]?.username || null}
            />

            {data.monthlyStats && data.monthlyStats.length > 0 && (
              <div className="mb-8">
                <h3 className="text-lg font-bold mb-4">Performa Bulanan</h3>
                <div className="flex gap-4 overflow-x-auto pb-4 snap-x">
                  {data.monthlyStats.map((m: any, idx: number) => {
                    const dateObj = new Date(m.month + '-01');
                    const monthName = dateObj.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
                    
                    return (
                      <div key={idx} className="ccard bg-white border-line min-w-[320px] shrink-0 snap-start">
                        <div className="p-[20px]">
                          <div className="flex justify-between items-center mb-4">
                            <h4 className="text-sm font-bold text-slate-800 tracking-tight">{monthName}</h4>
                            <span className="bg-slate-100 text-slate-600 px-3 py-1 rounded-full text-[11px] font-bold">MONTHLY</span>
                          </div>
                          
                          <div className="grid grid-cols-3 gap-2 mb-2">
                            <div className="bg-slate-50 rounded-[10px] p-2 flex flex-col items-center justify-center text-center">
                              <span className="text-[10px] font-medium text-slate-500 mb-1">GMV Total</span>
                              <span className="font-bold text-slate-800 text-[11px]">
                                {formatCompactNumber(m.gmvTotal)}
                              </span>
                            </div>
                            <div className="bg-emerald-50 rounded-[10px] p-2 flex flex-col items-center justify-center text-center">
                              <span className="text-[10px] font-medium text-emerald-600 mb-1">Sales</span>
                              <span className="font-bold text-emerald-700 text-[11px]">
                                {formatCompactNumber(m.gmvOrganic)}
                              </span>
                            </div>
                            <div className="bg-violet-50 rounded-[10px] p-2 flex flex-col items-center justify-center text-center">
                              <span className="text-[10px] font-medium text-violet-600 mb-1">Ads</span>
                              <span className="font-bold text-violet-700 text-[11px]">
                                {formatCompactNumber(m.gmvAds)}
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-2">
                            <div className="bg-slate-50 rounded-[10px] p-2 flex flex-col items-center justify-center text-center border border-slate-100">
                              <span className="text-[10px] font-medium text-slate-500 mb-1">Kreator w/ VT</span>
                              <span className="font-bold text-slate-800 text-[11px]">
                                {m.totalVideoCreators}
                              </span>
                            </div>
                            <div className="bg-slate-50 rounded-[10px] p-2 flex flex-col items-center justify-center text-center border border-slate-100">
                              <span className="text-[10px] font-medium text-slate-500 mb-1">VT</span>
                              <span className="font-bold text-slate-800 text-[11px]">
                                {m.totalVideos}
                              </span>
                            </div>
                            <div className="bg-slate-50 rounded-[10px] p-2 flex flex-col items-center justify-center text-center border border-slate-100">
                              <span className="text-[10px] font-medium text-slate-500 mb-1">Live</span>
                              <span className="font-bold text-slate-800 text-[11px]">
                                {m.totalLiveSessions}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-[24px]">
              {/* === SECTION: AWARENESS METRICS === */}
              <div className={`grid grid-cols-1 md:grid-cols-4 gap-[24px] ${!isAwareness ? 'order-2' : 'order-1'}`}>
                <div className={`ccard relative overflow-hidden md:col-span-2 ${isAwareness ? 'bg-gradient-to-br from-indigo-50 to-blue-100/50 border-indigo-100' : 'bg-white border-line'}`}>
                  <div className="p-[24px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className={`text-[13px] font-medium ${isAwareness ? 'text-indigo-800' : 'text-slate-500'}`}>Total Keseluruhan Views</p>
                        <h3 className={`text-[32px] font-bold mt-[8px] ${isAwareness ? 'text-indigo-900' : 'text-slate-800'}`}>{totalCampaignViews.toLocaleString()}</h3>
                        <p className={`text-[11px] font-semibold mt-[4px] ${isAwareness ? 'text-indigo-700/80' : 'text-slate-500'}`}>Dihitung dari {totalCampaignVideos} video unik</p>
                      </div>
                      <div className={`p-[16px] rounded-[12px] shadow-sm ${isAwareness ? 'bg-white text-indigo-600' : 'bg-slate-50 text-slate-500'}`}>
                        <Eye className="w-8 h-8" />
                      </div>
                    </div>
                    <div className={`mt-[24px] pt-[16px] border-t flex gap-[24px] ${isAwareness ? 'border-indigo-200/50' : 'border-line'}`}>
                      <div>
                        <p className={`text-[11px] font-medium ${isAwareness ? 'text-indigo-600' : 'text-slate-500'}`}>Total Likes</p>
                        <p className={`font-bold ${isAwareness ? 'text-indigo-900' : 'text-slate-800'}`}>{totalCampaignLikes.toLocaleString()}</p>
                      </div>
                      <div>
                        <p className={`text-[11px] font-medium ${isAwareness ? 'text-indigo-600' : 'text-slate-500'}`}>Rata-rata Views / Video</p>
                        <p className={`font-bold ${isAwareness ? 'text-indigo-900' : 'text-slate-800'}`}>
                          {totalCampaignVideos > 0 ? Math.round(totalCampaignViews / totalCampaignVideos).toLocaleString() : 0}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="ccard">
                  <div className="p-[24px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[13px] font-medium text-slate-500">Pencapaian Target Creator</p>
                        <h3 className="text-[24px] font-bold mt-[8px] text-slate-800 flex items-center gap-2">
                          {totalApprovedCreators} 
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">kreator approved</span>
                        </h3>
                        <p className="text-[11px] text-slate-500 mt-[4px]">
                          Total kreator yang telah disetujui untuk campaign ini
                        </p>
                      </div>
                      <div className="p-[8px] bg-orange-50 text-orange-600 rounded-[8px]"><Users className="w-5 h-5" /></div>
                    </div>
                    {targetCreator > 0 && (
                      <div className="mt-[16px] pt-[16px] border-t border-slate-100">
                        <div className="flex justify-between text-[11px] text-slate-500 mb-[4px] font-medium">
                          <span>Target Total Kreator: {targetCreator}</span>
                          <span>{percentCapaiCreator}%</span>
                        </div>
                        <div className="w-full bg-slate-100 rounded-full h-[6px] flex overflow-hidden">
                          <div className="bg-orange-500 h-[6px] transition-all duration-1000" style={{ width: `${Math.min(percentCapaiCreator, 100)}%` }}></div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="ccard">
                  <div className="p-[24px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[13px] font-medium text-slate-500">Pencapaian Target Video</p>
                        <h3 className="text-[24px] font-bold mt-[8px] text-slate-800">{totalApprovedVideos} <span className="text-[13px] text-slate-500 font-normal">video approved</span></h3>
                        <div className="flex items-center gap-3 text-[11px] mt-[4px] text-slate-500">
                          <span>{totalPendingVideos} video pending dari {pendingCreatorsWithVideosCount} kreator</span>
                        </div>
                        <p className="text-[11px] font-semibold text-slate-500 mt-[4px]">{totalCampaignLivestreams} <span className="font-normal">livestream</span></p>
                      </div>
                      <div className="p-[8px] bg-rose-50 text-rose-500 rounded-[8px]"><Video className="w-5 h-5" /></div>
                    </div>
                    {targetVideo > 0 && (
                      <div className="mt-[16px] pt-[16px] border-t border-slate-100">
                        <div className="flex justify-between text-[11px] text-slate-500 mb-[4px] font-medium">
                          <span>Target: {targetVideo} Video</span>
                          <span>{percentVideo}%</span>
                        </div>
                        <div className="w-full bg-slate-100 rounded-full h-[6px] flex overflow-hidden">
                          <div className="bg-rose-500 h-[6px] transition-all duration-1000" style={{ width: `${Math.min(percentVideo, 100)}%` }}></div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* === SECTION: SALES METRICS === */}
              <div className={`grid grid-cols-1 md:grid-cols-3 gap-[24px] ${isAwareness ? 'order-2' : 'order-1'}`}>
                <div className={`ccard relative overflow-hidden md:col-span-1 ${!isAwareness ? 'bg-gradient-to-br from-green-50 to-emerald-100/50 border-green-100 shadow-sm' : 'bg-white border-line'}`}>
                  <div className="p-[24px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className={`text-[13px] font-medium ${!isAwareness ? 'text-green-800' : 'text-slate-500'}`}>Total Achievement (All)</p>
                        <h3 className={`text-[24px] font-bold mt-[8px] ${!isAwareness ? 'text-green-900' : 'text-slate-800'}`}>Rp {formatCompactNumber(totalAllGmv)}</h3>
                        <p className={`text-[11px] font-semibold mt-[4px] ${!isAwareness ? 'text-green-700/80' : 'text-slate-500'}`}>Rp {totalAllGmv.toLocaleString()}</p>
                      </div>
                      <div className={`p-[12px] rounded-[12px] shadow-sm ${!isAwareness ? 'bg-white text-green-600' : 'bg-slate-50 text-slate-500'}`}>
                        <TrendingUp className="w-6 h-6" />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="ccard">
                  <div className="p-[24px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[13px] font-medium text-slate-500">GMV Organik</p>
                        <h3 className="text-[24px] font-bold mt-[8px] text-slate-800">Rp {formatCompactNumber(trackedOrganic)}</h3>
                        <p className="text-[11px] font-semibold text-slate-500 mt-[4px]">Rp {trackedOrganic.toLocaleString()}</p>
                      </div>
                      <div className="p-[8px] bg-blue-50 text-blue-600 rounded-[8px]"><Activity className="w-5 h-5" /></div>
                    </div>
                  </div>
                </div>

                <div className="ccard">
                  <div className="p-[24px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[13px] font-medium text-slate-500">GMV Ads</p>
                        <h3 className="text-[24px] font-bold mt-[8px] text-slate-800">Rp {formatCompactNumber(totalAdsGmv)}</h3>
                        <p className="text-[11px] font-semibold text-slate-500 mt-[4px]">Rp {totalAdsGmv.toLocaleString()}</p>
                      </div>
                      <div className="p-[8px] bg-purple-50 text-purple-600 rounded-[8px]"><BarChart3 className="w-5 h-5" /></div>
                    </div>
                  </div>
                </div>

                {/* <div className="ccard">
                  <div className="p-[24px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[13px] font-medium text-slate-500">Unattributed GMV (Gap)</p>
                        <h3 className="text-[24px] font-bold mt-[8px] text-red-600">Rp {formatCompactNumber(attributionGap)}</h3>
                        <p className="text-[11px] font-semibold text-red-500 mt-[4px]">Rp {attributionGap.toLocaleString()}</p>
                        <p className="text-[10px] text-slate-500 mt-[2px]">{gapPercentage}% nyangkut di kreator Pending</p>
                      </div>
                      <div className="p-[8px] bg-red-50 text-red-500 rounded-[8px]"><Activity className="w-5 h-5" /></div>
                    </div>
                    <div className="mt-[16px] pt-[16px] border-t border-slate-100">
                      <div className="flex justify-between text-[11px] text-slate-500 mb-[4px] font-medium">
                        <span>Tracked (Approved): Rp {formatCompactNumber(trackedOrganic)}</span>
                        <span>{100 - gapPercentage}%</span>
                      </div>
                      <div className="w-full bg-slate-100 rounded-full h-[6px] flex overflow-hidden">
                        <div className="bg-emerald-500 h-[6px] transition-all duration-1000" style={{ width: `${100 - gapPercentage}%` }}></div>
                        <div className="bg-red-400 h-[6px] transition-all duration-1000" style={{ width: `${gapPercentage}%` }}></div>
                      </div>
                    </div>
                  </div>
                </div> */}
              </div>
            </div>
              
              {/* === SECTION: PERFORMANCE METRICS (Item Sold + Ratios & Productivity) === */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[20px]">
                {/* 1. Total Item Sold Card */}
                <div className="bg-white border border-slate-200 rounded-xl p-[20px] shadow-sm flex flex-col justify-between">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-[12px] font-medium text-slate-500">Total Item Sold</p>
                      <h4 className="text-[22px] font-bold mt-[6px] text-amber-900">
                        {(totalItemsSold || 0).toLocaleString()} <span className="text-[14px] font-normal text-amber-700">pcs</span>
                      </h4>
                      <p className="text-[11px] text-slate-500 mt-[2px]">Total produk fisik terjual via link video</p>
                    </div>
                    <div className="p-[10px] bg-amber-50 text-amber-600 rounded-[10px]"><ShoppingCart className="w-5 h-5" /></div>
                  </div>
                  <div className="mt-[14px] pt-[10px] border-t border-slate-100 flex items-center justify-between text-[10px]">
                    <span className="text-slate-500">CR: <strong className="font-bold text-slate-700">{metrics?.conversionRate ?? 0}%</strong></span>
                    <span className="text-slate-500">StL: <strong className="font-bold text-slate-700">{metrics?.salesToLikesRatio ?? 0}%</strong></span>
                  </div>
                </div>

                {/* 2. Revenue per Active Creator */}
                <div className="bg-white border border-slate-200 rounded-xl p-[20px] shadow-sm flex flex-col justify-between">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-[12px] font-medium text-slate-500">Revenue per Active Creator</p>
                      <h4 className="text-[22px] font-bold mt-[6px] text-slate-800">
                        Rp {(metrics?.revenuePerActiveCreator || 0).toLocaleString()}
                      </h4>
                      <p className="text-[11px] text-slate-500 mt-[2px]">
                        Rata-rata performa omzet per kreator aktif
                      </p>
                    </div>
                    <div className="p-[10px] bg-blue-50 text-blue-600 rounded-[10px]"><Users className="w-5 h-5" /></div>
                  </div>
                </div>

                {/* 3. Revenue per Video */}
                <div className="bg-white border border-slate-200 rounded-xl p-[20px] shadow-sm flex flex-col justify-between">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-[12px] font-medium text-slate-500">Revenue per Video</p>
                      <h4 className="text-[22px] font-bold mt-[6px] text-slate-800">
                        Rp {(metrics?.revenuePerVideo || 0).toLocaleString()}
                      </h4>
                      <p className="text-[11px] text-slate-500 mt-[2px]">
                        Rata-rata omzet per video ({totalApprovedVideos} video tayang)
                      </p>
                    </div>
                    <div className="p-[10px] bg-emerald-50 text-emerald-600 rounded-[10px]"><Video className="w-5 h-5" /></div>
                  </div>
                </div>

                {/* 4. Like Engagement Rate (ER) */}
                <div className="bg-white border border-slate-200 rounded-xl p-[20px] shadow-sm flex flex-col justify-between">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-[12px] font-medium text-slate-500">Like Engagement Rate (ER)</p>
                      <h4 className="text-[22px] font-bold mt-[6px] text-slate-800">
                        {metrics?.likeER ?? 0}%
                      </h4>
                      <p className="text-[11px] text-slate-500 mt-[2px]">
                        Rasio likes per views (Total {totalCampaignLikes.toLocaleString()} likes)
                      </p>
                    </div>
                    <div className="p-[10px] bg-rose-50 text-rose-500 rounded-[10px]"><Activity className="w-5 h-5" /></div>
                  </div>
                </div>
              </div>

              {/* === SECTION: 2-COLUMN SHOWCASE (KIRI: TOP 10 CREATORS | KANAN: WINNING PRODUCTS) === */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
                {/* === KOLOM 1 (KIRI): TOP 10 CREATOR PERFORMANCE LEADERBOARD === */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm flex flex-col">
                  <div className="border-b border-slate-200 bg-slate-50/50 p-[16px] flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                    <div>
                      <h3 className="font-bold flex items-center gap-[8px] text-slate-800 text-[16px]">
                        🏆 Top 10 Creator Performance
                      </h3>
                      <p className="text-[12px] text-slate-500 mt-1">10 Kreator dengan performa terbaik berdasarkan 4 pilar utama</p>
                    </div>
                    
                    {/* Tab Filter 4 Pilar */}
                    <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg text-[12px] font-medium">
                      <button
                        onClick={() => setTop10Tab('gmv')}
                        className={`px-2.5 py-1 rounded-md transition-all ${top10Tab === 'gmv' ? 'bg-white text-blue-600 shadow-sm font-bold' : 'text-slate-600 hover:text-slate-900'}`}
                      >
                        Top GMV
                      </button>
                      <button
                        onClick={() => setTop10Tab('views')}
                        className={`px-2.5 py-1 rounded-md transition-all ${top10Tab === 'views' ? 'bg-white text-blue-600 shadow-sm font-bold' : 'text-slate-600 hover:text-slate-900'}`}
                      >
                        Top Views
                      </button>
                      <button
                        onClick={() => setTop10Tab('er')}
                        className={`px-2.5 py-1 rounded-md transition-all ${top10Tab === 'er' ? 'bg-white text-blue-600 shadow-sm font-bold' : 'text-slate-600 hover:text-slate-900'}`}
                      >
                        Top Like ER
                      </button>
                      <button
                        onClick={() => setTop10Tab('itemsSold')}
                        className={`px-2.5 py-1 rounded-md transition-all ${top10Tab === 'itemsSold' ? 'bg-white text-blue-600 shadow-sm font-bold' : 'text-slate-600 hover:text-slate-900'}`}
                      >
                        Top Items Sold
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <Table className="w-full text-[13px]">
                      <TableHeader className="bg-white border-b border-slate-200">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="py-[12px] w-12 text-center">Rank</TableHead>
                          <TableHead className="py-[12px]">Creator</TableHead>
                          <TableHead className="py-[12px] text-center">Total VT</TableHead>
                          <TableHead className="py-[12px] text-center">Views</TableHead>
                          <TableHead className="py-[12px] text-center">Like ER</TableHead>
                          <TableHead className="py-[12px] text-center">Items Sold</TableHead>
                          <TableHead className="py-[12px] text-right">GMV Organik</TableHead>
                          <TableHead className="py-[12px] w-28 text-center">Produk</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {(() => {
                          const currentList = top10Tab === 'gmv' ? top10Creators?.byGmv :
                                              top10Tab === 'views' ? top10Creators?.byViews :
                                              top10Tab === 'er' ? top10Creators?.byER :
                                              top10Creators?.byItemsSold;

                          if (!currentList || currentList.length === 0) {
                            return (
                              <TableRow>
                                <TableCell colSpan={8} className="text-center py-[24px] text-slate-500">
                                  Belum ada data kreator untuk kategori ini.
                                </TableCell>
                              </TableRow>
                            );
                          }

                          return currentList.map((c: any, idx: number) => {
                            const rankColors = [
                              'bg-amber-100 text-amber-800 border-amber-300 font-bold', // #1 Emas
                              'bg-slate-200 text-slate-800 border-slate-300 font-bold', // #2 Perak
                              'bg-orange-100 text-orange-800 border-orange-300 font-bold' // #3 Perunggu
                            ];
                            const badgeClass = idx < 3 ? rankColors[idx] : 'bg-slate-50 text-slate-600 border-slate-200';
                            const uKey = String(c.username || '').toLowerCase().trim();
                            const cProducts = creatorProductsMap.get(uKey) || [];
                            const isCreatorExpanded = !!expandedTopCreators[uKey];

                            return (
                              <React.Fragment key={c.id || idx}>
                                <TableRow className={`hover:bg-slate-50/80 transition-colors ${isCreatorExpanded ? 'bg-blue-50/20' : ''}`}>
                                  <TableCell className="text-center py-[12px]">
                                    <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-[12px] border ${badgeClass}`}>
                                      {idx + 1}
                                    </span>
                                  </TableCell>
                                  <TableCell className="py-[12px]">
                                    <div className="flex flex-col">
                                      <a 
                                        href={getCreatorProfileUrl(c.tiktok_uid, c.link_account, c.username)} 
                                        target="_blank" 
                                        rel="noopener noreferrer"
                                        className="font-bold text-blue-600 hover:underline flex items-center gap-1"
                                      >
                                        @{c.username}
                                        <ExternalLink className="w-3 h-3 text-slate-400" />
                                      </a>
                                      {c.nama_asli && <span className="text-[11px] text-slate-500">{c.nama_asli}</span>}
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-center py-[12px] font-semibold">{c.total_vt} VT</TableCell>
                                  <TableCell className={`text-center py-[12px] ${top10Tab === 'views' ? 'font-bold text-indigo-600' : ''}`}>
                                    {(c.views || 0).toLocaleString()}
                                  </TableCell>
                                  <TableCell className={`text-center py-[12px] ${top10Tab === 'er' ? 'font-bold text-rose-600' : ''}`}>
                                    {c.er || 0}%
                                  </TableCell>
                                  <TableCell className={`text-center py-[12px] ${top10Tab === 'itemsSold' ? 'font-bold text-amber-700' : ''}`}>
                                    {(c.items_sold || 0).toLocaleString()} pcs
                                  </TableCell>
                                  <TableCell className={`text-right py-[12px] ${top10Tab === 'gmv' ? 'font-bold text-emerald-700' : 'font-medium'}`}>
                                    Rp {(c.gmv || 0).toLocaleString()}
                                  </TableCell>
                                  <TableCell className="text-center py-[12px]">
                                    <button
                                      onClick={() => toggleTopCreatorExpand(c.username)}
                                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all border ${
                                        isCreatorExpanded 
                                          ? 'bg-blue-600 text-white border-blue-600 shadow-sm' 
                                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                                      }`}
                                      title="Lihat daftar produk yang dibawakan kreator ini"
                                    >
                                      <span>{cProducts.length} Produk</span>
                                      {isCreatorExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                    </button>
                                  </TableCell>
                                </TableRow>

                                {/* Level 2: Accordion Produk yang dibawakan kreator */}
                                {isCreatorExpanded && (
                                  <TableRow className="bg-slate-50/70 border-b border-slate-200">
                                    <TableCell colSpan={8} className="p-3.5 sm:p-4">
                                      <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 shadow-sm space-y-3">
                                        {/* Header Accordion Kreator */}
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                                          <div>
                                            <h4 className="font-bold text-[13px] text-slate-800 flex items-center gap-2">
                                              <Package className="w-4 h-4 text-blue-600" />
                                              <span>Produk yang Dibawakan oleh @{c.username}</span>
                                              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                                                {cProducts.length} Produk
                                              </span>
                                            </h4>
                                            <p className="text-[11px] text-slate-500 mt-0.5">
                                              Klik produk di bawah untuk melihat rincian video VT, tautan TikTok langsung, dan performa per video
                                            </p>
                                          </div>
                                          <div className="text-[11px] text-slate-500">
                                            Total Omzet Kreator: <strong className="text-emerald-700 font-bold">Rp {(c.gmv || 0).toLocaleString()}</strong>
                                          </div>
                                        </div>

                                        {cProducts.length === 0 ? (
                                          <div className="text-center py-4 text-[12px] text-slate-400">
                                            Belum ada produk atau video yang terhubung dengan kreator ini pada campaign ini.
                                          </div>
                                        ) : (
                                          <div className="space-y-2">
                                            {cProducts.map((p: any, pIdx: number) => {
                                              const prodKey = `${uKey}_${p.product_id}`;
                                              const isProdOpen = !!expandedCreatorProducts[prodKey];
                                              const isTopProd = pIdx === 0 && p.gmv > 0;

                                              return (
                                                <div key={prodKey} className="border border-slate-200 rounded-xl overflow-hidden hover:border-slate-300 transition-colors bg-white">
                                                  {/* Level 2: Header Produk */}
                                                  <div 
                                                    onClick={() => toggleCreatorProductExpand(prodKey)}
                                                    className={`p-3 transition-colors cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                                                      isTopProd ? 'bg-amber-50/50 hover:bg-amber-100/50' : 'bg-slate-50/60 hover:bg-slate-100/60'
                                                    }`}
                                                  >
                                                    <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                                                      <span className={`w-6 h-6 rounded-md font-bold flex items-center justify-center text-[11px] shrink-0 ${
                                                        isTopProd ? 'bg-amber-200 text-amber-900 border border-amber-300' : 'bg-slate-200 text-slate-700'
                                                      }`}>
                                                        #{pIdx + 1}
                                                      </span>
                                                      <div className="min-w-0">
                                                        <h5 className="font-bold text-slate-800 text-[13px] truncate" title={p.nama_produk}>
                                                          {p.nama_produk}
                                                        </h5>
                                                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[10px] text-slate-500">
                                                          <span className="font-mono text-slate-400">ID: {p.product_id}</span>
                                                          <span>• {p.total_vt} VT</span>
                                                          <span>• {p.total_views.toLocaleString()} Views</span>
                                                        </div>
                                                      </div>
                                                    </div>

                                                    <div className="flex items-center gap-3 sm:gap-4 shrink-0 justify-between sm:justify-end">
                                                      <div className="text-left sm:text-right">
                                                        <p className="text-[10px] text-slate-500">Sold</p>
                                                        <p className="text-[12px] font-bold text-amber-800">
                                                          {p.items_sold.toLocaleString()} pcs
                                                        </p>
                                                      </div>
                                                      <div className="text-left sm:text-right">
                                                        <p className="text-[10px] text-slate-500">GMV</p>
                                                        <p className="text-[12px] font-bold text-emerald-700">
                                                          Rp {p.gmv.toLocaleString()}
                                                        </p>
                                                      </div>
                                                      <button className="px-2 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium flex items-center gap-1 text-slate-700 transition-colors shadow-sm shrink-0">
                                                        {isProdOpen ? (
                                                          <>Tutup VT <ChevronUp className="w-3.5 h-3.5 text-slate-500" /></>
                                                        ) : (
                                                          <>Lihat VT ({p.videos?.length || 0}) <ChevronDown className="w-3.5 h-3.5 text-slate-500" /></>
                                                        )}
                                                      </button>
                                                    </div>
                                                  </div>

                                                  {/* Level 3: Rincian Video VT Produk Ini */}
                                                  {isProdOpen && (
                                                    <div className="p-3 bg-white border-t border-slate-200 space-y-2">
                                                      {(!p.videos || p.videos.length === 0) ? (
                                                        <p className="text-[11px] text-slate-500 py-1">Belum ada video VT yang tercatat untuk produk ini.</p>
                                                      ) : (
                                                        <div className="space-y-2">
                                                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                                                            Daftar Video VT (@{c.username}) untuk Produk Ini:
                                                          </p>
                                                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                                            {p.videos.map((vid: any, vIdx: number) => (
                                                              <div 
                                                                key={vid.id || vIdx}
                                                                className="p-2.5 border border-slate-200 rounded-lg bg-slate-50/50 hover:bg-slate-50 flex flex-col gap-2 transition-colors"
                                                              >
                                                                <div className="flex items-center justify-between gap-2">
                                                                  <div className="flex items-center gap-1.5 min-w-0">
                                                                    <span className="w-5 h-5 rounded bg-blue-50 border border-blue-200 text-blue-700 font-bold flex items-center justify-center text-[10px] shrink-0">
                                                                      #{vIdx + 1}
                                                                    </span>
                                                                    {vid.concept_no && (
                                                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium truncate max-w-[140px]" title={vid.concept_title || ''}>
                                                                        Konsep #{vid.concept_no}
                                                                      </span>
                                                                    )}
                                                                  </div>
                                                                  {vid.link_video ? (
                                                                    <a
                                                                      href={vid.link_video}
                                                                      target="_blank"
                                                                      rel="noopener noreferrer"
                                                                      className="px-2 py-0.5 rounded bg-blue-50 text-blue-600 hover:bg-blue-100 text-[10px] font-bold flex items-center gap-1 transition-colors shrink-0"
                                                                    >
                                                                      Buka VT <ExternalLink className="w-3 h-3" />
                                                                    </a>
                                                                  ) : (
                                                                    <span className="text-[10px] text-slate-400">Tidak ada link</span>
                                                                  )}
                                                                </div>

                                                                <div className="grid grid-cols-4 gap-1.5 text-center bg-white p-1.5 rounded border border-slate-100 text-[10px]">
                                                                  <div>
                                                                    <span className="text-slate-500 block text-[9px]">Views</span>
                                                                    <strong className="text-slate-800 font-bold">{(vid.views || 0).toLocaleString()}</strong>
                                                                  </div>
                                                                  <div>
                                                                    <span className="text-slate-500 block text-[9px]">Likes</span>
                                                                    <strong className="text-slate-800 font-bold">{(vid.likes || 0).toLocaleString()}</strong>
                                                                  </div>
                                                                  <div>
                                                                    <span className="text-slate-500 block text-[9px]">Like ER</span>
                                                                    <strong className="text-rose-600 font-bold">{vid.er || 0}%</strong>
                                                                  </div>
                                                                  <div>
                                                                    <span className="text-slate-500 block text-[9px]">GMV VT</span>
                                                                    <strong className="text-emerald-700 font-bold">
                                                                      {vid.gmv > 0 ? `Rp ${(vid.gmv || 0).toLocaleString()}` : 'Rp 0'}
                                                                    </strong>
                                                                  </div>
                                                                </div>
                                                              </div>
                                                            ))}
                                                          </div>
                                                        </div>
                                                      )}
                                                    </div>
                                                  )}
                                                </div>
                                              );
                                            })}
                                          </div>
                                        )}
                                      </div>
                                    </TableCell>
                                  </TableRow>
                                )}
                              </React.Fragment>
                            );
                          });
                        })()}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                {/* === KOLOM 2 (KANAN): WINNING PRODUCTS PERFORMANCE & CREATOR SHOWCASE === */}
                <WinningProductsShowcase winningProducts={winningProducts} variant="portal" linkCreatorProfile />
              </div>

              {/* === SECTION: WINNING CONCEPTS PERFORMANCE & VT SHOWCASE === */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
                <div className="border-b border-slate-200 bg-slate-50/50 p-[16px]">
                  <h3 className="font-bold flex items-center gap-[8px] text-slate-800 text-[16px]">
                    💡 Winning Concept Performance & VT Showcase
                  </h3>
                  <p className="text-[12px] text-slate-500 mt-1">
                    Evaluasi performa master brief konsep konten, penjualan, serta tautan video TikTok langsung
                  </p>
                </div>

                <div className="p-[16px] space-y-4">
                  {(!winningConcepts || winningConcepts.length === 0) ? (
                    <div className="text-center py-8 text-slate-400 text-[13px]">
                      Belum ada master konsep yang dikaitkan ke video pada campaign ini.
                    </div>
                  ) : (
                    winningConcepts.map((item: any, idx: number) => {
                      const cNo = item.concept?.no_konsep || idx + 1;
                      const isExpanded = !!expandedConcepts[cNo];
                      const totalVtConcept = item.total_vt || 0;
                      const gmvConcept = item.total_gmv || 0;
                      const viewsConcept = item.total_views || 0;
                      const itemsSoldConcept = item.items_sold || 0;

                      return (
                        <div key={cNo} className="border border-slate-200 rounded-xl overflow-hidden hover:border-slate-300 transition-colors">
                          <div 
                            onClick={() => toggleConceptExpand(cNo)}
                            className="p-4 bg-slate-50/70 hover:bg-slate-100/60 transition-colors cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-4"
                          >
                            <div className="flex items-start md:items-center gap-3">
                              <span className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold flex items-center justify-center text-sm shrink-0">
                                #{cNo}
                              </span>
                              <div>
                                <h4 className="font-bold text-slate-800 text-[14px]">
                                  {item.concept?.judul_konsep || `Konsep #${cNo}`}
                                </h4>
                                <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-slate-500">
                                  {item.concept?.tier && (
                                    <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium">
                                      Tier: {item.concept.tier}
                                    </span>
                                  )}
                                  {item.concept?.nama_produk && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                      Produk: {item.concept.nama_produk}
                                    </span>
                                  )}
                                  <span>{totalVtConcept} VT Terkait</span>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-4 md:gap-6 flex-wrap">
                              <div className="text-left md:text-right">
                                <p className="text-[11px] text-slate-500">Views & Like ER</p>
                                <p className="text-[13px] font-bold text-slate-800">
                                  {viewsConcept.toLocaleString()} <span className="text-[11px] font-normal text-rose-600">({item.er ?? 0}%)</span>
                                </p>
                              </div>
                              <div className="text-left md:text-right">
                                <p className="text-[11px] text-slate-500">Items Sold</p>
                                <p className="text-[13px] font-bold text-amber-800">
                                  {itemsSoldConcept.toLocaleString()} pcs
                                </p>
                              </div>
                              <div className="text-left md:text-right">
                                <p className="text-[11px] text-slate-500">Total GMV</p>
                                <p className="text-[14px] font-bold text-emerald-700">
                                  Rp {gmvConcept.toLocaleString()}
                                </p>
                              </div>
                              <div className="flex items-center gap-2">
                                <button 
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedConcept(item.concept);
                                  }}
                                  className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-[12px] font-semibold flex items-center gap-1.5 text-indigo-700 transition-colors shadow-sm"
                                  title="Lihat master brief dan detail konsep"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  <span>Detail Konsep</span>
                                </button>
                                <button 
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleConceptExpand(cNo);
                                  }}
                                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[12px] font-medium flex items-center gap-1.5 text-slate-700 transition-colors shadow-sm"
                                >
                                  {isExpanded ? (
                                    <>Tutup VT <ChevronUp className="w-3.5 h-3.5" /></>
                                  ) : (
                                    <>Lihat VT ({item.videos?.length || 0}) <ChevronDown className="w-3.5 h-3.5" /></>
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>

                          {/* Accordion Content: Video Links */}
                          {isExpanded && (
                            <div className="p-4 bg-white border-t border-slate-200">
                              {(!item.videos || item.videos.length === 0) ? (
                                <p className="text-[12px] text-slate-400 py-2">Belum ada video TikTok dengan link untuk konsep ini.</p>
                              ) : (
                                <div className="space-y-2">
                                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                                    Daftar Video TikTok yang Memakai Konsep Ini:
                                  </p>
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                    {item.videos.map((vid: any, vIdx: number) => (
                                      <div 
                                        key={vid.id || vIdx}
                                        className="p-3 border border-slate-100 rounded-lg bg-slate-50/50 hover:bg-slate-50 flex items-center justify-between gap-3 transition-colors"
                                      >
                                        <div className="min-w-0">
                                          <p className="text-[12px] font-bold text-slate-800 truncate">
                                            @{vid.creator_username}
                                          </p>
                                          <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                                            <span>Views: {(vid.views || 0).toLocaleString()}</span>
                                            <span>•</span>
                                            <span className="text-emerald-700 font-semibold">GMV: Rp {(vid.gmv || 0).toLocaleString()}</span>
                                          </div>
                                        </div>
                                        <a
                                          href={vid.link_video}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="shrink-0 px-2.5 py-1.5 rounded bg-blue-50 text-blue-600 hover:bg-blue-100 text-[11px] font-bold flex items-center gap-1 transition-colors"
                                        >
                                          Buka VT <ExternalLink className="w-3 h-3" />
                                        </a>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Table Performa Kreator */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
                <div className="border-b border-slate-200 bg-slate-50/50 p-[16px] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                  <h3 className="font-bold flex items-center gap-[8px] text-slate-800">
                    Performa per Kreator (Approved)
                  </h3>
                  <div className="relative w-full sm:w-64">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input 
                      type="text" 
                      placeholder="Cari username..." 
                      className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                      value={performaSearch}
                      onChange={(e) => { setPerformaSearch(e.target.value); setPerformaPage(0); }}
                    />
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <Table className="w-full text-[13px] whitespace-nowrap">
                    <TableHeader className="bg-white border-b border-slate-200">
                      <TableRow className="hover:bg-transparent">
                        <SortableHeader label="Creator" sortKey="username" currentSort={performaSort} onSort={(k) => handleSort('performa', k)} />
                        <SortableHeader label="Total VT" sortKey="total_vt" currentSort={performaSort} onSort={(k) => handleSort('performa', k)} className="text-center" />
                        <SortableHeader label="Total Live" sortKey="total_live" currentSort={performaSort} onSort={(k) => handleSort('performa', k)} className="text-center" />
                        <SortableHeader label="Item Sold" sortKey="items_sold" currentSort={performaSort} onSort={(k) => handleSort('performa', k)} className="text-center" />
                        <SortableHeader label="Total GMV" sortKey="total_gmv" currentSort={performaSort} onSort={(k) => handleSort('performa', k)} className="text-right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paginatedPerforma.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center py-[32px] text-slate-500">Belum ada data kreator yang sesuai.</TableCell>
                        </TableRow>
                      ) : (
                        paginatedPerforma.map((c: any) => {
                          const username = c.creators?.username || 'Unknown';
                          const totalVt = c.total_vt || 0;
                          const totalLive = c.total_livestreams || 0;
                          const itemsSold = c.items_sold || 0;
                          const gmvOrganic = c.gmv_organic || 0;
                          const gmvAds = c.gmv_ads || 0;
                          const totalGmv = gmvOrganic + gmvAds;

                          return (
                            <TableRow key={c.id} className="transition-all duration-300 hover:bg-slate-50">
                              <TableCell className="font-semibold text-blue-600">
                                @{username}
                              </TableCell>
                              <TableCell className="text-center font-medium">
                                {totalVt}
                              </TableCell>
                              <TableCell className="text-center font-medium text-rose-500">
                                {totalLive}
                              </TableCell>
                              <TableCell className="text-center font-bold">
                                {itemsSold} pcs
                              </TableCell>
                              <TableCell className="text-right font-bold text-slate-800">
                                Rp {totalGmv.toLocaleString()}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
                {/* Pagination Performa */}
                {performaTotalPages > 1 && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200 bg-slate-50/50">
                    <span className="text-xs text-slate-500">
                      Menampilkan {performaPage * PAGE_SIZE + 1}-{Math.min((performaPage + 1) * PAGE_SIZE, filteredPerforma.length)} dari {filteredPerforma.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button 
                        onClick={() => setPerformaPage(p => Math.max(0, p - 1))}
                        disabled={performaPage === 0}
                        className="p-1 rounded-md hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronLeft className="w-5 h-5 text-slate-600" />
                      </button>
                      <span className="text-xs font-medium text-slate-700">Hal {performaPage + 1} / {performaTotalPages}</span>
                      <button 
                        onClick={() => setPerformaPage(p => Math.min(performaTotalPages - 1, p + 1))}
                        disabled={performaPage === performaTotalPages - 1}
                        className="p-1 rounded-md hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronRight className="w-5 h-5 text-slate-600" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
        )}

        {activeTab === 'approval' && (
          <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 space-y-6">
            <Card className="shadow-sm border-blue-200">
              <CardHeader className="bg-blue-50 border-b border-blue-100 rounded-t-xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <CardTitle className="text-blue-900">Daftar Listing Kreator (Approved)</CardTitle>
                  <p className="text-sm text-blue-700 mt-1">
                    Berikut adalah daftar kreator yang telah disetujui (Approved) untuk campaign ini. 
                    {campaign.require_client_approval && " Silakan tinjau status dan berikan catatan atau persetujuan jika diperlukan."}
                  </p>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <div className="relative w-full sm:w-48">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input 
                      type="text" 
                      placeholder="Cari username..." 
                      className="w-full pl-9 pr-3 py-1.5 text-sm border border-blue-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                      value={listingSearch}
                      onChange={(e) => { setListingSearch(e.target.value); setListingPage(0); }}
                    />
                  </div>
                  <div className="relative">
                    <Filter className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <select 
                      className="pl-9 pr-8 py-1.5 text-sm border border-blue-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none bg-white transition-all cursor-pointer"
                      value={listingTypeFilter}
                      onChange={(e) => { setListingTypeFilter(e.target.value); setListingPage(0); }}
                    >
                      <option value="all">Semua Konten</option>
                      <option value="video">Video</option>
                      <option value="live">Live</option>
                    </select>
                    <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  </div>
                  {campaign.require_client_approval && (
                    <div className="relative">
                      <select
                        className="pl-3 pr-8 py-1.5 text-sm border border-blue-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none bg-white transition-all cursor-pointer"
                        value={listingStatusFilter}
                        onChange={(e) => { setListingStatusFilter(e.target.value as any); setListingPage(0); }}
                      >
                        <option value="all">Semua Review Brand</option>
                        <option value="pending">Menunggu Review Brand</option>
                        <option value="approved">Disetujui Brand</option>
                        <option value="rejected">Ditolak Brand</option>
                      </select>
                      <ChevronDown className="w-4 h-4 absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    </div>
                  )}
                </div>
              </CardHeader>
              {campaign.require_client_approval && selectedApprovalIds.size > 0 && (
                <div className="px-4 py-3 bg-blue-600 text-white flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm font-semibold">
                    {selectedApprovalIds.size} kreator dipilih
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isBulkApproving}
                      onClick={() => handleBulkApproval('approved')}
                      className="px-3.5 py-1.5 text-xs font-bold bg-emerald-500 hover:bg-emerald-600 text-white rounded-lg transition-colors disabled:opacity-60 flex items-center gap-1.5 cursor-pointer"
                    >
                      {isBulkApproving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      Setujui Semua Terpilih
                    </button>
                    <button
                      type="button"
                      disabled={isBulkApproving}
                      onClick={() => handleBulkApproval('rejected')}
                      className="px-3.5 py-1.5 text-xs font-bold bg-red-500 hover:bg-red-600 text-white rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
                    >
                      Tolak Terpilih
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedApprovalIds(new Set())}
                      className="px-3 py-1.5 text-xs font-medium bg-white/15 hover:bg-white/25 text-white rounded-lg transition-colors cursor-pointer"
                    >
                      Batal
                    </button>
                  </div>
                </div>
              )}
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-white">
                      <TableRow>
                        {campaign.require_client_approval && (
                          <TableHead className="w-10 text-center">
                            <input
                              type="checkbox"
                              aria-label="Pilih semua kreator di halaman ini"
                              className="w-4 h-4 rounded border-slate-300 text-blue-600 cursor-pointer"
                              checked={paginatedListing.length > 0 && paginatedListing.every((cc: any) => selectedApprovalIds.has(cc.id))}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedApprovalIds((prev) => {
                                    const next = new Set(prev);
                                    paginatedListing.forEach((cc: any) => next.add(cc.id));
                                    return next;
                                  });
                                } else {
                                  setSelectedApprovalIds((prev) => {
                                    const next = new Set(prev);
                                    paginatedListing.forEach((cc: any) => next.delete(cc.id));
                                    return next;
                                  });
                                }
                              }}
                            />
                          </TableHead>
                        )}
                        <SortableHeader label="Kreator" sortKey="username" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} className="w-48" />
                        <SortableHeader label="Followers" sortKey="followers" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} />
                        <SortableHeader label="Level" sortKey="level" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} />
                        <SortableHeader label="Tier" sortKey="tier" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} />
                        <SortableHeader label="Tipe Konten" sortKey="content_type" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} />
                        <SortableHeader label="Progres Sampel" sortKey="sample_progress" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} />
                        {campaign.require_client_approval && <SortableHeader label="Notes Klien" sortKey="notes_client" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} className="w-48" />}
                        {campaign.require_client_approval && <SortableHeader label="Status Approval Client" sortKey="status_approval" currentSort={listingSort} onSort={(k) => handleSort('listing', k)} className="w-48 text-center" />}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paginatedListing.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={campaign.require_client_approval ? 9 : 6} className="text-center py-8 text-slate-500">Belum ada kreator yang sesuai pencarian.</TableCell>
                        </TableRow>
                      ) : (
                        paginatedListing.map((cc: any) => (
                          <TableRow key={cc.id} className={selectedApprovalIds.has(cc.id) ? 'bg-blue-50/40' : ''}>
                            {campaign.require_client_approval && (
                              <TableCell className="align-top text-center">
                                <input
                                  type="checkbox"
                                  aria-label={`Pilih @${cc.creators?.username}`}
                                  className="w-4 h-4 rounded border-slate-300 text-blue-600 cursor-pointer mt-0.5"
                                  checked={selectedApprovalIds.has(cc.id)}
                                  onChange={(e) => {
                                    setSelectedApprovalIds((prev) => {
                                      const next = new Set(prev);
                                      if (e.target.checked) next.add(cc.id);
                                      else next.delete(cc.id);
                                      return next;
                                    });
                                  }}
                                />
                              </TableCell>
                            )}
                            <TableCell className="align-top">
                              <a
                                href={getCreatorProfileUrl(cc.creators?.tiktok_uid, cc.creators?.link_account, cc.creators?.username)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
                              >
                                @{cc.creators?.username}
                                <ExternalLink className="w-3 h-3 text-slate-400" />
                              </a>
                            </TableCell>
                            <TableCell className="align-top text-sm">
                              {formatAbbreviated(cc.followers, false)}
                            </TableCell>
                            <TableCell className="align-top text-sm">
                              {cc.level || '-'}
                            </TableCell>
                            <TableCell className="align-top">
                              <Badge variant="outline" className="capitalize text-xs">{cc.tier || '-'}</Badge>
                            </TableCell>
                            <TableCell className="align-top text-sm">
                              {cc.content_type || '-'}
                            </TableCell>
                            <TableCell className="align-top text-sm">
                              {cc.sample_progress || 'Belum dikirim'}
                            </TableCell>
                            {campaign.require_client_approval && (
                              <TableCell className="align-top">
                                <div className="relative">
                                  <textarea
                                    className="w-full text-xs p-2 border rounded border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-500 resize-none min-h-[60px]"
                                    placeholder="Tulis notes (opsional)..."
                                    value={editedNotesClient[cc.id] !== undefined ? editedNotesClient[cc.id] : (cc.notes_client || '')}
                                    onChange={(e) => {
                                      setEditedNotesClient(prev => ({ ...prev, [cc.id]: e.target.value }));
                                      // Optional: Add debounce for auto-save if desired.
                                      // We'll use onBlur to save for simplicity and fewer requests.
                                    }}
                                    onBlur={(e) => {
                                      if (editedNotesClient[cc.id] !== undefined && editedNotesClient[cc.id] !== (cc.notes_client || '')) {
                                        handleNotesClientAutoSave(cc.id, e.target.value);
                                      }
                                    }}
                                  />
                                  {autoSavingNotes[cc.id] && (
                                    <div className="absolute right-2 bottom-2">
                                      <Loader2 className="w-3 h-3 animate-spin text-blue-500" />
                                    </div>
                                  )}
                                </div>
                              </TableCell>
                            )}
                            {campaign.require_client_approval && (
                              <TableCell className="align-top text-center">
                                <div className="flex flex-col items-center justify-center gap-2">
                                  <div className="flex gap-2">
                                    <button 
                                      onClick={() => handleApproval(cc.id, 'approved')}
                                      disabled={isApproving === cc.id || cc.client_approval === 'approved'}
                                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                                        cc.client_approval === 'approved' 
                                          ? 'bg-green-600 text-white cursor-default' 
                                          : 'bg-slate-100 hover:bg-green-100 text-slate-600 hover:text-green-700'
                                      }`}
                                    >
                                      SETUJUI
                                    </button>
                                    <button 
                                      onClick={() => handleApproval(cc.id, 'rejected')}
                                      disabled={isApproving === cc.id || cc.client_approval === 'rejected'}
                                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                                        cc.client_approval === 'rejected' 
                                          ? 'bg-red-600 text-white cursor-default' 
                                          : 'bg-slate-100 hover:bg-red-100 text-slate-600 hover:text-red-700'
                                      }`}
                                    >
                                      TOLAK
                                    </button>
                                  </div>
                                </div>
                              </TableCell>
                            )}
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
                {/* Pagination Listing */}
                {listingTotalPages > 1 && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-blue-100 bg-blue-50/30 rounded-b-xl">
                    <span className="text-xs text-slate-500">
                      Menampilkan {listingPage * PAGE_SIZE + 1}-{Math.min((listingPage + 1) * PAGE_SIZE, filteredListing.length)} dari {filteredListing.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button 
                        onClick={() => setListingPage(p => Math.max(0, p - 1))}
                        disabled={listingPage === 0}
                        className="p-1 rounded-md hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronLeft className="w-5 h-5 text-blue-700" />
                      </button>
                      <span className="text-xs font-medium text-slate-700">Hal {listingPage + 1} / {listingTotalPages}</span>
                      <button 
                        onClick={() => setListingPage(p => Math.min(listingTotalPages - 1, p + 1))}
                        disabled={listingPage === listingTotalPages - 1}
                        className="p-1 rounded-md hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronRight className="w-5 h-5 text-blue-700" />
                      </button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {activeTab === 'sampel' && (
          <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 space-y-6">
            <Card className="shadow-sm">
              <CardHeader className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle>Status Pengiriman Sampel</CardTitle>
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {sampleWithResiCount} sudah ada resi
                    </span>
                    {sampleMissingResiCount > 0 && (
                      <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                        {sampleMissingResiCount} belum ada resi
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-500 mt-1">
                    Pantau resi dan status pengiriman produk ke kreator yang telah disetujui.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => setShowPasteResiModal(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-md shadow-xs transition-colors cursor-pointer"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    Paste Resi Excel
                  </button>
                  <div className="relative w-full sm:w-48">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input 
                      type="text" 
                      placeholder="Cari username/resi..." 
                      className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                      value={sampleSearch}
                      onChange={(e) => { setSampleSearch(e.target.value); setSamplePage(0); }}
                    />
                  </div>
                  <div className="relative">
                    <Filter className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <select 
                      className="pl-9 pr-8 py-1.5 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 appearance-none bg-white transition-all cursor-pointer"
                      value={sampleStatusFilter}
                      onChange={(e) => { setSampleStatusFilter(e.target.value); setSamplePage(0); }}
                    >
                      <option value="all">Semua Status</option>
                      <option value="belum diproses">Belum diproses</option>
                      <option value="diproses">Diproses</option>
                      <option value="dikirim">Dikirim</option>
                      <option value="diterima">Diterima</option>
                      <option value="kendala">Kendala</option>
                      <option value="batal">Batal</option>
                      <option value="resi_belum">Resi Belum Diisi</option>
                      <option value="resi_sudah">Resi Sudah Diisi</option>
                    </select>
                    <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto pb-4">
                  <Table className="w-full whitespace-nowrap text-[13px]">
                    <TableHeader className="bg-slate-50">
                      <TableRow>
                        <TableHead className="py-[16px] px-3 sticky left-0 z-20 bg-slate-50 min-w-[50px] max-w-[50px]">No</TableHead>
                        <TableHead className="py-[16px] px-3 sticky left-[50px] z-20 bg-slate-50 min-w-[150px] max-w-[150px]">Product</TableHead>
                        <SortableHeader label="Username" sortKey="username" currentSort={sampleSort} onSort={(k) => handleSort('sample', k)} className="px-3 sticky left-[200px] z-20 bg-slate-50 min-w-[150px] max-w-[150px] shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)]" />
                        <TableHead className="py-[16px] px-3">No Whatsapp</TableHead>
                        <TableHead className="py-[16px] px-3 min-w-[150px]">Nama Penerima</TableHead>
                        <TableHead className="py-[16px] px-3 min-w-[200px]">Nama Jalan</TableHead>
                        <TableHead className="py-[16px] px-3">Provinsi</TableHead>
                        <TableHead className="py-[16px] px-3">Kabupaten/Kota</TableHead>
                        <TableHead className="py-[16px] px-3">Kecamatan</TableHead>
                        <TableHead className="py-[16px] px-3">Kelurahan</TableHead>
                        <TableHead className="py-[16px] px-3">Kode Pos</TableHead>
                        <SortableHeader label="Proses" sortKey="proses" currentSort={sampleSort} onSort={(k) => handleSort('sample', k)} className="px-3 min-w-[120px]" />
                        <SortableHeader label="Tanggal Kirim" sortKey="tanggal_kirim" currentSort={sampleSort} onSort={(k) => handleSort('sample', k)} className="px-3" />
                        <SortableHeader label="Resi" sortKey="resi" currentSort={sampleSort} onSort={(k) => handleSort('sample', k)} className="px-3" />
                        <SortableHeader label="Ekspedisi" sortKey="ekspedisi" currentSort={sampleSort} onSort={(k) => handleSort('sample', k)} className="px-3" />
                        <TableHead className="py-[16px] px-3 min-w-[150px]">Notes</TableHead>
                        <TableHead className="py-[16px] px-3">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paginatedSamples.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={16} className="text-center py-8 text-slate-500">Belum ada data pengiriman sampel yang sesuai.</TableCell>
                        </TableRow>
                      ) : (
                        paginatedSamples.map((addr: any, idx: number) => {
                          const cc = approvalList.find((c: any) => c.id === addr.campaign_creator_id);
                          const skuNames = (cc?.assigned_sku_ids || []).map((id: number) => {
                            const sku = skus?.find((s: any) => s.id === id);
                            return sku ? sku.nama_produk : '';
                          }).filter(Boolean);
                          const noWhatsapp = cc?.no_whatsapp || '-';

                          return (
                            <TableRow key={addr.id} className="hover:bg-slate-50/50 group">
                              <TableCell className="px-3 py-3 text-center sticky left-0 z-10 bg-white group-hover:bg-slate-50 transition-colors min-w-[50px] max-w-[50px]">{samplePage * PAGE_SIZE + idx + 1}</TableCell>
                              <TableCell className="px-3 py-3 whitespace-normal sticky left-[50px] z-10 bg-white group-hover:bg-slate-50 transition-colors min-w-[150px] max-w-[150px]">
                                <div className="flex flex-col gap-1 w-[150px]">
                                  {skuNames.length > 0 ? (
                                    skuNames.map((name: string, i: number) => (
                                      <span key={i} className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 text-[11px] px-2 py-0.5 rounded border border-blue-100">{name}</span>
                                    ))
                                  ) : (
                                    <span className="text-[11px] text-slate-400 italic">Belum dipilih</span>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="px-3 py-3 font-medium sticky left-[200px] z-10 bg-white group-hover:bg-slate-50 transition-colors min-w-[150px] max-w-[150px] shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)]">@{addr.creator_username}</TableCell>
                              <TableCell className="px-3 py-3">{noWhatsapp}</TableCell>
                              <TableCell className="px-3 py-3">{addr.nama_penerima || '-'}</TableCell>
                              <TableCell className="px-3 py-3 whitespace-normal">{addr.nama_jalan || '-'}</TableCell>
                              <TableCell className="px-3 py-3">{addr.provinsi || '-'}</TableCell>
                              <TableCell className="px-3 py-3">{addr.kabupaten_kota || '-'}</TableCell>
                              <TableCell className="px-3 py-3">{addr.kecamatan || '-'}</TableCell>
                              <TableCell className="px-3 py-3">{addr.kelurahan || '-'}</TableCell>
                              <TableCell className="px-3 py-3">{addr.kode_pos || '-'}</TableCell>
                              <TableCell className="px-3 py-3">
                                <select 
                                  className="w-full text-[12px] p-1 border border-slate-300 rounded focus:ring-2 focus:ring-blue-500 outline-none bg-white" 
                                  value={editedSamples[addr.id]?.proses ?? (addr.proses || 'Belum diproses')} 
                                  onChange={e => handleAutoSave(addr.id, 'proses', e.target.value)}
                                >
                                  <option value="Belum diproses">Belum diproses</option>
                                  <option value="Diproses">Diproses</option>
                                  <option value="Dikirim">Dikirim</option>
                                  <option value="Diterima">Diterima</option>
                                  <option value="Kendala [FUI]">Kendala [FUI]</option>
                                  <option value="Batal">Batal</option>
                                </select>
                              </TableCell>
                              <TableCell className="px-3 py-3">
                                {editedSamples[addr.id]?.proses === 'Dikirim' ? 'Akan set hari ini' : (addr.tanggal_kirim || '-')}
                              </TableCell>
                              <TableCell className="px-3 py-3 font-mono">
                                <div className="flex flex-col">
                                  <input 
                                    type="text" 
                                    className="w-full text-[12px] p-1 border border-slate-300 rounded focus:ring-2 focus:ring-blue-500 outline-none bg-white min-w-[120px]" 
                                    placeholder="Input resi..." 
                                    value={editedSamples[addr.id]?.resi ?? (addr.resi || '')} 
                                    onChange={e => handleQueueUpdate(addr.id, 'resi', e.target.value)}
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') {
                                        e.currentTarget.blur();
                                      }
                                    }}
                                    onBlur={e => handleAutoSave(addr.id, 'resi', e.target.value)} 
                                  />
                                  {addr.resi_updated_at && (
                                    <span className="text-[9px] text-slate-400 mt-1 leading-tight">
                                      Diupdate oleh {addr.resi_updated_by || 'Unknown'} <br/>
                                      {formatDateTimeShort(addr.resi_updated_at)}
                                    </span>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="px-3 py-3">
                                <input 
                                  type="text" 
                                  className="w-full text-[12px] p-1 border border-slate-300 rounded focus:ring-2 focus:ring-blue-500 outline-none bg-white min-w-[100px]" 
                                  placeholder="Ekspedisi..." 
                                  value={editedSamples[addr.id]?.ekspedisi ?? (addr.ekspedisi || '')} 
                                  onChange={e => handleQueueUpdate(addr.id, 'ekspedisi', e.target.value)}
                                  onBlur={e => handleAutoSave(addr.id, 'ekspedisi', e.target.value)} 
                                />
                              </TableCell>
                              <TableCell className="px-3 py-3 whitespace-normal">
                                <input 
                                  type="text" 
                                  className="w-full text-[12px] p-1 border border-slate-300 rounded focus:ring-2 focus:ring-blue-500 outline-none bg-white min-w-[150px]" 
                                  placeholder="Notes..." 
                                  value={editedSamples[addr.id]?.notes ?? (addr.notes || '')} 
                                  onChange={e => handleQueueUpdate(addr.id, 'notes', e.target.value)}
                                  onBlur={e => handleAutoSave(addr.id, 'notes', e.target.value)} 
                                />
                              </TableCell>
                              <TableCell className="px-3 py-3 text-center">
                                {autoSavingItems[addr.id] ? (
                                  <span className="inline-flex items-center gap-1.5 px-[8px] py-[2px] border border-blue-200 rounded-[4px] text-[10px] font-semibold text-blue-600 uppercase bg-blue-50">
                                    <div className="w-2.5 h-2.5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin"></div>
                                    Menyimpan...
                                  </span>
                                ) : (
                                  <span className="inline-block px-[8px] py-[2px] border border-slate-200 rounded-[4px] text-[10px] font-semibold text-slate-500 uppercase bg-slate-100">
                                    {cc?.client_approval === 'NOT_REQUIRED' ? 'APPROVED' : (cc?.client_approval || 'pending')}
                                  </span>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
                {/* Pagination Sampel */}
                {sampleTotalPages > 1 && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200 bg-slate-50/50 -mx-6 -mb-6 mt-4">
                    <span className="text-xs text-slate-500">
                      Menampilkan {samplePage * PAGE_SIZE + 1}-{Math.min((samplePage + 1) * PAGE_SIZE, filteredSamples.length)} dari {filteredSamples.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button 
                        onClick={() => setSamplePage(p => Math.max(0, p - 1))}
                        disabled={samplePage === 0}
                        className="p-1 rounded-md hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronLeft className="w-5 h-5 text-slate-600" />
                      </button>
                      <span className="text-xs font-medium text-slate-700">Hal {samplePage + 1} / {sampleTotalPages}</span>
                      <button 
                        onClick={() => setSamplePage(p => Math.min(sampleTotalPages - 1, p + 1))}
                        disabled={samplePage === sampleTotalPages - 1}
                        className="p-1 rounded-md hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronRight className="w-5 h-5 text-slate-600" />
                      </button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {activeTab === 'live' && (() => {
          const allLives: any[] = data.actualLives || [];

          // Pre-compute semua agregat dari full dataset (sama seperti internal dashboard)
          const cGmvMap    = new Map<string, number>();
          const cSessMap   = new Map<string, number>();
          const cViewsMap  = new Map<string, number>();
          const cLikesMap  = new Map<string, number>();
          allLives.forEach((l: any) => {
            const u = l.creator_username;
            if (u) {
              cGmvMap.set(u,   (cGmvMap.get(u)   || 0) + (Number(l.gmv)         || 0));
              cSessMap.set(u,  (cSessMap.get(u)   || 0) + 1);
              cViewsMap.set(u, (cViewsMap.get(u)  || 0) + (Number(l.video_views) || 0));
              cLikesMap.set(u, (cLikesMap.get(u)  || 0) + (Number(l.video_likes) || 0));
            }
          });

          const top5BySess = Array.from(cSessMap.entries()).sort((a,b) => b[1]-a[1]).slice(0,5)
            .map(([username, sessions]) => ({ username, sessions, gmv: cGmvMap.get(username)||0, views: cViewsMap.get(username)||0, likes: cLikesMap.get(username)||0 }));

          const top5ByGmv = Array.from(cGmvMap.entries()).sort((a,b) => b[1]-a[1]).slice(0,5)
            .map(([username, gmv]) => ({ username, gmv, sessions: cSessMap.get(username)||0, views: cViewsMap.get(username)||0, likes: cLikesMap.get(username)||0 }));

          const top5Sessions = [...allLives].filter((l:any) => (l.gmv||0) > 0).sort((a:any,b:any) => (b.gmv||0)-(a.gmv||0)).slice(0,5);

          const rankBadge = (i: number) => ({ 1:'🥇', 2:'🥈', 3:'🥉' }[i] ?? `#${i}`);
          const fmtRp = (n: number) => `Rp ${n.toLocaleString('id-ID')}`;

          return (
          <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 space-y-6">

            {/* ── Leaderboard ── */}
            {allLives.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">

                {/* Card 1: Top 5 Kreator — Live Terbanyak */}
                <Card className="shadow-sm">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-[14px]">🏆 Top 5 Kreator — Live Terbanyak</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {top5BySess.length === 0 ? <p className="text-sm text-slate-500 italic">Belum ada data</p> : (
                      <ol className="space-y-3">
                        {top5BySess.map((c, idx) => {
                          const gpm = c.views > 0 ? c.gmv / c.views * 1000 : 0;
                          return (
                            <li key={c.username} className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[14px] w-6 text-center shrink-0">{rankBadge(idx+1)}</span>
                                <span className="flex-1 text-[13px] font-semibold truncate">@{c.username}</span>
                                <span className="text-[13px] font-bold text-blue-600 shrink-0">{c.sessions} sesi</span>
                              </div>
                              <div className="ml-8 grid grid-cols-2 gap-x-2 text-[11px] text-slate-500">
                                <span>👁 {c.views.toLocaleString('id-ID')} views</span>
                                <span>❤️ {c.likes.toLocaleString('id-ID')} likes</span>
                                <span>💰 {fmtRp(c.gmv)}</span>
                                <span>📊 GPM {fmtRp(Math.round(gpm))}</span>
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </CardContent>
                </Card>

                {/* Card 2: Top 5 Kreator — GMV Live Terbanyak */}
                <Card className="shadow-sm">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-[14px]">💰 Top 5 Kreator — GMV Live Terbanyak</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {top5ByGmv.length === 0 ? <p className="text-sm text-slate-500 italic">Belum ada data GMV</p> : (
                      <ol className="space-y-3">
                        {top5ByGmv.map((c, idx) => {
                          const gpm = c.views > 0 ? c.gmv / c.views * 1000 : 0;
                          return (
                            <li key={c.username} className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[14px] w-6 text-center shrink-0">{rankBadge(idx+1)}</span>
                                <span className="flex-1 text-[13px] font-semibold truncate">@{c.username}</span>
                                <span className="text-[13px] font-bold text-green-600 shrink-0">{fmtRp(c.gmv)}</span>
                              </div>
                              <div className="ml-8 grid grid-cols-2 gap-x-2 text-[11px] text-slate-500">
                                <span>🎬 {c.sessions} sesi</span>
                                <span>👁 {c.views.toLocaleString('id-ID')} views</span>
                                <span>❤️ {c.likes.toLocaleString('id-ID')} likes</span>
                                <span>📊 GPM {fmtRp(Math.round(gpm))}</span>
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </CardContent>
                </Card>

                {/* Card 3: Top 5 Sesi Live — GMV Per Sesi */}
                <Card className="shadow-sm">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-[14px]">🔥 Top 5 Sesi Live — GMV Per Sesi</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {top5Sessions.length === 0 ? <p className="text-sm text-slate-500 italic">Belum ada data GMV</p> : (
                      <ol className="space-y-3">
                        {top5Sessions.map((live: any, idx: number) => {
                          const views = Number(live.video_views)||0;
                          const likes = Number(live.video_likes)||0;
                          const gmv   = Number(live.gmv)||0;
                          const gpm   = views > 0 ? gmv / views * 1000 : 0;
                          return (
                            <li key={live.content_uid||idx} className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[14px] w-6 text-center shrink-0">{rankBadge(idx+1)}</span>
                                <div className="flex-1 min-w-0">
                                  <div className="text-[13px] font-semibold truncate">@{live.creator_username}</div>
                                  <div className="text-[11px] text-slate-400">{live.start_time ? new Date(live.start_time).toLocaleDateString('id-ID',{day:'numeric',month:'short',year:'numeric'}) : '—'}{live.duration_str ? ` · ${live.duration_str}` : ''}</div>
                                </div>
                                <span className="text-[13px] font-bold text-green-600 shrink-0">{fmtRp(gmv)}</span>
                              </div>
                              <div className="ml-8 grid grid-cols-2 gap-x-2 text-[11px] text-slate-500">
                                <span>👁 {views.toLocaleString('id-ID')} views</span>
                                <span>❤️ {likes.toLocaleString('id-ID')} likes</span>
                                <span>📊 GPM {fmtRp(Math.round(gpm))}</span>
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </CardContent>
                </Card>

              </div>
            )}

            {/* ── Jadwal Table ── */}
            <Card className="shadow-sm">
              <CardHeader className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <CardTitle>Jadwal Live Kreator</CardTitle>
                  <p className="text-sm text-slate-500 mt-1">Jadwal sesi live streaming yang telah disepakati.</p>
                </div>
                <div className="flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto">
                  <select 
                    className="w-full sm:w-auto px-3 py-1.5 text-sm border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    value={liveFilterType}
                    onChange={(e) => { setLiveFilterType(e.target.value); setLivePage(0); }}
                  >
                    <option value="all">Semua</option>
                    <option value="most_lives">Live Terbanyak</option>
                    <option value="highest_gmv">GMV Tertinggi</option>
                  </select>
                  <div className="relative w-full sm:w-64">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input 
                      type="text" 
                      placeholder="Cari username..." 
                      className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                      value={liveSearch}
                      onChange={(e) => { setLiveSearch(e.target.value); setLivePage(0); }}
                    />
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-slate-50">
                      <TableRow>
                        <SortableHeader label="Kreator" sortKey="username" currentSort={liveSort} onSort={(k) => handleSort('live', k)} className="w-48" />
                        <SortableHeader label="Tanggal Live" sortKey="tanggal_live" currentSort={liveSort} onSort={(k) => handleSort('live', k)} />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paginatedLive.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={2} className="text-center py-8 text-slate-500">Belum ada jadwal live yang sesuai pencarian.</TableCell>
                        </TableRow>
                      ) : (
                        paginatedLive.map((cc: any) => {
                          const username = cc.creators?.username;
                          const creatorSchedules = schedules.filter((s: any) => s.campaign_creator_id === cc.id);
                          const creatorLives = data.actualLives?.filter((l: any) => l.creator_username === username) || [];
                          
                          const allDates = new Set<string>();
                          creatorSchedules.forEach((s: any) => allDates.add(new Date(s.tanggal_live).toISOString().substring(0, 10)));
                          creatorLives.forEach((l: any) => {
                              if (l.start_time) allDates.add(new Date(l.start_time).toISOString().substring(0, 10));
                          });
                          const sortedDates = Array.from(allDates).sort((a, b) => new Date(a).getTime() - new Date(b).getTime());

                          return (
                            <TableRow key={cc.id}>
                              <TableCell className="align-top">
                                <div className="font-semibold text-slate-800">@{username}</div>
                              </TableCell>
                              <TableCell className="align-top">
                                {sortedDates.length === 0 ? (
                                    <span className="text-sm text-slate-500 italic">Belum ada jadwal atau sesi live.</span>
                                ) : (
                                    <div className="flex flex-col gap-4">
                                        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                                            <div className="text-sm">
                                                <span className="text-slate-500">Total Sesi Live:</span>
                                                <span className="ml-2 font-bold text-slate-800">{cc._totalLiveSessions || 0}</span>
                                            </div>
                                            <div className="text-sm">
                                                <span className="text-slate-500">Total GMV:</span>
                                                <span className="ml-2 font-bold text-green-600">{fmtRp(cc._totalLiveGmv || 0)}</span>
                                            </div>
                                            <div className="text-sm">
                                                <span className="text-slate-500">Total Views:</span>
                                                <span className="ml-2 font-bold text-slate-800">{creatorLives.reduce((acc: number, l: any) => acc + (l.video_views || 0), 0).toLocaleString('id-ID')}</span>
                                            </div>
                                        </div>
                                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                                            {sortedDates.map(dateStr => {
                                                const schedule = creatorSchedules.find((s: any) => new Date(s.tanggal_live).toISOString().substring(0, 10) === dateStr);
                                            const livesOnDate = creatorLives.filter((l: any) => l.start_time && l.start_time.startsWith(dateStr));
                                            
                                            const totalViews = sumNum(livesOnDate, (l: any) => l.video_views);
                                            const campaignGmv = sumNum(livesOnDate, (l: any) => l.gmv);
                                            
                                            const isScheduled = !!schedule;
                                            const isDone = livesOnDate.length > 0;
                                            const todayDate = new Date().toISOString().substring(0, 10);
                                            const isPast = dateStr < todayDate;
                                            
                                            let bgColor = 'bg-blue-50 border-blue-200';
                                            let textColor = 'text-blue-800';
                                            let icon = <Calendar className="w-5 h-5 text-blue-500" />;
                                            let statusText = 'Menunggu pelaksanaan Live...';
                                            
                                            if (isScheduled && isDone) {
                                                bgColor = 'bg-green-50 border-green-200';
                                                textColor = 'text-green-800';
                                                icon = <CheckCircle2 className="w-5 h-5 text-green-600" />;
                                                statusText = 'Live sesuai jadwal.';
                                            } else if (isScheduled && !isDone) {
                                                if (isPast) {
                                                    bgColor = 'bg-red-50 border-red-200';
                                                    textColor = 'text-red-800';
                                                    icon = <XCircle className="w-5 h-5 text-red-500" />;
                                                    statusText = 'Kreator tidak melakukan Live pada jadwal ini (Tidak ada data terdeteksi).';
                                                }
                                            } else if (!isScheduled && isDone) {
                                                bgColor = 'bg-yellow-50 border-yellow-200';
                                                textColor = 'text-yellow-800';
                                                icon = <CheckCircle2 className="w-5 h-5 text-yellow-600" />;
                                                statusText = 'Live tambahan (Di luar jadwal).';
                                            }
                                            
                                            return (
                                                <div key={dateStr} className={`flex items-start gap-3 p-3 rounded-lg border ${bgColor}`}>
                                                  <div className="mt-0.5">
                                                    {icon}
                                                  </div>
                                                  <div className="flex-1">
                                                    <div className={`text-[14px] font-semibold ${textColor}`}>
                                                      {new Date(dateStr).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                                                    </div>
                                                    <div className={`mt-1 text-sm italic ${textColor} opacity-80`}>
                                                        {statusText}
                                                    </div>
                                                    
                                                    {isDone && (
                                                      <div className="mt-3 space-y-2">
                                                          {livesOnDate.map((live: any, idx: number) => {
                                                              const views = live.video_views || 0;
                                                              const likes = live.video_likes || 0;
                                                              const gmv = live.gmv || 0;
                                                              const orders = live.orders || 0;
                                                              const gpm = views > 0 ? (gmv / views * 1000).toLocaleString('id-ID', { maximumFractionDigits: 0 }) : '0';

                                                              return (
                                                                  <div key={idx} className="bg-white/60 p-2 rounded text-sm text-slate-700 border border-black/5">
                                                                      <div className="flex justify-between items-center font-medium mb-2">
                                                                          <span>Sesi #{idx + 1} {live.duration_str ? `(${live.duration_str})` : ''}</span>
                                                                          <span className="text-xs text-slate-500">ID: {live.content_uid}</span>
                                                                      </div>
                                                                      <div className="grid grid-cols-3 gap-2 text-xs">
                                                                          <div>
                                                                              <div className="opacity-70 mb-0.5">Views</div>
                                                                              <div className="font-semibold">{views.toLocaleString('id-ID')}</div>
                                                                          </div>
                                                                          <div>
                                                                              <div className="opacity-70 mb-0.5">Likes</div>
                                                                              <div className="font-semibold">{likes.toLocaleString('id-ID')}</div>
                                                                          </div>
                                                                          <div>
                                                                              <div className="opacity-70 mb-0.5">Durasi</div>
                                                                              <div className="font-semibold">{live.duration_str || '—'}</div>
                                                                          </div>
                                                                          <div>
                                                                              <div className="opacity-70 mb-0.5">Orders</div>
                                                                              <div className="font-semibold">{orders.toLocaleString('id-ID')}</div>
                                                                          </div>
                                                                          <div>
                                                                              <div className="opacity-70 mb-0.5">GMV</div>
                                                                              <div className="font-semibold text-green-700">Rp {gmv.toLocaleString('id-ID')}</div>
                                                                          </div>
                                                                          <div>
                                                                              <div className="opacity-70 mb-0.5">GPM (per Ribu Views)</div>
                                                                              <div className="font-semibold text-purple-700">Rp {gpm}</div>
                                                                          </div>
                                                                      </div>
                                                                  </div>
                                                              );
                                                          })}
                                                          {livesOnDate.length > 1 && (
                                                              <div className="mt-2 pt-2 border-t border-black/10 flex justify-between font-semibold text-sm">
                                                                  <span>Total Harian:</span>
                                                                  <div className="flex gap-4">
                                                                      <span>{totalViews.toLocaleString('id-ID')} Views</span>
                                                                      <span>Rp {campaignGmv.toLocaleString('id-ID')}</span>
                                                                  </div>
                                                              </div>
                                                          )}
                                                      </div>
                                                    )}
                                                  </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                    </div>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
                {/* Pagination Live */}
                {liveTotalPages > 1 && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200 bg-slate-50/50 mt-4 -mx-6 -mb-6">
                    <span className="text-xs text-slate-500">
                      Menampilkan {livePage * PAGE_SIZE + 1}-{Math.min((livePage + 1) * PAGE_SIZE, filteredLive.length)} dari {filteredLive.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button 
                        onClick={() => setLivePage(p => Math.max(0, p - 1))}
                        disabled={livePage === 0}
                        className="p-1 rounded-md hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronLeft className="w-5 h-5 text-slate-600" />
                      </button>
                      <span className="text-xs font-medium text-slate-700">Hal {livePage + 1} / {liveTotalPages}</span>
                      <button 
                        onClick={() => setLivePage(p => Math.min(liveTotalPages - 1, p + 1))}
                        disabled={livePage === liveTotalPages - 1}
                        className="p-1 rounded-md hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronRight className="w-5 h-5 text-slate-600" />
                      </button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
          );
        })()}

        {activeTab === 'video' as any && (
          <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 space-y-6">
            <Card className="shadow-sm border-blue-200">
              <CardHeader className="bg-blue-50 border-b border-blue-100 rounded-t-xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <CardTitle className="text-blue-900">Daftar Video Konten</CardTitle>
                  <p className="text-sm text-blue-700 mt-1">
                    Berikut adalah daftar video TikTok yang telah dibuat dan diposting oleh kreator.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
                  <div className="bg-white p-1 rounded-md flex border border-blue-200">
                    <button 
                      onClick={() => { setVideoFilterView('creator'); setVideoSort(null); setVideoPage(0); }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded ${videoFilterView === 'creator' ? 'bg-blue-100 text-blue-700' : 'text-slate-500 hover:text-slate-700'}`}
                    >
                      Per Kreator
                    </button>
                    <button 
                      onClick={() => { setVideoFilterView('video'); setVideoSort({ key: 'latest_post', direction: 'desc' }); setVideoPage(0); }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded ${videoFilterView === 'video' ? 'bg-blue-100 text-blue-700' : 'text-slate-500 hover:text-slate-700'}`}
                    >
                      Semua Video
                    </button>
                  </div>
                  <div className="relative w-full sm:w-64">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input 
                      type="text" 
                      placeholder="Cari username..." 
                      className="w-full pl-9 pr-3 py-1.5 text-sm border border-blue-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                      value={videoSearch}
                      onChange={(e) => { setVideoSearch(e.target.value); setVideoPage(0); }}
                    />
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className={`overflow-x-auto ${isVideoFiltering ? 'opacity-50 transition-opacity' : 'transition-opacity'}`}>
                  {videoFilterView === 'creator' ? (
                    <Table>
                      <TableHeader className="bg-white">
                        <TableRow>
                          <TableHead className="w-16 text-center">No</TableHead>
                          <SortableHeader label="Kreator" sortKey="username" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="w-48" />
                          <SortableHeader label="Total Video" sortKey="total_videos" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="w-32 text-center" />
                          <SortableHeader label="Total Views" sortKey="total_views" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="text-right" />
                          <SortableHeader label="Total Likes" sortKey="total_likes" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="text-right" />
                          <SortableHeader label="Total Sales GMV" sortKey="total_gmv" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="text-right" />
                          <TableHead className="w-16"></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {paginatedVideo.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={7} className="text-center py-8 text-slate-500">Belum ada video yang sesuai pencarian.</TableCell>
                          </TableRow>
                        ) : (
                          paginatedVideo.map((creatorGroup: any, index: number) => (
                            <React.Fragment key={creatorGroup.creator_username || index}>
                              <TableRow 
                                className="hover:bg-slate-50 transition-colors cursor-pointer group"
                                onClick={() => setExpandedVideos(prev => ({...prev, [creatorGroup.creator_username]: !prev[creatorGroup.creator_username]}))}
                              >
                                <TableCell className="text-center font-medium text-slate-500">{videoPage * PAGE_SIZE + index + 1}</TableCell>
                                <TableCell>
                                  <a 
                                    href={getCreatorProfileUrl(creatorGroup.creator_tiktok_uid, null, creatorGroup.creator_username)} 
                                    target="_blank" 
                                    rel="noreferrer" 
                                    className="font-bold text-blue-600 hover:text-blue-800 hover:underline"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    @{creatorGroup.creator_username}
                                  </a>
                                </TableCell>
                                <TableCell className="text-center font-semibold text-slate-700">
                                  {creatorGroup.total_videos} Video
                                </TableCell>
                                <TableCell className="text-right font-medium text-slate-700">{creatorGroup.total_views > 0 ? creatorGroup.total_views.toLocaleString() : '-'}</TableCell>
                                <TableCell className="text-right font-medium text-slate-700">
                                  <div>{creatorGroup.total_likes > 0 ? creatorGroup.total_likes.toLocaleString() : '-'}</div>
                                  {(creatorGroup.total_saves || 0) > 0 && (
                                    <div className="text-[11px] text-amber-600 font-medium inline-flex items-center gap-0.5" title="Total Saves / Bookmark">
                                      <Bookmark className="w-3 h-3" /> {Number(creatorGroup.total_saves).toLocaleString()}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell className="text-right font-bold text-green-700">
                                  Rp {creatorGroup.total_gmv.toLocaleString()}
                                </TableCell>
                                <TableCell className="text-center">
                                  {expandedVideos[creatorGroup.creator_username] ? (
                                    <ChevronUp className="w-5 h-5 text-slate-400 group-hover:text-blue-500 mx-auto" />
                                  ) : (
                                    <ChevronDown className="w-5 h-5 text-slate-400 group-hover:text-blue-500 mx-auto" />
                                  )}
                                </TableCell>
                              </TableRow>
                              {expandedVideos[creatorGroup.creator_username] && (
                                <TableRow className="bg-slate-50/50">
                                  <TableCell colSpan={7} className="p-0 border-b-2 border-slate-200">
                                    <div className="px-16 py-4">
                                      <Table className="w-full text-sm bg-white border border-slate-200 rounded-lg overflow-hidden shadow-sm">
                                        <TableHeader className="bg-slate-100/50">
                                          <TableRow>
                                            <TableHead className="w-12 text-center text-slate-500">No</TableHead>
                                            <TableHead>Tanggal Posting</TableHead>
                                            <TableHead>Link Video</TableHead>
                                            <TableHead className="text-right text-slate-500">Views</TableHead>
                                            <TableHead className="text-right text-slate-500">Likes</TableHead>
                                            <TableHead className="text-right text-slate-500">Sales GMV</TableHead>
                                          </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                          {creatorGroup.videos
                                            .sort((a: any, b: any) => {
                                              const timeA = a.post_time ? new Date(a.post_time).getTime() : 0;
                                              const timeB = b.post_time ? new Date(b.post_time).getTime() : 0;
                                              return timeB - timeA;
                                            })
                                            .map((v: any, vIdx: number) => (
                                            <TableRow key={v.id || vIdx}>
                                              <TableCell className="text-center text-slate-400">{vIdx + 1}</TableCell>
                                              <TableCell className="font-medium text-slate-600 whitespace-nowrap">
                                                {v.post_time ? new Date(v.post_time).toLocaleString('id-ID', {day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'}) : '-'}
                                              </TableCell>
                                              <TableCell>
                                                {v.link_video ? (
                                                  <div className="flex items-center gap-3">
                                                    <a href={v.link_video} target="_blank" rel="noreferrer" className="text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1.5 font-medium">
                                                      <Video className="w-4 h-4" /> Nonton
                                                    </a>
                                                    <a href={v.link_video} target="_blank" rel="noreferrer" className="bg-slate-100 hover:bg-slate-200 p-1.5 rounded-md transition-colors" title="Buka di tab baru">
                                                      <ExternalLink className="w-3.5 h-3.5 text-slate-600" />
                                                    </a>
                                                  </div>
                                                ) : (
                                                  <span className="text-slate-400 italic">Belum ada link</span>
                                                )}
                                                {v.isAuto && (
                                                  <span className="inline-block mt-1 bg-green-100 text-green-700 text-[10px] px-1.5 py-0.5 rounded uppercase font-semibold">Auto Tracked</span>
                                                )}
                                              </TableCell>
                                              <TableCell className="text-right font-medium text-slate-600">{v.views > 0 ? v.views.toLocaleString() : '-'}</TableCell>
                                              <TableCell className="text-right font-medium text-slate-600">
                                                <div>{v.likes > 0 ? v.likes.toLocaleString() : '-'}</div>
                                                {(v.saves || 0) > 0 && (
                                                  <div className="text-[11px] text-amber-600 inline-flex items-center gap-0.5" title="Saves / Bookmark">
                                                    <Bookmark className="w-3 h-3" /> {Number(v.saves).toLocaleString()}
                                                  </div>
                                                )}
                                              </TableCell>
                                              <TableCell className="text-right font-semibold text-green-700">Rp {(v.gmv || 0).toLocaleString()}</TableCell>
                                            </TableRow>
                                          ))}
                                        </TableBody>
                                      </Table>
                                    </div>
                                  </TableCell>
                                </TableRow>
                              )}
                            </React.Fragment>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  ) : (
                    <Table>
                      <TableHeader className="bg-white">
                        <TableRow>
                          <TableHead className="w-16 text-center">No</TableHead>
                          <TableHead className="w-48">Kreator</TableHead>
                          <SortableHeader label="Tanggal Posting" sortKey="latest_post" currentSort={videoSort} onSort={(k) => handleSort('video', k)} />
                          <TableHead>Link Video</TableHead>
                          <SortableHeader label="Views" sortKey="views" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="text-right" />
                          <SortableHeader label="Likes" sortKey="likes" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="text-right" />
                          <SortableHeader label="Sales GMV" sortKey="gmv" currentSort={videoSort} onSort={(k) => handleSort('video', k)} className="text-right" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {paginatedFlatVideo.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={7} className="text-center py-8 text-slate-500">Belum ada video yang sesuai pencarian.</TableCell>
                          </TableRow>
                        ) : (
                          paginatedFlatVideo.map((v: any, index: number) => (
                            <TableRow key={v.id || index} className="hover:bg-slate-50 transition-colors">
                              <TableCell className="text-center font-medium text-slate-500">{videoPage * PAGE_SIZE + index + 1}</TableCell>
                              <TableCell>
                                <a 
                                  href={getCreatorProfileUrl(v.creator_tiktok_uid, null, v.creator_username)} 
                                  target="_blank" 
                                  rel="noreferrer" 
                                  className="font-bold text-blue-600 hover:text-blue-800 hover:underline"
                                >
                                  @{v.creator_username}
                                </a>
                              </TableCell>
                              <TableCell className="font-medium text-slate-600 whitespace-nowrap">
                                {v.post_time ? new Date(v.post_time).toLocaleString('id-ID', {day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'}) : '-'}
                              </TableCell>
                              <TableCell>
                                {v.link_video ? (
                                  <div className="flex items-center gap-3">
                                    <a href={v.link_video} target="_blank" rel="noreferrer" className="text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1.5 font-medium">
                                      <Video className="w-4 h-4" /> Nonton
                                    </a>
                                    <a href={v.link_video} target="_blank" rel="noreferrer" className="bg-slate-100 hover:bg-slate-200 p-1.5 rounded-md transition-colors" title="Buka di tab baru">
                                      <ExternalLink className="w-3.5 h-3.5 text-slate-600" />
                                    </a>
                                  </div>
                                ) : (
                                  <span className="text-slate-400 italic">Belum ada link</span>
                                )}
                                {v.isAuto && (
                                  <span className="inline-block mt-1 bg-green-100 text-green-700 text-[10px] px-1.5 py-0.5 rounded uppercase font-semibold">Auto Tracked</span>
                                )}
                              </TableCell>
                              <TableCell className="text-right font-medium text-slate-700">{v.views > 0 ? v.views.toLocaleString() : '-'}</TableCell>
                              <TableCell className="text-right font-medium text-slate-700">{v.likes > 0 ? v.likes.toLocaleString() : '-'}</TableCell>
                              <TableCell className="text-right font-bold text-green-700">Rp {(v.gmv || 0).toLocaleString()}</TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  )}
                </div>
                {/* Pagination Video */}
                {(videoFilterView === 'creator' ? videoTotalPages : flatVideoTotalPages) > 1 && (
                  <div className="flex items-center justify-between px-4 py-3 border-t border-blue-100 bg-blue-50/30 rounded-b-xl">
                    <span className="text-xs text-slate-500">
                      Menampilkan {videoPage * PAGE_SIZE + 1}-{Math.min((videoPage + 1) * PAGE_SIZE, videoFilterView === 'creator' ? filteredVideo.length : flatVideos.length)} dari {videoFilterView === 'creator' ? filteredVideo.length : flatVideos.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button 
                        onClick={() => setVideoPage(p => Math.max(0, p - 1))}
                        disabled={videoPage === 0}
                        className="p-1 rounded-md hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronLeft className="w-5 h-5 text-blue-700" />
                      </button>
                      <span className="text-xs font-medium text-slate-700">Hal {videoPage + 1} / {videoFilterView === 'creator' ? videoTotalPages : flatVideoTotalPages}</span>
                      <button 
                        onClick={() => setVideoPage(p => Math.min((videoFilterView === 'creator' ? videoTotalPages : flatVideoTotalPages) - 1, p + 1))}
                        disabled={videoPage === (videoFilterView === 'creator' ? videoTotalPages : flatVideoTotalPages) - 1}
                        className="p-1 rounded-md hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronRight className="w-5 h-5 text-blue-700" />
                      </button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </div>

      {/* Tutorial Video Modal */}
      <PortalTutorialModal isOpen={showTutorial} onClose={() => setShowTutorial(false)} />

      {/* Modal Detail Konsep Master */}
      {selectedConcept && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col border border-slate-200 overflow-hidden">
            {/* Modal Header */}
            <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between z-10 shrink-0">
              <div className="flex items-center gap-3">
                <span className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold flex items-center justify-center text-sm shrink-0">
                  #{selectedConcept.no_konsep || '-'}
                </span>
                <div>
                  <h3 className="text-base md:text-lg font-bold text-slate-900 leading-tight">
                    {selectedConcept.judul_konsep || `Konsep #${selectedConcept.no_konsep}`}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">Master Brief &amp; Script Detail</p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setSelectedConcept(null)}
                className="p-2 hover:bg-slate-100 text-slate-400 hover:text-slate-600 rounded-full transition-colors"
                title="Tutup"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-5 overflow-y-auto">
              {/* Product & Tier Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50 rounded-xl border border-slate-100 text-xs">
                <div>
                  <span className="text-slate-400 font-medium block mb-0.5">Produk Terkait</span>
                  <span className="font-semibold text-slate-800 text-[13px]">
                    {selectedConcept.nama_produk || '-'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 font-medium block mb-0.5">Target Tier Kreator</span>
                  <span className="inline-block px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 font-semibold text-[11px] border border-blue-100">
                    {selectedConcept.tier || 'Semua Tier'}
                  </span>
                </div>
              </div>

              {/* Tautan Canva / Brief Eksternal (jika hook atau notes mengandung URL) */}
              {(() => {
                const hookText = String(selectedConcept.hook || '').trim();
                const isUrl = /^https?:\/\//i.test(hookText);
                if (isUrl) {
                  const isCanva = hookText.includes('canva.link') || hookText.includes('canva.com');
                  return (
                    <div className="p-4 rounded-xl bg-gradient-to-r from-indigo-50 via-blue-50 to-purple-50 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-1.5 font-bold text-indigo-900 text-sm">
                          <span>🎨 Master Brief Visual {isCanva ? '(Canva)' : ''}</span>
                        </div>
                        <p className="text-xs text-indigo-700 mt-0.5">
                          Tautan desain &amp; brief visual lengkap untuk konsep ini
                        </p>
                      </div>
                      <a 
                        href={hookText}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-all shadow-sm hover:shadow shrink-0"
                      >
                        Buka Brief {isCanva ? 'Canva' : 'Eksternal'} <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  );
                }
                return null;
              })()}

              {/* Naskah / Script Sections */}
              <div className="space-y-4">
                {/* Hook (jika bukan murni URL atau jika berupa teks) */}
                {selectedConcept.hook && !/^https?:\/\/\S+$/i.test(selectedConcept.hook.trim()) && (
                  <div className="p-4 rounded-xl border border-indigo-100 bg-indigo-50/30">
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[11px] font-bold uppercase tracking-wider">
                        🎯 Hook (3-5 Detik Pertama)
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {selectedConcept.hook}
                    </p>
                  </div>
                )}

                {/* Fitur / USP */}
                {selectedConcept.fitur_usp && selectedConcept.fitur_usp !== '-' && (
                  <div className="p-4 rounded-xl border border-emerald-100 bg-emerald-50/30">
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-bold uppercase tracking-wider">
                        💡 Fitur &amp; Nilai Jual (USP / Storyboard)
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {selectedConcept.fitur_usp}
                    </p>
                  </div>
                )}

                {/* Call to Action */}
                {selectedConcept.cta && selectedConcept.cta !== '-' && (
                  <div className="p-4 rounded-xl border border-amber-100 bg-amber-50/30">
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-bold uppercase tracking-wider">
                        🛒 Call to Action (CTA)
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {selectedConcept.cta}
                    </p>
                  </div>
                )}

                {/* Catatan / Notes */}
                {selectedConcept.notes && selectedConcept.notes.trim() !== '' && (
                  <div className="p-4 rounded-xl border border-slate-200 bg-slate-50">
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[11px] font-bold uppercase tracking-wider">
                        📝 Catatan Tambahan
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-700 whitespace-pre-wrap leading-relaxed">
                      {selectedConcept.notes}
                    </p>
                  </div>
                )}

                {/* Jika semuanya kosong/hanya judul */}
                {!selectedConcept.hook && (!selectedConcept.fitur_usp || selectedConcept.fitur_usp === '-') && (!selectedConcept.cta || selectedConcept.cta === '-') && (!selectedConcept.notes || selectedConcept.notes.trim() === '') && (
                  <div className="text-center py-6 text-slate-400 text-xs">
                    Belum ada naskah atau catatan detail yang dimasukkan untuk konsep ini.
                  </div>
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="border-t border-slate-200 px-6 py-3 bg-slate-50/70 flex justify-end shrink-0">
              <button 
                type="button"
                onClick={() => setSelectedConcept(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Paste Resi dari Excel (Batch Update Resi untuk Tim Brand) */}
      {showPasteResiModal && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4"
          onClick={() => setShowPasteResiModal(false)}
        >
          <div
            className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[88vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-blue-50 border-b border-blue-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <ClipboardPaste className="w-4 h-4 text-blue-600" />
                  Paste Resi Massal dari Excel
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Salin 2 atau 3 kolom dari Excel: <strong>Username</strong>, <strong>No. Resi</strong>, dan opsional <strong>Ekspedisi</strong>. Status otomatis diubah ke <em>Dikirim</em>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPasteResiModal(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-white hover:text-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto">
              <textarea
                rows={6}
                value={pasteResiText}
                onChange={(e) => setPasteResiText(e.target.value)}
                placeholder={"Contoh (copy langsung dari Excel):\n@username_a\tJP1234567890\tJ&T\nusername_b\tSPX987654321\tShopee Express"}
                className="w-full font-mono text-xs p-3 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />

              {parsedPasteResiRows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700">
                      Preview ({parsedPasteResiRows.length} baris)
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">
                        {parsedPasteResiRows.filter((r) => r.matched).length} cocok
                      </span>
                      {parsedPasteResiRows.filter((r) => !r.matched).length > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-700 font-semibold">
                          {parsedPasteResiRows.filter((r) => !r.matched).length} tidak cocok / resi kosong
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
                    {parsedPasteResiRows.map((r) => (
                      <div
                        key={r.rowNum}
                        className={`px-3 py-2 flex items-center justify-between gap-2 ${r.matched ? 'bg-white' : 'bg-red-50/50 text-red-700'}`}
                      >
                        <span className="font-semibold truncate">@{r.username || '-'}</span>
                        <span className="font-mono text-slate-700 truncate">{r.resi || '(resi kosong)'}</span>
                        <span className="text-slate-500 truncate">{r.ekspedisi || '-'}</span>
                        <span className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-bold ${r.matched ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'}`}>
                          {r.matched ? 'Cocok' : 'Skip'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPasteResiModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isSavingPasteResi || parsedPasteResiRows.filter((r) => r.matched).length === 0}
                onClick={handleSubmitPasteResi}
                className="px-4 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                {isSavingPasteResi && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Simpan {parsedPasteResiRows.filter((r) => r.matched).length} Resi
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
