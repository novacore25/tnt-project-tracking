"use client";

import React, { useState } from 'react';
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { UploadCloud, CheckCircle2, AlertTriangle, FileSpreadsheet, Lock } from 'lucide-react';
import * as xlsx from 'xlsx';

import OrganicImport from './OrganicImport';
import OrdersIngestHistoryCard from './OrdersIngestHistoryCard';
import { useAuth } from '@/providers/AuthProvider';
import { LiveSyncModal } from '@/components/LiveSyncModal';

export default function InputPenjualanPage() {
  const [activeTab, setActiveTab] = useState<'organik_sales' | 'awareness_video' | 'awareness_live' | 'live' | 'sync_history'>('organik_sales');
  const { profile } = useAuth();
  
  const isManager = profile?.role === 'manager' || profile?.role === 'executive';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-slate-900 tracking-tight">Input Penjualan & Performa</h1>
        <p className="text-slate-500 mt-1">Upload manual laporan penjualan, awareness video, dan live TikTok Partner Center (Excel/CSV)</p>
      </div>

      {/* Fitur Auto-Sync TikTok Shop OpenAPI dinonaktifkan — semua data diupload manual melalui tab di bawah */}

      <div className="flex border-b border-slate-200 overflow-x-auto whitespace-nowrap">
        <button
          className={`pb-4 px-4 font-medium text-sm transition-colors relative ${activeTab === 'organik_sales' ? 'text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('organik_sales')}
        >
          Organik Sales
          {activeTab === 'organik_sales' && (
            <span className="absolute bottom-0 left-0 w-full h-0.5 bg-indigo-600 rounded-t-full" />
          )}
        </button>
        <button
          className={`pb-4 px-4 font-medium text-sm transition-colors relative ${activeTab === 'awareness_video' ? 'text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('awareness_video')}
        >
          Awareness Video
          {activeTab === 'awareness_video' && (
            <span className="absolute bottom-0 left-0 w-full h-0.5 bg-indigo-600 rounded-t-full" />
          )}
        </button>
        <button
          className={`pb-4 px-4 font-medium text-sm transition-colors relative ${activeTab === 'awareness_live' ? 'text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('awareness_live')}
        >
          Awareness Live
          {activeTab === 'awareness_live' && (
            <span className="absolute bottom-0 left-0 w-full h-0.5 bg-indigo-600 rounded-t-full" />
          )}
        </button>
        <button
          className={`pb-4 px-4 font-medium text-sm transition-colors relative ${activeTab === 'live' ? 'text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('live')}
        >
          Data Live Organik
          {activeTab === 'live' && (
            <span className="absolute bottom-0 left-0 w-full h-0.5 bg-indigo-600 rounded-t-full" />
          )}
        </button>
        <button
          className={`pb-4 px-4 font-medium text-sm transition-colors relative ${activeTab === 'sync_history' ? 'text-indigo-600' : 'text-slate-500 hover:text-slate-700'}`}
          onClick={() => setActiveTab('sync_history')}
        >
          Riwayat Auto-Sync
          {activeTab === 'sync_history' && (
            <span className="absolute bottom-0 left-0 w-full h-0.5 bg-indigo-600 rounded-t-full" />
          )}
        </button>
      </div>

      {activeTab === 'organik_sales' && (
        <OrganicImport mode="sales" />
      )}

      {activeTab === 'awareness_video' && (
        <OrganicImport mode="video" />
      )}

      {activeTab === 'awareness_live' && (
        <OrganicImport mode="live" />
      )}

      {activeTab === 'live' && (
        <div className="py-8">
          <LiveSyncModal />
        </div>
      )}

      {activeTab === 'sync_history' && (
        <OrdersIngestHistoryCard />
      )}
    </div>
  );
}
