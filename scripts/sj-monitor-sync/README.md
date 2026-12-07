# SJ-Monitor Sheets Sync

Sinkronisasi harian membaca Firestore `surat-jalan-monitor` dan menulis ke Google Spreadsheet khusus sj-monitor. Pola full refresh, meniru `scripts/bul-monitor-sync/`.

Spec desain: `docs/superpowers/specs/2026-07-05-sj-monitor-sheets-sync-design.md`

## Tab yang dikelola

`Surat Jalan`, `Invoice`, `Biaya Tambahan`, `Uang Muka`, `Transaksi`, `Armada`, `Supir`, `Rute`, `Material`, `Tarif Rute`, dan `_sync_log` (append-only, tidak pernah di-clear).

Semua tab bisnis diperbarui mulai baris 2 melalui satu `spreadsheets.batchUpdate` atomik per tab (overwrite nilai baru + kosongkan hanya sisa baris ekspor lama). Header dan kolom di luar lebar ekspor tidak disentuh oleh refresh. Format dipertahankan kecuali numberFormat tanggal/waktu yang belum sesuai pada sel ekspor di `DATE_COLUMNS`. **Jangan edit manual isi tab data** — akan tertimpa; taruh catatan/analisis di tab terpisah buatan sendiri.

## Perilaku penting

- Hanya data aktif (`isActive !== false && !deletedAt`), tanpa jendela tanggal.
- Invoice: koleksi `invoice` + legacy `invoices` di-merge per id dokumen, versi terbaru menang (meniru aplikasi). Invoice berbeda dengan `noInvoice` sama tetap tampil semua.
- Kolom `Nomor SI` di tab Surat Jalan berasal dari `suratJalanIds` invoice aktif (bukan salinan `sj.invoiceNo`, yang ditulis terpisah dan bisa basi). SJ di lebih dari satu invoice menampilkan semua nomor, dipisah koma. Pada tab lama, kolom disisipkan otomatis sekali saat sync pertama.
- `tanggalSJ` fallback dari field legacy (`tglSJ`/`tgl_sj`/`tanggal`/`date`).
- Semua string di-escape terhadap formula injection (prefix `'` untuk `=`, `+`, `-`, `@`).
- Firestore hanya dibaca — aman untuk kuota Spark plan.
- Refresh tidak memakai append/`INSERT_ROWS`. Grid hanya diperbesar bila data baru benar-benar membutuhkan ruang, dalam batch yang sama; sync berulang tidak menambah baris tanpa kebutuhan.
- Sebelum setiap refresh, kapasitas dihitung dari `rowCount × columnCount` seluruh tab workbook, termasuk tab yang tidak dikelola. Jika proyeksi melebihi 10 juta sel, refresh ditolak sebelum menulis. Tidak ada penghapusan/pengecilan grid otomatis.
- Jika Sheets menolak batch, nilai lama dan ukuran grid tab tersebut tetap utuh. Atomisitas berlaku per tab, bukan seluruh run; tab yang sudah sukses sebelumnya tetap diperbarui.
- Sisa ekspor lama ditentukan dari nilai/formula di kolom ekspor mulai baris 2. Rentang kosong setelah sisa tersebut tidak dibersihkan. Tab data memang khusus ekspor, bukan tempat catatan manual.
- Nilai memakai tipe eksplisit (`numberValue`, `boolValue`, `stringValue`). Hanya kolom tanggal/waktu yang ditetapkan dalam schema dikonversi dari format Indonesia menjadi serial tanggal Sheets (epoch 1899-12-30, pecahan hari untuk waktu WIB). Nomor SJ/invoice dan teks tetap string, termasuk nol di depan, dan tidak dievaluasi sebagai formula. Nilai tanggal kosong tetap kosong; tanggal tidak valid tetap teks. Prefix apostrof pelindung dari row builder dilepas saat menulis string bertipe eksplisit. Untuk baris ekspor baru, numberFormat kolom schema tanggal/waktu dibaca per sel. Sel yang belum sesuai diberi DATE `dd/mm/yyyy` atau DATE_TIME `dd/mm/yyyy hh:mm:ss` dalam batch yang sama. Format kustom DATE/DATE_TIME yang sesuai tetap dipertahankan; DATE_TIME pada kolom tanggal juga dipertahankan, tetapi DATE saja pada kolom timestamp dilengkapi DATE_TIME. Header, sisa baris ekspor lama, dan properti format lain tidak diubah. Lihat [review tipe tanggal](date-type-review.md) untuk batas validasi locale/format dan kapasitas.
- `_sync_log` tetap append-only melalui jalur terpisah; perubahan refresh tidak mengubah perilaku log.

## Mode run

Dry run (baca saja, tanpa menulis Sheets):

```bash
DRY_RUN=true FIREBASE_PROJECT_ID=surat-jalan-monitor GOOGLE_SPREADSHEET_ID=<ID> npm start
```

Sync nyata:

```bash
FIREBASE_PROJECT_ID=surat-jalan-monitor GOOGLE_SPREADSHEET_ID=<ID> npm start
```

Auth memakai Application Default Credentials — di GitHub Actions di-set oleh `google-github-actions/auth@v2` (WIF); lokal bisa via `gcloud auth application-default login`.

## Validasi lokal

```bash
npm test
node --check index.js
```

Tes refresh memakai mock in-memory tanpa akses Google/Firestore: penolakan batch, kapasitas seluruh workbook, pengulangan 4.473 baris di grid 10.000 baris, pertumbuhan grid atomik, seluruh 10 tab, dataset kosong, dan perlindungan header/format. Jangan menjalankan `npm start` untuk validasi perbaikan di spreadsheet produksi.

GitHub Actions (`.github/workflows/sj-monitor-sync.yml`) menjalankan `npm test` sebelum sync nyata. Jadwal: 00:00 WIB setiap hari; manual dispatch tersedia dengan opsi `dry_run`.

## Setup satu kali (manual)

1. Buat Google Spreadsheet baru, catat ID-nya.
2. Share spreadsheet ke email service account (yang sama dengan BUL sync) sebagai **Editor**.
3. Grant akses baca Firestore ke service account di project sj-monitor:
   ```bash
   gcloud projects add-iam-policy-binding surat-jalan-monitor \
     --member="serviceAccount:<SA_EMAIL>" --role="roles/datastore.viewer"
   ```
4. Tambah GitHub secrets: `SJ_MONITOR_FIREBASE_PROJECT_ID` dan `SJ_MONITOR_SPREADSHEET_ID`.
5. Jalankan workflow manual dengan `dry_run=true` untuk verifikasi, lalu run nyata.
