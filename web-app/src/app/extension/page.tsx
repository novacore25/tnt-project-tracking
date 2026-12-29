'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Download,
  Puzzle,
  Users,
  MessageSquare,
  FileSpreadsheet,
  KeyRound,
  Copy,
  Check,
  Trash2,
  Plus,
  CheckCircle2,
  Globe,
  ExternalLink,
  Sparkles,
} from 'lucide-react';
import {
  fetchMyExtensionTokensAction,
  createExtensionTokenAction,
  revokeExtensionTokenAction,
  type ExtensionTokenSummary,
} from '@/app/actions/waExtensionActions';

type ExtSlug = 'scraper' | 'wa' | 'orders';

interface ExtensionDoc {
  slug: ExtSlug;
  name: string;
  shortName: string;
  version: string;
  targetTeam: string;
  targetSites: string[];
  folderName: string;
  downloadUrl: string;
  zipFileName: string;
  accentBg: string;
  badgeText: string;
  summary: string;
  features: string[];
  steps: { title: string; desc: string }[];
  tips: string[];
}

const EXTENSIONS_CATALOG: ExtensionDoc[] = [
  {
    slug: 'scraper',
    name: 'TNT Scrapping Creator',
    shortName: 'Scrapping Creator',
    version: 'v2.1.1',
    targetTeam: 'Tim Database & Sourcing',
    targetSites: [
      'affiliate-id.tokopedia.com',
      'partner.tiktokshop.com',
      'seller-id.tokopedia.com',
      'affiliate.tiktok.com',
    ],
    folderName: 'chrome-extension/',
    downloadUrl: '/api/extension-download/scraper',
    zipFileName: 'tnt-scrapping-creator.zip',
    accentBg: 'from-blue-600 to-indigo-700',
    badgeText: 'Auto-Scrape & Anti-Duplikat',
    summary:
      'Mengumpulkan data profil kreator, metrik performa (GMV, Video/Live, demografi, Top 5 Lokasi), serta nomor WhatsApp dari Find Creators secara otomatis langsung ke Staging Creator.',
    features: [
      'Mendukung TikTok Affiliate Center, Seller Center (popover Contact Info langsung tanpa IM), dan Partner Center.',
      'Buku Catatan Anti-Duplikat: otomatis skip kreator yang sudah ada di Staging Creator maupun Creator Pool.',
      'Mode Hemat RAM (Teks Saja): blokir gambar & video MP4 saat scroll ratusan/ribuan baris.',
      'Auto-pause & resume otomatis jika muncul puzzle Captcha.',
    ],
    steps: [
      {
        title: '1. Download & Ekstrak ZIP',
        desc: 'Unduh tnt-scrapping-creator.zip lalu ekstrak foldernya (chrome-extension/) ke komputer Anda.',
      },
      {
        title: '2. Pasang di Google Chrome',
        desc: 'Buka chrome://extensions, aktifkan Developer mode, klik Load unpacked, lalu pilih folder chrome-extension.',
      },
      {
        title: '3. Sync Catatan & Mulai Scrape',
        desc: 'Buka halaman Find Creators, klik "Sync Catatan" di panel ekstensi, aktifkan "Hemat RAM" jika perlu, lalu klik "Scrape Leads ke CRM".',
      },
      {
        title: '4. Kirim ke Staging Creator',
        desc: 'Setelah selesai klik STOP, buka popup ekstensi lalu klik "Tambahkan ke Staging".',
      },
    ],
    tips: [
      'Pastikan pop-ups diizinkan (Allow pop-ups) pada domain TikTok/Tokopedia agar tab detail kreator tidak terblokir.',
      'Tutup DevTools (F12) selama auto-scrape massal agar memori browser tetap ringan.',
    ],
  },
  {
    slug: 'wa',
    name: 'TNT WA Follow-Up & Tagging',
    shortName: 'WA Follow-Up & Tag',
    version: 'v1.5.1',
    targetTeam: 'Tim PIC, Outreach & Dealing',
    targetSites: ['web.whatsapp.com'],
    folderName: 'wa-extension/',
    downloadUrl: '/api/extension-download/wa',
    zipFileName: 'tnt-wa-extension.zip',
    accentBg: 'from-emerald-600 to-teal-700',
    badgeText: 'Asisten WhatsApp Web',
    summary:
      'Sidepanel resmi di WhatsApp Web untuk membuka antrean nomor kreator berurutan (Next ▶), melihat histori campaign + status pembayaran & bukti transfer, menandai follow-up, auto-backup chat kreator DB TNT, serta blast terjadwal.',
    features: [
      'Auto-Backup Chat Otomatis (Opsi A): saat room chat kreator DB TNT dibuka/di-scroll, riwayat pesan otomatis tersimpan permanen ke server meski Side Panel ditutup (chat grup & non-DB dilewati demi privasi).',
      'Koneksi Keuangan Langsung: lihat ratecard/fee, status bayar (Lunas / Diajukan / Belum Bayar), dan klik langsung link Bukti Transfer per campaign dari WA Web.',
      'Login fleksibel: klik "Login Google" langsung, "Salin Link Login" untuk profil Chrome berbeda, atau pakai Token PIC.',
      'Antrean nomor dari Paste Excel/Sheets, Mini-Excel, atau Tarik Antrean langsung dari Campaign TNT + Blast WA terjadwal.',
    ],
    steps: [
      {
        title: '1. Download & Pasang',
        desc: 'Unduh & ekstrak tnt-wa-extension.zip, lalu Load unpacked folder wa-extension/ di chrome://extensions.',
      },
      {
        title: '2. Hubungkan Akun TNT',
        desc: 'Buka web.whatsapp.com lalu klik ikon ekstensi. Pilih Login Google (jika profil sama) atau Salin Link Login (jika akun TNT ada di profil Chrome lain).',
      },
      {
        title: '3. Mulai Follow-Up atau Blast',
        desc: 'Gunakan tab Antrean & Tag untuk follow-up satu per satu dengan tombol Next ▶, atau tab Blast WA untuk kirim pesan massal berjeda aman.',
      },
      {
        title: '4. Update Cepat Berkala',
        desc: 'Jika ada pembaruan versi, cukup klik 2x file UPDATE-EXT.bat di dalam folder wa-extension lalu klik Reload di chrome://extensions.',
      },
    ],
    tips: [
      'Isi "Label / Nomor WA Profil Ini" di ⚙️ Pengaturan agar nama WA pengirim tercatat pada histori tagging.',
      'Gunakan tombol "UI WA: ON/OFF" di banner atas jika ingin menyembunyikan sementara tampilan tambahan di layar WA Web.',
    ],
  },
  {
    slug: 'orders',
    name: 'TNT Affiliate Orders Auto-Exporter',
    shortName: 'Orders Auto-Exporter',
    version: 'v1.0.1',
    targetTeam: 'Tim Data, Finance & Admin',
    targetSites: [
      'partner.tiktokshop.com',
      'affiliate.tiktok.com',
      'seller-id.tokopedia.com',
    ],
    folderName: 'orders-export-extension/',
    downloadUrl: '/api/extension-download/orders',
    zipFileName: 'tnt-affiliate-orders-exporter.zip',
    accentBg: 'from-violet-600 to-purple-700',
    badgeText: 'Auto-Export & Sync Sales',
    summary:
      'Mengotomatiskan export seluruh kombinasi 5 Order Status × 5 Content Type di TikTok Partner Center Earnings dalam 1 klik, skip kombinasi 0 orders, dan langsung Auto-Sync ke /input-penjualan VPS.',
    features: [
      'Otomatis mengulang semua kombinasi Order Status × Content Type tanpa harus memilih 25 kali secara manual.',
      'Skip otomatis kombinasi yang berjumlah 0 orders agar proses lebih cepat.',
      'Mode Auto-Upload VPS: otomatis mendeteksi sesi login campaign.tntkreatif.com di Chrome dan langsung sinkron ke tabel sales.',
      'Menyimpan log detail jumlah order baru, update, dan unmapped di halaman /input-penjualan.',
    ],
    steps: [
      {
        title: '1. Download & Pasang',
        desc: 'Unduh & ekstrak tnt-affiliate-orders-exporter.zip, lalu Load unpacked folder orders-export-extension/ di chrome://extensions.',
      },
      {
        title: '2. Pilih Tanggal Manual di Earnings',
        desc: 'Buka halaman Finance → Earnings di TikTok Partner Center, lalu pilih rentang tanggal order secara manual.',
      },
      {
        title: '3. Jalankan Export',
        desc: 'Klik ikon ekstensi, pilih tujuan "Auto-Upload VPS" (atau Download Laptop), lalu klik "▶ Mulai Export Semua".',
      },
      {
        title: '4. Cek Riwayat Sync',
        desc: 'Setelah selesai, riwayat file & jumlah transaksi baru/update bisa dicek langsung di halaman /input-penjualan.',
      },
    ],
    tips: [
      'Pastikan Anda sudah login ke campaign.tntkreatif.com di profil Chrome yang sama agar Auto-Upload VPS langsung terhubung tanpa Token PIC.',
      'Jika file hasil export lebih dari 10, ekstensi otomatis memindahkan pagination drawer Exported ke 50/page.',
    ],
  },
];

