# Dashboard Engine PMA

Dashboard operasional dan laporan penjualan PMA berbasis **Google Apps Script** + **HTML Service**.

Repo ini berisi source code aplikasi:

- `Code.gs` — backend Google Apps Script (login, omset, monitoring, laporan salesman, pengajuan, loyalti).
- `index.html` — frontend dashboard (Bootstrap 5, Font Awesome, Chart/Table export).
- `appsscript.json` — manifest project Apps Script.

## Fitur Utama

- Login salesman / ASS / admin dengan pencatatan presensi otomatis.
- **Beranda** (halaman pertama setelah login): ringkasan performa salesman dari Scorecard, Toko Loyalti, dan menu Pengajuan.
- Omset realtime dan monitoring by toko.
- Laporan salesman (input EC & omset per brand, rekap per ASS, edit baris).
- Program & kompetisi: Heroes Nabati, Heroes Nextar, GTM Wafer 2K, GTM Nextar, Scorecard, Kompetisi.
- Menu pengajuan: absensi, BS & CN, NOO, inactive toko.
- **Kategori Laporan:**
  1. Laporan Salesman
  2. Plan Loyalti 15jt UP
  3. Plan Loyalti 15jt Down
  4. Monitoring Loyalti
  5. **Analisa Harian** — gabungan Laporan Salesman + Plan Loyalti 15jt UP/DOWN dengan insight & action plan otomatis
  6. **Stok Gudang** — stok barang per depo dari sheet STOK REGION (khusus ASS & Manager)
  7. **Intra Barang** — form permintaan Intra Barang antar depo (khusus ASS & Manager; input hanya ASS)
- Sidebar dengan tampilan yang lebih profesional, navigasi collapse, active state, dan drawer mobile.

## Struktur File

```text
.
├── Code.gs
├── index.html
├── appsscript.json
├── README.md
└── .gitignore
```

## Cara Deploy ke Google Apps Script

