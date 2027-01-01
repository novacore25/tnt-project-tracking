# Laporan Audit Lengkap — Seluruh Route Campaign (`/campaigns/[id]/*`) & Portal Klien (`/portal/[id]`)

> **Tanggal Audit:** 31 Desember 2026  
> **Status Eksekusi (2 Jan 2027):** ✅ **Fase 1 (`d16a29f`), Fase 2 (`047824d`), & Fase 3 (selesai & terverifikasi E2E).** Total error TS repo turun dari 117 → **79** (0 error di seluruh file yang disentuh), 0 error `react-hooks/rules-of-hooks`, seluruh celah auth SKU/Payment/Portal & kebocoran `pin`/`notes_pic` sudah ditutup dan diverifikasi pada container live VPS.  
> **Cakupan:** 11 tab utama (kini diringkas jadi 10 tab berkelompok) + 4 sub-route import + 1 link eksternal portal brand (**16 route**) serta `layout.tsx` & `src/app/campaigns/actions/*`

---

## 1. Ringkasan Eksekutif

Secara fungsional, sistem campaign TNT sudah **sangat lengkap** (dari perencanaan konsep → seleksi kreator → produksi & validasi VT → livestream → performa & pacing harian → keuangan & dokumen → sampel & alamat → portal klien).

Namun, **belum sempurna** — ditemukan:
- **3 Bug Fungsional / Runtime Nyata** (termasuk tampilan **`/ NaN`** di `TimelineTarget.tsx`, `target_creator_nano/micro/macro` hilang di state awal `layout.tsx`, dan flash *"Campaign tidak ditemukan"* saat deep-link).
- **38 Error TypeScript** yang masih tersembunyi karena `ignoreBuildErrors: true`.
- **Celah Otorisasi & Keamanan Server Action** (`skuActions.ts` 0/6 guard, `paymentActions.ts` 15/50 guard, `portalActions.ts` `secure: false` + `SELECT *` membocorkan `pin`).
- **Friksi UI/UX & Alur Kerja Berat** (137+ pemanggilan `alert()`/`confirm()`/`prompt()` bawaan browser, file monolitik hingga **5.891 baris**, duplikasi logika `Performa` vs `Portal`, pemisahan 2 tab live yang membingungkan, dan 1 route mati/yatim `/keuangan/import`).

---

## 2. Daftar Lengkap Bug & Error Terverifikasi

### 🔴 Kritis (Bug Langsung / Keamanan)

| # | Lokasi | Temuan Terverifikasi | Dampak |
|---|---|---|---|
| **1** | `campaigns/[id]/daily/TimelineTarget.tsx:750` | Memakai `day.targetCreator` yang **tidak ada** pada tipe node (seharusnya `day.targetApprovedCreator`). | Kartu target harian untuk **Kr Approve** menampilkan **`/ NaN`** di setiap tanggal saat `target_creator > 0`. |
| **2** | `campaigns/[id]/layout.tsx:82-140` | `target_creator_nano`, `target_creator_micro`, `target_creator_macro` **tidak dideklarasikan** pada initial state `formData` (hanya `target_creator_mega` yang ada). | **13 error TypeScript**, potensi uncontrolled→controlled warning React & nilai awal tidak konsisten saat modal Pengaturan Campaign dibuka. |
| **3** | `campaigns/[id]/layout.tsx:158` | `if (!campaign) return <div className="p-8">Campaign tidak ditemukan.</div>;` mengecek Zustand store yang belum selesai hydrate saat deep-link / refresh langsung. | Membuka langsung `/campaigns/46/video` atau `/campaigns/46/daily` bisa sempat menampilkan **"Campaign tidak ditemukan."** padahal data server valid. |
| **4** | `campaigns/actions/skuActions.ts` (0/6 action) & `paymentActions.ts` (15/50 action) | Sebagian besar server action belum memasang `requireUser()` / `requireRole()` / `requireCampaignAccess()`. | Operasi baca/tulis sensitif (`DELETE` SKU, ubah data pembayaran) hanya mengandalkan proteksi UI client-side. |
| **5** | `portal/actions/portalActions.ts:39-44, 82, 88` | Cookie portal diset dengan `secure: false` dan menyimpan **PIN mentah**; `getPortalData()` menjalankan `SELECT * FROM campaigns` (dan `archive_campaigns`). | Kolom `pin` ikut terkirim ke payload RSC/client; cookie portal tidak terkunci HTTPS-only. |

