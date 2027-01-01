"use client";

import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { TrendingUp, Calendar, Video, Sparkles, CheckCircle2, AlertTriangle, Clock } from "lucide-react";
import { computeCampaignPacing, type DailyPerfPoint } from "@/lib/campaignMetrics";

interface PortalDailyTrendSectionProps {
  campaign: any;
  dailyPerf: DailyPerfPoint[];
  totalGmv: number;
  totalOrganicGmv: number;
  totalAdsGmv: number;
  percentGmv: number;
  totalVt: number;
  percentVt: number;
  totalViews: number;
  topSkuName?: string | null;
  topCreatorUsername?: string | null;
}

type RangePreset = "all" | "7d" | "30d" | "month" | "custom";

function formatCompactRp(num: number): string {
  if (!num || isNaN(num)) return "Rp 0";
  if (num >= 1_000_000_000) return `Rp ${(num / 1_000_000_000).toFixed(2)} M`;
  if (num >= 1_000_000) return `Rp ${(num / 1_000_000).toFixed(1)} JT`;
  if (num >= 1_000) return `Rp ${Math.round(num / 1_000).toLocaleString("id-ID")} rb`;
  return `Rp ${Math.round(num).toLocaleString("id-ID")}`;
}

export default function PortalDailyTrendSection({
  campaign,
  dailyPerf,
  totalGmv,
  totalOrganicGmv,
  totalAdsGmv,
  percentGmv,
  totalVt,
  percentVt,
  totalViews,
  topSkuName,
  topCreatorUsername,
}: PortalDailyTrendSectionProps) {
  const [rangePreset, setRangePreset] = useState<RangePreset>("30d");
  const [customStart, setCustomStart] = useState<string>("");
  const [customEnd, setCustomEnd] = useState<string>("");
  const [chartMetric, setChartMetric] = useState<"gmv" | "videos">("gmv");

  const sortedDaily = useMemo(() => {
    return [...(dailyPerf || [])].sort((a, b) => a.date.localeCompare(b.date));
  }, [dailyPerf]);

  const filteredDaily = useMemo(() => {
    if (sortedDaily.length === 0) return [];
    const latestDateStr = sortedDaily[sortedDaily.length - 1].date;
    const latestDate = new Date(`${latestDateStr}T00:00:00`);

    if (rangePreset === "all") return sortedDaily;

    if (rangePreset === "7d" || rangePreset === "30d") {
      const days = rangePreset === "7d" ? 7 : 30;
      const cutoff = new Date(latestDate.getTime() - (days - 1) * 86400000);
      const cutoffStr = cutoff.toISOString().substring(0, 10);
      return sortedDaily.filter((d) => d.date >= cutoffStr);
    }

    if (rangePreset === "month") {
      const monthPrefix = latestDateStr.substring(0, 7);
      return sortedDaily.filter((d) => d.date.startsWith(monthPrefix));
    }

    return sortedDaily.filter((d) => {
      if (customStart && d.date < customStart) return false;
      if (customEnd && d.date > customEnd) return false;
      return true;
    });
  }, [sortedDaily, rangePreset, customStart, customEnd]);

  const rangeTotals = useMemo(() => {
    return filteredDaily.reduce(
      (acc, d) => {
        acc.organicGmv += d.organicGmv;
        acc.adsGmv += d.adsGmv;
        acc.totalGmv += d.totalGmv;
        acc.videos += d.videos;
        acc.views += d.views;
        acc.itemsSold += d.itemsSold;
        return acc;
      },
      { organicGmv: 0, adsGmv: 0, totalGmv: 0, videos: 0, views: 0, itemsSold: 0 }
    );
  }, [filteredDaily]);

  const pacing = useMemo(() => {
    const isAwareness = campaign?.tipe_campaign === "awareness";
    const hasPrimaryTarget = isAwareness
      ? Number(campaign?.target_video || 0) > 0
      : Number(campaign?.target_gmv || 0) > 0;
    return computeCampaignPacing({
      startDate: campaign?.start_date,
      endDate: campaign?.end_date,
      status: campaign?.status,
      percentGmv,
      percentVt,
      tipeCampaign: campaign?.tipe_campaign,
      hasPrimaryTarget,
    });
  }, [campaign, percentGmv, percentVt]);

  const maxBarValue = useMemo(() => {
    if (filteredDaily.length === 0) return 1;
    return Math.max(
      1,
      ...filteredDaily.map((d) => (chartMetric === "gmv" ? d.totalGmv : d.videos))
    );
  }, [filteredDaily, chartMetric]);

  // Jika lebih dari 45 hari, ambil agregasi 45 titik terbaru agar bar tetap terbaca rapi
  const visibleBars = useMemo(() => {
    if (filteredDaily.length <= 45) return filteredDaily;
    return filteredDaily.slice(-45);
  }, [filteredDaily]);

  const pacingBadgeStyle =
    pacing.status === "achieved"
      ? "bg-emerald-100 text-emerald-800 border-emerald-200"
      : pacing.status === "on_track"
      ? "bg-blue-100 text-blue-800 border-blue-200"
      : pacing.status === "needs_boost"
      ? "bg-amber-100 text-amber-800 border-amber-200"
      : "bg-slate-100 text-slate-700 border-slate-200";

  const countdownLabel =
    campaign?.status === "selesai"
      ? "Campaign telah selesai"
      : pacing.remainingDays > 0
      ? `Sisa ${pacing.remainingDays} hari lagi`
      : pacing.remainingDays === 0
      ? "Berakhir hari ini"
      : `Lewat ${Math.abs(pacing.remainingDays)} hari dari target akhir`;

  return (
    <div className="space-y-6">
      {/* 1. Ringkasan Eksekutif & Indikator Pacing */}
      <Card className="border-indigo-200/80 bg-gradient-to-br from-white via-indigo-50/30 to-blue-50/40 shadow-sm">
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-2 max-w-3xl">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-700">
                  <Sparkles className="w-3.5 h-3.5" />
                  Ringkasan Eksekutif
                </span>
                <Badge variant="outline" className={`text-xs font-bold ${pacingBadgeStyle}`}>
                  {pacing.status === "achieved" || pacing.status === "on_track" ? (
                    <CheckCircle2 className="w-3 h-3 mr-1 inline" />
                  ) : pacing.status === "needs_boost" ? (
                    <AlertTriangle className="w-3 h-3 mr-1 inline" />
                  ) : (
                    <Clock className="w-3 h-3 mr-1 inline" />
                  )}
                  {pacing.label}
                </Badge>
                {campaign?.end_date && (
                  <span className="text-xs font-medium text-slate-500">
                    • {countdownLabel}
                  </span>
                )}
              </div>

              <p className="text-sm sm:text-[15px] text-slate-700 leading-relaxed">
                Campaign <strong className="text-slate-900">{campaign?.nama}</strong> telah mengumpulkan{" "}
                <strong className="text-emerald-700">{formatCompactRp(totalGmv)}</strong>{" "}
                {Number(campaign?.target_gmv || 0) > 0 && (
                  <span>({percentGmv}% dari target GMV)</span>
                )}{" "}
                melalui <strong className="text-slate-900">{totalVt.toLocaleString("id-ID")} video</strong>{" "}
                {Number(campaign?.target_video || 0) > 0 && <span>({percentVt}% target VT)</span>} dengan total{" "}
                <strong className="text-slate-900">{totalViews.toLocaleString("id-ID")} views</strong>.
                {totalAdsGmv > 0 && (
                  <>
                    {" "}
                    Kontribusi Organik <strong>{formatCompactRp(totalOrganicGmv)}</strong> &amp; Ads{" "}
                    <strong>{formatCompactRp(totalAdsGmv)}</strong>.
                  </>
                )}
                {topSkuName && (
                  <>
                    {" "}
                    Produk penyumbang terbesar: <strong className="text-indigo-800">{topSkuName}</strong>.
                  </>
                )}
                {topCreatorUsername && (
                  <>
                    {" "}
                    Top kreator: <strong className="text-blue-700">@{topCreatorUsername}</strong>.
                  </>
                )}
              </p>
            </div>

            {pacing.totalDays > 0 && (
              <div className="shrink-0 bg-white/90 border border-indigo-100 rounded-xl p-3.5 min-w-[210px] shadow-xs">
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                  <span>Progres Waktu Campaign</span>
                  <span className="font-bold text-slate-800">{pacing.timeProgressPct}%</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-500 rounded-full transition-all"
                    style={{ width: `${pacing.timeProgressPct}%` }}
                  />
                </div>
                <div className="mt-1.5 text-[11px] text-slate-500 flex justify-between">
                  <span>Hari ke-{pacing.elapsedDays}</span>
                  <span>Total {pacing.totalDays} hari</span>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 2. Grafik Tren Harian + Filter Rentang Tanggal */}
      {sortedDaily.length > 0 && (
        <Card className="shadow-sm border-slate-200">
          <CardHeader className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 bg-slate-50/60">
            <div>
              <CardTitle className="flex items-center gap-2 text-base sm:text-lg text-slate-900">
                <TrendingUp className="w-5 h-5 text-blue-600" />
                Tren Performa Harian
              </CardTitle>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                Pantau pertumbuhan GMV (Organik + Video Shopping Ads) &amp; publikasi video harian sesuai rentang tanggal.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 portal-no-print">
              {/* Toggle Metrik */}
              <div className="inline-flex bg-slate-200/70 p-0.5 rounded-lg text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setChartMetric("gmv")}
                  className={`px-2.5 py-1.5 rounded-md transition-all cursor-pointer ${
                    chartMetric === "gmv"
                      ? "bg-white text-blue-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  GMV Harian
                </button>
                <button
                  type="button"
                  onClick={() => setChartMetric("videos")}
                  className={`px-2.5 py-1.5 rounded-md transition-all cursor-pointer ${
                    chartMetric === "videos"
                      ? "bg-white text-blue-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Video Diposting
                </button>
              </div>

              {/* Filter Rentang */}
              <div className="inline-flex flex-wrap items-center gap-1 bg-white border border-slate-200 rounded-lg p-1 text-xs">
                {(
                  [
                    { key: "7d", label: "7 Hari" },
                    { key: "30d", label: "30 Hari" },
                    { key: "month", label: "Bulan Terbaru" },
                    { key: "all", label: "Semua" },
                    { key: "custom", label: "Custom" },
                  ] as Array<{ key: RangePreset; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setRangePreset(opt.key)}
                    className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                      rangePreset === opt.key
                        ? "bg-blue-600 text-white"
                        : "text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-5 space-y-5">
            {rangePreset === "custom" && (
              <div className="flex flex-wrap items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs portal-no-print">
                <Calendar className="w-4 h-4 text-slate-400" />
                <label className="flex items-center gap-1.5 font-medium text-slate-600">
                  Dari:
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="px-2 py-1 border border-slate-300 rounded-md bg-white text-slate-800"
                  />
                </label>
                <label className="flex items-center gap-1.5 font-medium text-slate-600">
                  Sampai:
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="px-2 py-1 border border-slate-300 rounded-md bg-white text-slate-800"
                  />
                </label>
              </div>
            )}

            {/* KPI Strip Rentang Terpilih */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-100">
                <div className="text-[11px] font-semibold text-emerald-700 uppercase">Total GMV Rentang</div>
                <div className="text-lg font-extrabold text-emerald-900 mt-0.5">
                  {formatCompactRp(rangeTotals.totalGmv)}
                </div>
                <div className="text-[11px] text-emerald-700/80">
                  Org {formatCompactRp(rangeTotals.organicGmv)} • Ads {formatCompactRp(rangeTotals.adsGmv)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-100">
                <div className="text-[11px] font-semibold text-blue-700 uppercase">Video Diposting</div>
                <div className="text-lg font-extrabold text-blue-900 mt-0.5 flex items-center gap-1.5">
                  <Video className="w-4 h-4 text-blue-600" />
                  {rangeTotals.videos.toLocaleString("id-ID")} VT
                </div>
                <div className="text-[11px] text-blue-700/80">{filteredDaily.length} hari tercatat</div>
              </div>
              <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-100">
                <div className="text-[11px] font-semibold text-indigo-700 uppercase">Views Video</div>
                <div className="text-lg font-extrabold text-indigo-900 mt-0.5">
                  {rangeTotals.views.toLocaleString("id-ID")}
                </div>
                <div className="text-[11px] text-indigo-700/80">Akumulasi rentang terpilih</div>
              </div>
              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-100">
                <div className="text-[11px] font-semibold text-amber-700 uppercase">Item Terjual</div>
                <div className="text-lg font-extrabold text-amber-900 mt-0.5">
                  {rangeTotals.itemsSold.toLocaleString("id-ID")} pcs
                </div>
                <div className="text-[11px] text-amber-700/80">Order organik rentang</div>
              </div>
            </div>

            {/* Bar Chart Harian */}
            {visibleBars.length === 0 ? (
              <div className="text-center py-10 text-sm text-slate-400">
                Tidak ada aktivitas pada rentang tanggal yang dipilih.
              </div>
            ) : (
              <div className="space-y-2">
                {filteredDaily.length > 45 && (
                  <p className="text-[11px] text-slate-400">
                    Menampilkan 45 hari terbaru pada grafik (total {filteredDaily.length} hari tetap terhitung di ringkasan atas).
                  </p>
                )}
                <div className="overflow-x-auto pb-2">
                  <div className="min-w-[560px] h-52 flex items-end gap-1.5 pt-6 px-2 border-b border-slate-200">
                    {visibleBars.map((d) => {
                      const val = chartMetric === "gmv" ? d.totalGmv : d.videos;
                      const heightPct = val > 0 ? Math.max(4, Math.round((val / maxBarValue) * 100)) : 0;
                      const orgShare =
                        chartMetric === "gmv" && d.totalGmv > 0
                          ? Math.round((d.organicGmv / d.totalGmv) * 100)
                          : 100;
                      const dateShort = new Date(`${d.date}T00:00:00`).toLocaleDateString("id-ID", {
                        day: "2-digit",
                        month: "short",
                      });
                      const tooltip =
                        chartMetric === "gmv"
                          ? `${dateShort}\nTotal GMV: Rp ${Math.round(d.totalGmv).toLocaleString("id-ID")}\nOrganik: Rp ${Math.round(d.organicGmv).toLocaleString("id-ID")}\nAds: Rp ${Math.round(d.adsGmv).toLocaleString("id-ID")}\nVideo: ${d.videos} VT`
                          : `${dateShort}\nVideo Diposting: ${d.videos} VT\nViews: ${d.views.toLocaleString("id-ID")}\nGMV: Rp ${Math.round(d.totalGmv).toLocaleString("id-ID")}`;

                      return (
                        <div
                          key={d.date}
                          title={tooltip}
                          className="flex-1 min-w-[10px] h-full flex flex-col justify-end items-center group relative"
                        >
                          <div
                            className="w-full max-w-[26px] rounded-t-md overflow-hidden flex flex-col justify-end transition-all group-hover:opacity-90"
                            style={{ height: `${heightPct}%` }}
                          >
                            {chartMetric === "gmv" ? (
                              <>
                                {100 - orgShare > 0 && (
                                  <div
                                    className="w-full bg-indigo-500"
                                    style={{ height: `${100 - orgShare}%` }}
                                  />
                                )}
                                <div
                                  className="w-full bg-emerald-500"
                                  style={{ height: `${orgShare}%` }}
                                />
                              </>
                            ) : (
                              <div className="w-full h-full bg-blue-500" />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="min-w-[560px] flex justify-between text-[10px] text-slate-400 mt-1.5 px-2">
                    <span>
                      {new Date(`${visibleBars[0].date}T00:00:00`).toLocaleDateString("id-ID", {
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                      })}
                    </span>
                    {visibleBars.length > 2 && (
                      <span>
                        {new Date(
                          `${visibleBars[Math.floor(visibleBars.length / 2)].date}T00:00:00`
                        ).toLocaleDateString("id-ID", { day: "2-digit", month: "short" })}
                      </span>
                    )}
                    <span>
                      {new Date(
                        `${visibleBars[visibleBars.length - 1].date}T00:00:00`
                      ).toLocaleDateString("id-ID", {
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                      })}
                    </span>
                  </div>
                </div>

                {/* Legend */}
                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500">
                  {chartMetric === "gmv" ? (
                    <>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" />
                        GMV Organik
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-xs bg-indigo-500 inline-block" />
                        Video Shopping Ads
                      </span>
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-xs bg-blue-500 inline-block" />
                      Jumlah Video Diposting per Hari
                    </span>
                  )}
                  <span className="text-slate-400 ml-auto">Arahkan kursor ke batang untuk detail harian</span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
