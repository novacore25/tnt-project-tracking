# Log Pertemuan & Perubahan — 30–31 Desember 2026

> Catatan kronologis hasil audit, pengujian langsung di VPS produksi, dan perubahan kode yang sudah di-deploy ke `coolify main`.

---

## 1. Perbaikan Perhitungan Target Bulanan (`campaigns/[id]/daily`)
- **Commit:** `2adbfa8`, `b6f6059`
- **Masalah Awal:**
  - Kartu bulanan (`MONTHLY`) di [DailyClient.tsx](file:///c:/Users/Banzilla/Documents/DEV/Project-Tracking-System-VPS/web-app/src/app/campaigns/[id]/daily/DailyClient.tsx) menampilkan **sisa target total campaign** secara penuh di setiap bulan (contoh SYB: `GMV 29.9JT / 1.2M`, `Kr Approve 118 / 959`), sehingga terlihat tidak masuk akal seolah-olah 1 bulan harus mengejar seluruh sisa target campaign.
  - Double-count pada `runningVideoCreator`: menjumlahkan jumlah kreator *per bulan*, bukan kreator **unik** lintas bulan.
- **Solusi:**
  - **Rolling Monthly Pacing berbasis `end_date`:**
    $$\text{Target Bulan } N = \frac{\text{Total Target} - \text{Realisasi s/d Bulan } N-1}{\text{Sisa Bulan Inklusif s/d } \texttt{end\_date}}$$
    - Metrik hitungan (`VT`, `Live`, `Kreator w/ VT`, `Kr Approve`, `Kr Live Approve`) dibulatkan ke atas (`Math.ceil`), `GMV Total` memakai `Math.round`.
    - Jika `end_date` ≤ bulan berjalan (atau belum diisi), pembagi = `1`.
    - Jika `end_date` dimundurkan melewati Desember (mis. ke Feb/Mar 2027), target bulan-bulan sebelumnya ikut terbagi rata otomatis.
  - **Anti Double-Count:** `runningVideoCreator`, `runningApprovedCreator`, dan `runningCreatorLive` kini memakai `Set` username unik (`videoCreatorUsernames`, `approvedCreatorUsernames`, `liveCreatorUsernames`).
  - **UI Bersih:** Badge tambahan `SISA ÷ N BLN` / `LEWAT END DATE` / `SISA TOTAL` dihapus agar tampilan kartu tetap ringkas hanya **`MONTHLY`**. Detail target penuh tetap muncul di tooltip hover. Target `0` ditampilkan sebagai `-`.
- **Verifikasi Sumber Tanggal Realisasi:**
  - **VT:** diekstrak dari timestamp Video ID TikTok (`extractTikTokUploadDate`, WIB), fallback ke `post_time` / `scraped_post_time` / `created_at` / `start_date`.
  - **GMV Organik:** `sales.tanggal` (tanggal order, WIB). **GMV Ads:** delta harian `ads_performance.tanggal` per `ad_id` × kurs.

---

## 2. Validasi `product_id` Keranjang Kuning via Sync Metrik Publik
- **Commit:** `39ccee7`
- **Migration:** `web-app/supabase/migrations/20261231190000_add_video_anchor_validation.sql` *(sudah dijalankan di PostgreSQL VPS)*
- **Hasil Uji Langsung dari VPS (3 video asli `organic_videos`):**

| Sumber | Dapat `product_id`? | Catatan |
|---|---|---|
| **TikTok Mobile SSR (`IPHONE_UA`)** | **YA (3/3 — 100%)** | Tersimpan rapi di `<script id="api-data">` → `videoDetail.itemInfo.itemStruct.anchors[]` (`type: 35` → `extra[]` berisi `id` + `keyword`). |
| **TikTok Desktop SSR (`UA`)** | Tidak | Hanya balik JS-shell `1.462 byte`. |
| **TikWM API** | Tidak | `anchors: null`. |

- **Bonus Temuan Payload `api-data`:**
  - Tersedia: `desc` (caption penuh), `stats.collectCount` (Saves), `author.id`, `author.uniqueId`, `author.secUid`.
  - **Hati-hati:** `authorStats.followerCount` sempat mengembalikan `0` pada salah satu sampel (jangan timpa nilai `> 0`).
  - Tidak tersedia di mobile SSR: `music.is_commerce_music` & `music.isCopyrighted` (`undefined`).
- **Implementasi (Opsi A — 0 Request Tambahan):**
  - Video yang **sudah ada di `organic_videos`** campaign ini tetap dilewati (`0 request` ke TikTok) dan otomatis diberi badge **`✅ Produk Cocok (Data TikTok)`**.
  - Menambah 3 kolom pada tabel `videos`: `scraped_anchor_products (jsonb)`, `scraped_anchor_checked_at (timestamptz)`, `scraped_collect_count (bigint DEFAULT 0)`.
  - API `/api/expand-tiktok` mem-parse `<script id="api-data">` terlebih dahulu (fallback regex jika tidak ada).
  - UI `VideoClient.tsx` menampilkan badge **`✅ Produk Cocok (Data TikTok)`**, **`✅ Keranjang Cocok (N)`**, **`🚨 Salah Produk: <nama>`**, **`⚪ Tanpa Keranjang`** + filter dropdown **`Keranjang Kuning`** di samping `Filter Produk`.

---

## 3. Auto-Bind `creators.tiktok_uid` & Riwayat Ganti Username (`creator_aliases`)
- **Commit:** `9aa6386`
- **Hasil Uji Langsung dari VPS:**
  - `https://www.tiktok.com/share/user/{author.id}` → **`HTTP 301`** ke `https://www.tiktok.com/@username_terbaru` (baik Mobile UA maupun Desktop UA).
  - `https://www.tiktok.com/@_/video/{video_id}` & `https://www.tiktok.com/@username_lama_ngarang/video/{video_id}` → **`HTTP 200`**, tetap mengembalikan `author.id` & `author.uniqueId` terbaru.
- **Realitas Database `creators` (per 31 Des 2026):**
  - Total kreator: **`21.032`**
  - `tiktok_uid` terisi: **`0`** (kolom sudah ada, baru mulai diaktifkan)
  - `tiktok_cid` terisi: **`160`** (*ID Affiliate/Partner Center `749...`, **BUKAN** `author.id` publik TikTok — jangan ditukar!*)
  - `creator_aliases`: **`16.367`** baris (unique constraint pada `alias_username`)
  - Kreator dengan minimal 1 link video TikTok (`videos.link_video` / `organic_videos.content_uid`): **`6.272`** (`5.751` di `videos`, `4.879` di `organic_videos`) — **layak di-backfill 1 req/kreator via `@_/video/{video_id}`**.
  - Kreator tanpa video (`profile_only`): **`14.760`** — tidak bisa di-backfill dari VPS karena halaman profil `@username` di VPS mengembalikan JS-shell kosong (`1.462 byte`).
- **Implementasi Aman (`updateExistingVideosScrapedMetricsAction`):**
  - Dijalankan terpisah **setelah** transaksi metrik video commit (tidak pernah membatalkan simpan metrik).
  - **Jika `tiktok_uid` kosong:** hanya diisi jika username cocok dengan `creators.username` atau `creator_aliases` milik `creator_id` tersebut dan UID belum dipakai kreator lain; sekalian arahkan `link_account` ke `https://www.tiktok.com/share/user/{uid}`.
  - **Jika `tiktok_uid` sudah terisi & cocok:** bila `@username` berubah, `@lama` otomatis disimpan ke `creator_aliases` (`is_primary = false`), `creators.username` diperbarui ke `@baru`, `link_account` memakai `/share/user/{uid}`, dan `@baru` tercatat sebagai `is_primary = true`.
  - **Guard Anti Salah Input Link:** jika `author.id` video berbeda dari `creators.tiktok_uid` (atau username beda saat UID kosong), data kreator **tidak disentuh** dan muncul peringatan di log Sync Metrik Publik.

---

## 4. Verifikasi & Status Deploy
- `npx tsc --noEmit`: 0 error baru pada seluruh file yang diubah.
- `npx eslint --rule "react-hooks/rules-of-hooks: error"`: 0 error hook.
- Migrasi `20261231190000_add_video_anchor_validation.sql`: sudah dijalankan (`ALTER TABLE` sukses di VPS).
- Semua commit sudah di-push ke `coolify main`.

---

## 5. Monitor VPS & Worker Background `tiktok_uid` (`/activity-log`)
- **Migration:** `web-app/supabase/migrations/20261231200000_create_vps_job_logs.sql` *(sudah dijalankan di PostgreSQL VPS)*
- **Perbaikan Akses:** `/activity-log` sebelumnya hanya mengizinkan role `manager` sehingga `executive` terkena "Akses Ditolak". Sekarang dibuka untuk `manager`, `executive`, `admin`, `finance` (selaras dengan `Sidebar.tsx`), dan tombol kontrol worker hanya untuk `manager`, `executive`, `admin`.
- **Komponen Baru:**
  - `web-app/src/lib/vpsJobLogger.ts` — logger terpusat ke tabel `vps_job_logs`.
  - `web-app/src/lib/creatorUidWorker.ts` — worker singleton aman (jeda `1,5–2 dtk/kreator`, auto-cooldown `15 menit` jika 3× limit/CAPTCHA/timeout): backfill `creators.tiktok_uid` via `@_/video/{video_id}` (1 req/kreator) + cek ganti username via `HEAD /share/user/{uid}` (arsip `@lama` ke `creator_aliases`).
  - `web-app/src/app/api/cron/creator-uid-sync/route.ts` — endpoint API kontrol & cron terjadwal (`Authorization: Bearer <CRON_SECRET>`, tanpa fallback secret literal).
  - `web-app/src/app/actions/activityActions.ts` — menggabungkan `vps_job_logs` + `video_ai_jobs` + `orders_ingest_batches` ke satu timeline monitor + `recordPublicMetricsSyncLogAction` dari `VideoClient.tsx`.
  - `web-app/src/app/activity-log/page.tsx` — dashboard Monitor VPS & Activity Log (KPI 24 jam, progress bar backfill `tiktok_uid`, tombol Start/Stop batch, auto-refresh 3 dtk saat aktif, filter jenis/status, accordion terminal log + tombol Salin Log, dan tab Riwayat Audit User).