### 🟠 Sedang (Error TypeScript & Logic Smell per Route)

| Route / File | Jumlah TS Error | Temuan Utama |
|---|---|---|
| `campaigns/[id]/listing/page.tsx` | **17 error** | Perbandingan `number` vs `string` (`347-355`), `campaign_id` tidak ada di tipe `CreatorSnapshot` (`369`), parameter implisit `any` (`799`), argumen kurang (`1994`), mismatch props ke `CreatorRow.tsx` (`2882-2895`), `campaign.brands` (`3315`), `profile.full_name` (`3317`). |
| `campaigns/[id]/layout.tsx` | **13 error** | Key `target_creator_nano/micro/macro` hilang di `formData`. |
| `campaigns/[id]/video/VideoClient.tsx` | **5 error** | `profile.username` tidak ada pada tipe `Profile` (`1062, 1083, 1160, 1510`) dan possible `undefined` (`2177`). |
| `campaigns/[id]/livestream/LivestreamClient.tsx` | **2 error** | Cabang perbandingan `viewMode === 'date'` di dalam blok `viewMode === 'creator'` (`414`) dan sebaliknya (`582`) — logika aktif tombol tab mati/tidak sesuai. |
| `campaigns/[id]/daily/TimelineTarget.tsx` | **1 error** | `day.targetCreator` → seharusnya `day.targetApprovedCreator` (`750`). |
| `campaigns/[id]/live/page.tsx` | **1 error** | Comparator `.sort()` mengembalikan `number \| undefined` (`191`). |

### 🟡 Teknis / Arsitektur

| # | Temuan | Bukti Terukur |
|---|---|---|
| **1** | **File monolitik raksasa (sulit dirawat & lambat render)** | `VideoClient.tsx` (**5.891 baris**), `listing/page.tsx` (**3.323 baris**), `PortalDashboardClient.tsx` (**3.189 baris**), `PerformaClient.tsx` (**2.571 baris**). |
| **2** | **Penghitungan metrik ganda (`Performa` vs `Portal`)** | `PortalDashboardClient.tsx` (3.189 baris) + `portalActions.ts` (1.552 baris) menghitung ulang metrik sendiri secara terpisah dari `PerformaClient.tsx` (2.571 baris). Risiko selisih angka tiap ada update rumus. |
| **3** | **`any` berlebih (type safety rendah)** | `VideoClient.tsx`: **128**, `listing/page.tsx`: **101**, `PortalDashboardClient.tsx`: **92**, `BatchForm.tsx`: **51**, `CreatorRow.tsx`: **48**, `PerformaClient.tsx`: **36**. |
| **4** | **`alert()` / `confirm()` / `prompt()` native browser masih dominan** | `VideoClient.tsx`: **39**, `listing/page.tsx`: **26**, `BatchDetail.tsx`: **20**, `SpreadsheetImportCreatorClient.tsx`: **17**, `ImportVideoClient.tsx`: **14**, `sku/page.tsx`: **10**. Memblokir thread UI, tidak selaras desain modern, buruk di layar kecil. |
| **5** | **Route yatim & inkonsistensi navigasi import** | `/campaigns/[id]/keuangan/import` **tidak ditautkan di mana pun** di aplikasi (0 `<Link>`). `/campaigns/[id]/alamat/import` dibuka via `window.open(..., '_blank')` (`alamat/page.tsx:550`), berbeda dari halaman lain yang memakai modal/navigasi dalam tab. |
| **6** | **`revalidatePath` mubazir pada UI client-state** | `paymentActions.ts` masih memiliki **32** panggilan `revalidatePath` yang tidak menyegarkan local state/Zustand. |

---

## 3. Audit per Route (16 Route)

