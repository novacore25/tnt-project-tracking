"use client";

import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import { formatDate } from "@/utils/formatters";
import {
  type WinningProductTab,
  getWinningProductMetricValue,
  sortWinningProducts,
  sortWinningProductCreators,
  sortWinningProductVideos,
} from "@/utils/winningProducts";

const WINNING_PRODUCT_TABS: ReadonlyArray<{ key: WinningProductTab; label: string }> = [
  { key: "gmv", label: "Top GMV" },
  { key: "views", label: "Top Views" },
  { key: "er", label: "Top Like ER" },
  { key: "itemsSold", label: "Top Items Sold" },
  { key: "gpm", label: "Top GPM" },
  { key: "vt", label: "Top VT" },
];

interface WinningProductsShowcaseProps {
  winningProducts: any[];
  /** Variant tampilan card: 'internal' (PerformaClient) atau 'portal' (PortalDashboardClient). */
  variant?: "internal" | "portal";
  /** Jika true, username kreator pada Level 2 dapat diklik ke profil TikTok. */
  linkCreatorProfile?: boolean;
}

/**
 * Komponen bersama Winning Product Performance & Creator Showcase
 * dengan switch pengurutan 6 pilar (GMV, Views, Like ER, Items Sold, GPM, Total VT).
 */
