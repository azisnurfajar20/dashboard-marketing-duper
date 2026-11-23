# HISTORIS — rancangan koordinasi Supabase yang telah digantikan

Jangan gunakan dokumen ini sebagai bukti model Google-only terbaru.

# Verifikasi fitur CRUD

**Status: implementasi, pengujian lokal/fixture, dan seluruh review akhir selesai. Aktivasi operasional belum dilakukan.** Pemeriksaan pada 22 November 2026 (WIB) menggunakan data fiktif terisolasi, bukan aktivasi/deployment produksi.

## Hasil pada source terakhir

| Pemeriksaan | Hasil aktual |
| --- | --- |
| `npm test` | **180/180 lulus**, exit 0; tidak ada gagal, batal, atau skipped. |
| `npm run build` | **Lulus**, exit 0; `dist/` dihasilkan. Peringatan ukuran chunk dan waktu plugin bukan kegagalan build. |
| Browser CRUD desktop + HP | **4/4 lulus**; seluruh entitas ditambah, diedit, dan dihapus melalui UI/backend/SQL fixture. |
| Browser akun desktop + HP | **8/8 lulus** pada akun disposable, bukan akun pemilik. |
| Browser dashboard lama desktop + HP | **22/22 lulus** pada server demo terisolasi yang identitasnya diverifikasi. |
| Stabilitas source selama suite | Hash seluruh source/test yang dipantau sama sebelum/sesudah eksekusi. |

Total browser **34/34 lulus**, tidak ada unexpected/flaky/skipped. Konfigurasi akun/dashboard memakai Chrome terpasang melalui wrapper privat di scratch; origin tetap port fixture 3110/3121, bukan produksi. CRUD menggunakan konfigurasi project yang dipatok ke 3120. Server yang sudah berjalan tidak dipakai ulang untuk mutasi.

Regresi terakhir yang benar-benar ditemukan dan ditutup: cooldown pembacaan gagal tidak boleh dilewati hanya karena belum ada last-success; invalidasi generasi baru membersihkan last-attempt agar refresh yang memang baru tetap segera berjalan. Overflow header sekolah HP 395px pada viewport 390px direproduksi dari geometri DOM, diperbaiki dengan pembungkusan heading pada layar kecil, lalu seluruh suite browser diulang. Assertion overflow tidak dilonggarkan. Tes budget 80ms yang sensitif beban CPU diganti clock/timer deterministik dengan assertion sisa waktu 45ms, abort, dan larangan pemanggilan setelah habis; jalur deadline/transport nyata yang relevan tetap diuji. Caption read-only lama diperbaiki melalui RED/GREEN tersendiri.

## Lingkup

Folder `D:/dashboard-marketing-supabase`. CRUD sekolah, PIC, penilaian tier sekolah/tahun, dan kunjungan; Google Sheets tetap sumber utama, semua akun approved boleh mengubah. Akun/sesi/koordinasi tetap Supabase. Tidak ada penulisan data atau perubahan akun operasional, migrasi remote, push, maupun deploy selama pengujian ini.

## Riwayat checkpoint (bukan pengganti hasil akhir di atas)

- Baseline sebelum perubahan: build lulus; TAP 114 tes, 110 lulus dan 4 gagal pada locator frontend akun yang sudah tidak cocok dengan halaman login saat ini.
- Locator lama diperbarui sesuai komponen/DOM aktual (`Login`, `Email`) tanpa menghapus assertion perilaku. Pemeriksaan gabungan akun/frontend CRUD/schema/guard/normalisasi kemudian **41/41 lulus**, exit 0.
- Regresi baru menangkap dan memperbaiki respons polling sebelum write yang menimpa hasil commit; respons commit dengan data=null yang membuat halaman gagal; ID lama yang tidak dapat dikelola yang menjatuhkan seluruh daftar; serta baris yang sudah dikosongkan tetapi masih mempunyai kolom tambahan.
- Browser desktop: **2/2 lulus**, exit 0; browser HP: **2/2 lulus**, exit 0. Alur benar-benar melalui login UI, form, Express, custom auth, SQL produksi dalam PGlite, dan penulis produksi dengan transport Google fiktif. Seluruh entitas diuji tambah/edit/hapus, penghapusan sekolah berdependensi ditolak, anonim 401 dan percobaan demo pada sumber Sheets 403. Ini bukan pengujian layanan Google/Supabase nyata.
- Build Vite checkpoint lulus; build terakhir telah diulang setelah seluruh perubahan source dan hasilnya tercantum di atas.
- Review backend awal menjalankan 24/24 tes focused yang lulus, tetapi menemukan tiga cacat melalui probe terisolasi; suite hijau tersebut **tidak** menutup cacat berikut.

## Temuan review awal dan bukti perbaikan

| ID | Temuan awal | Bukti perbaikan yang sudah dijalankan |
| --- | --- | --- |
| B1 | Instance serverless hangat lain menyajikan cache sebelum commit sebagai connected. | Invalidasi generasi durable sebelum dispatch dan fencing pembacaan/publikasi. Empat regresi HTTP independen menutup warm cache, cold cache/receipt hilang, in-flight read lama, dan kegagalan RPC kesegaran. |
| B2 | Opsi maxContentLength tidak membatasi body tanpa Content-Length. | Batas streaming decoded-byte sebelum parse pada reader/writer, pembatalan dan error-body handling. Sembilan regresi memakai Gaxios terpasang serta loopback headerless/gzip. |
| B3 | Total request melewati deadline sesudah Google commit tetapi sebelum receipt durable. | Budget absolut dari cold entry/auth; cadangan arm/dispatch/receipt; refresh best-effort; konfigurasi kerja 55 detik dan deployment 60 detik. Skenario asli 3×6,5 detik inspeksi +6,5 detik dispatch +7 detik receipt selesai sekitar 33 detik dengan receipt committed dan satu write. |

Fix agent independen menutup ketiga temuan dengan RED/GREEN dan 50/50 focused backend tests. **Re-review backend final PASS**, tanpa security/logic blocker; reviewer menjalankan 23/23 regresi terisolasi, termasuk kasus latensi asli dengan receipt committed. Review frontend, delta CSS mobile, caption sidebar, dan delta test clock semuanya **PASS**. Parent membaca seluruh JSON verdict dan mencocokkan hash source saat ini. Hash lama yang berubah hanya diterima bila ditutup oleh review delta baru yang tepat; tidak ada perubahan source setelah full suite terakhir. Delta test clock juga dijalankan reviewer secara terpisah (1/1 lulus). Bukti terkurasi, hash final source/build, dan batas klaim disimpan di **`docs/CRUD-VERIFICATION.json`**; snapshot ini tidak berisi key, password, cookie, atau data operasional. Tidak ada klaim bahwa temuan konkret ditutup hanya karena tes lain lulus.

## Aktivasi operasional terpisah

Panduan `docs/CRUD.md` menjelaskan SQL `supabase/crud.sql`, akses Editor pada file spreadsheet, serta `SHEETS_WRITE_ENABLED=true` pada backend Supabase. **SQL terbaru wajib diterapkan sebelum merilis kode untuk mode Sheets + Supabase, termasuk ketika flag tulis false**, karena pembaca memverifikasi generasi kesegaran bersama. Belum ada klaim bahwa migrasi, izin, flag, atau deployment diterapkan pada layanan pemilik. Penulisan uji pada spreadsheet nyata tetap memerlukan persetujuan eksplisit. Sheets tidak menyediakan CAS isi terhadap penyuntingan manual bersamaan; batas ini tetap berlaku meskipun seluruh tes fixture lulus.
