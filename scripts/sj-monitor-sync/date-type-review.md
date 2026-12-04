# Review tipe tanggal — PR #96

## Perbandingan kode

| Kolom | Builder | Lama (`USER_ENTERED`) | PR awal d3aeea8 | Revisi |
| --- | --- | --- | --- | --- |
| Surat Jalan: Tanggal SJ (A), Tanggal Terkirim (B) | `toDateStr`, `dd/mm/yyyy`, kalender WIB | Sheets mencoba parsing sesuai locale/format tujuan | `stringValue`, pasti teks | `numberValue`, serial tanggal |
| Invoice: Tanggal Invoice (B) | `toDateStr`, `dd/mm/yyyy`, kalender WIB | Sheets mencoba parsing sesuai locale/format tujuan | `stringValue`, pasti teks | `numberValue`, serial tanggal |
| Waktu Sync: SJ (P), Invoice (H), Biaya (G), UM (F), Transaksi (H) | `toWIBString`, `d/m/yyyy, HH.mm.ss` | Parsing tergantung locale; timestamp dengan titik belum tentu dikenali | `stringValue`, pasti teks | `numberValue`, serial + pecahan hari |

Kolom tanggal lain pada Biaya, Uang Muka, Transaksi, dan Tarif Rute memakai aturan schema yang sama. `_sync_log` tidak lewat refresh dan tidak diubah. Parser tidak memakai `Date.parse` untuk string lokal. Waktu builder sudah WIB; aritmetika UTC hanya menghitung serial kalender, tanpa menggeser zona waktu lagi.

Tanggal Sheets disimpan sebagai angka serial, bukan tipe JSON khusus tanggal. Penulisan nilai tetap memakai mask `userEnteredValue`. Revisi lanjutan membaca numberFormat per sel pada kolom `DATE_COLUMNS` untuk baris ekspor baru (mulai baris 2). Sel tanpa format yang sesuai diberi DATE `dd/mm/yyyy` atau DATE_TIME `dd/mm/yyyy hh:mm:ss` memakai repeatCell dengan mask hanya `userEnteredFormat.numberFormat`, dalam batch atomik yang sama. Format kustom DATE atau DATE_TIME pada kolom tanggal dipertahankan; kolom timestamp membutuhkan DATE_TIME agar jam tampil. Sel baru di luar grid lama juga mendapat format. Header, kolom lain, tail lama yang hanya dibersihkan nilainya, serta font/border/warna tidak diubah.

Nomor `000123`/`000045` tetap `stringValue`, bukan angka. Teks seperti `=1+1` tetap string literal, tidak pernah `formulaValue`. Tanggal tidak valid tidak dinormalisasi diam-diam; tetap teks, dan nilai kosong tetap kosong.

## Temuan lanjutan dan regresi format

User melaporkan pemeriksaan baca saja: workbook tujuan mengalokasikan 7.869.160 sel (di bawah guard 10 juta), A/B Surat Jalan sudah DATE, tetapi P Surat Jalan, H Invoice dan H Transaksi belum berformat waktu. User juga melaporkan uji nyata di file terpisah: serial ditampilkan sebagai angka pada format General. Ini bukti yang diberikan user, bukan hasil akses produksi oleh agen.

Mock tambahan memodelkan pembacaan format per sel serta penerapan format atomik. Tes memeriksa format default dan render lokal `28/02/2026`/`05/07/2026 00:30:15` tanpa setup manual, pemeliharaan format kustom campuran, baris baru di grid yang tumbuh, timestamp kosong, kolom lain/header/tail yang tidak disentuh, penolakan batch yang mempertahankan nilai+format, serta sync ulang tanpa format ulang atau penambahan baris. Filter Februari lokal tetap memilih dua invoice dan total 50. Renderer lokal bukan mesin tampilan/formula Google Sheets.

## Bukti lokal dan pengujian yang belum dilakukan

Tes mock mencakup serial tanggal SJ/terkirim/invoice, pecahan timestamp WIB, pergantian tanggal pada UTC→WIB, tahun kabisat, tanggal/jam tidak valid, seluruh kolom schema, ID bernol depan, dan teks menyerupai formula. Fixture tanggal 31 Januari, 1 Februari, 28 Februari, 1 Maret 2026 menghasilkan serial 46053, 46054, 46081, 46082. Filter rentang Februari lokal memilih dua invoice fiktif dan rekap lokal menghasilkan 50.

**Pengujian langsung oleh agen pada Google Sheets uji belum dilakukan.** Tidak ada koneksi GCP siap pakai atau ID workbook uji, dan file ADC yang diinjeksi kosong (tidak berisi field kredensial). Tidak ada akses ke spreadsheet utama. Tes lokal bukan bukti parser USER_ENTERED lama, mesin formula Sheets, atau filter UI menghasilkan hasil identik.

Untuk verifikasi lanjutan pada workbook uji terpisah: gunakan data fiktif di atas pada tab lama/new, samakan locale (uji `id_ID` dan locale tujuan yang terkonfirmasi) dan format tanggal yang relevan. Tulis tab lama dengan USER_ENTERED, tab baru dengan helper revisi. Periksa `userEnteredValue`, `effectiveValue`, dan numberFormat melalui API; uji filter tanggal >= 1 Februari dan < 1 Maret serta SUMIFS dengan batas DATE yang sama. Periksa timestamp termasuk 00:30:15 WIB, ID nol depan, dan teks formula. Ulangi pada sel General untuk memverifikasi revisi menerapkan format default tanpa setup manual dan bahwa format kustom tetap utuh. Jangan menyatakan setara sebelum pemeriksaan ini dilakukan. Locale tujuan belum diketahui dan tidak dibaca dari produksi.

## Mengapa guard 10 juta, sedangkan log menyebut 20 juta?

`MAX_WORKBOOK_CELLS = 10_000_000` pada PR awal adalah guard konservatif berdasarkan batas umum/historis Google Sheets, bukan hasil penemuan kapasitas workbook tujuan. Rujukan publik untuk batas file: https://support.google.com/drive/answer/37603 . Dokumentasi tersebut tidak dapat diambil ulang dari lingkungan ini (proxy 403), jadi batas dokumentasi terkini belum terverifikasi.

Angka 20 juta yang dilaporkan user dari log tujuan adalah indikasi batas yang ditegakkan server pada operasi tersebut, bukan bukti bahwa workbook berisi 20 juta sel, dan bukan kuota jumlah baris/API. Mengapa server itu memberi 20 juta belum terkonfirmasi; tidak ada bukti untuk menyimpulkan rollout, jenis akun, atau pengecualian workbook. Pengambilan log run #155 juga gagal karena endpoint arsip log ditolak (403). Jangan mengganti angka berdasarkan dugaan.

Guard 10 juta tetap tidak berubah. Konsekuensinya: preflight bisa menolak workbook yang sesungguhnya diizinkan server sampai 20 juta, bahkan overwrite tanpa pertumbuhan jika alokasi saat ini >10 juta. Guard ini bukan klaim kapasitas aktual tujuan. Penyesuaian nanti memerlukan bukti batas layanan yang berlaku dan keputusan eksplisit; tidak dilakukan di PR ini. Penolakan preflight tetap mempertahankan data lama.