export default function WinningProductsShowcase({
  winningProducts,
  variant = "internal",
  linkCreatorProfile = false,
}: WinningProductsShowcaseProps) {
  const [activeTab, setActiveTab] = useState<WinningProductTab>("gmv");
  const [expandedProducts, setExpandedProducts] = useState<Record<string, boolean>>({});
  const [expandedProductCreators, setExpandedProductCreators] = useState<Record<string, boolean>>({});

  const sortedProducts = useMemo(
    () => sortWinningProducts(winningProducts || [], activeTab),
    [winningProducts, activeTab]
  );

  const toggleProductExpand = (productId: string) => {
    setExpandedProducts((prev) => ({ ...prev, [productId]: !prev[productId] }));
  };

  const toggleProductCreatorExpand = (key: string) => {
    setExpandedProductCreators((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const activeTabLabel =
    WINNING_PRODUCT_TABS.find((tab) => tab.key === activeTab)?.label || "Top GMV";
  const isPortal = variant === "portal";
  const cardCls = isPortal
    ? "bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm flex flex-col"
    : "ccard !p-0 flex flex-col";
  const headerBorderCls = isPortal ? "border-b border-slate-200" : "border-b border-line";
  const activeBtnCls = isPortal
    ? "bg-white text-blue-600 shadow-sm font-bold"
    : "bg-white text-indigo-600 shadow-sm font-bold";

  return (
    <div className={cardCls}>
      <div className={`${headerBorderCls} bg-slate-50/50 p-[16px] flex flex-col gap-3`}>
        <div>
          <h3 className="font-bold flex items-center gap-[8px] text-slate-800 text-[15px]">
            🏆 Winning Product Performance &amp; Creator Showcase
          </h3>
          <p className="text-[12px] text-slate-500 mt-1">
            Rincian produk terlaris, daftar kreator yang menautkan produk, dan performa video VT terkait
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg text-[11px] font-medium w-fit">
          {WINNING_PRODUCT_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                activeTab === tab.key
                  ? activeBtnCls
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-[16px] space-y-3">
        {!sortedProducts || sortedProducts.length === 0 ? (
          <div className="text-center py-8 text-slate-400 text-[13px]">
            Belum ada produk SKU yang terdaftar pada campaign ini.
          </div>
        ) : (
          sortedProducts.map((prod: any, pIdx: number) => {
            const isProdExpanded = !!expandedProducts[prod.product_id];
            const isTop1 = pIdx === 0 && getWinningProductMetricValue(prod, activeTab) > 0;

            const viewsVal = Number(prod.total_views || 0);
            const likesVal = Number(prod.total_likes || 0);
            const likeErVal = Number(
              prod.like_er !== undefined
                ? prod.like_er
                : (viewsVal > 0 ? ((likesVal / viewsVal) * 100).toFixed(2) : 0)
            );
            const gpmVal = Number(
              prod.gpm !== undefined
                ? prod.gpm
                : (viewsVal > 0 ? Math.round((Number(prod.total_gmv || 0) / viewsVal) * 1000) : 0)
            );

            const sortedCreators = isProdExpanded
              ? sortWinningProductCreators(prod.creators || [], activeTab)
              : [];

            return (
              <div
                key={prod.product_id || pIdx}
                className="border border-slate-200 rounded-xl overflow-hidden hover:border-slate-300 transition-colors bg-white"
              >
                {/* Level 1: Header Produk */}
                <div
                  onClick={() => toggleProductExpand(prod.product_id)}
                  className={`p-3.5 transition-colors cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    isTop1 ? "bg-amber-50/60 hover:bg-amber-100/50" : "bg-slate-50/70 hover:bg-slate-100/60"
                  }`}
                >
                  <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-lg font-bold flex items-center justify-center text-xs shrink-0 ${
                        isTop1
                          ? "bg-amber-200 text-amber-900 border border-amber-300 shadow-sm"
                          : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      #{pIdx + 1}
                    </span>
                    <div className="min-w-0">
                      <h4 className="font-bold text-slate-800 text-[13px] truncate" title={prod.nama_produk}>
                        {prod.nama_produk}
                      </h4>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5 text-[10px] text-slate-500">
                        <span className="font-mono text-slate-500">ID: {prod.product_id}</span>
                        <span>• {Number(prod.total_creators || 0).toLocaleString()} Kreator</span>
                        <span className={activeTab === "vt" ? "font-bold text-indigo-700" : ""}>
                          • {Number(prod.total_vt || 0).toLocaleString()} VT
                        </span>
                        <span className={activeTab === "gpm" ? "font-bold text-purple-700" : ""}>
                          • GPM Rp {gpmVal.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 shrink-0 justify-between sm:justify-end">
                    <div className="text-left sm:text-right">
                      <p className={`text-[10px] ${activeTab === "views" ? "text-indigo-600 font-semibold" : "text-slate-400"}`}>
                        Total Views
                      </p>
                      <p
                        className={`text-[12px] ${
                          activeTab === "views"
                            ? "font-bold text-indigo-700 underline decoration-indigo-400"
                            : "font-semibold text-indigo-600"
                        }`}
                      >
                        {viewsVal.toLocaleString()}
                      </p>
                    </div>
                    <div className="text-left sm:text-right" title={`${likesVal.toLocaleString()} likes`}>
                      <p className={`text-[10px] ${activeTab === "er" ? "text-rose-600 font-semibold" : "text-slate-400"}`}>
                        Like ER
                      </p>
                      <p
                        className={`text-[12px] ${
                          activeTab === "er"
                            ? "font-bold text-rose-600 underline decoration-rose-400"
                            : "font-medium text-rose-500"
                        }`}
                      >
                        {likeErVal}%
                      </p>
                    </div>
                    {activeTab === "gpm" && (
                      <div className="text-left sm:text-right">
                        <p className="text-[10px] text-purple-600 font-semibold">GPM</p>
                        <p className="text-[13px] font-bold text-purple-700 underline decoration-purple-400">
                          Rp {gpmVal.toLocaleString()}
                        </p>
                      </div>
                    )}
                    {activeTab === "vt" && (
                      <div className="text-left sm:text-right">
                        <p className="text-[10px] text-blue-600 font-semibold">Total VT</p>
                        <p className="text-[13px] font-bold text-blue-700 underline decoration-blue-400">
                          {Number(prod.total_vt || 0).toLocaleString()} VT
                        </p>
                      </div>
                    )}

                    <div className="text-left sm:text-right">
                      <p className={`text-[10px] ${activeTab === "itemsSold" ? "text-amber-600 font-semibold" : "text-slate-400"}`}>
                        Sold
                      </p>
                      <p
                        className={`text-[12px] font-bold ${
                          activeTab === "itemsSold" ? "text-amber-700 underline decoration-amber-400" : "text-amber-800"
                        }`}
                      >
                        {Number(prod.items_sold || 0).toLocaleString()} pcs
                      </p>
                    </div>
                    <div className="text-left sm:text-right">
                      <p className={`text-[10px] ${activeTab === "gmv" ? "text-emerald-600 font-semibold" : "text-slate-400"}`}>
                        Total GMV
                      </p>
                      <p
                        className={`text-[13px] font-bold text-emerald-700 ${
                          activeTab === "gmv" ? "underline decoration-emerald-400" : ""
                        }`}
                      >
                        Rp {Number(prod.total_gmv || 0).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium flex items-center gap-1 text-slate-700 transition-colors shadow-xs shrink-0"
                    >
                      {isProdExpanded ? (
                        <>
                          Tutup <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
                        </>
                      ) : (
                        <>
                          Kreator ({prod.creators?.length || 0}) <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Level 2: List Kreator */}
                {isProdExpanded && (
                  <div className="p-3 bg-slate-50/40 border-t border-slate-200 space-y-2.5">
                    {!sortedCreators || sortedCreators.length === 0 ? (
                      <p className="text-[11px] text-slate-400 py-1">
                        Belum ada kreator yang menautkan produk ini.
                      </p>
                    ) : (
                      sortedCreators.map((cr: any) => {
                        const crKey = `${prod.product_id}_${cr.username}`;
                        const isCrExpanded = !!expandedProductCreators[crKey];
                        const crViews = Number(cr.totalViews || 0);
                        const crLikes = Number(cr.totalLikes || 0);
                        const crEr = Number(
                          cr.likeEr !== undefined
                            ? cr.likeEr
                            : (crViews > 0 ? ((crLikes / crViews) * 100).toFixed(2) : 0)
                        );
                        const crGpm = Number(
                          cr.gpm !== undefined
                            ? cr.gpm
                            : (crViews > 0 ? Math.round((Number(cr.gmv || 0) / crViews) * 1000) : 0)
                        );
                        const sortedVideos = isCrExpanded
                          ? sortWinningProductVideos(cr.videos || [], activeTab)
                          : [];

                        return (
                          <div
                            key={cr.username}
                            className="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-2xs"
                          >
                            <div
                              onClick={() => toggleProductCreatorExpand(crKey)}
                              className="p-2.5 hover:bg-slate-50 transition-colors cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <div className="w-6 h-6 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[10px] font-bold shrink-0">
                                  {cr.username.charAt(0).toUpperCase()}
                                </div>
                                <div className="min-w-0">
                                  {linkCreatorProfile ? (
                                    <a
                                      href={`https://www.tiktok.com/@${cr.username}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-[12px] font-bold text-blue-600 hover:underline flex items-center gap-1 truncate"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      @{cr.username}
                                      <ExternalLink className="w-2.5 h-2.5 text-slate-400" />
                                    </a>
                                  ) : (
                                    <p className="text-[12px] font-bold text-slate-800 truncate">
                                      @{cr.username}
                                    </p>
                                  )}
                                </div>
                                <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[10px] font-medium shrink-0">
                                  {cr.tier || "Nano"}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 shrink-0 text-xs justify-between sm:justify-end">
                                <div className="text-left sm:text-right">
                                  <span className={`text-[10px] block ${activeTab === "views" ? "text-indigo-600 font-semibold" : "text-slate-400"}`}>
                                    Total Views
                                  </span>
                                  <span
                                    className={`text-[11px] ${
                                      activeTab === "views"
                                        ? "font-bold text-indigo-700 underline decoration-indigo-400"
                                        : "font-semibold text-indigo-600"
                                    }`}
                                  >
                                    {crViews.toLocaleString()}
                                  </span>
                                </div>
                                <div className="text-left sm:text-right" title={`${crLikes.toLocaleString()} likes`}>
                                  <span className={`text-[10px] block ${activeTab === "er" ? "text-rose-600 font-semibold" : "text-slate-400"}`}>
                                    Like ER
                                  </span>
                                  <span
                                    className={`text-[11px] ${
                                      activeTab === "er"
                                        ? "font-bold text-rose-600 underline decoration-rose-400"
                                        : "font-medium text-rose-500"
                                    }`}
                                  >
                                    {crEr}%
                                  </span>
                                </div>
                                <div className={`text-left sm:text-right ${activeTab === "gpm" ? "" : "hidden md:block"}`}>
                                  <span className={`text-[10px] block ${activeTab === "gpm" ? "text-purple-600 font-semibold" : "text-slate-400"}`}>
                                    GPM
                                  </span>
                                  <span
                                    className={`text-[11px] ${
                                      activeTab === "gpm"
                                        ? "font-bold text-purple-700 underline decoration-purple-400"
                                        : "font-medium text-purple-600"
                                    }`}
                                  >
                                    Rp {crGpm.toLocaleString()}
                                  </span>
                                </div>
                                <div className="text-left sm:text-right">
                                  <span className={`text-[10px] block ${activeTab === "itemsSold" ? "text-amber-600 font-semibold" : "text-slate-400"}`}>
                                    Sold
                                  </span>
                                  <span
                                    className={`text-[11px] ${
                                      activeTab === "itemsSold"
                                        ? "font-bold text-amber-700 underline decoration-amber-400"
                                        : "font-semibold text-slate-700"
                                    }`}
                                  >
                                    {Number(cr.itemsSold || 0).toLocaleString()} pcs
                                  </span>
                                </div>
                                <div className="text-left sm:text-right">
                                  <span className={`text-[10px] block ${activeTab === "gmv" ? "text-emerald-600 font-semibold" : "text-slate-400"}`}>
                                    GMV Produk
                                  </span>
                                  <span
                                    className={`text-[12px] font-bold ${
                                      activeTab === "gmv"
                                        ? "text-emerald-700 underline decoration-emerald-400"
                                        : "text-emerald-600"
                                    }`}
                                  >
                                    Rp {Number(cr.gmv || 0).toLocaleString()}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className={`px-2 py-1 rounded text-[10px] font-semibold flex items-center gap-1 shrink-0 transition-colors ${
                                    activeTab === "vt"
                                      ? "bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200"
                                      : "bg-slate-100 hover:bg-slate-200 text-slate-700"
                                  }`}
                                >
                                  {isCrExpanded ? (
                                    <>
                                      Tutup VT <ChevronUp className="w-3 h-3" />
                                    </>
                                  ) : (
                                    <>
                                      VT ({cr.videos?.length || 0}) <ChevronDown className="w-3 h-3" />
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>

                            {/* Level 3: List Video VT Kreator */}
                            {isCrExpanded && (
                              <div className="p-3 bg-slate-50 border-t border-slate-100 space-y-2">
                                {!sortedVideos || sortedVideos.length === 0 ? (
                                  <p className="text-[11px] text-slate-400 py-1">
                                    Belum ada video VT yang tercatat untuk kreator ini pada produk ini.
                                  </p>
                                ) : (
                                  <div className="space-y-1.5">
                                    <div className="flex items-center justify-between text-[10px] text-slate-500 px-0.5 pb-0.5">
                                      <span>
                                        Urutan VT:{" "}
                                        <strong className="text-slate-700">
                                          {activeTab === "vt" ? "Top Views VT" : activeTabLabel}
                                        </strong>{" "}
                                        (terbesar → terkecil)
                                      </span>
                                      <span>{sortedVideos.length} video</span>
                                    </div>
                                    {sortedVideos.map((vid: any, vIdx: number) => (
                                      <div
                                        key={vid.id || vIdx}
                                        className="p-2.5 bg-white border border-slate-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:border-slate-300 transition-colors shadow-2xs"
                                      >
                                        <div className="flex items-start sm:items-center gap-2 min-w-0">
                                          <a
                                            href={vid.link_video || "#"}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className={`p-1.5 rounded-md flex items-center justify-center shrink-0 ${
                                              vid.link_video
                                                ? "bg-indigo-50 text-indigo-600 hover:bg-indigo-100"
                                                : "bg-slate-100 text-slate-400 pointer-events-none"
                                            }`}
                                            title={vid.link_video ? "Buka Video TikTok" : "Belum ada link"}
                                          >
                                            <ExternalLink className="w-3.5 h-3.5" />
                                          </a>
                                          <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className="text-[11px] font-mono text-slate-500">
                                                UID: {vid.content_uid ? vid.content_uid.slice(-6) : "-"}
                                              </span>
                                              {String(vid.id || "").startsWith("sale_") && Number(vid.views || 0) === 0 && (
                                                <span
                                                  className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 text-[9px] font-medium border border-amber-200"
                                                  title="Video terdeteksi dari order sales; metrik views Partner Center menyusul (delay ~2 hari)"
                                                >
                                                  Dari Order Sales
                                                </span>
                                              )}
                                              {vid.concept_no && (
                                                <span
                                                  className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold border border-indigo-100"
                                                  title={vid.concept_title || undefined}
                                                >
                                                  Konsep #{vid.concept_no}{" "}
                                                  {vid.concept_title ? `• ${vid.concept_title}` : ""}
                                                </span>
                                              )}
                                              {vid.post_time && (
                                                <span className="text-[10px] text-slate-400">
                                                  • {formatDate(vid.post_time)}
                                                </span>
                                              )}
                                            </div>
                                          </div>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 shrink-0 text-xs justify-between sm:justify-end">
                                          <div className="text-left sm:text-right">
                                            <span className={`text-[9px] block ${activeTab === "itemsSold" ? "text-amber-600 font-semibold" : "text-slate-400"}`}>
                                              Sold
                                            </span>
                                            <span
                                              className={`text-[11px] ${
                                                activeTab === "itemsSold"
                                                  ? "font-bold text-amber-700 underline decoration-amber-400"
                                                  : "font-semibold text-slate-700"
                                              }`}
                                            >
                                              {Number(vid.itemsSold || 0).toLocaleString()} pcs
                                            </span>
                                          </div>
                                          <div className="text-left sm:text-right">
                                            <span className={`text-[9px] block ${activeTab === "gmv" ? "text-emerald-600 font-semibold" : "text-slate-400"}`}>
                                              GMV Video
                                            </span>
                                            <span
                                              className={`font-bold text-[11px] ${
                                                activeTab === "gmv"
                                                  ? "text-emerald-700 underline decoration-emerald-400"
                                                  : "text-emerald-600"
                                              }`}
                                            >
                                              Rp {Number(vid.gmv || 0).toLocaleString()}
                                            </span>
                                          </div>
                                          {(Number(vid.gpm || 0) > 0 || activeTab === "gpm") && (
                                            <div className={`text-left sm:text-right ${activeTab === "gpm" ? "" : "hidden sm:block"}`}>
                                              <span className={`text-[9px] block ${activeTab === "gpm" ? "text-purple-600 font-semibold" : "text-slate-400"}`}>
                                                GPM
                                              </span>
                                              <span
                                                className={`text-[10px] px-1 py-0.2 rounded border ${
                                                  activeTab === "gpm"
                                                    ? "font-bold text-purple-700 bg-purple-50 border-purple-200"
                                                    : "font-medium text-indigo-600 bg-indigo-50 border-indigo-100"
                                                }`}
                                              >
                                                Rp {Number(vid.gpm || 0).toLocaleString()}
                                              </span>
                                            </div>
                                          )}
                                          <div className="text-left sm:text-right">
                                            <span className={`text-[9px] block ${activeTab === "views" || activeTab === "vt" ? "text-indigo-600 font-semibold" : "text-slate-400"}`}>
                                              Views
                                            </span>
                                            <span
                                              className={`text-[11px] ${
                                                activeTab === "views" || activeTab === "vt"
                                                  ? "font-bold text-indigo-700 underline decoration-indigo-400"
                                                  : "font-semibold text-indigo-600"
                                              }`}
                                            >
                                              {Number(vid.views || 0).toLocaleString()}
                                            </span>
                                          </div>
                                          <div className="text-left sm:text-right">
                                            <span className={`text-[9px] block ${activeTab === "er" ? "text-rose-600 font-semibold" : "text-slate-400"}`}>
                                              Like ER
                                            </span>
                                            <span
                                              className={`text-[11px] ${
                                                activeTab === "er"
                                                  ? "font-bold text-rose-600 underline decoration-rose-400"
                                                  : "font-medium text-rose-500"
                                              }`}
                                            >
                                              {Number(vid.er || 0)}%
                                            </span>
                                          </div>
                                          <div className="text-left sm:text-right">
                                            <span className="text-[9px] text-slate-400 block">Likes</span>
                                            <span className="font-medium text-slate-600 text-[11px]">
                                              {Number(vid.likes || 0).toLocaleString()}
                                            </span>
                                          </div>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
