'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { RefreshCw, CheckCircle2, AlertTriangle, XCircle, Loader2, ChevronDown, ChevronRight } from 'lucide-react';

interface IngestBatchItem {
  id: number;
  pic_name: string;
  pic_email: string | null;
  source: string;
  file_name: string;
  total_rows: number;
  inserted_count: number;
  updated_count: number;
  unmapped_count: number;
  skipped_count: number;
  error_count: number;
  status: 'processing' | 'success' | 'partial_error' | 'failed';
  error_details: Array<{ row: number; orderId: string; reason: string }>;
  created_at: string;
  finished_at: string | null;
}

export default function OrdersIngestHistoryCard() {
  const [items, setItems] = useState<IngestBatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/orders-export/history?limit=30', { cache: 'no-store' });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        throw new Error(data?.error || 'Gagal memuat riwayat sync.');
      }
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat sync.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-4">
        <div>
          <CardTitle className="text-lg">Riwayat Auto-Sync Affiliate Orders (Ekstensi → VPS)</CardTitle>
          <CardDescription>
            Audit log setiap file CSV yang diunggah otomatis dari ekstensi ke tabel <code>sales</code>.
          </CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={loadHistory} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </CardHeader>
      <CardContent>
        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">
            {error}
          </div>
        )}

        {loading && items.length === 0 ? (
          <div className="py-8 flex items-center justify-center text-slate-500 text-sm gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> Memuat riwayat sync...
          </div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center text-slate-500 text-sm">
            Belum ada riwayat auto-sync dari ekstensi Affiliate Orders.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5">Waktu</th>
                  <th className="px-3 py-2.5">File &amp; PIC</th>
                  <th className="px-3 py-2.5 text-right">Baris</th>
                  <th className="px-3 py-2.5 text-right">Baru</th>
                  <th className="px-3 py-2.5 text-right">Update</th>
                  <th className="px-3 py-2.5 text-right">Unmapped</th>
                  <th className="px-3 py-2.5 text-right">Error</th>
                  <th className="px-3 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => {
                  const hasErrors = Array.isArray(item.error_details) && item.error_details.length > 0;
                  const isExpanded = expandedId === item.id;
                  return (
                    <React.Fragment key={item.id}>
                      <tr className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 whitespace-nowrap text-xs text-slate-600">
                          {new Date(item.created_at).toLocaleString('id-ID', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900 break-all">{item.file_name}</div>
                          <div className="text-xs text-slate-500">PIC: {item.pic_name}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs">{item.total_rows}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs text-emerald-700 font-semibold">
                          +{item.inserted_count}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs text-blue-700">
                          {item.updated_count}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs text-amber-700">
                          {item.unmapped_count}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs text-red-700">
                          {item.error_count}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {item.status === 'success' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                                <CheckCircle2 className="w-3.5 h-3.5" /> Sukses
                              </span>
                            )}
                            {item.status === 'partial_error' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                                <AlertTriangle className="w-3.5 h-3.5" /> Sebagian Error
                              </span>
                            )}
                            {item.status === 'failed' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-800">
                                <XCircle className="w-3.5 h-3.5" /> Gagal
                              </span>
                            )}
                            {item.status === 'processing' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-800">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Proses
                              </span>
                            )}
                            {hasErrors && (
                              <button
                                type="button"
                                onClick={() => setExpandedId(isExpanded ? null : item.id)}
                                className="text-xs text-slate-600 hover:text-slate-900 p-0.5"
                                title="Lihat detail error"
                              >
                                {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && hasErrors && (
                        <tr className="bg-red-50/50">
                          <td colSpan={8} className="px-4 py-2.5">
                            <div className="text-xs font-semibold text-red-800 mb-1">
                              Detail Error ({item.error_details.length} baris pertama):
                            </div>
                            <ul className="space-y-0.5 text-xs text-red-700 font-mono">
                              {item.error_details.map((e, idx) => (
                                <li key={idx}>
                                  Baris {e.row} • Order {e.orderId}: {e.reason}
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
