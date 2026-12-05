# Dashboard Engine PMA

Dashboard operasional dan laporan penjualan PMA berbasis **Google Apps Script** + **HTML Service**.

Repo ini berisi source code aplikasi:

- `Code.gs` — backend Google Apps Script (login, omset, monitoring, laporan salesman, pengajuan, loyalti).
- `index.html` — frontend dashboard (Bootstrap 5, Font Awesome, Chart/Table export).
- `appsscript.json` — manifest project Apps Script.

## Fitur Utama

- Login salesman / ASS / admin dengan pencatatan presensi otomatis.
- Omset realtime dan monitoring by toko.
- Laporan salesman (input EC & omset per brand, rekap per ASS, edit baris).
- Program & kompetisi: Heroes Nabati, Heroes Nextar, GTM Wafer 2K, GTM Nextar, Scorecard, Kompetisi.
- Menu pengajuan: absensi, BS & CN, NOO, inactive toko.
- **Kategori Laporan baru:**
  1. Laporan Sore
  2. Plan Loyalti 15jt UP
  3. Plan Loyalti 15jt Down
  4. Monitoring Loyalti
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

## Menghubungkan Laporan Loyalti

Tiga halaman loyalti sudah siap secara tampilan. Agar datanya muncul, isi konfigurasi berikut di `Code.gs`:

```js
var LOYALTI_DATA_SOURCES = {
  planUp: {
    ssId: "ID_SPREADSHEET_PLAN_UP",
    gid: "GID_SHEET_PLAN_UP",
    headerRow: 1
  },
  planDown: {
    ssId: "ID_SPREADSHEET_PLAN_DOWN",
    gid: "GID_SHEET_PLAN_DOWN",
    headerRow: 1
  },
  monitoring: {
    ssId: "ID_SPREADSHEET_MONITORING",
    gid: "GID_SHEET_MONITORING",
    headerRow: 1
  }
};
```

- `ssId` — ID spreadsheet sumber.
- `gid` — GID sheet (angka di URL `#gid=...`).
- `headerRow` — baris header (1-based).

Selama konfigurasi masih kosong, halaman akan menampilkan status **Belum Terhubung** tanpa membuat aplikasi error.

## Laporan Sore

Halaman **Laporan Sore** membaca data dari spreadsheet **Laporan Salesman** yang sudah ada. Data difilter berdasarkan:

- tanggal (default hari ini),
- depo,
- kata kunci pencarian,
- hak akses user (salesman / ASS / admin).

## Keamanan

- File ini tidak menyimpan token atau kredensial.
- Login dan validasi dilakukan di backend Apps Script.
- Jangan membagikan akses spreadsheet ke publik. Gunakan akses terbatas sesuai kebutuhan tim.

## Lisensi

Internal PMA. Sesuaikan lisensi bila repo akan dipublikasikan.