export default function ExtensionPage() {
  const [activeSlug, setActiveSlug] = useState<ExtSlug>('scraper');
  const [copiedDownloadSlug, setCopiedDownloadSlug] = useState<ExtSlug | null>(null);
  const [tokens, setTokens] = useState<ExtensionTokenSummary[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(true);
  const [tokenLabel, setTokenLabel] = useState('WA Kantor - Chrome Profile');
  const [creatingToken, setCreatingToken] = useState(false);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);

  const loadTokens = useCallback(async () => {
    const res = await fetchMyExtensionTokensAction();
    if (res.success) {
      setTokens(res.data);
    }
    setLoadingTokens(false);
  }, []);

  useEffect(() => {
    let active = true;
    fetchMyExtensionTokensAction().then((res) => {
      if (!active) return;
      if (res.success) {
        setTokens(res.data);
      }
      setLoadingTokens(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleGenerateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingToken(true);
    setTokenError(null);
    setNewlyCreatedToken(null);
    const res = await createExtensionTokenAction(tokenLabel);
    if (res.success) {
      setNewlyCreatedToken(res.data.rawToken);
      await loadTokens();
    } else {
      setTokenError(res.error);
    }
    setCreatingToken(false);
  };

  const handleCopyToken = async () => {
    if (!newlyCreatedToken) return;
    await navigator.clipboard.writeText(newlyCreatedToken);
    setCopiedToken(true);
    setTimeout(() => setCopiedToken(false), 2000);
  };

  const handleCopyDownloadLink = async (ext: ExtensionDoc) => {
    const fullUrl =
      typeof window !== 'undefined' ? `${window.location.origin}${ext.downloadUrl}` : ext.downloadUrl;
    await navigator.clipboard.writeText(fullUrl);
    setCopiedDownloadSlug(ext.slug);
    setTimeout(() => setCopiedDownloadSlug(null), 2000);
  };

  const handleRevokeToken = async (id: number) => {
    const res = await revokeExtensionTokenAction(id);
    if (res.success) {
      await loadTokens();
    }
  };

  const activeExt =
    EXTENSIONS_CATALOG.find((item) => item.slug === activeSlug) || EXTENSIONS_CATALOG[0];

  const getExtIcon = (slug: ExtSlug, className = 'w-5 h-5') => {
    if (slug === 'scraper') return <Users className={className} />;
    if (slug === 'wa') return <MessageSquare className={className} />;
    return <FileSpreadsheet className={className} />;
  };

  return (
    <div className="w-full mx-auto pb-16 space-y-6">
      {/* Page Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white border border-line rounded-2xl px-6 py-5 shadow-sm">
        <div>
          <h1 className="text-[22px] font-bold text-text flex items-center gap-2.5">
            <Puzzle className="w-6 h-6 text-indigo-600" />
            <span>Kumpulan Ekstensi Chrome TNT</span>
          </h1>
          <p className="text-[13px] text-text-soft mt-1">
            Pusat unduhan, fungsi, dan panduan singkat pemakaian seluruh ekstensi resmi operasional TNT Project Tracking.
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 px-3 py-1.5 rounded-full shrink-0">
          <Sparkles className="w-3.5 h-3.5" />
          <span>{EXTENSIONS_CATALOG.length} Ekstensi Aktif</span>
        </div>
      </div>

      {/* App Hub Layout: Left Extension Sidebar + Right Detail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Sidebar List of Extensions */}
        <aside className="lg:col-span-4 xl:col-span-3 bg-white border border-line rounded-2xl p-3 shadow-sm space-y-1.5 lg:sticky lg:top-6">
          <div className="px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Pilih Ekstensi
          </div>
          {EXTENSIONS_CATALOG.map((ext) => {
            const isActive = ext.slug === activeSlug;
            return (
              <button
                key={ext.slug}
                type="button"
                onClick={() => setActiveSlug(ext.slug)}
                className={`w-full text-left p-3 rounded-xl border transition-all flex items-start gap-3 cursor-pointer ${
                  isActive
                    ? 'bg-indigo-50/80 border-indigo-300 shadow-sm'
                    : 'bg-white border-transparent hover:bg-slate-50 hover:border-slate-200'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                    isActive
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {getExtIcon(ext.slug, 'w-4 h-4')}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[13px] font-bold truncate ${
                        isActive ? 'text-indigo-950' : 'text-slate-800'
                      }`}
                    >
                      {ext.shortName}
                    </span>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">
                      {ext.version}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate mt-0.5">
                    {ext.targetTeam}
                  </div>
                </div>
              </button>
            );
          })}

          <div className="mt-3 pt-3 border-t border-slate-100 px-3 pb-1 text-[11px] text-slate-500 leading-relaxed">
            <strong>Cara install umum:</strong> Ekstrak file <code>.zip</code> → buka{' '}
            <code>chrome://extensions</code> → aktifkan <strong>Developer mode</strong> →{' '}
            <strong>Load unpacked</strong>.
          </div>
        </aside>

        {/* Right Detail Panel */}
        <main className="lg:col-span-8 xl:col-span-9 space-y-6">
          {/* Hero Card */}
          <div
            className={`bg-gradient-to-r ${activeExt.accentBg} rounded-2xl p-7 text-white shadow-lg relative overflow-hidden`}
          >
            <div className="absolute top-0 right-0 p-6 opacity-10 pointer-events-none">
              {getExtIcon(activeExt.slug, 'w-40 h-40')}
            </div>
            <div className="relative z-10 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 bg-white/20 backdrop-blur-sm px-3 py-1 rounded-full text-[12px] font-semibold">
                  {getExtIcon(activeExt.slug, 'w-3.5 h-3.5')}
                  <span>{activeExt.badgeText}</span>
                </span>
                <span className="inline-flex items-center bg-black/20 px-2.5 py-1 rounded-full text-[12px] font-semibold">
                  {activeExt.version} • {activeExt.targetTeam}
                </span>
              </div>

              <div>
                <h2 className="text-[28px] font-bold leading-tight">{activeExt.name}</h2>
                <p className="text-white/90 text-[14px] max-w-2xl leading-relaxed mt-2">
                  {activeExt.summary}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href={activeExt.downloadUrl}
                  download={activeExt.zipFileName}
                  className="inline-flex items-center gap-2 bg-white text-slate-900 hover:bg-slate-100 font-bold px-5 py-2.5 rounded-xl shadow transition-all text-[14px]"
                >
                  <Download className="w-4 h-4" />
                  <span>Download {activeExt.zipFileName}</span>
                </a>
                <button
                  type="button"
                  onClick={() => handleCopyDownloadLink(activeExt)}
                  className="inline-flex items-center gap-2 bg-white/15 hover:bg-white/25 border border-white/25 text-white font-semibold px-4 py-2.5 rounded-xl text-[13px] transition-all cursor-pointer"
                >
                  {copiedDownloadSlug === activeExt.slug ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>Link Download Disalin!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Salin Link Download</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-white/85">
                <Globe className="w-3.5 h-3.5" />
                <span>Situs target:</span>
                {activeExt.targetSites.map((site) => (
                  <code key={site} className="bg-black/25 px-2 py-0.5 rounded text-white">
                    {site}
                  </code>
                ))}
              </div>
            </div>
          </div>

          {/* Fungsi Utama & Cara Pemakaian */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white rounded-2xl border border-line p-6 shadow-sm space-y-4">
              <h3 className="text-[16px] font-bold text-text flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                <span>Fungsi Utama</span>
              </h3>
              <ul className="space-y-2.5 text-[13px] text-slate-700">
                {activeExt.features.map((feat, idx) => (
                  <li key={idx} className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                      ✓
                    </span>
                    <span className="leading-relaxed">{feat}</span>
                  </li>
                ))}
              </ul>

              {activeExt.tips.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-1.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
                    Tips Penting
                  </div>
                  {activeExt.tips.map((tip, idx) => (
                    <p key={idx} className="text-[12px] text-slate-600 leading-relaxed">
                      • {tip}
                    </p>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-line p-6 shadow-sm space-y-4">
              <h3 className="text-[16px] font-bold text-text flex items-center gap-2">
                <ExternalLink className="w-5 h-5 text-indigo-600" />
                <span>Cara Pemakaian Singkat</span>
              </h3>
              <div className="space-y-3">
                {activeExt.steps.map((step, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-0.5"
                  >
                    <div className="text-[13px] font-bold text-slate-900">{step.title}</div>
                    <p className="text-[12px] text-slate-600 leading-relaxed">{step.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Token PIC Section (hanya ditampilkan saat memilih WA Extension) */}
          {activeExt.slug === 'wa' && (
            <div className="bg-white rounded-2xl shadow-sm border border-line p-6">
              <div className="flex items-center gap-3 mb-4 border-b border-line pb-4">
                <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-[18px] font-bold text-text">
                    Token Akses PIC (Opsional / Multi-Profile Chrome)
                  </h3>
                  <p className="text-text-soft text-[13px]">
                    Alternatif selain tombol <strong>Login Google</strong> atau{' '}
                    <strong>Salin Link Login</strong> langsung dari ekstensi WA.
                  </p>
                </div>
              </div>

              <form onSubmit={handleGenerateToken} className="flex flex-col sm:flex-row gap-3 mb-5">
                <input
                  type="text"
                  value={tokenLabel}
                  onChange={(e) => setTokenLabel(e.target.value)}
                  placeholder="Label Chrome Profile / Akun WA (mis. WA Kantor 2)"
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-[14px] outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="submit"
                  disabled={creatingToken}
                  className="inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2 rounded-lg text-[14px] disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  {creatingToken ? 'Membuat...' : 'Generate Token Baru'}
                </button>
              </form>

              {tokenError && (
                <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-[13px]">
                  {tokenError}
                </div>
              )}

              {newlyCreatedToken && (
                <div className="mb-5 p-4 rounded-xl bg-emerald-50 border border-emerald-200">
                  <div className="text-[13px] font-bold text-emerald-900 mb-1">
                    Token berhasil dibuat! Salin sekarang (hanya ditampilkan 1 kali):
                  </div>
                  <div className="flex items-center gap-2 mt-2">
                    <code className="flex-1 bg-white border border-emerald-300 px-3 py-2 rounded-lg text-[13px] font-mono text-slate-900 break-all">
                      {newlyCreatedToken}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyToken}
                      className="inline-flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-2 rounded-lg text-[13px] font-semibold shrink-0"
                    >
                      {copiedToken ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                      {copiedToken ? 'Tersalin' : 'Salin'}
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="text-[12px] font-bold uppercase tracking-wider text-slate-500">
                  Daftar Token Anda
                </div>
                {loadingTokens ? (
                  <p className="text-[13px] text-slate-400">Memuat token...</p>
                ) : tokens.length === 0 ? (
                  <p className="text-[13px] text-slate-400 italic">
                    Belum ada token ekstensi WA yang dibuat.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                    {tokens.map((t) => (
                      <div
                        key={t.id}
                        className="flex items-center justify-between gap-4 px-4 py-3 bg-white text-[13px]"
                      >
                        <div>
                          <div className="font-semibold text-slate-800 flex items-center gap-2">
                            <span>{t.label}</span>
                            <code className="text-[11px] bg-slate-100 px-2 py-0.5 rounded text-slate-600">
                              {t.token_prefix}
                            </code>
                            {t.revoked_at ? (
                              <span className="text-[11px] bg-red-100 text-red-700 px-2 py-0.5 rounded-full font-semibold">
                                Dicabut
                              </span>
                            ) : (
                              <span className="text-[11px] bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full font-semibold">
                                Aktif
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Dibuat: {new Date(t.created_at).toLocaleString('id-ID')}
                            {t.last_used_at
                              ? ` • Terakhir dipakai: ${new Date(t.last_used_at).toLocaleString('id-ID')}`
                              : ''}
                          </div>
                        </div>
                        {!t.revoked_at && (
                          <button
                            type="button"
                            onClick={() => handleRevokeToken(t.id)}
                            className="inline-flex items-center gap-1 text-red-600 hover:text-red-700 text-[12px] font-semibold px-2.5 py-1 rounded-lg hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Cabut
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