| # | Route | Baris Utama | Kondisi | Catatan Spesifik |
|---|---|---|---|---|
| 1 | `/campaigns/[id]/concepts` | `252` | Baik | Ringkas & bersih; masih 1 `alert`/`confirm`. |
| 2 | `/campaigns/[id]/listing` | `3.323` + `CreatorRow` `1.459` | **Perlu Refactor** | 17 TS error, 101 `any`, 26 `alert/confirm`, file sangat besar. |
| 3 | `/campaigns/[id]/video` | `5.891` | **Perlu Refactor** | File terbesar di repo, 128 `any`, 39 `alert/confirm`. Fitur terbaru (Sync Metrik Publik, Validasi Keranjang Kuning, Auto-bind `tiktok_uid`) sudah rapi & 0 error baru. |
| 4 | `/campaigns/[id]/livestream` | `758` | Ada Bug Kecil | 2 TS error di class active toggle `Per Kreator` / `Per Tanggal` (`414, 582`). |
| 5 | `/campaigns/[id]/performa` | `2.571` | Sedang | 36 `any`, 3 silent catch; duplikasi logika agregasi dengan `/portal/[id]`. |
| 6 | `/campaigns/[id]/daily` | `1.799` + `Chart` `1.098` + `Timeline` `837` | Ada 1 Bug | Kartu bulanan baru sudah rapi & akurat; **tapi `TimelineTarget.tsx:750` tampil `/ NaN`** karena `day.targetCreator`. |
| 7 | `/campaigns/[id]/keuangan` | `1.077` + `BatchForm` `1.481` + `BatchDetail` `1.307` | Perlu Guard | 20 `alert/confirm` di `BatchDetail.tsx`; 35/50 action di `paymentActions.ts` belum memakai `require*` guard. |
| 8 | `/campaigns/[id]/dokumen` | `17` (wrapper) | Baik | Memakai ulang `DokumenClient` secara bersih (scoped ke campaign). |
| 9 | `/campaigns/[id]/alamat` | `879` | Cukup Baik | Tombol Import Massal memakai `window.open('_blank')` — sebaiknya konsisten modal/drawer atau `<Link>`. |
| 10 | `/campaigns/[id]/live` | `692` | Ada Bug Kecil | 1 TS error di `.sort()` (`191`). Nama tab **"Jadwal Live"** berdampingan dengan **"Live Stream"** (`/livestream`) → rawan bikin bingung user baru. |
| 11 | `/campaigns/[id]/sku` | `814` | Perlu Guard | 0/6 action di `skuActions.ts` punya guard auth server-side; 10 `alert/confirm`, 3 silent catch. |
| 12 | `/campaigns/[id]/listing/import-creator` | `1.830` | Cukup Berat | 25 `any`, 17 `alert/confirm`, 3 silent catch. |
| 13 | `/campaigns/[id]/video/import` | `1.518` | Cukup Baik | 14 `alert/confirm`, sudah terhubung ke auto-expand TikTok. |
| 14 | `/campaigns/[id]/alamat/import` | `609` | Cukup Baik | 4 `alert/confirm`, 1 silent catch. |
| 15 | `/campaigns/[id]/keuangan/import` | `250` | **Route Yatim** | Tidak ada link masuk di UI. Cek apakah masih dipakai untuk migrasi historis; jika ya, beri tombol resmi di tab Keuangan (khusus admin/finance), jika tidak, arsipkan. |
| 16 | `/portal/[id]` (+ `/dashboard`) | `3.189` + `portalActions` `1.552` | **Perlu Perapian** | `secure: false` + `SELECT *` membocorkan `pin` + logika agregasi terpisah dari `PerformaClient.tsx`. |

---

## 4. Saran Efektif untuk Alur Kerja, UI/UX & Desain

### A. Perbaikan Alur Kerja (High Impact, Usaha Kecil–Sedang)
1. **Satukan atau perjelas hubungan `/livestream` vs `/live`:**  
   Saat ini di tab bar ada `Live Stream` (performa aktual) dan `Jadwal Live` (jadwal rencana). Gabungkan jadi **1 tab `Livestream`** dengan 2 sub-tab (`Jadwal Live` | `Performa Aktual`) supaya tim tidak bingung mencari data live di dua tempat.
2. **Satu Sumber Perhitungan (`lib/campaignMetrics.ts`):**  
   Ekstrak logika kalkulasi GMV/VT/Live/Views/ER ke helper tunggal yang dipakai bersama oleh **Performa**, **Harian**, dan **Portal Klien**. Sekali perbaiki rumus, semua halaman langsung sinkron 100%.