1. Buka [Google Apps Script](https://script.google.com/), buat project baru.
2. Salin isi `Code.gs` ke file `Code.gs`.
3. Buat file HTML bernama `index` lalu salin isi `index.html`.
4. Sesuaikan `appsscript.json` melalui **Project Settings → Show `appsscript.json` manifest file**.
5. Simpan, lalu **Deploy → New deployment → Web app**.
6. Atur akses sesuai kebutuhan, kemudian buka URL web app.

> Catatan: seluruh ID spreadsheet dan GID sudah mengikuti konfigurasi yang ada di `Code.gs`. Pastikan akun deployment memiliki akses ke spreadsheet tersebut.

## Sumber Data Laporan Loyalti

Konfigurasi sumber data ada di `Code.gs`:

```js
var LOYALTI_SPREADSHEET_ID = "1yqTKJqDPMP_g2U-ZrneOjTWgSTiN5XyJcxC6WZxHb2k";

var LOYALTI_STORE_LIST_SOURCE = {
  ssId: LOYALTI_SPREADSHEET_ID,
  gid: "346592707", // M LOYALTY
  headerRow: 1,
  startColumn: 3,   // kolom C
  endColumn: 8      // kolom H
};

var LOYALTI_DATA_SOURCES = {
  planUp: {
    ssId: LOYALTI_SPREADSHEET_ID,
    gid: "218046208", // Plan UP
    headerRow: 5,
    subHeaderRow: 7,
    dataStartRow: 9,
    startColumn: 2,  // kolom B
    endColumn: 23,   // kolom W
    skipBlankFirstColumn: true,
    planMode: "all",
    planThreshold: 15
  },
  planDown: {
    ssId: LOYALTI_SPREADSHEET_ID,
    gid: "214133200", // Plan DOWN
    headerRow: 5,
    subHeaderRow: 7,
    dataStartRow: 9,
    startColumn: 2,  // kolom B
    endColumn: 15,   // kolom O
    skipBlankFirstColumn: true,
    filterRayonHariIni: true,
    planMode: "all",
    planThreshold: 15
  },
  rayonDown: {
    ssId: LOYALTI_SPREADSHEET_ID,
    gid: "1492936332", // TARGET LOYALTY F
    headerRow: 3,
    dataStartRow: 5,
    kodeColumn: 5,   // kolom E (KODEOUTLET)
    rayonColumn: 32  // kolom AF (RAYON)
  },
  monitoring: {
    ssId: "1N0AB8WHFEOSVlwlaRpwljucGOrBXDGSxnjLjS1s6xgI",
    gid: "1655065432",
    headerRow: 5,
    columnRanges: [
      { start: 1, end: 2 }, // A–B: KODE SALES, NAMA SALES
      { start: 7, end: 31 } // G–AE: AREA s/d SO DO H+0
    ],
    planMode: "all",
    planThreshold: 15
  },
  loginSalesman: {
    ssId: "1WuZDbU_gUS-PhS-H_A1iIXEeFqEnQYeT56DiinZQa8Q",
    gid: "806111467",
    headerRow: 2,
    startColumn: 1, // kolom A
    endColumn: 37,  // kolom AK
    planMode: "all",
    planThreshold: 15
  }
};
```

- **Plan Loyalti 15jt UP**:
  - Sumber: sheet **Plan UP** (`gid=218046208`) pada spreadsheet `1yqTKJqDPMP_g2U-ZrneOjTWgSTiN5XyJcxC6WZxHb2k`, kolom **B–W**, header baris **5**, subheader baris **7**, data mulai baris **9**.
  - Layout: `KODE SALES`, `NAMA SALES`, `KODE ASS`, `AREA`, `KODE OUTLET`, `NAMA OUTLET`, `TARGET`, `KELAS`, `PLAN` (J), `REAL` (K), `VOUCHER` (L), `TOTAL` (M), `%` (N), `KETERANGAN` (O), lalu Stok Toko (P–W): `WFR2K`, `WFR1K`, `NEXTAR 2K`, `NEXTAR CHOCOPIE`, `AHH 500`, `SIIP 1K`, `SIIP2K`, `PASTA 500`.
  - Tampilan berupa **daftar nama toko**; klik nama toko untuk membuka popup input PLAN, REAL, VOUCHER, KETERANGAN, dan Stok Toko.
  - Penyimpanan dilakukan oleh `saveLoyaltiPlanUp`: PLAN/REAL/KETERANGAN ke kolom **J, K, O**; stok ke kolom **P–W**; kolom **L (VOUCHER), M (TOTAL), N (%)** dibiarkan agar rumus di sheet tidak tertimpa (baris baru dibuat bila toko belum ada).
  - **Sheet KONSEP ditulis ulang otomatis** (`gid=639460321`) setiap kali data Plan UP disimpan/divalidasi: seluruh baris data lama dibersihkan lalu diisi ulang dari sheet Plan UP, hanya untuk toko yang **sudah terisi** (PLAN/REAL/KETERANGAN/Stok), dengan urutan mengikuti sheet Plan UP. Kolom A–T: `DEPO` s/d `PASTA 500` (`KODE ASS`/`NAMA ASS` diambil dari pemetaan ASSDA; `TYPE SALESMAN` dari prefix nama sales). Tidak ada baris baru/stale yang menumpuk.
  - **AREA/DEPO terisi otomatis** dari kolom AREA toko; bila kosong dipakai depo user yang login.
  - **KODE ASS / NAMA ASS terisi otomatis** dari pemetaan ASSDA berdasarkan sales (kolom D).
- **Plan Loyalti 15jt Down**:
  - Sumber: sheet **Plan DOWN** (`gid=214133200`) pada spreadsheet yang sama, kolom **B–O**, header baris **5**, subheader baris **7**, data mulai baris **9**.
  - Layout: `KODE SALES`, `NAMA SALES`, `KODE ASS`, `AREA`, `KODE OUTLET`, `NAMA OUTLET`, `TARGET`, `KELAS`, `PLAN` (J), `REAL` (K), `VOUCHER` (L), `TOTAL` (M), `%` (N), `KETERANGAN` (O).
  - Kolom **J (PLAN)** dan **K (REAL)** diisi manual oleh sales.
  - Tampilan berupa **daftar nama toko**; klik nama toko untuk membuka popup input PLAN/REAL (`saveLoyaltiPlanDown`).
  - Baris tanpa **KODE SALES** (mis. baris rumus kosong) tidak ditampilkan.
  - **Filter rayon hari ini**: hanya toko yang kolom **AF (RAYON)**-nya sesuai hari ini yang ditampilkan. Pemetaan diambil dari sheet **TARGET LOYALTY F** (`gid=1492936332`), kolom **E (KODEOUTLET)** dan **AF (RAYON)**, dicocokkan dengan **KODE OUTLET** di sheet Plan DOWN. Aturan hari: **Senin=R01, Selasa=R02, Rabu=R03, Kamis=R04, Jumat=R05, Sabtu=R06** (Minggu tanpa filter). Badge rayon hari ini tampil di header kartu.
- **Alur validasi Plan Loyalti 15jt UP/DOWN (Pending → Validasi ASS)**:
  - **Salesman** yang menyimpan input Plan UP/DOWN tidak langsung menulis ke sheet Plan. Data masuk ke sheet staging **`PENDING PLAN LOYALTI`** (dibuat otomatis di spreadsheet loyalti yang sama) dengan status **MENUNGGU VALIDASI**. Bila toko yang sama dikirim ulang di hari yang sama, baris pending diperbarui (tidak menumpuk).
  - Halaman Plan UP/Down menampilkan bagian **Menunggu Validasi ASS** berisi `WAKTU INPUT, AREA/DEPO, KODE TOKO, NAMA TOKO, KODE SALES, NAMA SALES, NAMA ASS (Manager), PLAN, REAL, KETERANGAN (UP), STATUS`. Validasi dilakukan sekaligus melalui tombol header **Validasi Semua (N)** / **Tolak Semua (N)** (tidak ada validasi per baris): **Validasi Semua** menerapkan seluruh data pending ke sheet **Plan UP** (termasuk rebuild **KONSEP** sekali di akhir) atau **Plan DOWN** lalu status menjadi **TERVALIDASI**; **Tolak Semua** mengubah status menjadi **DITOLAK** dan data tidak masuk ke sheet Plan.
  - **ASS** hanya dapat memvalidasi/menolak data timnya sendiri (berdasarkan `NAMA ASS` atau depo); **Manager/Admin** dapat memvalidasi semua data. Salesman hanya melihat status pengajuannya (badge **Menunggu Validasi** / **Ditolak** pada daftar toko) dan popup input otomatis menampilkan data pending/ditolak terakhir untuk diperbaiki.
  - Input oleh **ASS/Manager** dari popup Plan UP/Down tetap langsung disimpan ke sheet Plan (tanpa antrian).
  - Fungsi server validasi massal: `validateAllLoyaltiPending(jenis, validator)` dan `rejectAllLoyaltiPending(jenis, validator)`; fungsi lama `validateLoyaltiPending`/`rejectLoyaltiPending` tetap tersedia untuk kompatibilitas API. Perlu **Deploy → New version** setelah paste `Code.gs` + `index.html`.
  - Data pending mengikuti tanggal input (WIB): data dari hari sebelumnya tidak dapat divalidasi karena input Plan Loyalti sudah di-reset harian.
  - **Pembersihan otomatis saat pergantian hari (WIB):** baris staging `PENDING PLAN LOYALTI` yang sudah berstatus `TERVALIDASI` atau `DITOLAK` dihapus otomatis (sekali per hari). Data yang sudah masuk ke sheet Plan UP/DOWN dan KONSEP tetap mengikuti reset harian Plan Loyalti.
  - Kolom sheet staging: `BATCH ID, WAKTU INPUT, TANGGAL, JENIS, SHEET ROW, KODE TOKO, NAMA TOKO, AREA, KODE SALES, NAMA SALES, KODE ASS, NAMA ASS, PLAN, REAL, VOUCHER, KETERANGAN, WFR2K, WFR1K, NEXTAR 2K, NEXTAR CHOCOPIE, AHH 500, SIIP 1K, SIIP2K, PASTA 500, STATUS, DIVALIDASI OLEH, WAKTU VALIDASI`.
- **Reset otomatis saat berganti hari (WIB)**:
  - Dicek otomatis saat data loyalti dimuat atau saat Plan UP/DOWN disimpan (sekali per hari, disimpan di Script Properties `LOYALTI_LAST_ACTIVE_DATE`).
  - Saat tanggal berubah: input di **Plan UP** (`J:K` PLAN/REAL, `O` KETERANGAN, `P:W` Stok) dan **Plan DOWN** (`J:K` PLAN/REAL, `O` KETERANGAN) dikosongkan; sheet **KONSEP** ikut ditulis ulang menjadi kosong.
  - **Sel yang berisi rumus tidak dihapus** (dicek per sel dengan `getFormulas()`); kolom rumus `VOUCHER` (L), `TOTAL` (M), `%` (N) serta baris ringkasan di bawah daftar toko juga tidak disentuh.
  - Pemanggilan pertama setelah fitur dipasang hanya mencatat tanggal, tidak menghapus data hari itu; reset mulai berlaku pada pergantian hari berikutnya.
  - **Jeda 17–20 Desember 2026**: reset otomatis dinonaktifkan sementara pada rentang tanggal tersebut (`LOYALTI_DAILY_RESET_PAUSE.start` s/d `.end`, inklusif, WIB) — data tidak dikosongkan saat ganti hari, tetapi tanggal terakhir tetap dicatat di Script Properties. Mulai **21 Desember 2026** reset otomatis aktif kembali seperti biasa.
- **Filter data UP & Down sesuai user login**:
  - **Salesman**: hanya toko miliknya (dicocokkan lewat **KODE SALES** / **NAMA SALES**).
  - **ASS/Supervisor**: hanya toko pada **depo**-nya.
  - **Manager/Admin**: seluruh toko dari semua depo.
- **Monitoring Loyalti**:
  - Sumber: spreadsheet `1N0AB8WHFEOSVlwlaRpwljucGOrBXDGSxnjLjS1s6xgI`, `gid=1655065432`, header baris **5**.
  - Kolom yang dibaca: **A–B** (`KODE SALES`, `NAMA SALES`) dan **G–AE** (`AREA` s/d `SO DO H+0`, termasuk `TARGET`, `KELAS`, `Real`, `%`, dan rincian **P1–P5**).
  - Hanya menampilkan area **LUBUK PAKAM, MEDAN TIMUR, MEDAN SELATAN, MEDAN UTARA**.
  - Daftar toko menampilkan kolom **KODE TOKO, NAMA TOKO, KELAS, TARGET, REAL, %**.
  - **Filter sesuai user login** memakai kolom **A/B (KODE SALES / NAMA SALES)**: salesman hanya melihat toko miliknya, ASS melihat sales binaannya, manager/admin melihat semua area.
  - **Filter Depo & Nama Salesman** di toolbar: dropdown **Depo** (kolom AREA) dan dropdown **Nama Salesman** (kolom NAMA SALES, opsinya menyesuaikan depo yang dipilih). Filter berlaku ke tabel, footer TOTAL, dan KPI; pilihan filter tetap diingat selama sesi.
  - Tombol **Kirim WA** di toolbar (juga tersedia di **Plan Loyalti 15jt UP** dan **Plan Loyalti 15jt Down**): mengambil gambar tabel lalu membagikannya lewat menu share perangkat (WhatsApp) atau mengunduh PNG + membuka WhatsApp Web bila share file tidak didukung. Skala gambar otomatis diturunkan untuk tabel yang sangat panjang.
  - Klik baris toko membuka popup **detail** (region, area, dist, status, target, real, % dan rincian bulanan **P1–P5**).
  - Toko dengan pencapaian **≥ 100%** diberi tanda centang hijau **100%** dan baris disorot.
- **Monitoring Login Salesman** (hanya untuk ASS & Manager):
  - Sumber: spreadsheet `1WuZDbU_gUS-PhS-H_A1iIXEeFqEnQYeT56DiinZQa8Q`, `gid=806111467`, header baris **2**.
  - Kolom A–AK: `DEPO`, `KD_SLS`, `NAMA_SLS`, `PASWORD`, `DIVISI`, `TOTAL LOGIN`, lalu jam login harian `1-Dec` s/d `31-Dec`.
  - Tabel menampilkan depo, kode sales, nama sales, divisi, total login, jam login hari ini, dan status login hari ini.
  - Klik baris membuka popup rincian jam login tanggal 1–31.
  - **ASS hanya melihat salesman binaannya**, Manager melihat semua depo.
  - Menu disembunyikan untuk akun salesman.

Nilai plan/realisasi otomatis dinormalkan ke satuan **juta**, baik diisi sebagai `18`, `18.000`, maupun `18.000.000`.

## Beranda (Ringkasan Performa)

Menu **BERANDA** adalah halaman pertama yang tampil setelah login / sesi dipulihkan. Data diambil melalui satu fungsi backend `getBerandaData(user, forceRefresh)` di `Code.gs`.

Cakupan data mengikuti user login:
- **Manager / Admin** (`1005`, divisi manager/admin): seluruh salesman.
- **ASS / Supervisor** (`1001`–`1004`, `1006`, divisi supervisor): hanya salesman binaan di `LAPORAN_ASSDA_BACKEND`.
- **Salesman**: hanya data miliknya sendiri.

Isi Beranda:
- **4 KPI utama**: skor komposit Scorecard, capaian Toko Loyalti, jumlah toko loyalti ≥ 100%, dan jumlah pengajuan menunggu validasi.
- **Highlight Scorecard**: sumber sheet Scorecard (`gid=1339176422`). Baris agregat ASS (`1001`–`1006`) diabaikan. Skor komposit = rata-rata **10 KPI utama**: `KSNI`, `SIMBA`, `Hello Panda`, `NOO`, `WFR-E02K`, `NXC-E02K`, `SIP-E500`, `PST-E500`, `QTY WFR 2K`, `IPT` (nilai `%` tidak dibatasi 100%). Menampilkan Top 5 salesman, pencapaian tertinggi per KPI, dan rata-rata tim per KPI. Untuk akun salesman ditampilkan skor pribadi, peringkat, rincian 10 KPI, serta perbandingan dengan rata-rata perusahaan dan performa terbaik.
- **Highlight Toko Loyalti**: sumber Monitoring Loyalti (`gid=1655065432`, area LUBUK PAKAM, MEDAN TIMUR, MEDAN SELATAN, MEDAN UTARA). Menampilkan total toko, toko ≥ 100%, total realisasi & target, capaian, Top 5 toko, Top 5 salesman, daftar toko tembus 100%, serta rekap per area/depo. Data mentah monitoring di-cache di server (`CacheService`, ±5 menit); tombol **Refresh** memaksa baca ulang.
- **Ringkasan Pengajuan**: gabungan sheet **Absensi**, **BS & CN** (hanya baris dengan `TANGGAL DIAJUKAN`), **NOO**, dan **Inactive Toko** — jumlah total/menunggu/tervalidasi/ditolak per jenis serta 6 aktivitas terbaru.
- Kartu pengajuan, aktivitas terbaru, dan tombol cepat bisa diklik untuk langsung membuka menu terkait (termasuk membuka submenu sidebar).
- Data Beranda di-cache di browser ±2 menit; tombol **Refresh** selalu mengambil data terbaru dari server.

## Scorecard

Menu **Scorecard** membaca sheet **REKAP SC** (`gid=1339176422`) secara dinamis dari backend `getScorecardData()` sehingga struktur menu selalu mengikuti layout sheet sebenarnya:

- **Baris 1**: judul laporan.
- **Baris 2**: metadata (`AREA, KODE, NAMA, ASS, DIV`), label `UPDATE DBASE` beserta tanggal update, dan grup header atas (`OMSET`, `ROA`, `ROA SAE BY TOKO BY TARGET QTY (SAEG SAEP)`, `ROA SKU FOKUS`) yang diambil dari merged range sheet.
- **Baris 3**: grup kriteria (`DIV`, `KSNI`, `SIMBA`, `HELLO PANDA`, `CB`, `NOO`, `WFR-E02K`, `NXC-E02K`, `SIP-E500`, `PST-E500`, `TGT QTY WFR 2K`, `IPT`) dengan warna berbeda per grup.
- **Baris 4**: header kolom (`TARGET`, `REAL`, `%`, dst.) — jumlah kolom mengikuti lebar data aktual (49 kolom, A–AW).
- **Baris 5**: kosong; **baris 6–30**: data salesman; **baris 32–37**: baris agregat ASS (`1001`–`1006`) yang disorot.
- Nilai ditampilkan persis seperti format sheet (display values: `1,615,207,094`, `41.5%`, `-`), kolom pemisah mengikuti sheet, dan seluruh teks di-escape sebelum dirender.
- **Hak akses**: Manager/Admin melihat semua area dan semua baris; ASS melihat timnya sendiri (hanya area/depo-nya, tanpa dropdown area); Salesman hanya melihat barisnya sendiri.
- Pencarian hanya menyaring baris data di `<tbody>` dan tidak menyembunyikan header multi-baris. Cache browser memakai kunci `cache_scorecard_data_v2` dan mengabaikan cache struktur lama.

## Laporan Salesman

Halaman **Laporan Salesman** sekarang berada di dalam kategori **Laporan**. Fungsinya tetap sama: input EC & omset per brand, rekap per ASS, edit baris, serta export PNG/Excel sesuai hak akses user.

Tanggal laporan:
- Kolom TANGGAL di sheet berformat **dd/mmm/yyyy** (mis. `07-Dec-2026`).
- Input di form ditampilkan **dd/mm/yyyy** dan dikirim sebagai **ISO (YYYY-MM-DD)** agar Google Sheets tidak tertukar hari/bulan.
- Popup **Edit Laporan** punya field **TANGGAL** untuk memperbaiki tanggal baris lama.

### Alur Validasi ASS (Pending → Google Sheet)
- **Salesman** mengisi form lalu menekan **Kirim Laporan**. Data **belum** masuk ke sheet utama; data disimpan ke sheet staging **`PENDING LAPORAN SALESMAN`** (dibuat otomatis di spreadsheet Laporan Salesman) dengan status **MENUNGGU VALIDASI** dan ID batch per pengiriman.
- **ASS** (timnya sendiri) atau **Manager/Admin** membuka menu Laporan Salesman. Muncul bagian **Menunggu Validasi ASS** dengan tampilan seperti tabel **Rekap Laporan**: satu baris per pengiriman berisi `DEPO, KODE SALES, NAMA SALES` (plus `NAMA ASS` untuk Manager), kolom **EC** dan **OMSET (jt)** per brand, baris TOTAL, serta kolom `TANGGAL, WAKTU INPUT, STATUS, AKSI`. Validasi dilakukan sekaligus melalui tombol header **Validasi Semua (N)** / **Tolak Semua (N)** (tidak ada validasi per baris):
  - **Validasi Semua** → seluruh baris pending yang boleh diakses validator dipindahkan otomatis ke sheet **Laporan Salesman** utama (kolom A–I: DEPO, KODE SALES, NAMA SALES, KODE ASS, NAMA ASS, BRAND, EC, OMSET, TANGGAL). Status pending menjadi **TERVALIDASI** beserta nama validator dan waktunya. ASS hanya memproses laporan timnya sendiri; Manager/Admin memproses semua.
  - **Tolak Semua** → status menjadi **DITOLAK** dan data tidak masuk ke sheet utama.
- **Salesman** hanya melihat status pending miliknya dan laporan yang sudah tervalidasi muncul di tabel Detail/Rekap. Selama status masih **`MENUNGGU VALIDASI`**, salesman pemilik laporan mendapat tombol **Edit** pada kolom AKSI untuk memperbaiki EC/Omset/Tanggal (boleh menambah/mengurangi brand). Perubahan mengganti baris batch tersebut di sheet staging dan status tetap `MENUNGGU VALIDASI`; setelah `TERVALIDASI`/`DITOLAK` laporan tidak bisa diedit lagi. ASS/Manager tidak mengedit laporan pending.
- Rekap, KPI, dan tabel Detail hanya menghitung laporan yang sudah **TERVALIDASI** (sheet utama). Fungsi server: `validateAllLaporanPending(validator)`, `rejectAllLaporanPending(validator)`, `updateLaporanPendingBatch(batchId, formData, editor)` (fungsi lama `validateLaporanPending`/`rejectLaporanPending` tetap tersedia untuk kompatibilitas API) — perlu **Deploy → New version** setelah paste `Code.gs`.
- Kolom sheet staging: `BATCH ID, WAKTU INPUT, DEPO, KODE SALES, NAMA SALES, KODE ASS, NAMA ASS, BRAND, EC, OMSET, TANGGAL, STATUS, DIVALIDASI OLEH, WAKTU VALIDASI`.
- **Pembersihan otomatis saat pergantian hari (WIB):** baris staging `PENDING LAPORAN SALESMAN` yang sudah berstatus `TERVALIDASI` atau `DITOLAK` dihapus otomatis (sekali per hari, dicek saat menu Laporan/Analisa dimuat). Data yang sudah tervalidasi di sheet **Laporan Salesman** utama tetap tersimpan dan tidak terpengaruh.

## Analisa Harian

Menu **ANALISA HARIAN** berada di bawah **LAPORAN** (setelah Monitoring Loyalti) dan **hanya dapat diakses oleh ASS dan Manager/Admin** (menu disembunyikan untuk salesman/role lain). Halaman ini menggabungkan **Laporan Salesman** (EC & Omset KSNI), **Plan Loyalti 15jt UP/DOWN** (plan vs realisasi), dan **Monitoring Loyalti** (capaian toko) menjadi ringkasan KPI, insight otomatis, action plan, dan tabel analisa.

- **Fungsi backend:** `getAnalisaHarianData(filters, forceRefresh)` (mengembalikan data agregat siap pakai; tanpa nilai `Date`). Setelah paste `Code.gs` + `index.html`, **Save → Deploy → New version** wajib dilakukan agar fungsi ini tersedia di web app. Bila deployment belum diperbarui, halaman menampilkan petunjuk deploy.
- **Sumber data & tanggal:**
  - **Laporan Salesman** utama (hanya tervalidasi) difilter sesuai **Tanggal Analisa** yang dipilih. Pilihan tanggal cepat diambil dari 14 tanggal terakhir yang memiliki data laporan. **Total EC dan Total Omset** pada KPI, tabel salesman, dan rekap tim ASS hanya dihitung dari baris **brand KSNI** (EC KSNI & Omset KSNI); rekap brand tetap memuat semua brand.
  - **Pending Laporan Salesman** berstatus `MENUNGGU VALIDASI` pada tanggal analisa ikut dihitung sebagai pending (belum masuk KPI EC/Omset).
  - **Plan Loyalti 15jt UP** (`gid=218046208`) dan **DOWN** (`gid=214133200`, difilter rayon hari ini) adalah **snapshot data hari ini** karena input Plan/Real Loyalti di-reset harian. Perbandingan loyalti memakai **PLAN vs REALISASI** dari sumber ini, termasuk rincian UP dan DOWN. Saat melihat tanggal lampau, halaman menampilkan catatan bahwa Plan/Realisasi Loyalti tetap snapshot hari ini.
  - **Monitoring Loyalti** (`gid=1655065432`, area terpilih) dibaca dengan filter area yang sama seperti halaman Monitoring Loyalti untuk capaian toko: TARGET, REAL, %, kelas, status, SO DO H+0/H+1. Datanya juga digabungkan ke KPI, insight, action plan, tabel salesman, dan tabel toko prioritas.
  - Halaman memanggil `ensureLoyaltiDailyReset_()` sebelum membaca Plan UP/DOWN agar status reset harian sama dengan halaman Plan Loyalti.
- **Cakupan user:**
  - **Manager/Admin** (`1005`, divisi admin/manager): semua tim.
  - **ASS** (`1001`–`1004`, `1006` atau nama `ASSDA - ...`): hanya salesman & toko pada tim ASS tersebut.
  - **Salesman/role lain:** tidak memiliki akses ke menu Analisa Harian.
- **Isi halaman:**
  - **KPI:** Total EC KSNI, Total Omset KSNI, NOO, Pending Validasi, Plan Loyalti 15jt, Realisasi Loyalti 15jt, Capaian Loyalti, Toko Real 0, dan Capaian Toko (Monitoring Loyalti).
  - **Insight Otomatis:** kelengkapan laporan per salesman, pending validasi, capaian plan vs realisasi loyalti UP/DOWN, toko ber-plan tanpa realisasi, capaian toko Monitoring Loyalti beserta toko capaian rendah, komposisi brand & NOO, salesman dengan capaian < 50%, kesenjangan antar tim ASS, dan performa terbaik.
  - **Action Plan:** daftar tindak lanjut dengan prioritas **P1** (segera), **P2** (hari ini/besok), **P3** (monitoring), lengkap dengan PIC dan tenggat.
  - **Tabel:** perbandingan Plan vs Realisasi per salesman (dengan baris TOTAL), **Toko Prioritas** (PLAN > 0; realisasi Rp 0 lebih dulu lalu gap terbesar; dilengkapi capaian Monitoring Loyalti; 40 teratas + tombol **Tampilkan semua**, backend membatasi maks. 150 toko), **Capaian Toko — Monitoring Loyalti**, **Rekap Brand** (semua brand), dan **Rekap per Tim ASS** (ditampilkan bila cakupan mencakup lebih dari satu tim).
  - Tombol **Kirim WA** (ringkasan teks siap kirim ke WhatsApp), **Salin Ringkasan**, pencarian per tabel, serta export **PNG/Excel** untuk tabel salesman, toko prioritas, dan capaian toko Monitoring.

## Menu Stok Gudang & Menu Intra Barang

Dua menu baru di sidebar pada grup **Gudang & Intra**: **STOK GUDANG** dan **INTRA BARANG**. Keduanya **hanya dapat diakses oleh ASS dan Manager/Admin** (menu disembunyikan dan fungsi server menolak role lain). Sumber data: spreadsheet Intra `15R9X2Uo0I3rWtcB89oUn6VxC5PAOGvDeTWlJoDdQ-SI`.

- **Fungsi backend:** `getStokGudangData(user, forceRefresh)`, `getIntraBarangData(user, forceRefresh)`, `simpanIntraBarang(payload)`, `sinkronRuteIntraBarang(payload)`. Setelah paste `Code.gs` + `index.html`, lakukan **Save → Deploy → New version**.
- **Cache:** grup cache `gudang` (STOK REGION, TTL 120 dtk) dan `intra` (form intra, TTL 60 dtk); `simpanIntraBarang` dan `sinkronRuteIntraBarang` menaikkan generasi grup `intra` sehingga data langsung segar. Frontend memakai pola *stale-while-revalidate* seperti menu laporan lain.

### Menu Stok Gudang
- Membaca sheet **STOK REGION** (`gid=472599931`): header baris **7** (`KODE ITEM`, `ITEM PRODUK`, `KATEGORI ECERAN`, lalu 15 depo: `MDT, TJM, LPM, BNJ, PBD, KBJ, RAP, KIS, KPN, PMR, TBT, SBR, PYB, SBA, PSP`), data mulai baris **9**; baris `TOTAL` difilter otomatis. Info update diambil dari sel A4/A5 (format `Update <tanggal> • BULAN : ...`).
- Tampilan **view-only** untuk ASS dan Manager: KPI (Barang Tampil, Total Stok, Stok Menipis, Stok Kritis, Stok Kosong, Kategori), filter **pencarian** (kode/nama/kategori), **Kategori**, **Depo**, dan **Status Stok** (Ada, Menipis, Kritis, Kosong).
- **Produk dengan stok 0 di semua depo tidak ditampilkan** (difilter di backend `getStokGudangData` dan di frontend), sehingga tabel, filter kategori, dan KPI hanya memuat produk yang stoknya tersedia di minimal satu depo.
- Tabel `stokGudangTable`: 3 kolom identitas + 15 kolom depo + baris **TOTAL** di footer mengikuti filter. Angka ditampilkan format Indonesia (maks. 1 desimal).
- **Warna khusus stok** mengikuti conditional formatting template `PVT STOCK REGION`: **kuning** = stok menipis (`1 – 80`), **merah** = stok kritis (`≤ 1`, teks putih), **abu-abu** = kosong (`0`), stok aman (`> 80`) tanpa warna. Legenda warna tampil di atas tabel, warna yang sama dipakai di tabel/ form/ export Intra Barang, dan KPI menghitung jumlah sel menipis/kritis sesuai cakupan filter depo.
- Tombol **Kirim WA** (gambar tabel dikirim ke WhatsApp), **PNG**, dan **Excel** (memakai helper export yang sama dengan menu laporan lain).

### Menu Intra Barang
- **Satu sheet, dua blok asli:** seluruh form Intra Barang memakai **FORM INTRA LPM** (`gid=762359207`) dengan **dua blok** saja:
  - Blok 1: header baris 5, sel rute **D7/E7**, data baris 8–21, TOTAL 36.
  - Blok 2: header baris 39, sel rute **D41/E41**, data baris 42–58, TOTAL 76.
  - **Rute otomatis mengikuti pilihan depo:** saat Asal/Tujuan diubah di menu Intra Barang, frontend memanggil `sinkronRuteIntraBarang(payload)` (khusus ASS) yang menulis rute terpilih ke sel D/E kedua blok tanpa menambah blok/rute baru. Blok 1 berisi arah kanonik pertama dan blok 2 arah sebaliknya: bila pasangan memuat `LPM`, blok 1 = `depo lain → LPM` dan blok 2 = `LPM → depo lain`; selain itu blok 1 = depo berawalan alfabetis lebih kecil → lebih besar, blok 2 = arah sebaliknya. Contoh: pilih `BNJ → LPM` → D7/E7 = `BNJ → LPM`, D41/E41 = `LPM → BNJ`; pilih `PSP → TJM` → D7/E7 = `PSP → TJM`, D41/E41 = `TJM → PSP`.
  - **Tanpa blok tambahan:** sheet lama `FORM INTRA MDT` (`gid=1816502299`) dan `FORM INTRA MDS` (`gid=1908357985`) tidak lagi dibaca/dimigrasi. Blok tambahan lama di FORM INTRA LPM (mis. sisa migrasi baris 80–146) dihapus otomatis saat menu dimuat bila baris datanya kosong. Fungsi manual: `rapikanFormIntraLpm()` / alias `konsolidasiFormIntraKeLpm()`. Sel `C4` yang masih merujuk `FORM INTRA ...` diperbaiki otomatis menjadi `=NOW()`.
  - **Semua pasangan depo dapat disimpan:** dropdown Asal/Tujuan memuat semua 15 depo STOK REGION (Tujuan = semua depo selain Asal); tidak ada batasan 6 rute lagi. `simpanIntraBarang` memvalidasi depo berasal dari STOK REGION dan Asal ≠ Tujuan, menerapkan rute ke D/E kedua blok, lalu menulis data ke blok sesuai arah rute (blok 1 atau blok 2).
- Rentang baris tiap blok dideteksi dari baris header `KODE BRG`/`ASAL`/`TUJUAN` dan formula `SUM` pada baris `TOTAL` (bukan dari warna kuning baris tersembunyi), sehingga tetap akurat bila template berubah. Backend juga mengirim `formBlocks` (posisi & kapasitas tiap blok) agar frontend dapat memetakan rute baru ke blok yang tepat sebelum sinkron selesai.
- **Tampilan:** KPI (Total Pengiriman, Total QTY, Rute Aktif, Barang Terdaftar [hanya produk stok > 0]), filter **pencarian** dan **Rute / Form**, tabel `intraBarangTable` (TANGGAL, FORM, ASAL, TUJUAN, KODE BRG, NAMA BRG, STOK ASAL, STOK TUJUAN, QTY, KETERANGAN 1, KETERANGAN 2) + footer TOTAL QTY, serta tombol **Kirim WA**, **PNG**, **Excel**. Sel stok pada form input, tabel, dan export memakai warna stok menipis (kuning) / kritis (merah) yang sama dengan Menu Stok Gudang. **Produk dengan stok 0 di semua depo tidak ditampilkan** di daftar pilihan Kode Brg, KPI Barang Terdaftar, maupun validasi form/simpan (`simpanIntraBarang` menolak kode dengan stok kosong di semua depo).
- **Unduhan mengikuti form template** (`FORM INTRA LPM`) berdasarkan data yang sedang tampil (setelah filter):
  - **PNG / Kirim WA:** gambar per rute berisi judul sheet, `Tanggal / Asal / Tujuan`, header template (`KODE BRG`, `NAMA BRG`, `STOCK AS IS` [ASAL, TUJUAN], `INTRA` [QTY], `KETERANGAN` [KETERANGAN 1, KETERANGAN 2]), baris rute, kolom kode & QTY kuning, data, dan baris `TOTAL`.
  - **Excel:** **1 sheet** `FORM INTRA LPM` yang **padat tanpa baris kosong**. Hanya blok rute yang sedang tampil (setelah filter Rute/Form & pencarian) dan memiliki data yang diekspor, diurutkan berdasarkan baris header; tiap blok berisi header 3 baris (Tanggal di baris 4), sel **Asal/Tujuan terisi otomatis** dari rute blok, baris data langsung di bawah header, lalu `TOTAL` tepat setelah data terakhir (2 baris kosong antar blok). Sel header digabung, `KODE BRG` & `QTY` kuning. **Header & baris rute diberi warna biru muda `#B4C6E7`, teks tebal, dan rata tengah** (kolom NAMA BRG rata kiri); sel stok mengikuti warna menipis/kritis/kosong dan baris `TOTAL` abu-abu. Styling Excel memakai `xlsx-js-style` (dimuat setelah SheetJS; bila gagal dimuat, unduhan tetap jalan dengan SheetJS tanpa styling).
- **Input hanya untuk ASS** (Manager/Admin hanya melihat; form input disembunyikan dan backend menolak):
  - Pilih **Asal** lalu **Tujuan**: kedua dropdown bersumber dari **semua depo** pada STOK REGION (15 depo, opsi Tujuan = semua depo selain Asal). Stok Asal/Tujuan pada baris barang mengikuti pilihan depo tersebut. Rute apa pun dapat disimpan selama Asal ≠ Tujuan; sel D7/E7 & D41/E41 di sheet otomatis mengikuti pilihan depo (debounce ±350 ms saat dropdown berubah). Tanggal form mengikuti `C4` (`=NOW()`) di sheet dan tidak ditimpa saat simpan.
  - Tambah beberapa baris barang sekaligus (maks. 40 baris per pengiriman). **Kode Brg** diisi/dipilih dari daftar STOK REGION; **Nama Brg**, **Stok Asal**, dan **Stok Tujuan** terisi otomatis (stok diambil dari kolom depo di STOK REGION).
  - **Keterangan 1** dipilih dari opsi: `BARANG OOS`, `PEMERATAAN STOCK`, `BARANG NEAR ED`, `PERMINTAAN PARETO / PUSH OMSET`, `STOCK MENIPIS`, `LAIN LAIN`; **Keterangan 2** bebas (maks. 120 karakter).
  - Baris kosong diabaikan. Semua baris valid disimpan sekaligus ke blok sesuai arah rute; **hanya kolom input B (Kode Brg), F (QTY), G (Keterangan 1), H (Keterangan 2)** yang ditulis, kolom C/D/E (Nama Brg & Stock As Is formula) tidak disentuh. Jika ruang baris di blok tidak cukup, simpan ditolak dengan pesan sisa baris dan rute blok tidak diubah. Penyimpanan memakai `LockService`, membersihkan blok tambahan kosong, dan menerapkan rute setelah lock.

## Optimasi Loading Menu Laporan

Pembukaan menu di grup **LAPORAN** (Laporan Salesman, Plan Loyalti 15jt UP/DOWN, Monitoring Loyalti, Login Salesman, Analisa Harian) dibuat lebih cepat dengan dua lapis optimasi:

- **Backend (`Code.gs`):**
  - **CacheService chunked + gzip** (TTL ±60 detik) untuk data Laporan Salesman, laporan Loyalti, Analisa Harian, dan peta rayon (TTL ±15 menit). Payload besar dipecah otomatis per ±90 KB (setelah gzip) atau ±20 KB (tanpa gzip) sehingga aman dari batas ukuran CacheService.
  - **Invalidasi berbasis generasi** di ScriptProperties: setiap fungsi tulis (submit/validasi/tolak/edit laporan, simpan/validasi/tolak Plan Loyalti, reset otomatis, rebuild KONSEP) menaikkan generasi grup terkait (`laporan`, `loyalti`, `analisa`), sehingga cache lama langsung diabaikan dan data terbaru selalu dibaca ulang.
  - **Cache spreadsheet/sheet per eksekusi** (`laporanOpenSpreadsheet_`, `laporanGetSheetByGid_`) agar `openById()` dan `getSheets()` tidak dipanggil berulang dalam satu permintaan.
  - **Pembacaan rentang kolom terbatas** (`readLoyaltiSource_`, `resolveLoyaltiDepoByKode_`) dan jalur cepat header di `ensureLaporanSalesmanLayout_` (baca seluruh sheet hanya saat migrasi layout lama).
  - Parameter opsional **`forceRefresh`**: `getLaporanSalesmanData(forceRefresh)`, `getLoyaltiReportData(reportType, forceRefresh)`, `getAnalisaHarianData(filters, forceRefresh)`. Tombol **Refresh** selalu mengirim `true` sehingga melewati cache.
- **Frontend (`index.html`):**
  - **Stale-while-revalidate**: saat membuka ulang menu yang datanya sudah ada di memori/localStorage (Laporan Salesman) atau cache in-memory (Loyalti, Analisa Harian), data lama langsung ditampilkan tanpa loader, lalu data segar diambil di belakang dan menggantikan tampilan bila berhasil.
  - **Loader hanya tampil** saat pertama kali membuka menu (belum ada cache) atau saat pengguna menekan tombol Refresh.
  - **Request sequencing**: respons lama yang datang terlambat diabaikan sehingga tidak menimpa data terbaru; logout membersihkan cache in-memory dan localStorage laporan.
  - Cache browser tidak pernah menahan data lama secara permanen: Loyalti tetap tidak memakai cache localStorage, dan Laporan Salesman selalu disegarkan di belakang setelah render instan.

Setelah paste `Code.gs` + `index.html`, lakukan **Save → Deploy → New version**.

## Keamanan

- File ini tidak menyimpan token atau kredensial.
- Login dan validasi dilakukan di backend Apps Script.
- Jangan membagikan akses spreadsheet ke publik. Gunakan akses terbatas sesuai kebutuhan tim.

## Lisensi

Internal PMA. Sesuaikan lisensi bila repo akan dipublikasikan.
