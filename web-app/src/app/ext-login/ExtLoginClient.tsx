'use client';

import { useState } from 'react';
import { signIn } from 'next-auth/react';

interface ExtLoginClientProps {
  code: string;
  user: { email: string; name: string } | null;
}

export default function ExtLoginClient({ code, user }: ExtLoginClientProps) {
  const [loading, setLoading] = useState(false);
  const [doneUser, setDoneUser] = useState<{ email: string; nama: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      await signIn('google', {
        callbackUrl: `/ext-login?code=${encodeURIComponent(code)}`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuka login Google.');
      setLoading(false);
    }
  };

  const handleApprove = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/wa-extension/pairing/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        error?: string;
        user?: { email: string; nama: string };
      };
      if (!res.ok || !data.success || !data.user) {
        setError(data.error || 'Gagal menghubungkan ekstensi WA.');
        setLoading(false);
        return;
      }
      setDoneUser(data.user);
      setLoading(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan jaringan.');
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-slate-200 p-7 space-y-5">
        <div className="text-center space-y-1.5">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-indigo-50 text-indigo-600 text-2xl mb-1">
            🔗
          </div>
          <h1 className="text-xl font-bold text-slate-900">Hubungkan Ekstensi WA TNT</h1>
          <p className="text-xs text-slate-500">
            Menghubungkan profil Chrome WhatsApp Web dengan akun TNT Anda tanpa copy-paste token manual.
          </p>
        </div>

        {!code ? (
          <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 text-center">
            Kode pairing tidak ditemukan di URL. Silakan klik <strong>Salin Link Login</strong> dari ekstensi WA terlebih dahulu.
          </div>
        ) : doneUser ? (
          <div className="p-5 rounded-xl bg-emerald-50 border border-emerald-200 text-center space-y-2">
            <div className="text-2xl">✅</div>
            <div className="font-bold text-emerald-900 text-sm">Ekstensi WA Berhasil Terhubung!</div>
            <p className="text-xs text-emerald-800">
              Terhubung ke akun <strong>{doneUser.nama}</strong> ({doneUser.email}).
            </p>
            <p className="text-[11px] text-emerald-700 pt-1">
              Silakan kembali ke tab <strong>WhatsApp Web</strong> Anda — ekstensi otomatis aktif dan sesi tersimpan. Tab ini boleh ditutup.
            </p>
          </div>
        ) : !user ? (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              Anda belum login di profil Chrome ini. Klik tombol di bawah untuk login dengan akun Google yang terdaftar di <strong>campaign.tntkreatif.com</strong>.
            </div>
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={loading}
              className="w-full py-3 px-4 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 font-semibold text-sm flex items-center justify-center gap-2.5 shadow-sm disabled:opacity-60 cursor-pointer"
            >
              <span>🔐</span>
              <span>{loading ? 'Mengarahkan ke Google...' : 'Masuk dengan Google (Akun TNT)'}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                Akun Google Aktif di Profil Ini
              </div>
              <div className="text-sm font-bold text-slate-900">{user.name}</div>
              <div className="text-xs text-slate-600">{user.email}</div>
            </div>

            <button
              type="button"
              onClick={handleApprove}
              disabled={loading}
              className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-sm shadow-sm disabled:opacity-60 cursor-pointer"
            >
              {loading ? 'Menghubungkan...' : '✅ Hubungkan Ekstensi WA ke Akun Ini'}
            </button>

            <button
              type="button"
              onClick={() => signIn('google', { callbackUrl: `/ext-login?code=${encodeURIComponent(code)}` }, { prompt: 'select_account' })}
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium text-xs cursor-pointer disabled:opacity-60"
            >
              🔄 Ganti Akun Google Lain
            </button>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