3. **Navigasi 11 Tab yang Lebih Ringkas (Grouping):**  
   11 tab sejajar sangat padat di layar laptop 13–14 inci (muncul horizontal scroll). Kelompokkan secara visual menjadi **4 klaster workflow**:
   - **Perencanaan:** `Konsep` · `Produk`
   - **Eksekusi:** `Listing & Seleksi` · `Video & VT` · `Livestream` · `Sampel & Alamat`
   - **Evaluasi:** `Performa` · `Harian`
   - **Administrasi:** `Keuangan` · `Dokumen`
   *(Plus indikator kecil badge jumlah item yang butuh tindakan langsung di tab, misal: `Video & VT (12 kurang)`, `Keuangan (2 pending)`, `Sampel (5 blm resi)`.)*
4. **Standarkan Alur Import (Drag & Drop Modal / Drawer):**  
   Hilangkan `window.open('_blank')` di `alamat/page.tsx`. Pakai tombol **"Import"** yang membuka halaman/drawer konsisten dengan step **1. Upload / Paste → 2. Preview & Validasi → 3. Simpan**.
5. **Tampilkan Tombol / Hapus Route Yatim `/keuangan/import`:**  
   Tambahkan akses khusus Finance/Admin di halaman Keuangan jika masih diperlukan, atau hapus jika migrasi historis sudah selesai.

### B. Peningkatan UI/UX & Design System
1. **Ganti seluruh `alert()` / `confirm()` / `prompt()` (137+ titik)** dengan komponen terpadu **Toast Notification** (sukses/gagal ringan) + **Confirm Dialog** bergaya Tailwind modern (untuk aksi hapus/bulk).
2. **Header Campaign Sticky & Ringkas:**  
   Di `layout.tsx`, buat bar identitas campaign + **tab navigation** tetap `sticky top-0` dengan background blur saat scroll panjang di `Video & VT` / `Listing` / `Keuangan`, plus **1 tombol quick action** (`Salin Link Portal` + `Export`).
3. **Progress Bar SOW di Header Tab:**  
   Tampilkan mini ringkasan progres di atas tab (`GMV 19%` · `VT 70%` · `Kr 45%`) supaya tim langsung tahu kesehatan campaign tanpa harus bolak-balik ke tab `Performa`.
4. **Empty State & Loading Skeleton yang Seragam:**  
   Beberapa `loading.tsx` masih 5 baris minimal, sementara `live/page.tsx` punya skeleton bagus. Jadikan komponen `<PageSkeleton />` reusable agar perpindahan antar 11 tab terasa mulus.
5. **Pecah File Monolitik secara Bertahap (Tanpa Rewrite Besar):**  
   Mulai dari **`VideoClient.tsx` (5.891 baris)** — pecah per viewMode: `VideoCreatorView.tsx`, `VideoTableView.tsx`, `VideoDraftView.tsx`, `VideoDateView.tsx`, `VideoAuditView.tsx`, `SyncPublicToolbar.tsx`. Ini mempercepat navigasi kode, mempercepat build/dev, dan mencegah bug regresi.
6. **Ganti `profile.username` / `profile.full_name` yang tidak ada di tipe `Profile`:**  
   Seragamkan ke `profile.nama` atau `profile.email` sehingga label PIC/pembuat tidak pernah tampil `undefined`.

---

## 6. Audit Mendalam Portal Brand (`/portal/[id]` & `/portal/[id]/dashboard`)

> Bagian ini khusus membedah portal eksternal brand: keamanan, sinkronisasi dengan campaign internal, error/bug terverifikasi, serta rekomendasi agar tampil **premium, detail, cepat, dan mudah diakses brand**.

### 6.1 Bug & Celah Keamanan Terverifikasi di Portal

