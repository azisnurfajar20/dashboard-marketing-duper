# CRUD marketing — data tetap di Google Sheets

## Pembagian penyimpanan

- **Google Sheets:** seluruh data sekolah, PIC, tier sekolah/tahun, dan riwayat kunjungan. Tambah, edit, dan hapus dari dashboard langsung menulis spreadsheet yang sama.
- **Supabase:** akun/login custom, sesi, serta pembatasan percobaan login/pengaturan akun saja. Bukan Supabase Auth; akun tetap `marketing_users`.
- **Tidak ada RPC, tabel, atau migrasi CRUD Supabase yang dibutuhkan. Jangan menjalankan `supabase/crud.sql`.** File tersebut adalah rancangan lama yang tidak dipakai oleh model Google-only.
- Penjagaan penulisan dan tanda terima permintaan berada di spreadsheet sumber, bukan Supabase atau layanan baru. State kontrol memakai metadata teknis berukuran tetap; riwayat hasil memakai satu lembar teknis tersembunyi. Pembacaan tidak membuat lembar atau metadata. Lembar teknis baru disiapkan bersama penyimpanan pertama, bukan sebagai data sekolah/PIC tambahan.

> Model Google-only adalah revisi setelah klarifikasi pemilik. Hasil tes rancangan lama bukan bukti revisi ini; status source, pengujian, dan verifikasi live terbaru dicatat di `docs/VERIFICATION-CRUD.md`.

## Mengaktifkan dan menjalankan

1. Pertahankan konfigurasi akun/login Supabase yang sudah bekerja. `supabase/setup.sql` hanya berkaitan dengan autentikasi; jangan mereset akun atau mengganti secret.
2. Pastikan service account Google mempunyai **Editor pada file spreadsheet** untuk menulis. Viewer tetap dapat membaca. Bukan Google Cloud Project Editor, dan file tidak perlu dijadikan publik.
3. Gunakan konfigurasi backend berikut pada environment yang dituju:

   ```dotenv
   STORAGE_BACKEND=supabase
   DATA_MODE=sheets
   SHEETS_WRITE_ENABLED=true
   ```

   `STORAGE_BACKEND` memilih penyimpanan autentikasi, bukan tujuan penyimpanan marketing. Tetap pakai spreadsheet, kredensial, `SESSION_SECRET`, dan `APP_ORIGIN` yang sudah benar. Tidak ada secret dengan awalan `VITE_`.
4. Build (`npm run build`) lalu mulai ulang server melalui terminal/launcher pemilik. Jangan menjalankan instance kedua pada port yang sama. Vercel memerlukan kode dan environment yang sesuai; perubahan lokal tidak otomatis merilis produksi.
5. Login sebagai pengguna approved lalu periksa Status data. Semua role approved (admin, coordinator, marketing) boleh mengelola. Anonim dan demo tidak boleh menulis.

Untuk baca-saja, set `SHEETS_WRITE_ENABLED=false` lalu restart/redeploy. Tidak ada syarat SQL CRUD untuk membaca sumber Google. Menonaktifkan flag tidak membatalkan data yang sudah disimpan.

## Penggunaan

| Data | Lokasi |
| --- | --- |
| Sekolah | Data sekolah dan detail sekolah |
| PIC | Detail sekolah |
| Tier | Tier sekolah atau detail sekolah |
| Kunjungan | Riwayat kunjungan atau detail sekolah |

