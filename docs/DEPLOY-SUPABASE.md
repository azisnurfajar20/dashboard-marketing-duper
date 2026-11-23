# Deploy gratis: Vercel + Supabase

Paket ini mengganti file akun dan sesi lokal dengan database Supabase. Google Sheets tetap menjadi sumber data marketing. Pengguna dashboard memakai tabel `marketing_users`, bukan menu Authentication > Users di Supabase. Hash password scrypt yang sudah dipakai aplikasi tetap dipertahankan.

## 1. Siapkan database

Di project Supabase, buka **SQL Editor > New query**, tempel isi `supabase/setup.sql`, lalu **Run**. Skrip boleh dijalankan ulang dan tidak menghapus akun yang sudah ada. Tabel dan fungsi hanya dapat diakses backend dengan secret key; akses anon/pengguna browser ditutup.

**Model terbaru: Supabase untuk autentikasi saja.** Jangan menjalankan `supabase/crud.sql`; tidak ada tabel/RPC marketing yang dibutuhkan. Seluruh sekolah/PIC/tier/kunjungan serta koordinasi teknis CRUD berada di spreadsheet Google yang sama. Pertahankan `setup.sql`, akun, sesi dan secret yang sudah benar. Panduan aktivasi: `docs/CRUD.md`.

## 2. Terapkan kode

Salin isi paket project ini ke folder project kamu. Pertahankan `.env` dan file privat lokal kamu. Commit/push perubahan kode ke repo GitHub yang terhubung ke Vercel. Jangan commit `.env`, file akun, atau kunci Google/Supabase. File `.env.example` hanya contoh tanpa kunci asli.

## 3. Pengaturan Vercel

Buka Settings > Environment Variables. Isi untuk environment Production:

| Nama | Nilai |
| --- | --- |
| `STORAGE_BACKEND` | `supabase` |
| `SUPABASE_URL` | Project URL, misalnya `https://PROJECT.supabase.co` |
| `SUPABASE_SECRET_KEY` | Secret key backend dari Supabase (`sb_secret_...`), bukan publishable/anon key |
| `DATA_MODE` | `sheets` |
| `NODE_ENV` | `production` |
| `SESSION_SECRET` | Secret acak kuat minimal 32 karakter; gunakan nilai yang sama di seluruh instance |
| `APP_ORIGIN` | Domain produksi lengkap, misalnya `https://dashboard-marketing-offline.vercel.app` |
| `GOOGLE_SPREADSHEET_ID` | ID spreadsheet saja |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Isi JSON service account lengkap; akses Viewer untuk baca-saja atau Editor pada file untuk CRUD |
| `SHEETS_WRITE_ENABLED` | `false` untuk baca-saja; `true` hanya setelah aktivasi CRUD sesuai panduan |

Alternatif key lama: gunakan `SUPABASE_SERVICE_ROLE_KEY` jika dashboard hanya menyediakan service_role JWT. Cukup isi salah satu key backend. Jangan awali nama key dengan `VITE_` dan jangan kirim nilainya ke chat. Project URL dan API keys tersedia melalui dialog Connect / pengaturan API project Supabase, sesuai tampilan dashboard.

Hapus `USERS_FILE`, `SESSION_DIR`, `CACHE_DIR`, dan `GOOGLE_SERVICE_ACCOUNT_FILE` yang menunjuk ke drive `C:` dari pengaturan Vercel. Akun/sesi sudah menggunakan database. Cache otomatis menggunakan folder sementara Vercel. Jangan ubah `.env` produksi lokal sebelum siap; pengaturan Vercel terpisah dari laptop.

Di Build Settings: Build Command `npm run build`, Output Directory `dist`; gunakan Node.js yang memenuhi `package.json` (minimal 22.12). Tidak perlu Start Command untuk Vercel Functions. Lakukan Redeploy setelah kode dan environment tersimpan.

Gunakan domain sesuai `APP_ORIGIN` untuk login. URL preview/acak ditolak jika host tidak cocok; ini perlindungan yang sudah ada pada aplikasi.

## 4. Buat akun dashboard pertama secara privat