| Prioritas | Lokasi | Temuan Terverifikasi | Dampak |
|---|---|---|---|
| **🔴 Kritis** | `portal/actions/portalActions.ts:1533-1552` | **`updateClientNotes()` TIDAK punya pengecekan cookie PIN sama sekali.** | Siapa pun yang menebak `campaignId` & `ccId` bisa mengubah `notes_client` tanpa login portal. |
| **🔴 Kritis** | `portal/actions/portalActions.ts:1514-1528` | **`batchUpdateResiByClient()` tidak memverifikasi kepemilikan `campaign_id`** pada `WHERE id = ${update.addressId}` (berbeda dengan `updateResiByClient()` di baris 1465–1475 yang sudah cek). | Brand yang login di Campaign A berpotensi mengubah resi/alamat milik **Campaign B** milik brand lain. |
| **🔴 Kritis** | `portal/[id]/dashboard/layout.tsx:8` + `page.tsx:8` | **`getPortalData(campaignId)` dipanggil 2× penuh** pada setiap buka dashboard (tanpa `React.cache()` atau fungsi `checkPortalAuth()` ringan). | Setiap kunjungan menjalankan **22 query SQL berat** (2× lipat beban DB & waktu muat lambat bagi brand). |
| **🟠 Tinggi** | `portal/actions/portalActions.ts:39-44, 82, 88` | Cookie portal `secure: false` menyimpan PIN mentah; `getPortalData()` memakai `SELECT * FROM campaigns` (dan `archive_campaigns`). | Kolom `pin` ikut terkirim ke payload RSC/client; cookie tidak dikunci HTTPS-only; `loginPortal()` juga belum punya rate-limit percobaan PIN. |
| **🟠 Tinggi** | `portal/actions/portalActions.ts:396, 454, 465` | Data internal/pribadi ikut dikirim ke payload client: `notes_pic`, `no_whatsapp` kreator, `ca.*` (alamat penuh), dan `ap.*` (`ads_performance` termasuk kolom biaya/kurs internal). | Berisiko membocorkan catatan internal tim atau data biaya/margin yang tidak seharusnya dilihat brand. |
| **🟡 Sedang** | `portal/actions/portalActions.ts:110, 117, 122, 127` | Cabang arsip (`isArchive`) memakai 4× `.catch(() => [])` tanpa logging error. | Jika query gagal, brand melihat angka kosong/`0` tanpa pesan error atau jejak log. |
| **🟡 Kecil** | `portal/[id]/dashboard/layout.tsx:19` & `PortalLoginForm.tsx:10` | Bahasa campur (`"Logged in as Client"` + `"Keluar Portal"`) dan variabel `router` tidak terpakai; redirect login memakai `window.location.href` (full reload). | Kurang konsisten untuk portal profesional berhadapan langsung dengan brand. |

---

### 6.2 Peta Koneksi Portal ↔ Campaign Internal

#### ✅ Sudah Terkoneksi Baik (2 Arah / Sinkron)
- **Campaign Creators & Seleksi Brand:** menyembunyikan `not_approved` (sesuai keputusan owner 2 Okt 2026); `submitClientApproval()` langsung menulis ke `campaign_creators.client_approval` (dan `archive_campaign_creators.approval` untuk arsip).
- **Sampel & Resi (2 arah):** brand bisa mengisi/update resi & ekspedisi; otomatis tersimpan ke `creator_addresses` dengan `resi_updated_by = 'Brand'`.
- **Video & GMV:** sudah menggabungkan `videos` manual + `organic_videos` resmi, plus `sales` organik + `ads_performance` Video Shopping Ads (termasuk `is_refund` ikut masuk sesuai keputusan owner 2 Okt 2026).
- **Riwayat Username:** sudah membaca `creator_aliases` untuk menyatukan username lama → baru.
- **Analitik Nilai Tambah:** sudah punya `winningConcepts`, `winningProducts`, `top10Creators` (GMV / Views / ER / Item Sold), `monthlyStats`, dan **Export Excel lengkap berwarna** (`ExcelJS`).
- **Dukungan Arsip Thick & Thin Media:** sudah otomatis mendeteksi `archive_campaigns`.

