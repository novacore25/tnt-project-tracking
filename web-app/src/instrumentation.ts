/**
 * Next.js Instrumentation Hook
 * Automatically runs once on Node.js server startup.
 * Provides built-in background scheduler with self-healing catch-up for TikTok Shop OpenAPI auto-sync
 * (Scheduled Slots: 07:00 WIB, 12:00 WIB, 15:00 WIB, 18:00 WIB)
 */

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Fitur TikTok Auto-Sync dinonaktifkan sementara sesuai keputusan owner (1 Des 2026):
    // semua data penjualan & awareness diupload manual melalui menu Input Penjualan.
    console.log('[Instrumentation] TikTok auto-sync scheduler DINONAKTIFKAN (mode upload manual Input Penjualan).');
    return;
  }
}