Di salinan project pada laptop, jalankan `npm ci`. Buat file `.env` lokal privat (jangan diunggah) atau tambahkan tiga pengaturan berikut ke `.env` yang sudah ada:

```dotenv
STORAGE_BACKEND=supabase
SUPABASE_URL=https://PROJECT.supabase.co
SUPABASE_SECRET_KEY=ISI_KEY_PRIVAT_DI_LAPTOP_SENDIRI
```

Lalu jalankan:

```text
npm run create-user -- --name "Admin Marketing" --email "EMAIL_KAMU" --role admin
```

Ganti `EMAIL_KAMU` dengan email login. Password dimasukkan lewat prompt tersembunyi, minimal 12 karakter. Jangan menulis password di perintah terminal. Script menyimpan hash ke database dan tidak mencetak password/hash. Jika memakai key lama, gunakan `SUPABASE_SERVICE_ROLE_KEY` pada `.env`.

Untuk kembali menjalankan konfigurasi lokal lama, kembalikan `STORAGE_BACKEND=file`. Tidak ada file akun lama yang dihapus oleh perubahan ini. Membuat akun baru di Supabase tidak otomatis memigrasikan seluruh akun lokal.

## Opsional: aktifkan tambah/edit/hapus

Gunakan Supabase yang sudah ada hanya untuk login/sesi; tidak ada SQL CRUD. Beri service account akses Editor pada file spreadsheet, lalu set `SHEETS_WRITE_ENABLED=true` dan redeploy. Semua akun approved boleh mengelola sekolah, PIC, tier, dan kunjungan; demo/anon tidak. Panduan lengkap: `docs/CRUD.md`. Jangan menguji mutasi dengan baris operasional atau akun nyata tanpa izin khusus. Semua perubahan marketing tetap menulis Google Sheets, bukan database Supabase.

## 5. Verifikasi

1. Buka `https://DOMAIN_PRODUKSI/api/health`: seharusnya `{"ok":true}`.
2. Buka dashboard dan login dengan akun yang baru dibuat.
3. Periksa Status data dan koneksi Google Sheets.
4. Coba refresh browser dan login dari browser kedua.
5. Ubah password sendiri; sesi lama seharusnya tidak bisa mengakses data lagi.

Jika tabel masih kosong, halaman login tetap dapat terbuka, tetapi belum ada akun yang bisa masuk. Jika database tidak dapat dihubungi atau SQL belum dipasang, backend menolak akses; tidak ada fallback ke data demo.

## Batasan paket gratis dan pengujian

Supabase Free memiliki kuota dan dapat menjeda project setelah periode aktivitas rendah. Lihat [harga Supabase](https://supabase.com/pricing) dan [penjedaan project gratis](https://supabase.com/docs/guides/platform/free-project-pausing). Vercel Hobby ditujukan untuk penggunaan pribadi nonkomersial; bila dashboard ini dipakai operasional bisnis, paket gratis Vercel bukan pilihan yang sesuai ketentuannya. Lihat [ketentuan Hobby](https://vercel.com/docs/plans/hobby). Integrasi database ini juga dapat dipakai pada hosting Node lain; paket gratis tetap memiliki batas kapasitas.

Di Vercel, data Sheets diperbarui saat ada permintaan data ketika cache berusia minimal lima menit, atau lewat tombol Perbarui data. Tidak mengandalkan timer background pada serverless. Cache hanya sementara, akun dan sesi persisten di Supabase. Saat database tidak tersedia, login gagal tertutup.

Build berhasil. Integrasi diuji pada PostgreSQL lokal melalui PGlite dengan dua instance aplikasi, termasuk SQL ulang, izin akses anon, cookie HTTPS, perubahan akun, pencabutan sesi lama, logout lintas instance, pencegahan sesi hidup kembali, dan pembatasan percobaan login bersama. Belum diuji terhadap project Supabase/Vercel milik kamu karena belum terhubung.

Perintah uji integrasi: `node --test tests/supabase.test.mjs`. Suite backend lama: 57 lulus, satu tes symlink terhalang izin Windows. Suite lengkap juga memerlukan browser Playwright yang belum terpasang di lingkungan pemeriksaan. Tidak ada hasil pengujian browser live yang diklaim.