#### ⚠️ Belum Terkoneksi / Tertinggal dari Internal
| Aspek | Kondisi di Internal | Kondisi di `/portal/[id]/dashboard` |
|---|---|---|
| **Kalkulasi Metrik** | `PerformaClient.tsx` (2.571 baris) | Implementasi **terpisah** di `portalActions.ts` (1.552 baris) + `PortalDashboardClient.tsx` (3.189 baris) — rawan beda angka tiap update rumus. |
| **Grafik & Tren Harian** | `/daily` lengkap (`DailyClient.tsx` + `MonthlyPerformanceChart.tsx` + `TimelineTarget.tsx`) | `dailyPerf: []` dan `liveHistory: []` masih **kosong hardcoded** (`portalActions.ts:1362, 1368`). Brand belum bisa lihat tren harian! |
| **Metrik Baru (31 Des 2026)** | `scraped_collect_count` (Saves), `scraped_anchor_products` (validasi keranjang), `creators.tiktok_uid` (`/share/user/{uid}`) | **Belum diambil** di query `portalActions.ts:394, 418` — Save Count & link permanen kreator belum tampil di portal. |
| **Pacing Target Campaign** | Target bulanan proporsional berbasis `end_date` | Hanya menampilkan `percentGmv` total — belum ada indikator *On Track / Perlu Akselerasi* atau sisa hari campaign. |
| **Identitas Brand & Freshness** | Nama campaign & status update terbaru | Belum menampilkan **Logo Brand**, **tanggal/jam terakhir data diperbarui** (*"Data diperbarui: 31 Des 2026, 18.00 WIB"*), dan **Executive Summary singkat**. |

---

### 6.3 Rekomendasi Efektif untuk Membuat Portal Kelas Brand / Eksekutif

#### A. Kecepatan & Keamanan (Wajib Didahulukan)
1. **Hapus Double Fetch (`22` → `11` query):** buat `checkPortalAuth(campaignId)` ringan di `dashboard/layout.tsx` (1 query `SELECT id, nama, pin`) atau bungkus `getPortalData` dengan `React.cache()`. Waktu muat halaman bisa langsung terpangkas hampir **50%**.
2. **Tutup 2 Celah Auth di `portalActions.ts`:**
   - Tambahkan validasi cookie PIN di `updateClientNotes()`.
   - Tambahkan `JOIN campaign_creators` / filter `campaign_id` pada `batchUpdateResiByClient()`.
3. **Bersihkan Payload RSC (`SELECT` Eksplisit):** jangan `SELECT *` di `campaigns` dan `ads_performance`. Hapus `pin`, `notes_pic`, dan field biaya internal dari objek yang dikirim ke browser. Terapkan `secure: process.env.NODE_ENV === 'production'` & token cookie bertanda tangan (HMAC), plus rate-limit percobaan PIN (mis. maks 5× salah/menit).
4. **Saring Nomor WA / Alamat:** berikan opsi toggle per campaign (`show_creator_contact_to_brand`) agar privasi kreator terjaga saat link portal dibagikan ke tim eksternal brand.

#### B. Kualitas Laporan & Kemudahan Akses Brand
5. **Kartu "Ringkasan Eksekutif & Status Data" di Bagian Atas:**
   - Logo Brand + Nama Campaign + Periode + Countdown Hari.
   - **Indikator Freshness:** *"Terakhir Diperbarui: [Tanggal & Jam WIB]"* (diambil dari `MAX(sales.tanggal)` / `MAX(organic_videos.post_time)` / `MAX(orders_ingest_batches.finished_at)`). Brand jadi langsung percaya datanya *live*.
   - **Narasi 1–2 baris otomatis:** mis. *"Campaign mencapai 70% target VT dengan GMV Rp 285 JT (19%). Produk penyumbang terbesar: [SKU X]."*
6. **Aktifkan Tren Harian (`dailyPerf`) & Perbandingan MoM:**
   - Isi `dailyPerf` dari query yang sama dengan `DailyClient.tsx` agar brand bisa melihat grafik pertumbuhan harian/mingguan (bukan cuma bulanan), termasuk **filter rentang tanggal** langsung di tab Performa.
7. **Satukan Sumber Link & Metrik Kreator:**
   - Kirim `creators.tiktok_uid` agar link profil kreator memakai `https://www.tiktok.com/share/user/{uid}` (tidak pernah 404 walau kreator ganti username).
   - Sertakan `scraped_collect_count` (Saves) untuk menampilkan **Save Rate** & **Engagement Rate lengkap** pada video top performing.
8. **Tambahkan Tombol "Ringkasan PDF / Print View" (1 Klik):**
   - Selain **Export Excel** (yang sudah sangat bagus untuk olah data), banyak manajer/owner brand lebih suka **1 file PDF rapi** siap kirim ke grup WhatsApp direksi. Cukup pakai halaman `/portal/[id]/print` atau `@media print` yang rapi.
