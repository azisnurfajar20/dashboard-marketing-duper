# Vercel: memperbaiki kredensial Google service account

## Error yang ditangani

```text
Google service-account credentials are missing or invalid.
Use a private service_account JSON file.
```

Backend lama hanya membaca `GOOGLE_SERVICE_ACCOUNT_FILE`. Path Windows di laptop tidak menyediakan berkas tersebut di runtime Vercel. Log ini menunjukkan kegagalan membaca atau memvalidasi kredensial saat startup; log saja belum membedakan file hilang, isi JSON salah, atau key invalid.

Kode sekarang mendukung **`GOOGLE_SERVICE_ACCOUNT_JSON`**, berisi teks JSON lengkap sebagai secret server-side. JSON divalidasi dan diteruskan ke GoogleAuth di memori, tanpa menulis key ke disk, `public`, `src`, atau `dist`. Scope tetap `spreadsheets.readonly` dan pembacaan tetap empat tab yang telah ditetapkan.

## Pengaturan di Vercel

Lakukan pada proyek yang memakai domain `dashboard-marketing-duper.vercel.app`:

1. Buka **Settings → Environment Variables**.
2. Tambahkan variabel bernama persis:

   ```text
   GOOGLE_SERVICE_ACCOUNT_JSON
   ```

3. Nilainya adalah **seluruh isi file JSON service account yang valid**, bukan nama file, bukan path Windows, bukan URL spreadsheet, dan bukan potongan `private_key` saja.
4. Buka file JSON secara lokal; salin langsung ke form Vercel. Jangan menempelkan isinya ke chat, GitHub, source code, atau dokumen panduan.
5. Tandai sebagai secret/sensitive bila tersedia, dan pilih environment yang dipakai deployment tersebut, khususnya **Production**. Bila Preview memerlukan akses, konfigurasi Preview juga secara terpisah.
6. Hapus nilai `GOOGLE_SERVICE_ACCOUNT_FILE` yang menunjuk ke laptop dari environment Vercel. JSON nonkosong di kode baru memang diutamakan, tetapi membiarkan path laptop akan membingungkan pemeriksaan berikutnya.
7. Pertahankan `DATA_MODE=sheets`, `GOOGLE_SPREADSHEET_ID`, dan secret sesi yang sudah ada. `APP_ORIGIN` harus cocok dengan origin HTTPS domain dashboard yang dipakai, tanpa path tambahan.
8. **Deploy kode perbaikan ini terlebih dahulu**, lalu lakukan deployment baru dengan environment yang benar. Menambah variabel baru tidak memperbaiki kode lama yang belum mendukungnya.

Jangan membuat variabel `VITE_GOOGLE_SERVICE_ACCOUNT_JSON`: variabel frontend bukan tempat penyimpanan private key. Jangan mengubah spreadsheet menjadi publik atau menghapus autentikasi dashboard untuk melewati error ini.

## Kompatibilitas lokal

- Konfigurasi laptop yang menggunakan `GOOGLE_SERVICE_ACCOUNT_FILE` tetap didukung.
- `GOOGLE_SERVICE_ACCOUNT_JSON` kosong berarti gunakan file privat seperti sebelumnya.
- Bila JSON diisi, JSON mempunyai prioritas. JSON rusak ditolak; tidak ada fallback diam-diam ke file lain atau mode demo.
- Kredensial harus bertipe `service_account`, memakai key RSA minimal 2048 bit, dan endpoint/universe Google yang didukung. Error tidak menyertakan isi key, JSON mentah, atau secret lainnya.

## Verifikasi perbaikan lokal

- Tes backend terpilih setelah review: **58 lulus**, termasuk JSON baru, file lokal lama, autentikasi, akun, sesi, loader Google, serta penolakan key RSA terlalu pendek dan non-RSA. Assertion kebocoran PEM juga diperkuat untuk bentuk JSON-escaped.
- Key lokal yang sudah ada berhasil membaca keempat tab Google Sheets melalui jalur kredensial JSON, memakai scope read-only. Key dan `.env` lokal tidak berubah.
- Build frontend berhasil.
- Checkpoint suite penuh sebelum dua tambahan kasus weak-RSA/non-RSA: **111 tes, 107 lulus, 4 gagal**. Empat kegagalan locator frontend yang sama sudah teramati sebelum perubahan (baseline 98 tes: 94 lulus, 4 gagal); tidak ada nama kegagalan baru. Dua kasus tambahan telah diverifikasi dalam suite backend 58 tes di atas, bukan melalui pengulangan suite penuh. Jangan menyatakan seluruh suite hijau.
- Review independen jalur inisialisasi kredensial: **lulus**, tanpa temuan keamanan atau logic error pada kode produksi yang diperiksa. Review ini tidak membuktikan deployment Vercel sudah sehat.
- Verifikasi di atas dilakukan secara lokal. Keberhasilan commit/push bukan bukti runtime Vercel sudah sehat; pengaturan secret dan penyimpanan pada Vercel tetap memerlukan akses akun pemilik serta verifikasi deployment yang sebenarnya.

## Batas cakupan — bukan pernyataan deployment sudah selesai

Perbaikan ini khusus jalur kredensial Google. Backend masih menggunakan penyimpanan file untuk akun, sesi, dan cache, serta pola sinkronisasi berbasis proses. Fitur-fitur tersebut memerlukan penyesuaian tersendiri untuk penyimpanan persisten dan lifecycle Vercel. Jangan menganggap menaruh file ke `/tmp` menjamin akun atau sesi persisten lintas instance/redeployment.

Keberhasilan tes fixture atau pembacaan Google dari laptop tidak membuktikan Vercel sudah berjalan. Setelah deployment yang benar, verifikasi `/api/health`, `/api/auth/session`, login yang sah, lalu koneksi dan data Google Sheets. Jangan mencetak atau mengirim password, cookie, token, key, atau hash akun saat melakukan verifikasi.