- Form **Tambah sekolah** langsung mengisi ID berikutnya dari nomor terbesar pada seluruh data sekolah yang dimuat, bukan jumlah baris atau hasil filter. Awalan dan nol depan dipertahankan (misalnya `SCH0188` → `SCH0189`). ID ini saran, bukan reservasi; revisi dan duplikasi tetap dicek server saat menyimpan. Membatalkan form tidak menghabiskan nomor.
- **Marketing Penanggung Jawab** berupa dropdown dari nilai unik pada kolom penanggung jawab di Google Sheets, bukan daftar akun Supabase. Pilihan mengikuti data sumber saat dimuat ulang; nilai saat edit tetap dipertahankan.
- ID literal dan tidak bisa diganti melalui edit. ID baru yang sengaja dikosongkan tetap memakai fallback stabil berdasarkan identitas permintaan.
- Referensi memakai ID Sekolah persis, bukan kecocokan nama. Tier beridentitas pasangan ID sekolah/tahun; pemindahan pasangan memerlukan buat/hapus eksplisit.
- Tahun tier harus sudah memiliki kolom `Tier YYYY`; versi ini tidak membuat kolom tahun otomatis.
- Edit hanya mengirim field yang berubah. Tidak ada perubahan berarti tidak ada permintaan tulis.
- Hapus memerlukan konfirmasi; sekolah dengan PIC/tier bermakna/kunjungan terkait tidak dihapus beserta dependensinya diam-diam.
- Tanggal harus valid `YYYY-MM-DD`; WhatsApp disimpan sebagai teks. Formula/kolom tambahan yang bukan target dipertahankan. ID ganda, header ambigu atau formula pada target ditolak, bukan diperbaiki otomatis.

## Konflik, pengulangan, dan gangguan

Form membekukan revisi sumber dan identitas permintaan. Server memeriksa Google kembali dan mengoordinasikan penulisan antar-instance memakai kontrol di spreadsheet yang sama. Tanda terima dan perubahan bisnis disimpan dalam satu batch Google, bukan dua penyimpanan berbeda.

- `SOURCE_CHANGED`: belum ada perubahan bisnis dari permintaan itu. Draf dipertahankan; batalkan dan muat versi baru secara eksplisit.
- `DEPENDENT_RECORDS`: bereskan dependensi sebelum menghapus sekolah.
- `SOURCE_BUSY` / kontrol terkunci: tunggu dan muat ulang. Jangan mengambil alih lock atau menghapus state teknis secara manual.
- `WRITE_UNCERTAIN`: jangan mengulang dengan ID baru. Periksa hasil sumber dan tanda terima; timeout bukan bukti bahwa Google belum menerapkan perubahan.
- Tulis berhasil tetapi refresh gagal: pertahankan status berhasil dan muat sumber kembali, bukan menulis ulang.

Koordinasi ini untuk instance dashboard yang mengikuti protokol. **Ini bukan CAS isi spreadsheet terhadap manusia yang mengedit/sort/memindahkan baris langsung.** Hindari perubahan struktur atau sort manual saat dashboard menyimpan. Jangan menghapus/mengubah metadata atau lembar teknis untuk mengakali blokir.

### Rekonsiliasi operator

Nonaktifkan tulis pada seluruh instance, pastikan request lama berakhir, simpan mutation ID dan draf, lalu cocokkan hasil sumber/riwayat versi dan tanda terima secara privat. Koreksi state hanya setelah hasil terbukti dan pemilik mengizinkan tindakan administratif. Tidak ada unlock otomatis hanya karena waktu berlalu. Jangan membagikan key, cookie atau password.

## Pengujian

```bash
npm test
npm run build
npx playwright test -c playwright.records.config.mjs
```

Suite CRUD memakai port3120, marker khusus, akun/workbook fiktif, Chrome terpasang, dan menolak server reuse. Akun/browser umum dipisah. Jangan mengarahkan tes mutasi ke sumber operasional. Pengujian fixture tidak membuktikan izin Editor atau bahwa mutasi real sudah dijalankan. Pengujian tulis pada baris nyata memerlukan izin terpisah.

## Kontrak API

`POST /api/records/:entity/:action`, entity `schools|pics|tiers|visits`, action `create|update|delete`. Body `{ id?, values?, expectedRevision, mutationId }`; update parsial, ID immutable, UUID permintaan dan revisi wajib valid. Sesi menyediakan `canManageData`, snapshot menyediakan `status.revision`. Origin, autentikasi approved, flag, validasi sumber, dan limit request tetap diberlakukan. Browser tidak menerima key Google atau Supabase.