9. **Alur Approval & Resi yang Lebih Mulus untuk Tim Brand:**
   - Di tab **Approval**: tambahkan filter cepat `Menunggu Review Brand` dengan counter badge, serta tombol **Approve Semua yang Terpilih (Bulk)**.
   - Di tab **Sampel & Resi**: tambahkan **Paste dari Excel / Upload CSV Resi** (banyak tim gudang brand mengisi resi via Excel, bukan ketik satu-satu), plus indikator **berapa sampel sudah dikirim vs belum ada resi**.
10. **Pengalaman Mobile-First & Share Link:**
    - Mayoritas PIC brand membuka link portal dari **HP (WhatsApp)**! Pastikan tabel utama berubah menjadi **card view yang rapi di layar kecil**, dan tombol **Export / Salin Ringkasan** mudah dijangkau.
    - Rapikan Bahasa UI 100% Bahasa Indonesia (*"Masuk sebagai Klien Brand"* menggantikan `"Logged in as Client"`).

---

### 6.4 Prioritas Tambahan untuk Portal (Disarankan Digabung ke Roadmap Fase 1–3)

- **Masuk Fase 1 (Wajib Segera — < 1 sesi):**
  1. Fix auth check di `updateClientNotes()` & ownership `campaign_id` di `batchUpdateResiByClient()`.
  2. Hilangkan double fetch `getPortalData()` di `dashboard/layout.tsx`.
  3. Hapus `SELECT *` (buang `pin`, `notes_pic`, field biaya internal) & ubah `secure` cookie sesuai `NODE_ENV`.
- **Masuk Fase 2 (Nilai Jual ke Brand):**
  1. Tambahkan Logo Brand, **timestamp "Data Terakhir Diperbarui"**, & Bahasa Indonesia penuh.
  2. Hubungkan `tiktok_uid` (`/share/user/{uid}`) dan `scraped_collect_count` (Saves).
  3. Bulk Approve & Upload/Paste Resi Excel untuk tim brand.
- **Masuk Fase 3 (Polish Premium):**
  1. Aktifkan `dailyPerf` + filter rentang tanggal + grafik tren harian.
  2. Satukan kalkulasi dengan `lib/campaignMetrics.ts` bersama `PerformaClient.tsx`.
  3. Tambahkan mode **Print / Export PDF Executive Summary** & tampilan mobile card view.

---

## 5. Roadmap Prioritas Eksekusi (Disarankan Bertahap)

| Fase | Target | Estimasi Dampak |
|---|---|---|
| **Fase 1 — Bug & Security Cepat (Quick Wins)** | 1) Fix `day.targetCreator` → `day.targetApprovedCreator` di `TimelineTarget.tsx:750`<br>2) Fix `target_creator_nano/micro/macro` & loading guard di `layout.tsx`<br>3) Fix 2 error toggle di `LivestreamClient.tsx:414,582` & `.sort()` di `live/page.tsx:191`<br>4) Hapus `SELECT *` & set `secure: process.env.NODE_ENV === 'production'` di `portalActions.ts`<br>5) Pasang `requireUser`/`requireCampaignAccess` di `skuActions.ts` & sisa `paymentActions.ts` | Menghilangkan bug tampilan `/ NaN`, flash *"Campaign tidak ditemukan"*, celah auth, dan bocornya `pin` di RSC payload. |
| **Fase 2 — Type Safety & UI Konsistensi** | 1) Bereskan 17 TS error di `listing/page.tsx` & 5 error `profile.username` di `VideoClient.tsx`<br>2) Buat helper Toast & Confirm Modal global, ganti `alert/confirm` bertahap<br>3) Rapikan `/keuangan/import` & ganti `window.open` di `alamat/page.tsx` | UX jauh lebih profesional, tidak lagi terganggu popup browser, error TS turun drastis menuju `ignoreBuildErrors: false`. |
| **Fase 3 — Arsitektur & Workflow** | 1) Satukan agregasi metrik `Performa` + `Portal` ke `lib/campaignMetrics.ts`<br>2) Gabungkan tab `Live Stream` & `Jadwal Live` + kelompokkan tab bar + sticky header<br>3) Pecah `VideoClient.tsx` & `listing/page.tsx` per sub-komponen | Performa lebih ringan, 0 selisih angka internal vs portal, alur tim campaign jauh lebih cepat. |
