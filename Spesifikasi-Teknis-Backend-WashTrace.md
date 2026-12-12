# Spesifikasi Teknis Backend WashTrace

| Atribut | Nilai |
| --- | --- |
| Versi | 1.0 |
| Tanggal | 28 November 2026 |
| Produk | WashTrace — pelacakan proses laundry |
| Acuan produk | PRD WashTrace v1.0, 21 November 2026; enam frame Figma UI washtrace |
| Pemilik produk pada PRD | Suci Wahyuningrom, NIM 0243001002 |
| Runtime backend bisnis | **Bun + TypeScript** |
| HTTP framework | Hono pada Bun |
| Database bisnis | SQLite melalui `bun:sqlite`, satu instance untuk MVP |
| Autentikasi | Layanan Google Authentication existing sesuai PRD auth 14 November 2026 |
| Status dokumen | Rancangan teknis untuk implementasi; asumsi produk dan prasyarat integrasi ditandai secara eksplisit |

Dokumen ini menjelaskan backend bisnis WashTrace. Dokumen ini tidak menyatakan bahwa backend, benchmark, atau integrasi provider sudah diimplementasikan dan diuji. Bahasa antarmuka adalah Indonesia; nama field dan endpoint memakai bahasa Inggris dengan format snake_case.

## 1. Sumber dan urutan acuan

1. **Instruksi terbaru Hari:** backend WashTrace menggunakan Bun; autentikasi wajib memakai Google Auth service existing.
2. **PRD WashTrace:** [PRD_washtrace.docx](https://onedrive.live.com/:w:/g/personal/04e525fbb3358a94/IQC5Mowy_H2cTaSq56AHSabQAUYpd1d-SpcgAqcl9zp8X9o). Seluruh 13 halaman ditinjau melalui Word web.
3. **Figma:** [UI washtrace](https://www.figma.com/design/QseqX2yMosEyuxzeMOREH2/UI-washtrace?node-id=0-1). Enam frame dan isi layar ditinjau melalui browser.
4. **PRD auth:** [Google Authentication Backend untuk Flutter](https://drive.google.com/file/d/1ecXw0FljkzQtHoAztASeBGopOT20OTMS/view), versi 1.0, 14 November 2026. Konten dibaca melalui Google Drive.
5. **Dokumentasi teknologi:** referensi resmi pada bagian 25.

Jika instruksi terbaru bertentangan dengan PRD atau Figma, instruksi terbaru berlaku. Ketika matriks hak akses PRD lebih spesifik daripada paragraf umum, gunakan matriks tersebut. Bagian yang belum diputuskan PRD diberi default teknis pada dokumen ini dan tidak diklaim sebagai kebutuhan yang telah disetujui pemilik produk.

### 1.1 Perubahan terhadap PRD/Figma

| Bagian sumber | Spesifikasi revisi | Dampak |
| --- | --- | --- |
| FR-01/02: daftar dan login nomor HP/password | Satu alur Google Sign-In melalui auth existing | Login pertama sekaligus membuat identitas di auth service |
| FR-03: lupa password | Pemulihan akun Google melalui mekanisme Google | WashTrace tidak menyediakan reset password |
| Form Login: nomor HP, password, Daftar, Lupa Password | Tombol Masuk dengan Google dan pemilihan konteks tampilan setelah autentikasi | Memerlukan revisi UI Flutter |
| Tombol akses Staff Kasir/Owner | Dapat menjadi pintasan UI; backend tetap mengambil role lokal dari database | Tombol bukan pemberi hak akses |
| Tabel users berisi hash password | Tabel app_users berisi referensi identitas auth dan role bisnis | Tidak ada password, Google token, atau refresh token di database WashTrace |
| Hubungan akun–pesanan berdasarkan nomor telepon | Hubungan eksplisit ke app_users, melalui kode penghubung akun | Mencegah pembacaan pesanan hanya karena nomor yang diketik cocok |
| Backend belum ditentukan | Bun, Hono, TypeScript, SQLite | Layanan auth existing tetap terpisah; migrasi runtime auth tidak termasuk pekerjaan ini |
| Empat tabel usulan PRD | Tabel inti ditambah master layanan, penghubung akun, idempotensi, dan audit | Diperlukan untuk relasi akun, retry aman, dan operasional |

## 2. Ruang lingkup dan prioritas

### 2.1 P0 — MVP

- Google Sign-In melalui auth existing dan otorisasi lokal empat role.
- Membuat pesanan dengan nama pelanggan, nomor WhatsApp, berat, layanan, estimasi selesai, dan catatan opsional.
- Nomor order unik, satu QR per pesanan, cetak ulang QR yang sama.
- Antrean operasional, scan QR, pencarian manual berdasarkan kode order.
- Perubahan status berurutan sesuai layanan, audit petugas/waktu, serta serah terima.
- Status dan timeline pelanggan; semua akses pelanggan dibatasi kepemilikan akun.
- Riwayat untuk semua role sesuai cakupan akses.
- Notifikasi WhatsApp untuk pesanan baru dan setiap perubahan status.
- Pembaruan data dalam hitungan detik melalui polling saat layar aktif.
- Migrasi, health check, log teredaksi, backup/restore, dan pengujian integrasi.

Total biaya dan status pembayaran disertakan dalam model dan response MVP karena FR-20 P0 membutuhkannya meskipun FR-13 ditandai P1. Pencatatan pelunasan manual disediakan agar data tersebut dapat diperbarui.

### 2.2 P1 — tahap berikutnya, kontrak disiapkan

Dashboard keuangan owner, produktivitas petugas, indikator kondisi notifikasi, serta filter tanggal/status dan pencarian riwayat. Dokumen ini menetapkan model dan endpoint P1 agar implementasi tidak membutuhkan perubahan struktur mendasar.

### 2.3 Di luar cakupan

Payment gateway, antar-jemput, loyalitas, inventori deterjen, panel lintas cabang, sinkronisasi offline, ekspor PDF/Excel, serta pengingat otomatis dan laporan mingguan/bulanan. Tidak ada endpoint pelacakan publik tanpa autentikasi.

## 3. Keputusan implementasi dan asumsi

| Topik | Default dokumen ini | Status |
| --- | --- | --- |
| Runtime bisnis | Bun; pengembangan, test, dan production menjalankan Bun | Wajib dari instruksi user |
| Arsitektur deployment | Satu aplikasi bisnis dengan dispatcher WhatsApp dalam proses yang sama | Keputusan teknis MVP |
| Penyimpanan | SQLite pada disk lokal persisten; database auth tetap milik auth service | Usulan teknis |
| Cakupan bisnis | Satu usaha/satu outlet; role bukan lintas tenant | Asumsi MVP |
| Role per akun | Tepat satu dari customer, cashier, operational, owner | Keputusan penyederhanaan; multi-role perlu perubahan eksplisit |
| Registrasi lokal | Default customer; role staff/owner diprovisikan oleh operator tepercaya | Keputusan keamanan |
| Penautan pelanggan | Kode penghubung akun sekali pakai; nomor WhatsApp hanya alamat kontak | Revisi relasi terhadap PRD |
| Tarif MVP | Kasir memasukkan total rupiah manual; semua kategori tetap mencatat berat | Default karena rumus tarif PRD masih terbuka |
| Cuci Kering | diterima → dicuci → dikeringkan → siap_diambil → selesai | Mengikuti pengecualian tanpa setrika pada PRD |
| Cuci Setrika | diterima → dicuci → dikeringkan → disetrika → siap_diambil → selesai | Mengikuti PRD |
| Satuan | Workflow sama dengan Cuci Setrika, perlu validasi pemilik produk | Asumsi yang dapat dikonfigurasi |
| Karpet | Workflow tanpa setrika, perlu validasi pemilik produk | Asumsi yang dapat dikonfigurasi |
| Serah terima | Cashier maupun operational; owner tidak otomatis memiliki hak ini | Mengikuti matriks PRD bagian 8 |
| Pesanan selesai | Seluruh data bisnisnya dikunci | Mengikuti PRD |
| Pelunasan | Pelunasan penuh satu kali, manual; tanpa cicilan/refund | Default teknis MVP |
| Selesai tetapi belum lunas | Diizinkan, tercatat sebagai outstanding; tidak bisa diubah lagi pada MVP | Konsekuensi aturan finalitas PRD; perlu keputusan sebelum operasional |
| Update pelanggan | Polling 5 detik pada layar foreground | Usulan teknis untuk target hitungan detik |
| WhatsApp | Adapter provider; provider dan template dipilih saat implementasi | Prasyarat integrasi |

Pembayaran sebaiknya dicatat sebelum serah terima. Jika bisnis ingin menerima pembayaran setelah order selesai, aturan finalitas harus direvisi untuk mengizinkan ledger pembayaran terpisah yang tetap diaudit. Dokumen ini tidak diam-diam mengubah aturan tersebut.

## 4. Arsitektur dan batas tanggung jawab

```mermaid
flowchart TD
    F["Flutter"] --> A["Auth service existing"]
    F --> W["WashTrace API di Bun"]
    W --> A
    W --> D[("SQLite WashTrace")]
    W --> N["Dispatcher WhatsApp"]
    N --> P["Provider WhatsApp"]
```

| Komponen | Tanggung jawab |
| --- | --- |
| Flutter | Google Sign-In, secure storage token aplikasi, scan kamera, polling, format lokal, serta komunikasi printer |
| Auth service existing | Verifikasi Google ID token, akun identitas, JWT, sesi, refresh rotation, logout, dan pemeriksaan sesi |
| WashTrace API | Otorisasi role/kepemilikan, pesanan, workflow, QR payload, pembayaran manual, laporan, dan audit |
| SQLite WashTrace | Menyimpan data bisnis dan antrean notifikasi persisten |
| Dispatcher | Mengirim notifikasi di luar transaksi pesanan; retry, lease, dan pencatatan hasil |
| Provider WhatsApp | Pengiriman pesan dan status delivery sesuai kemampuan kontraknya |
| Printer | Mencetak label dari data QR yang sudah berhasil disimpan; kegagalan printer tidak mengulang pembuatan order |

Backend tidak mengakses database auth secara langsung dan tidak membagikan secret HS256 auth. API bisnis menerima access token aplikasi; Google ID token dikirim hanya ke auth service.

### 4.1 Modul source

| Path | Isi |
| --- | --- |
| src/main.ts | Pemilihan command serve/migrate/backup/provision-role |
| src/app.ts | Router Hono dan dependency injection |
| src/config.ts | Validasi konfigurasi saat startup |
| src/modules/auth-context/ | Adapter GET auth/me dan resolver app_users |
| src/modules/orders/ | Create, list, detail, status, completion |
| src/modules/customer-links/ | Kode penautan akun dan binding order |
| src/modules/services/ | Master kategori, snapshot workflow |
| src/modules/qr/ | Resolve kode QR dan data label |
| src/modules/payments/ | Pelunasan manual |
| src/modules/reports/ | Ringkasan keuangan dan produktivitas |
| src/modules/notifications/ | Dispatcher dan adapter provider |
| src/db/ | Koneksi, migrasi statis, repository dan transaksi |
| src/shared/ | Validasi, error, request ID, idempotensi, logging, waktu |
| tests/ | Unit aturan dan integrasi lintas modul |

File SQL migrasi diimpor sebagai teks secara statis agar ikut dalam executable. Jangan memakai pembacaan direktori relatif terhadap cwd untuk menemukan migrasi production.

## 5. Integrasi Google Auth existing

### 5.1 Kontrak existing yang digunakan

Semua endpoint berikut berada di **AUTH_BASE_URL**, bukan endpoint baru yang diimplementasikan di WashTrace. Base URL menunjuk root layanan; path lengkap memiliki prefix /api/v1.

| Method | Path auth | Penggunaan |
| --- | --- | --- |
| POST | /api/v1/auth/google | Flutter mengirim id_token dan device_name opsional |
| POST | /api/v1/auth/refresh | Flutter mengirim refresh_token; menerima pasangan baru |
| GET | /api/v1/auth/me | Flutter atau adapter WashTrace memvalidasi access token |
| POST | /api/v1/auth/logout | Flutter mencabut sesi memakai refresh_token; 204 |

Contoh login sesuai PRD auth:

```json
{
  "id_token": "<google_id_token>",
  "device_name": "Android WashTrace"
}
```

Response login existing memiliki `data.user`, `data.tokens`, `data.is_new_user`, dan `request_id`. Token mencakup `token_type`, `access_token`, `expires_in`, `refresh_token`, dan `refresh_expires_at`. Flutter tidak mengubah bentuk kontrak ini.

Ketentuan yang dipertahankan dari PRD auth:

- Access token JWT HS256 dengan TTL default 900 detik.
- Klaim sub, sid, jti, iat, exp, iss, aud dikelola auth service.
- Refresh token opaque; rotasi atomik dan deteksi reuse.
- Batas sesi absolut 30 hari; refresh tidak memperpanjangnya.
- Logout berlaku pada request baru karena auth service memeriksa sesi dan status akun.
- Tidak menggunakan Firebase Authentication dalam MVP referensi.
- Flutter menjalankan satu refresh bersama untuk request paralel; setelah refresh berhasil request bisnis diulang paling banyak sekali.
- Refresh 401 menghapus sesi lokal; gangguan jaringan/503 tidak langsung menghapus token.
- Refresh yang responsenya hilang tidak diulang membabi buta: mengikuti kebijakan login ulang PRD auth.

### 5.2 Validasi pada setiap request bisnis

1. Middleware membaca satu Bearer token dari Authorization.
2. Panggil URL tetap `AUTH_BASE_URL + /api/v1/auth/me` dengan header token, request ID, dan timeout 2 detik.
3. Auth existing memeriksa signature, issuer, audience, expiry, user aktif, sid milik sub, sesi belum dicabut, serta batas absolut sesi.
4. Hanya response 200 dengan bentuk `data.user.id` UUID valid yang dianggap authenticated.
5. Resolve app_users menggunakan pasangan `AUTH_ISSUER + data.user.id`.
6. Jika baru, buat app_users role customer secara atomik dengan constraint unik. Nama bisnis awal boleh diisi dari profil terverifikasi; perubahan profil lokal selanjutnya tidak ditimpa otomatis.
7. Periksa app_users.status, role lokal, dan kepemilikan resource.
8. Lanjutkan ke handler.

**Tidak ada cache sukses lintas request pada MVP.** Keputusan ini mempertahankan pencabutan sesi segera untuk request baru; validasi JWT lokal saja tidak memenuhi syarat tersebut. Request yang sudah lolos sebelum logout dapat menyelesaikan transaksinya.

Tidak ada endpoint introspection/JWKS yang diasumsikan telah tersedia. PRD auth hanya mendokumentasikan GET /auth/me; gunakan endpoint itu. Jangan decode JWT tanpa verifikasi lalu mempercayai sub atau sid.

### 5.3 Mapping hasil auth

| Hasil auth existing | Hasil WashTrace |
| --- | --- |
| 200 dan profil valid | Lanjutkan pemeriksaan role lokal |
| 401 ACCESS_TOKEN_EXPIRED | 401 dengan code yang sama; Flutter dapat refresh |
| 401 lainnya | 401 UNAUTHENTICATED |
| 403 ACCOUNT_DISABLED | 403 ACCOUNT_DISABLED |
| 429 | 429 RATE_LIMITED; teruskan Retry-After yang valid |
| Timeout, network error, 5xx, redirect, atau body 200 tidak valid | 503 AUTH_SERVICE_UNAVAILABLE |
| Status lain yang tidak sesuai kontrak | 503 AUTH_SERVICE_UNAVAILABLE; catat metrik kontrak |

Adapter tidak mengikuti redirect agar Bearer token tidak diteruskan ke host lain. Base URL hanya dari konfigurasi deployment yang dipercaya, menggunakan HTTPS production. Semua respons auth dan bisnis memakai Cache-Control: no-store.

### 5.4 Prasyarat sebelum integrasi production

- URL auth development/staging/production dan identitas issuer harus diberikan.
- Audience auth existing harus mencakup resource API WashTrace sesuai konfigurasi yang disetujui pemilik auth. Jangan menonaktifkan validasi aud agar token aplikasi lain diterima.
- Konfirmasi Google Web Client ID untuk Flutter WashTrace diperbolehkan oleh auth service, beserta package name dan SHA fingerprint Android yang sesuai.
- Uji GET /auth/me menggunakan token nyata development: aktif, habis, logout, disabled.
- PRD adalah kontrak rancangan, bukan bukti deployment existing sudah menyediakan seluruh perilaku tersebut.
- Runtime Node.js/Express yang tertulis di PRD auth tidak mengubah pilihan Bun untuk WashTrace. Mengubah runtime service auth existing adalah pekerjaan terpisah.

## 6. Otorisasi, bootstrap role, dan kepemilikan

| Aksi | customer | cashier | operational | owner |
| --- | --- | --- | --- | --- |
| Profil bisnis sendiri | Ya | Ya | Ya | Ya |
| Membuat pesanan | Tidak | Ya | Tidak | Tidak |
| Cetak/cetak ulang tag | Tidak | Ya | Tidak | Tidak |
| Scan QR dan antrean operasional | Tidak | Tidak | Ya | Tidak |
| Detail dan timeline | Milik sendiri | Semua | Semua | Semua |
| Status proses sampai siap_diambil | Tidak | Tidak | Ya | Tidak |
| Selesai dan serahkan | Tidak | Ya | Ya | Tidak |
| Riwayat | Milik sendiri | Semua | Semua | Semua |
| Pelunasan manual | Tidak | Ya | Tidak | Tidak |
| Bind order walk-in ke akun | Tidak | Ya | Tidak | Tidak |
| Dashboard keuangan/produktivitas | Tidak | Tidak | Tidak | Ya |
| Ubah role melalui API publik | Tidak | Tidak | Tidak | Tidak |

Owner bukan superuser otomatis. Penambahan hak dilakukan sebagai perubahan kebijakan yang eksplisit.

Bootstrap owner dan staff memakai command administratif pada host deployment, bukan endpoint registrasi atau field role dari Flutter. Operator memverifikasi identitas auth UUID yang sudah login, lalu menjalankan command dengan issuer, auth user ID, role, dan alasan. Command mencatat audit operator. Dilarang menyediakan default owner email atau first-user-is-owner. Penggantian role diperiksa pada request berikutnya tanpa harus menerbitkan JWT WashTrace.

### 6.1 Penghubung akun pelanggan

Google Sign-In tidak membuktikan kepemilikan nomor WhatsApp. Mencocokkan no_hp dengan no_whatsapp secara otomatis tidak dipakai.

1. Pelanggan login Google dan memperoleh app_user dari GET /me.
2. Pelanggan meminta POST /me/customer-link-codes. Backend membuat kode acak 128 bit, base64url, berlaku 10 menit; kode mentah dikembalikan sekali dan ditampilkan sebagai QR/text di Flutter.
3. Database menyimpan hash SHA-256 dan pemilik kode. Maksimal satu kode belum dikonsumsi per pelanggan; penerbitan baru membatalkan kode lama.
4. Pelanggan menunjukkan kode kepada kasir. Kasir mengirim kode ketika membuat order, atau melalui endpoint binding untuk order walk-in yang belum tertaut.
5. Dalam transaksi, backend mengonsumsi kode dan mengisi orders.customer_user_id. Role tujuan harus customer dan akun lokal masih aktif.
6. Nomor WhatsApp order tetap nomor yang dikonfirmasi saat penerimaan; perubahan kontak profil tidak memindahkan order.
7. Order tanpa kode disimpan sebagai walk-in dengan customer_user_id NULL. Dapat dikerjakan dan diberi notifikasi, tetapi belum terlihat di akun pelanggan.
8. Binding order yang sudah tertaut, termasuk ke akun sama dengan key berbeda, ditolak. Koreksi salah taut memerlukan prosedur operator yang diaudit; tidak ada endpoint self-claim.

Kode penghubung bukan token login dan tidak memberi akses API. Kode dibatasi penggunaan, disembunyikan dari log, dan hanya diterima pada body HTTPS. Kepemilikan list/detail/QR hasil resolve selalu diperiksa menggunakan ID akun, tidak menggunakan nama/email/nomor telepon.

## 7. Model proses laundry

Status API menggunakan enum yang mengikuti PRD:

| Status | Label UI | Aksi operasional berikutnya |
| --- | --- | --- |
| diterima | Diterima Kasir | Mulai proses dicuci |
| dicuci | Proses Dicuci | Ubah ke dikeringkan |
| dikeringkan | Proses Dikeringkan | Ke disetrika, atau siap_diambil untuk layanan tanpa setrika |
| disetrika | Disetrika dan Dirapikan | Ubah ke siap_diambil |
| siap_diambil | Siap Diambil | Selesai dan Serahkan |
| selesai | Selesai | Tidak ada; terminal |

```mermaid
flowchart TD
    A["Diterima"] --> B["Dicuci"]
    B --> C["Dikeringkan"]
    C --> D["Disetrika dan Dirapikan"]
    D --> E["Siap Diambil"]
    C -->|"Tanpa setrika"| E
    E --> F["Selesai"]
```

### 7.1 Snapshot workflow

Master services menyimpan urutan status per kategori. Saat order dibuat, workflow disalin ke orders.workflow_json bersama nama layanan dan versi konfigurasi. Perubahan master tidak mengubah alur order yang sedang dikerjakan.

Workflow wajib dimulai diterima, diakhiri siap_diambil lalu selesai, tidak memiliki status duplikat, dan hanya memakai enum yang dikenal. Konfigurasi workflow MVP disediakan lewat migrasi/config administratif terkontrol, bukan input order dari client.

Layanan Cuci Kering dan Karpet menggunakan workflow tanpa disetrika. Cuci Setrika dan Satuan menggunakan workflow dengan disetrika; pilihan Satuan/Karpet adalah asumsi yang harus divalidasi sebelum pilot.

### 7.2 Transisi dan persaingan request

Setiap mutasi order membawa `expected_version` integer, selain Idempotency-Key.

- Gunakan transaksi `BEGIN IMMEDIATE`.
- Baca order, periksa role, scope, status nonterminal, expected_version, dan next_status dari snapshot.
- Ubah dengan conditional update pada id dan version; naikkan version satu.
- Tambahkan satu order_status_logs dan satu notifications row dalam transaksi yang sama.
- Simpan response idempotensi dalam transaksi yang sama.
- Commit sebelum mengembalikan 200.

Tidak ada HTTP call ke auth/provider di dalam transaksi SQLite. Pemeriksaan auth selesai sebelum transaksi dimulai. Dua request berbeda dengan version sama: tepat satu sukses; lainnya 409 ORDER_VERSION_CONFLICT. Request ulangan dengan key yang sama mengembalikan hasil tersimpan, tanpa status/log/notifikasi baru.

Tidak tersedia rollback status, loncat tahap, pembatalan order, perubahan service/berat/tarif setelah create, atau delete order dalam MVP. Kesalahan input yang sudah tersimpan diselesaikan melalui prosedur koreksi terkontrol; fitur pembatalan/koreksi dapat menjadi backlog, tidak diedit langsung tanpa audit.

### 7.3 Timeline

Response mencantumkan lima tahap tampilan utama dan status selesai terpisah:

- Tahap yang sudah dilalui: completed.
- Tahap aktif: current.
- Tahap yang belum dilalui: pending.
- Disetrika untuk workflow tanpa setrika: skipped dengan alasan service_workflow; tidak dibuat log pengerjaan palsu.
- Untuk selesai: semua tahap relevan completed dan completed_at terisi.
- changed_at dan actor berasal dari server; customer tidak menerima ID internal petugas atau catatan operasional sensitif.

## 8. Harga, berat, pembayaran, dan laporan

### 8.1 Satuan data

- Berat disimpan sebagai **integer gram**, wajib 1–1.000.000 gram. UI boleh memasukkan kilogram hingga tiga digit desimal; Flutter mengonversinya tanpa floating point yang tidak terkontrol.
- Nominal disimpan sebagai **integer rupiah**, currency IDR, 0–1.000.000.000 per order.
- Total 0 diizinkan hanya dengan alasan biaya nol pada pricing_note.
- MVP memakai harga manual per pesanan: pricing_mode manual dan total_rupiah wajib dari kasir. Ini tidak diklaim sebagai hasil perhitungan tarif otomatis.
- Harga contoh Figma Rp24.000 untuk 3 kg adalah data mockup, bukan tarif resmi.
- Jika tarif per kg diaktifkan di fase berikutnya: gunakan operasi integer/decimal dan pembulatan yang didokumentasikan; simpan unit_price, quantity, dan snapshot aturan. Harga satuan/karpet tidak ditebak dari berat.
- Berat tetap dicatat untuk semua kategori sesuai form PRD, meskipun harga Satuan/Karpet manual.

### 8.2 Pembayaran manual

Status pembayaran hanya `belum_lunas` atau `lunas`. Order baru selalu belum_lunas. Kasir mencatat pelunasan penuh melalui endpoint khusus; amount_rupiah harus sama dengan total order. Untuk order gratis, kasir tetap mencatat pelunasan 0 dengan alasan yang sesuai.

Tidak ada payment gateway, cicilan, pembatalan pembayaran, atau refund. Satu payment row per order; percobaan kedua dengan key baru mendapat 409 PAYMENT_ALREADY_RECORDED. Payment row dan status order diperbarui atomik dengan audit dan version order. Order selesai menolak mutasi pembayaran sesuai default finalitas bagian 3.

Completion tidak otomatis mengubah payment_status. Belum lunas dan selesai tetap dapat muncul pada riwayat sebagai outstanding yang memerlukan penanganan di luar MVP; keputusan ini ditandai sebelum pilot.

### 8.3 Keuangan owner

Tanggal bisnis dihitung di Asia/Jakarta. Filter harian dikonversi ke rentang UTC setengah terbuka [awal hari, awal hari berikutnya).

| Field | Definisi |
| --- | --- |
| revenue_received_rupiah | SUM payments.amount_rupiah berdasarkan paid_at pada tanggal yang dipilih |
| order_value_created_rupiah | SUM orders.total_rupiah berdasarkan created_at pada tanggal tersebut |
| orders_created_count | Jumlah order baru pada tanggal tersebut |
| orders_completed_count | Jumlah order dengan completed_at pada tanggal tersebut |
| outstanding_rupiah | SUM nilai order yang dibuat sebelum cutoff akhir hari dan tidak memiliki payment dengan paid_at sebelum cutoff; status pembayaran saat ini tidak dipakai untuk merekonstruksi masa lalu |
| currency | IDR |

Angka utama Ringkasan Keuangan Hari Ini pada Figma memakai revenue_received_rupiah. Nilai order baru tidak otomatis dianggap uang diterima. Ini definisi teknis usulan karena PRD belum membedakan keduanya.

### 8.4 Produktivitas petugas

Untuk menghindari angka persentase yang tidak jelas, tambahkan penugasan operasional internal:

- Saat operational pertama kali memajukan status order diterima ke dicuci, ia menjadi assigned_staff_id. Tidak ada penugasan mandiri ke akun lain melalui body.
- Satu order memiliki satu penanggung jawab untuk perhitungan; staff lain boleh membantu transisi sesuai role dan tercatat sebagai pelaku di log.
- Snapshot shift/station penanggung jawab disimpan saat penugasan agar laporan lama tidak berubah ketika profil staff diubah.
- Cohort harian adalah order yang assigned_at-nya berada pada hari terpilih.
- order_count = jumlah order cohort petugas.
- completed_count = jumlah dari cohort tersebut yang sudah mencapai selesai sebelum akhir hari terpilih.
- completion_percentage = completed_count / order_count × 100, pembulatan satu desimal; NULL jika denominator 0.
- stage_updates_count adalah metrik terpisah, jumlah transisi proses oleh petugas pada hari terpilih. Tidak disamakan dengan jumlah order.

Response menjelaskan basis cohort. Agregasi utama tepat satu row per staff_id; shift/station ditampilkan dari snapshot tunggal, atau NULL bila cohort memuat lebih dari satu shift/station, dengan rincian shift_groups terpisah. stage_updates_count dihitung satu kali per staff untuk seluruh log harian, termasuk bantuan pada order petugas lain; angka ini tidak dibagi atau disalin ke setiap shift group. Persentase bukan penilaian kinerja formal; definisi ini hanya memenuhi dashboard operasional sederhana. Bila owner menghendaki hasil kerja per shift/stasiun, model assignment per tahap perlu dirancang terpisah.

## 9. Skema database

### 9.1 Konvensi

UUID menggunakan TEXT; exception sequence order memakai INTEGER. Timestamp menggunakan INTEGER Unix epoch milidetik; API ISO 8601 UTC. Ini berbeda dari satuan detik database pada PRD auth karena database terpisah; timestamp tidak disalin langsung lintas layanan.

Aktifkan foreign_keys=ON, journal_mode=WAL, synchronous=FULL, dan busy_timeout=5000. Gunakan koneksi strict dengan parameterized queries. Transaksi singkat dan sinkron; jangan melakukan await dalam callback transaksi bun:sqlite.

Semua relasi bisnis memakai ON DELETE RESTRICT. Tidak ada cascade penghapusan riwayat. BOOLEAN menggunakan INTEGER 0/1 dan CHECK; JSON divalidasi aplikasi serta CHECK json_valid jika tersedia pada versi SQLite yang dipin.

### 9.2 app_users

| Kolom | Tipe / constraint |
| --- | --- |
| id | TEXT PK UUID lokal |
| auth_issuer | TEXT NOT NULL, dari konfigurasi tepercaya |
| auth_user_id | TEXT NOT NULL, UUID dari data.user.id auth |
| display_name | TEXT NOT NULL, 1–100 karakter |
| contact_phone | TEXT NULL, E.164; hanya kontak, bukan bukti kepemilikan |
| role | TEXT NOT NULL CHECK customer/cashier/operational/owner; default customer |
| status | TEXT NOT NULL CHECK active/disabled |
| shift | TEXT NULL, maksimal 50 karakter |
| station | TEXT NULL, maksimal 50 karakter |
| created_at, updated_at | INTEGER NOT NULL |
| unique | UNIQUE(auth_issuer, auth_user_id) |

Tidak ada password, google_sub, JWT secret, access token, refresh token, maupun foreign key ke database auth. UUID auth adalah identitas opaque. App_users.status disabled menolak seluruh akses aplikasi lokal, tanpa mengubah status akun global di auth service.

### 9.3 services

| Kolom | Tipe / constraint |
| --- | --- |
| id | TEXT PK; cuci_kering/cuci_setrika/satuan/karpet |
| name | TEXT NOT NULL |
| workflow_json | TEXT NOT NULL, array enum terurut |
| config_version | INTEGER NOT NULL > 0 |
| active | INTEGER NOT NULL CHECK 0/1 |
| pricing_mode | TEXT NOT NULL CHECK manual |
| created_at, updated_at | INTEGER NOT NULL |

### 9.4 order_number_sequence

`id INTEGER PRIMARY KEY AUTOINCREMENT`. Alokasikan satu baris di transaksi create. Bentuk kode adalah ORD- diikuti angka dengan padding minimum empat digit, dapat bertambah panjang setelah 9999. Tanda # hanya dekorasi UI. Jangan membatasi nomor ke empat digit atau menghitung MAX+1 tanpa transaksi. Sequence tidak boleh diputar ulang; restore disertai rekonsiliasi kode yang sudah dicetak.

### 9.5 orders

| Kolom | Tipe / constraint |
| --- | --- |
| id | TEXT PK UUID |
| order_number | TEXT NOT NULL UNIQUE, format ORD-[0-9]+ |
| sequence_id | INTEGER NOT NULL UNIQUE FK order_number_sequence |
| customer_user_id | TEXT NULL FK app_users |
| customer_name | TEXT NOT NULL, snapshot 1–100 karakter |
| whatsapp_number | TEXT NOT NULL, E.164 +62 |
| whatsapp_opt_in_at | INTEGER NULL, waktu kasir mencatat persetujuan notifikasi |
| whatsapp_opt_in_recorded_by | TEXT NULL FK app_users |
| service_id | TEXT NOT NULL FK services |
| service_name, workflow_json | TEXT NOT NULL, snapshot |
| service_config_version | INTEGER NOT NULL |
| weight_grams | INTEGER NOT NULL CHECK 1–1000000 |
| notes | TEXT NULL, maksimal 1000 karakter |
| pricing_mode | TEXT NOT NULL CHECK manual |
| pricing_note | TEXT NULL, maksimal 500 karakter |
| total_rupiah | INTEGER NOT NULL CHECK 0–1000000000 |
| currency | TEXT NOT NULL CHECK IDR |
| payment_status | TEXT NOT NULL CHECK belum_lunas/lunas |
| status | TEXT NOT NULL CHECK enum laundry |
| estimated_ready_at | INTEGER NOT NULL |
| assigned_staff_id | TEXT NULL FK app_users |
| assigned_at | INTEGER NULL |
| assigned_shift, assigned_station | TEXT NULL, snapshot |
| created_by | TEXT NOT NULL FK app_users |
| created_at, updated_at | INTEGER NOT NULL |
| completed_at, completed_by | INTEGER NULL, TEXT NULL FK app_users |
| version | INTEGER NOT NULL DEFAULT 1 CHECK > 0 |

Order number menjadi payload QR; satu order memiliki satu nilai QR yang stabil. Gambar QR tidak perlu disimpan sebagai blob.

Constraint tambahan: completed_at/completed_by terisi jika dan hanya jika status selesai; assigned_staff_id/assigned_at harus berpasangan. Konsistensi workflow, role petugas, payment ledger, dan finalitas ditegakkan service layer dalam transaksi.

### 9.6 order_status_logs

| Kolom | Tipe / constraint |
| --- | --- |
| id | TEXT PK UUID |
| order_id | TEXT NOT NULL FK orders |
| sequence_no | INTEGER NOT NULL > 0; sama dengan version hasil transisi status, tidak harus berurutan jika ada payment/binding |
| from_status | TEXT NULL untuk pencatatan awal |
| to_status | TEXT NOT NULL |
| changed_by | TEXT NOT NULL FK app_users |
| changed_at | INTEGER NOT NULL |
| note | TEXT NULL, maksimal 500 karakter |
| unique | UNIQUE(order_id, sequence_no) |

Log awal NULL → diterima dibuat bersama order. Row bersifat append-only. Timeline tidak disusun dari updated_at order saja.

### 9.7 payments

| Kolom | Tipe / constraint |
| --- | --- |
| id | TEXT PK UUID |
| order_id | TEXT NOT NULL UNIQUE FK orders |
| amount_rupiah | INTEGER NOT NULL CHECK >= 0 |
| method | TEXT NOT NULL CHECK cash/manual_transfer |
| reference | TEXT NULL, maksimal 100 karakter; wajib untuk manual_transfer |
| paid_at | INTEGER NOT NULL, waktu server |
| recorded_by | TEXT NOT NULL FK app_users |
| created_at | INTEGER NOT NULL |

### 9.8 customer_link_codes

| Kolom | Tipe / constraint |
| --- | --- |
| id | TEXT PK UUID |
| user_id | TEXT NOT NULL FK app_users |
| code_hash | TEXT NOT NULL UNIQUE |
| created_at, expires_at | INTEGER NOT NULL |
| consumed_at, revoked_at | INTEGER NULL |
| consumed_order_id | TEXT NULL FK orders |

Partial unique index user_id WHERE consumed_at IS NULL AND revoked_at IS NULL. Penerbitan baru mencabut kode sebelumnya, termasuk yang sudah expired tetapi masih memenuhi partial index. Konsumsi kode dengan conditional update harus memengaruhi tepat satu row.

### 9.9 notifications — sekaligus persistent outbox

| Kolom | Tipe / constraint |
| --- | --- |
| id | TEXT PK UUID |
| order_id | TEXT NOT NULL FK orders |
| status_log_id | TEXT NOT NULL FK order_status_logs |
| event_type | TEXT NOT NULL CHECK order_diterima/status_berubah/siap_diambil/selesai |
| recipient_number | TEXT NOT NULL, snapshot |
| template_key, template_version | TEXT NOT NULL |
| payload_json | TEXT NOT NULL; field minimal untuk pesan |
| state | TEXT NOT NULL CHECK pending/processing/accepted/sent/delivered/failed/skipped/unknown |
| attempts | INTEGER NOT NULL DEFAULT 0 |
| next_attempt_at | INTEGER NULL |
| lease_until | INTEGER NULL |
| provider_message_id | TEXT NULL |
| last_error_code | TEXT NULL, teredaksi |
| created_at, updated_at | INTEGER NOT NULL |
| accepted_at, sent_at, delivered_at | INTEGER NULL |
| unique | UNIQUE(status_log_id, event_type, recipient_number) |

`accepted` berarti provider menerima request; `sent` dan `delivered` hanya digunakan bila provider memberi bukti status tersebut. Jangan menyebut accepted sebagai sudah diterima pelanggan. Tidak ada raw token provider atau seluruh response provider di tabel.

### 9.10 notification_attempts

`id TEXT PK`, `notification_id TEXT FK`, `attempt_no INTEGER`, `started_at INTEGER`, `finished_at INTEGER NULL`, `outcome TEXT`, `http_status INTEGER NULL`, `error_code TEXT NULL`. UNIQUE(notification_id, attempt_no). Menyimpan hasil percobaan tanpa payload sensitif/log mentah.

### 9.11 idempotency_records

`id TEXT PK`, `actor_user_id TEXT FK`, `operation TEXT`, `key TEXT`, `request_hash TEXT`, `response_status INTEGER`, `response_json TEXT`, `created_at INTEGER`, `expires_at INTEGER`. UNIQUE(actor_user_id, operation, key). TTL 7 hari untuk create/status/payment/completion/binding; setelah TTL client harus melakukan rekonsiliasi, bukan mengulang create lama secara otomatis.

### 9.12 audit_logs dan schema_migrations

Audit: id, actor_user_id nullable untuk operator host, operator_reference nullable, action, entity_type, entity_id, request_id, occurred_at, reason, metadata_json teredaksi. Catat role/status change, binding, payment, cetak label, dan provisioning; mutasi terkait ditulis dalam transaksi yang sama.

Schema migrations: version INTEGER PK, checksum TEXT, applied_at INTEGER. Migrasi yang sudah diterapkan tidak diubah; checksum mismatch menyebabkan startup gagal.

### 9.13 Index minimum

| Index | Tujuan |
| --- | --- |
| app_users(auth_issuer, auth_user_id) UNIQUE | Resolve identitas |
| orders(customer_user_id, created_at DESC, id DESC) | Daftar milik pelanggan |
| orders(status, created_at, id) | Antrean aktif |
| orders(created_at DESC, id DESC) | Riwayat semua role |
| orders(completed_at) | Laporan penyelesaian |
| orders(assigned_staff_id, assigned_at) | Cohort produktivitas |
| order_status_logs(order_id, changed_at, id) | Timeline |
| order_status_logs(changed_by, changed_at) | Aktivitas staff |
| payments(paid_at) | Keuangan harian |
| notifications(state, next_attempt_at) | Dispatcher |
| customer_link_codes(code_hash) UNIQUE | Konsumsi kode |
| idempotency_records(actor_user_id, operation, key) UNIQUE | Retry aman |

Tidak membuat index pencarian email/nomor telepon untuk menentukan hak akses pelanggan.

## 10. Konvensi API bisnis

Base path: `/api/v1` pada **WASHTRACE_BASE_URL**.

- JSON request/response; Content-Type application/json.
- ID UUID; tanggal ISO 8601 dengan offset eksplisit pada request, selalu UTC pada response.
- Header Authorization: Bearer access token aplikasi.
- Header X-Request-ID opsional UUID valid; jika tidak valid/belum ada, server membuat UUID baru.
- Unknown body fields ditolak; string kosong tidak dianggap nilai valid.
- Body JSON maksimal 32 KiB, termasuk resolve QR.
- Mutasi order memerlukan Idempotency-Key UUID dan expected_version sesuai tabel endpoint.
- Seluruh response bisnis terautentikasi no-store; jangan cache antar akun pada proxy.
- success: data dan request_id; list menambahkan meta.
- error: error.code, error.message, optional error.fields untuk validasi, request_id.
- Limit list default 20, maksimum 100; cursor opaque, tervalidasi dan terikat filter/sort.
- Cursor bukan pemberi hak akses. Semua query tetap menerapkan scope akun.

Contoh error:

```json
{
  "error": {
    "code": "ORDER_VERSION_CONFLICT",
    "message": "Pesanan sudah diperbarui. Muat ulang sebelum melanjutkan."
  },
  "request_id": "<uuid>"
}
```

## 11. Katalog endpoint

Semua endpoint kecuali health wajib Bearer token. Keterangan K = cashier, O = operational, P = customer, W = owner.

| Method | Path | Role / scope | Success | Prioritas |
| --- | --- | --- | --- | --- |
| GET | /me | Semua; profil sendiri | 200 | P0 |
| PATCH | /me | Semua; display_name/contact_phone sendiri | 200 | P0 |
| POST | /me/customer-link-codes | P; kode baru | 201 | P0 |
| GET | /services | K/O/W; master aktif | 200 | P0 |
| POST | /orders | K | 201 | P0 |
| GET | /orders | Semua; P otomatis milik sendiri | 200 | P0 |
| GET | /orders/{id} | Semua; cek kepemilikan P | 200 | P0 |
| GET | /orders/{id}/timeline | Semua; cek kepemilikan P | 200 | P0 |
| GET | /orders/{id}/label | K | 200 | P0 |
| POST | /orders/{id}/print-events | K | 201 | P0 |
| POST | /orders/resolve-qr | O | 200 | P0 |
| GET | /operations/queue | O | 200 | P0 |
| POST | /orders/{id}/transitions | O | 200 | P0 |
| POST | /orders/{id}/completion | K/O | 200 | P0 |
| POST | /orders/{id}/customer-link | K, order belum tertaut | 200 | P0 |
| POST | /orders/{id}/payment | K, belum selesai | 201 | P0 |
| GET | /history | Semua; P otomatis milik sendiri | 200 | P0 |
| GET | /orders/{id}/notification-status | K/W; P milik sendiri dengan redaksi | 200 | P1 |
| GET | /owner/reports/daily | W | 200 | P1 |
| GET | /owner/reports/staff-productivity | W | 200 | P1 |
| GET | /health/live | Publik | 200 | P0 |
| GET | /health/ready | Publik | 200/503 | P0 |

Endpoint path statis /orders/resolve-qr didaftarkan secara eksplisit agar tidak dianggap UUID oleh validator detail. Tidak ada endpoint /auth/google duplikat pada aplikasi bisnis.

### 11.1 GET /me dan PATCH /me

GET mengembalikan id lokal, auth_user_id, display_name, role, status, shift, station, contact_phone, dan capabilities yang dihitung server. Tidak menambahkan role ke JWT auth atau mengubah response auth/me.

```json
{
  "data": {
    "id": "<local_user_uuid>",
    "auth_user_id": "<auth_user_uuid>",
    "display_name": "Dewi",
    "role": "operational",
    "status": "active",
    "shift": "Pagi",
    "station": "Operasional",
    "contact_phone": null,
    "capabilities": ["queue.read", "order.transition", "order.complete", "history.read"]
  },
  "request_id": "<uuid>"
}
```

PATCH hanya menerima display_name dan contact_phone. Field role/status/auth_user_id/shift/station ditolak; pengaturan staff dilakukan administratif. Contact_phone tidak otomatis menghubungkan pesanan atau mengubah nomor WhatsApp pesanan lama.

### 11.2 POST /me/customer-link-codes

Body kosong `{}`. Membutuhkan Idempotency-Key. Response 201:

```json
{
  "data": {
    "link_code": "<one_time_random_code>",
    "expires_at": "2026-11-28T08:10:00.000Z"
  },
  "request_id": "<uuid>"
}
```

Karena kode mentah hanya disimpan di sisi client dan server menyimpan hash, endpoint ini menjadi pengecualian idempotensi: key yang sama setelah sukses mengembalikan 409 LINK_CODE_REISSUE_REQUIRED, bukan kode mentah dari penyimpanan. Client dapat meminta kode baru dengan key baru; kode sebelumnya dicabut. Jangan menyimpan response kode mentah di idempotency_records. Catat hanya penanda sukses dan metadata tanpa secret.

### 11.3 GET /services

Mengembalikan id, name, pricing_mode manual, config_version, requires_weight=true, serta workflow. Layanan inactive tidak dapat dipakai create. Field input yang perlu diisi Flutter berasal dari kontrak, bukan perkiraan UI.

### 11.4 POST /orders

Header Idempotency-Key wajib. Payload:

```json
{
  "customer_name": "Gissele",
  "whatsapp_number": "+6281234567890",
  "whatsapp_opt_in": true,
  "weight_grams": 3000,
  "service_id": "cuci_setrika",
  "estimated_ready_at": "2026-11-29T16:00:00+07:00",
  "notes": "Noda saus di kerah",
  "total_rupiah": 24000,
  "pricing_note": "Harga disepakati di kasir",
  "customer_link_code": "<optional_one_time_code>"
}
```

Contoh nomor dan harga di atas adalah data uji. estimated_ready_at wajib lebih besar dari waktu server dan maksimal 90 hari ke depan. Tidak menerima order_number/status/payment_status/created_by/workflow dari client.

whatsapp_opt_in wajib boolean. true berarti kasir sudah mengonfirmasi penerima bersedia mendapat notifikasi. false tetap menerima order, tetapi event notifikasi dicatat skipped, bukan dikirim. Status transaksi laundry tidak bergantung pada ketersediaan provider.

Transaksi create: konsumsi kode jika ada → alokasi nomor → insert order → log awal → outbox → audit → idempotensi. Jika kode invalid/expired, seluruh create gagal; jangan diam-diam membuat walk-in.

Response 201:

```json
{
  "data": {
    "order": {
      "id": "<order_uuid>",
      "order_number": "ORD-8821",
      "customer_name": "Gissele",
      "customer_linked": true,
      "service_id": "cuci_setrika",
      "weight_grams": 3000,
      "total_rupiah": 24000,
      "currency": "IDR",
      "payment_status": "belum_lunas",
      "status": "diterima",
      "estimated_ready_at": "2026-11-29T09:00:00.000Z",
      "version": 1
    },
    "label": {
      "qr_payload": "ORD-8821",
      "order_number": "ORD-8821"
    },
    "notification_state": "pending"
  },
  "request_id": "<uuid>"
}
```

Response penuh tidak mengembalikan customer_link_code. Status pending menyatakan antrean notifikasi telah disimpan, bukan pesan telah terkirim.

### 11.5 GET /orders dan GET /history

Query:

| Parameter | Aturan |
| --- | --- |
| view | active/completed/all; default active untuk /orders, all untuk /history |
| status | Opsional satu enum |
| date_from, date_to | Opsional YYYY-MM-DD Asia/Jakarta; inklusif; maksimum rentang 366 hari |
| q | Kode order exact; staff/owner juga prefix nama minimal 2, maksimal 100 karakter |
| limit, cursor | Pagination sebagaimana bagian 10 |

P0 mendukung daftar dasar dan pencarian kode manual oleh operational. Filter tanggal/status dan pencarian riwayat merupakan P1. /history default all karena frame Riwayat Figma juga menampilkan cucian yang masih dikeringkan/siap diambil. completed adalah filter, bukan satu-satunya isi riwayat.

Sort riwayat created_at DESC, id DESC. Limit+1 dipakai untuk next_cursor. Pelanggan tidak dapat memperluas scope lewat customer_user_id query; field tersebut tidak diterima.

List item: id, order_number, customer_name, service_id/name, weight_grams, status, total_rupiah, payment_status, estimated_ready_at, created_at, completed_at, version. Nomor WhatsApp tidak perlu ada pada list.

meta memuat next_cursor dan has_more. List umum tidak menghitung COUNT(*) setiap polling; antrean memiliki total_active tersendiri dengan scope yang sama.

### 11.6 GET /orders/{id} dan /timeline

Detail menambahkan workflow, timeline, next_action, updated_at, customer_linked, dan data pembayaran. Catatan khusus hanya untuk staff/owner; pelanggan menerima informasi pesanannya tanpa catatan internal dan identitas petugas.

```json
{
  "data": {
    "order_id": "<order_uuid>",
    "status": "dikeringkan",
    "version": 3,
    "timeline": [
      {"status": "diterima", "state": "completed", "changed_at": "2026-11-28T03:00:00.000Z"},
      {"status": "dicuci", "state": "completed", "changed_at": "2026-11-28T03:30:00.000Z"},
      {"status": "dikeringkan", "state": "current", "changed_at": "2026-11-28T04:00:00.000Z"},
      {"status": "disetrika", "state": "pending", "changed_at": null},
      {"status": "siap_diambil", "state": "pending", "changed_at": null}
    ],
    "completed_at": null,
    "next_action": {
      "type": "transition",
      "to_status": "disetrika",
      "label": "Ubah ke Disetrika"
    }
  },
  "request_id": "<uuid>"
}
```

next_action dihitung berdasarkan **role pemanggil** dan status; untuk customer/owner selalu NULL. Pada siap_diambil, cashier/operational mendapat type complete; cashier tidak mendapatkan next_action transisi proses.

### 11.7 QR, label, dan print event

QR payload tepat order_number, tanpa #, nama, nomor telepon, token auth, atau URL publik. QR adalah identitas pesanan dan tidak memberikan otorisasi.

POST /orders/resolve-qr menerima `{"qr_payload":"ORD-8821"}`. Body dibatasi 256 karakter untuk field ini. Terima whitespace luar dan # dekoratif opsional lalu normalisasi; tolak URL atau konten arbitrer. Backend tidak mengambil URL hasil scan.

GET /orders/{id}/label mengembalikan qr_payload, order_number, customer_name, service_name, weight_grams, created_at, label_version=1. Flutter membuat QR dari payload, menampilkan print preview, dan mengirim ke printer. Tidak ada byte ESC/POS atau driver printer dalam backend.

POST /orders/{id}/print-events menerima outcome printed/failed dan device_label opsional maksimal 100; membutuhkan Idempotency-Key. Catat laporan client sebagai laporan, bukan bukti fisik pencetakan. Reprint memakai GET label untuk order sama, tidak membuat order/QR baru.

Jika response create hilang atau printer gagal: retry create dengan key sama selama masa retensi atau cari order yang sudah ada; jangan generate order baru untuk memperoleh label.

### 11.8 GET /operations/queue

Operational saja. Default berisi status selain selesai. Sort created_at ASC, id ASC; filter status opsional, pagination cursor. Response memiliki meta.total_active berdasarkan seluruh antrean sesuai filter, bukan jumlah kartu di halaman. Setiap kartu mencantumkan next_action menurut role dan workflow.

### 11.9 POST /orders/{id}/transitions

Idempotency-Key wajib.

```json
{
  "to_status": "disetrika",
  "expected_version": 3,
  "note": "Mulai tahap setrika"
}
```

to_status harus tepat status berikutnya menurut snapshot; selesai hanya melalui endpoint completion. Response 200 data.order dengan version baru dan notification_state. Tidak menerima changed_by/changed_at dari device.

### 11.10 POST /orders/{id}/completion

Cashier atau operational; Idempotency-Key wajib. Body `{"expected_version":5}`. Hanya dari siap_diambil. Waktu serah terima dan petugas diisi server; status menjadi selesai dan completed_at terisi. Jangan memerlukan QR scan oleh kasir karena matriks PRD tidak memberinya akses scan.

Jika belum lunas, response tetap mempertahankan belum_lunas. UI harus memperlihatkan kondisi pembayaran sebelum tombol serah terima dan mengingatkan konsekuensi finalitas; server tidak diam-diam melunasi order.

### 11.11 POST /orders/{id}/customer-link

Cashier; Idempotency-Key wajib. Body berisi customer_link_code dan expected_version. Hanya order belum tertaut dan belum selesai. Konsumsi kode, tautkan, naikkan version, dan audit dalam satu transaksi. Body tidak menerima customer_user_id arbitrer.

### 11.12 POST /orders/{id}/payment

Cashier; Idempotency-Key wajib.

```json
{
  "amount_rupiah": 24000,
  "method": "cash",
  "reference": null,
  "expected_version": 4
}
```

Belum selesai dan belum lunas; jumlah harus tepat total. Untuk manual_transfer reference wajib. Response 201 berisi payment (id, amount_rupiah, method, paid_at) dan order (id, payment_status, version baru). Waktu paid_at menggunakan saat pencatatan server; backdate tidak disediakan.

### 11.13 Endpoint owner

GET /owner/reports/daily?date=2026-11-28. Default tanggal hari ini Asia/Jakarta. Response:

```json
{
  "data": {
    "date": "2026-11-28",
    "timezone": "Asia/Jakarta",
    "currency": "IDR",
    "revenue_received_rupiah": 1450000,
    "order_value_created_rupiah": 1600000,
    "orders_created_count": 40,
    "orders_completed_count": 35,
    "outstanding_rupiah": 150000,
    "generated_at": "2026-11-28T10:00:00.000Z"
  },
  "request_id": "<uuid>"
}
```

Angka merupakan contoh kontrak, bukan data produksi. GET /owner/reports/staff-productivity memakai date yang sama dan mengembalikan cohort_basis=assigned_on_date, cutoff_at, serta items berisi staff_id, display_name, shift, station, order_count, completed_count, completion_percentage, stage_updates_count. Bila seorang staff memiliki dua snapshot shift dalam satu hari, shift/station utama NULL dan shift_groups merinci jumlah order per snapshot; total order tetap dihitung satu kali pada row staff.

### 11.14 Health

/health/live: proses hidup, tidak memanggil auth/WhatsApp/database.
/health/ready: migrasi sesuai versi, query SQLite ringan sukses, serta auth service dapat dijangkau melalui health readiness yang dikonfirmasi tersedia dari PRD auth. Probe auth berkala maksimum 15 detik memakai health endpoint, bukan token user yang disimpan. Kegagalan auth membuat ready 503; dispatcher WhatsApp gagal tidak membuat seluruh aplikasi unready.

Response health hanya status dan request_id, tanpa path DB, secret, hostname internal, versi dependency detail, atau stack trace.

## 12. Validasi dan error

### 12.1 Validasi field

| Field | Aturan |
| --- | --- |
| customer_name / display_name | Trim, 1–100 karakter, tolak control character |
| whatsapp_number | Wajib; normalisasi 08…/628…/+628… ke +628…; format akhir E.164 Indonesia, maksimum 15 digit |
| whatsapp_opt_in | Boolean wajib; bukan string true/false |
| weight_grams | JSON integer, 1–1000000 |
| total_rupiah | JSON integer, 0–1000000000 |
| service_id | Satu layanan aktif |
| estimated_ready_at | RFC3339 dengan zona; > now dan <= now+90 hari |
| notes | NULL atau 1–1000 karakter |
| pricing_note | NULL atau 1–500; wajib jika total 0 |
| expected_version | Integer > 0 |
| Idempotency-Key | UUID; tidak boleh kosong |
| customer_link_code | Base64url sesuai panjang hasil generator; case-sensitive |

Validasi format nomor tidak membuktikan nomor aktif, pemilik nomor, atau akun WhatsApp. Kasir perlu mengonfirmasi tujuan sebelum menyimpan order.

### 12.2 Katalog error

| HTTP | Code | Arti / perilaku client |
| --- | --- | --- |
| 400 | VALIDATION_ERROR | Field/format salah; tampilkan error, jangan retry otomatis |
| 401 | ACCESS_TOKEN_EXPIRED | Refresh sekali melalui auth existing |
| 401 | UNAUTHENTICATED | Sesi tidak valid; login ulang |
| 403 | ACCOUNT_DISABLED | Akun auth/lokal dinonaktifkan |
| 403 | FORBIDDEN | Role tidak boleh menjalankan aksi |
| 404 | ORDER_NOT_FOUND | Tidak ada atau tidak boleh dilihat customer |
| 404 | SERVICE_NOT_FOUND | Service tidak tersedia |
| 409 | ORDER_VERSION_CONFLICT | Refresh detail sebelum aksi baru |
| 409 | INVALID_STATUS_TRANSITION | Tahap tidak berurutan |
| 409 | ORDER_FINALIZED | Order selesai tidak dapat diubah |
| 409 | PAYMENT_ALREADY_RECORDED | Pelunasan sudah ada |
| 409 | CUSTOMER_ALREADY_LINKED | Order sudah tertaut |
| 409 | IDEMPOTENCY_KEY_REUSED | Key sama untuk payload/operasi berbeda |
| 409 | LINK_CODE_REISSUE_REQUIRED | Terbitkan kode penghubung baru |
| 422 | CUSTOMER_LINK_INVALID | Kode penghubung tidak valid, expired, revoked, atau consumed; jangan ungkap identitas |
| 422 | PAYMENT_AMOUNT_MISMATCH | Nominal tidak sama dengan total |
| 413 | PAYLOAD_TOO_LARGE | Kurangi payload |
| 415 | UNSUPPORTED_MEDIA_TYPE | Gunakan JSON |
| 429 | RATE_LIMITED | Ikuti Retry-After |
| 503 | AUTH_SERVICE_UNAVAILABLE | Jangan hapus token; coba lagi secara terkontrol |
| 503 | SERVICE_UNAVAILABLE | DB busy/disk/ketidaksiapan; mutasi ulang hanya dengan key sama |
| 500 | INTERNAL_ERROR | Tampilkan kegagalan umum dan request ID |

Error dari data resource diterapkan setelah autentikasi dan role guard. Customer yang menebak UUID order lain menerima 404 agar keberadaan order tidak bocor. Semua kegagalan transaksi mengembalikan response tanpa partial success.

## 13. Idempotensi

- Hash request dihitung dari body tervalidasi dan canonical, operation (method+route+resource ID), serta actor; jangan dari string JSON mentah yang urutan key-nya bisa berubah.
- Auth dan role tetap diperiksa sebelum mengembalikan response replay.
- Key yang sama, payload sama, operation sama: kembalikan status/body sukses tersimpan dengan X-Idempotent-Replay: true. Request ID response header memakai request saat ini; body request_id disesuaikan agar konsisten.
- Namespace penyimpanan adalah actor+operation+key sesuai skema. operation mencakup method, route, dan resource ID; key yang sama pada operation lain tidak dianggap replay. Client tetap wajib membuat key unik untuk setiap aksi baru.
- Penulisan hasil dan perubahan bisnis terjadi di transaksi yang sama; bila crash sebelum commit, keduanya tidak ada. Crash sesudah commit ditangani replay.
- Respons error validasi tidak disimpan; pengguna dapat memperbaiki request sebelum aksi berhasil.
- Replay create yang awalnya belum lunas bisa mengembalikan snapshot awal; client mengambil detail terkini setelah recovery. Replay tidak berarti kondisi order terkini masih sama.
- Unique payments.order_id, conditional version, dan unique log/outbox menjadi perlindungan tambahan terhadap duplikasi.

Kode penghubung akun merupakan pengecualian yang tidak menyimpan secret mentah, sebagaimana bagian 11.2. Refresh token auth tetap mengikuti kebijakan PRD auth; jangan menganggap Idempotency-Key API bisnis berlaku pada refresh existing.

## 14. Pembaruan status dalam hitungan detik

MVP memakai polling HTTPS; tidak memerlukan WebSocket, Redis, Kafka, atau server terpisah.

| Layar | Endpoint | Interval |
| --- | --- | --- |
| Status Cucian Saya | Detail/timeline order yang dipilih | 5 detik saat foreground |
| Daftar order pelanggan | GET /orders | 5 detik saat foreground |
| Antrean staff | GET /operations/queue | 5 detik saat foreground |
| Owner | Dua endpoint laporan | 30 detik saat foreground |
| Riwayat | GET /history | Saat dibuka, pull-to-refresh, atau kembali dari detail |

Client menghentikan polling ketika background/logout, menghindari request tumpang tindih, dan menambahkan jitter agar device tidak serempak. Saat error jaringan gunakan backoff 5 → 10 → 20 → 30 detik; saat foreground kembali, ambil data segera. Setelah mutasi, gunakan response server lalu refresh layar terkait.

Saat 401 expired, satu proses refresh bersama berlaku untuk seluruh request. Status tidak diubah secara optimistis sebelum server mengonfirmasi. Tampilkan waktu pembaruan terakhir dan kondisi offline; jangan menampilkan data cache sebagai status live tanpa penanda.

Target: perubahan commit terlihat pada layar aktif dalam p95 <= 7 detik pada jaringan uji yang dicatat. Ini target pengujian, bukan hasil benchmark. Polling tidak menjamin pembaruan saat aplikasi background; WhatsApp menjadi kanal pemberitahuan terpisah.

## 15. Notifikasi WhatsApp

### 15.1 Event dan template

| Transisi | event_type | Isi minimal |
| --- | --- | --- |
| Create ke diterima | order_diterima | Nomor order, layanan, estimasi selesai |
| Ke dicuci/dikeringkan/disetrika | status_berubah | Nomor order dan label status baru |
| Ke siap_diambil | siap_diambil | Nomor order dan pemberitahuan siap diambil |
| Ke selesai | selesai | Nomor order dan konfirmasi serah terima |

Satu status log menghasilkan satu logical notification. Ke siap_diambil tidak menghasilkan dua pesan status_berubah sekaligus siap_diambil. Data pesan bersumber snapshot order/log yang sudah commit.

Jika pelanggan tidak menyetujui notifikasi, event tetap dicatat skipped dengan alasan NO_OPT_IN. Tidak memicu pengiriman sungguhan saat pengembangan kecuali menggunakan akun/nomor uji yang memang disediakan untuk integrasi.

### 15.2 Dispatcher persisten

1. Poll pending yang due setiap 1 detik, batch maksimal 20.
2. Klaim row dengan lease 60 detik dalam transaksi pendek; set processing dan tambah attempt.
3. Lepaskan transaksi lalu panggil provider dengan timeout 10 detik.
4. Kirim notification.id sebagai idempotency reference bila provider mendukung.
5. Persist hasil dengan request/response metadata teredaksi. Simpan provider_message_id bila tersedia.
6. Retry transient failure maksimal 5 percobaan dengan delay 10 detik, 30 detik, 2 menit, 10 menit; untuk 429 hormati Retry-After dengan batas operasional.
7. Kesalahan permanen nomor/template/permission menjadi failed dan tidak diulang otomatis.
8. Lease expired setelah crash: rekonsiliasi dengan provider bila mungkin. Jika provider tidak mendukung deduplikasi/lookup dan hasil sebelumnya ambigu, tandai unknown untuk pemeriksaan operator; jangan selalu mengirim ulang yang berisiko duplikasi.

Pengiriman eksternal tidak dapat dijamin exactly-once hanya dengan transaksi SQLite. Unique outbox mencegah logical event ganda; jaminan deduplikasi jaringan tergantung provider. Catat kemampuan provider pada adapter dan uji kondisi timeout setelah provider menerima pesan.

### 15.3 Adapter

Kontrak internal: send(notification_id, recipient, template_key, template_version, parameters) → accepted/provider_message_id atau typed error transient/permanent/ambiguous.

Provider dipilih saat implementasi. Detail URL, secret, format template, webhook signature, persetujuan pesan, dan batas kirim mengikuti dokumentasi resmi provider yang dipilih. Tidak menambahkan endpoint webhook publik generik sebelum kontraknya diketahui. Jika webhook delivery diperlukan, definisikan autentikasi signature, replay window, event ID dedupe, dan state transition monotonic dalam revisi adapter.

Indikator Flutter harus membedakan enabled, pending, accepted/sent, delivered, failed, unknown, dan skipped. Label “Notifikasi WhatsApp Aktif” hanya berarti fitur dikonfigurasi dan opt-in tersedia, bukan bukti semua pesan berhasil.

## 16. Operasional SQLite dan konsistensi

- Satu replica API bisnis; tidak memakai PM2 cluster atau beberapa pod penulis pada volume yang sama.
- WAL memiliki satu writer pada satu waktu. Disk lokal/block storage yang cocok; database WAL tidak ditempatkan pada NFS.
- Transaksi write memakai immediate dan tidak menunggu jaringan.
- DB sibuk melewati timeout menghasilkan 503 terstruktur. Jangan mengulang mutasi di service secara tidak terbatas.
- Query berat laporan dibatasi rentang/pagination; pantau event-loop delay karena bun:sqlite memiliki API sinkron.
- Gunakan prepared statements dan whitelist nama kolom/sort. Tidak menggabungkan field user menjadi SQL.
- foreign key, unique, CHECK, version compare, dan audit diuji pada SQLite sebenarnya.
- Graceful shutdown: stop menerima request, hentikan klaim notifikasi baru, tunggu request dan send yang berjalan maksimal 20 detik, tutup koneksi DB. Job belum tuntas dipulihkan melalui lease.
- Integritas historis dijaga dengan immutable log serta snapshot service/pricing/shift.

Ketika muncul kebutuhan banyak replica, antrean writer membesar, atau target latency gagal karena SQLite, evaluasi PostgreSQL dan worker bersama. Migrasi tersebut tidak dijanjikan sekadar mengganti connection string; transaksi, index, dan tipe data harus diuji ulang.

## 17. Keamanan dan privasi

1. HTTPS production untuk Flutter, auth service, dan provider.
2. Tidak mengimplementasikan login password/OTP sendiri, menyimpan Google ID token, atau menerbitkan JWT WashTrace tambahan.
3. Auth service memegang secret JWT dan data sesi; API bisnis hanya memakai verifikasi online.
4. Terapkan RBAC dan kepemilikan pada list, detail, timeline, history, dan seluruh endpoint turunannya.
5. QR order dapat ditebak dan bukan secret; hasil resolve tetap dilindungi role.
6. Redaksi Authorization, link code, body login/refresh, nomor WhatsApp utuh, serta secret provider dari semua log.
7. Detail pelanggan dibatasi kebutuhan role. Telepon hanya muncul di detail staff yang memerlukan kontak; tidak di dashboard agregat atau list publik.
8. Escape nama/catatan jika dirender sebagai HTML/label. QR payload tidak pernah dieksekusi.
9. Security headers sesuai Hono secure headers; origin allowlist hanya jika Flutter web ditambahkan. CORS tidak menggantikan autentikasi mobile.
10. Default rate limit bisnis 180 request/menit per user aktif; mutasi 60/menit, pembuatan link code 5/menit, resolve QR 60/menit. Batas IP di proxy disetel untuk NAT bersama, tidak dipercaya dari X-Forwarded-For sembarang.
11. Rate limit auth mengikuti service existing (PRD: 20/menit per IP gabungan login/refresh/logout). Jangan menerapkan angka tersebut ke seluruh polling /auth/me tanpa evaluasi.
12. Database/backup berisi data pribadi; akses filesystem dibatasi user service/operator. Secret dari environment/secret manager, tidak masuk Git/image.
13. Tidak ada public role-management API, debug bypass auth, endpoint SQL, atau penyimpanan token pada query string.
14. Retensi awal log aplikasi 14 hari dan backup 7 hari; retensi data order dan data pribadi perlu ditetapkan pemilik sebelum rilis. Jangan menghapus ledger/audit secara otomatis tanpa kebijakan.

## 18. Build Bun dan container ringan

### 18.1 Runtime

Gunakan Bun sebagai package manager, test runner, serta runtime server. TypeScript strict dan typecheck terpisah tetap wajib karena menjalankan/build TypeScript tidak otomatis membuktikan type correctness.

Dependensi minimal yang diusulkan: Hono, satu validator schema, satu library QR hanya jika generasi gambar dilakukan di backend pada revisi berikutnya. Database memakai bun:sqlite; tidak memerlukan driver Node native tambahan. Saat ini QR digambar Flutter sehingga dependency QR backend tidak wajib.

Pin versi Bun, package version, base image digest, dan bun.lock saat implementasi. Jangan mengklaim versi “latest” reproducible.

### 18.2 Executable standalone

Sediakan target distribusi executable:

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun build --compile --minify --target=bun-linux-x64 src/main.ts --outfile dist/washtrace
```

Untuk ARM64 buat artifact tersendiri dengan target bun-linux-arm64 dan uji di platform tersebut. Command ini mendefinisikan pipeline yang harus dibuat; dokumen ini tidak menyertakan source implementasi yang dapat langsung dibuild.

`bun build --compile` membundel kode dan runtime Bun menjadi executable mandiri. Host final tidak memerlukan instalasi Bun atau Node.js terpisah, tetapi hasilnya tetap membawa runtime Bun dan bukan janji seluruh TypeScript telah menjadi machine code AOT. Pilihan ini juga tidak menjamin TPS tertentu.

### 18.3 Pola Dockerfile multi-stage

Contoh rancangan untuk Linux amd64/glibc; tag dan digest final dipin CI:

```dockerfile
ARG BUN_VERSION
ARG RUNTIME_IMAGE
FROM oven/bun:${BUN_VERSION} AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN bun run typecheck
RUN bun build --compile --minify --target=bun-linux-x64 src/main.ts --outfile /out/washtrace

FROM ${RUNTIME_IMAGE} AS runtime
WORKDIR /app
COPY --from=build --chown=65532:65532 /out/washtrace /app/washtrace
USER 65532:65532
ENV APP_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/data/washtrace.sqlite
EXPOSE 3000
ENTRYPOINT ["/app/washtrace"]
CMD ["serve"]
```

- RUNTIME_IMAGE menggunakan Debian slim berbasis glibc yang dipin dan menyediakan ca-certificates serta shared libraries yang benar-benar dibutuhkan binary; verifikasi dependensi dengan ldd di CI. Distroless hanya setelah kompatibilitas binary, library, dan sertifikat dibuktikan.
- Sesuaikan proses typecheck agar dev dependency yang dibutuhkan tersedia di builder; jangan hanya install production dependency sebelum typecheck.
- Runtime hanya berisi executable dan kebutuhan sistem; tidak menyalin node_modules, source, package manager, compiler, database, atau secret.
- Jangan menjalankan binary glibc di Alpine/musl tanpa target dan pengujian yang cocok.
- Jangan memakai FROM scratch secara otomatis: binary mandiri tetap dapat memerlukan library sistem dan sertifikat HTTPS.
- Volume /data wajib writable oleh UID/GID service; root filesystem dapat read-only dengan writable /data dan /tmp terbatas.
- Satu replica, CPU awal 0,5–1 vCPU, memory limit awal 256 MiB. Ini titik awal sizing yang harus diukur.
- Target image compressed <= 150 MiB dan idle RSS <= 128 MiB adalah sasaran engineering, bukan ukuran yang sudah dibuktikan.
- Health probe dari platform memanggil endpoint HTTP, tidak memerlukan curl di dalam runtime image.
- Kubernetes/OpenShift: sesuaikan arbitrary UID/fsGroup dan permission volume; jangan mengandalkan runtime root untuk chmod volume.

### 18.4 Commands aplikasi

| Command rancangan | Fungsi |
| --- | --- |
| washtrace serve | Jalankan API dan dispatcher |
| washtrace migrate | Terapkan migrasi dengan checksum |
| washtrace backup --output <path> | Snapshot konsisten dan integrity check |
| washtrace provision-role --auth-user-id <uuid> --role <role> --reason <text> | Provisioning terkontrol oleh operator |
| washtrace cleanup | Bersihkan idempotensi/kode expired dan histori teknis sesuai retensi |

Default deploy menjalankan migrate satu kali sebelum serve pada volume yang sama. Gagal migrasi menggagalkan deployment; tidak menjalankan downgrade otomatis.

## 19. Konfigurasi environment

| Variabel | Default / aturan |
| --- | --- |
| APP_ENV | development/test/production |
| PORT | 3000 |
| DATABASE_PATH | ./data/washtrace.sqlite lokal; /data/washtrace.sqlite container |
| BUSINESS_TIMEZONE | Asia/Jakarta |
| AUTH_BASE_URL | Wajib; root service existing, URL HTTPS production |
| AUTH_ISSUER | Wajib; identitas auth yang telah dikonfirmasi |
| AUTH_ME_TIMEOUT_MS | 2000 |
| AUTH_READINESS_PATH | /api/v1/health/ready sesuai deployment existing; konfirmasi saat integrasi |
| LOG_LEVEL | info production |
| MAX_JSON_BYTES | 32768 |
| API_RATE_LIMIT_PER_USER_MINUTE | 180 |
| MUTATION_RATE_LIMIT_PER_USER_MINUTE | 60 |
| LINK_CODE_TTL_SECONDS | 600 |
| IDEMPOTENCY_RETENTION_DAYS | 7 |
| NOTIFICATION_ENABLED | false untuk lokal tanpa provider; true untuk environment integrasi |
| WHATSAPP_PROVIDER | Nama adapter yang diimplementasikan |
| WHATSAPP_API_BASE_URL | Wajib bila aktif; allowlist host |
| WHATSAPP_API_TOKEN | Secret wajib bila aktif |
| WHATSAPP_SENDER_ID | Sesuai provider |
| WHATSAPP_TIMEOUT_MS | 10000 |
| NOTIFICATION_MAX_ATTEMPTS | 5 |
| TRUSTED_PROXY_CIDRS | Kosong secara default; hanya proxy yang disetujui |

JWT_SECRET, GOOGLE_WEB_CLIENT_ID, serta database sessions/refresh_tokens tetap konfigurasi milik auth service, tidak diperlukan pada WashTrace.

Startup memvalidasi URL, permission DB, migrasi, konfigurasi provider bila aktif, dan nilai batas positif. NOTIFICATION_ENABLED=false menghasilkan skipped/PROVIDER_DISABLED yang tampak di status; environment tersebut tidak boleh dinyatakan lulus acceptance pengiriman WhatsApp.

## 20. Backup, restore, dan release

- Backup harian memakai snapshot konsisten, misalnya VACUUM INTO pada koneksi terpisah/command administratif, ke file baru. Jangan menyalin hanya file sqlite ketika WAL aktif.
- Hindari menjalankan backup sinkron besar pada request thread API. Perintah backup terpisah berbagi batas konkurensi SQLite dan memakai disk lokal.
- Setelah snapshot selesai, jalankan integrity_check dan foreign_key_check; simpan checksum lalu pindahkan hasil ke penyimpanan terpisah dengan kontrol akses.
- Retensi awal 7 backup harian; target RPO 24 jam dan RTO 1 jam harus dibuktikan latihan.
- Restore: hentikan API/dispatcher, restore ke file baru, verifikasi checksum/schema/integritas, periksa permission, rekonsiliasi nomor order tercetak, lalu aktifkan service.
- State notifikasi yang pernah accepted/sent tidak langsung diubah menjadi pending setelah restore. Rekonsiliasi periode sejak backup untuk menghindari pesan ganda dan kehilangan event.
- Backup auth service dilakukan pemilik auth secara terpisah. Dokumentasikan dampak restore auth terhadap identitas/sesi dan restore bisnis terhadap data pelanggan.
- Release menggunakan backup sebelum migrasi, satu writer/migrator, readiness gate, smoke test, dan rollback aplikasi hanya jika schema kompatibel.
- Jangan memulihkan backup lama sebagai rollback rutin tanpa mengakui transaksi setelah backup akan hilang.

## 21. Observabilitas dan target non-fungsional

Log JSON: timestamp, level, service, environment, request_id, route template, method, status, duration_ms, actor_user_id internal bila sudah diverifikasi, error_code. Hindari URL mentah yang mungkin memuat data pencarian.

Metrik minimum: request count/latency, auth dependency latency/error, SQLite busy/transaction duration, event-loop delay, order transitions rejected, queue length, notification pending age, send attempts/failure/unknown, RSS dan ukuran disk DB/WAL.

| Parameter | Target uji awal |
| --- | --- |
| p95 baca detail/list | <= 500 ms termasuk satu validasi auth hangat pada LAN uji |
| p95 create/transisi | <= 750 ms, tidak menunggu provider WhatsApp |
| Pembaruan layar aktif | p95 <= 7 detik sejak commit |
| Persistensi | Restart tidak menghilangkan order, log, payment, atau outbox commit |
| Konsistensi mutasi | Tidak ada order tanpa log awal atau transisi tanpa log/outbox |
| Beban uji awal | 20 client bersamaan, polling + mutasi realistis, minimal 10 menit |
| Dataset uji | 10.000 order dengan riwayat dan notifikasi representatif |
| Create sampai print | Kasir menyelesaikan alur < 2 menit pada uji kegunaan |

Angka adalah target rancangan yang disesuaikan setelah pengukuran. Rekam spesifikasi host, versi Bun/SQLite, ukuran DB, latency auth/provider, p50/p95/p99, error rate dan throughput. Jangan menjanjikan peningkatan TPS hanya karena mengganti Node.js dengan Bun; verifikasi alur end-to-end, terutama validasi auth online dan disk.

## 22. Traceability PRD dan Figma

| Acuan | Implementasi |
| --- | --- |
| FR-01–04, Form Login | Google Sign-In mengganti nomor HP/password; routing berdasarkan GET /me; bukan password recovery lokal |
| FR-05 | role dan capabilities dari server |
| FR-06–10, Form Kasir | POST /orders dan validasi data |
| FR-11 | sequence + unique order_number |
| FR-12 | label QR stabil dan print-events |
| FR-13 | total_rupiah manual, payment_status dan pencatatan pelunasan |
| FR-14 | POST /orders/resolve-qr khusus operational |
| FR-15, Form Antrean Staff | GET /operations/queue, total_active, kartu dan next_action |
| FR-16–17 | state machine snapshot + version compare |
| FR-18 | completion dari siap_diambil oleh cashier/operational |
| FR-19 | order_status_logs append-only |
| FR-20–21, Form Pelanggan | Detail, scope customer_user_id, timeline lima tahap dan skipped |
| FR-22 | notification-status dengan kondisi nyata dan opt-in |
| FR-23 | outbox pada create/transisi dan dispatcher |
| FR-24, Form Owner | daily report dengan pendapatan berbasis payment |
| FR-25 | cohort assignment dan laporan produktivitas |
| FR-26–27, form riwayat cucian | /history, default all, scope berdasarkan role |
| FR-28 | Filter tanggal/status/pencarian P1 |

Figma memperlihatkan contoh order aktif pada Riwayat, biaya/pembayaran pada pelanggan, tombol Ubah ke Disetrika dan Selesai dan Serahkan pada antrean, serta ringkasan pendapatan dan kartu staff pada owner. Data contoh dan ejaan label mockup tidak dijadikan constraint database.

## 23. Rencana pengujian dan acceptance criteria revisi

Gunakan bun:test, SQLite file sementara per suite integrasi, adapter auth/provider yang dapat diinjeksi, dan clock terkontrol. Jangan membuat endpoint bypass auth di production.

| ID | Skenario | Hasil wajib |
| --- | --- | --- |
| WT-AC-01 | Google login baru, lalu GET /me | Satu app_user customer terkait auth UUID; tanpa password lokal |
| WT-AC-02 | Dua GET /me pertama bersamaan untuk UUID sama | Satu app_user; tidak ada duplikasi |
| WT-AC-03 | Token expired/logout/disabled | 401 expired / 401 unauthenticated / 403 disabled sesuai kasus |
| WT-AC-04 | Auth timeout atau response invalid | 503; tidak fallback mempercayai JWT decode |
| WT-AC-05 | Customer mengirim role owner pada profil/order | Ditolak, role tidak berubah |
| WT-AC-06 | Customer menebak order orang lain melalui detail/timeline/history | 404 atau list kosong sesuai endpoint; tidak ada data bocor |
| WT-AC-07 | Customer memasukkan nomor HP sama dengan order orang lain | Tidak menautkan order otomatis |
| WT-AC-08 | Create valid oleh cashier | Order+nomor+log awal+outbox+audit commit bersama; label dapat dibaca |
| WT-AC-09 | Create tanpa nama/nomor/berat/estimasi/total | 400, tidak ada partial row |
| WT-AC-10 | Link code expired/dipakai bersamaan | Paling banyak satu transaksi sukses; order lain tidak tertaut |
| WT-AC-11 | Walk-in tanpa link code | Berfungsi untuk staff dan WA; tidak terlihat oleh customer acak |
| WT-AC-12 | Scan QR valid/invalid/URL | Valid membuka order tepat; invalid ditolak; tidak ada fetch URL |
| WT-AC-13 | Transisi tepat satu tahap | Status, version, log, dan outbox konsisten |
| WT-AC-14 | Loncat tahap atau mundur | 409, seluruh data tetap |
| WT-AC-15 | Cuci Kering dikeringkan → siap_diambil | Diterima; setrika skipped tanpa log palsu |
| WT-AC-16 | Dua mutasi berbeda dengan expected_version sama | Satu sukses, lainnya 409; tidak ada log/notifikasi ganda |
| WT-AC-17 | Retry create/transisi dengan key sama | Hasil sukses yang sama; tidak membuat transaksi ganda |
| WT-AC-18 | Key sama tetapi payload berbeda | 409 IDEMPOTENCY_KEY_REUSED |
| WT-AC-19 | Printer gagal/cetak ulang | Order/QR sama, tidak ada order baru |
| WT-AC-20 | Completion dari siap_diambil | Selesai, keluar antrean, masuk filter completed, log/outbox tercatat |
| WT-AC-21 | Ubah order/payment sesudah selesai | 409 ORDER_FINALIZED |
| WT-AC-22 | Pelunasan benar/kurang/dua kali | Berhasil sekali; nominal salah ditolak; ledger tidak ganda |
| WT-AC-23 | Owner/cashier mencoba transisi proses | 403; operational yang berwenang dapat melakukannya |
| WT-AC-24 | Provider gagal setelah status commit | Status tetap tersimpan; retry/failed/unknown terlihat |
| WT-AC-25 | Restart saat job processing | Lease dipulihkan dan tidak menganggap pesan pasti belum dikirim |
| WT-AC-26 | Notifikasi siap_diambil | Satu logical event, bukan dua template |
| WT-AC-27 | Opt-in false/provider disabled | Skipped, tidak ada pengiriman, tidak diklaim terkirim |
| WT-AC-28 | Dashboard dekat pergantian hari WIB | Range UTC benar; revenue berdasarkan paid_at, bukan created_at order |
| WT-AC-29 | Produktivitas denominator nol atau staff membantu order lain | NULL untuk nol; tidak menghitung order dua kali |
| WT-AC-30 | Polling layar aktif | Target p95 <= 7 detik pada kondisi uji tercatat |
| WT-AC-31 | Restart service dengan DB persisten | Order, payment, outbox, dan mapping akun tetap ada |
| WT-AC-32 | Restore backup ke DB terpisah | Integritas, relasi, nomor order, dan outbox direkonsiliasi |
| WT-AC-33 | Executable dalam final image | Health, SQLite, HTTPS ke auth/provider uji, dan migrasi berjalan tanpa Node terpisah |
| WT-AC-34 | Rate limit/body/log | 429/413 sesuai kontrak; token/kode/nomor utuh tidak muncul di log |

AC-01 PRD lama berbasis nomor HP/password digantikan WT-AC-01–07 sesuai instruksi terbaru. AC-02–11 PRD tetap ditelusuri melalui create, QR, workflow, ownership, WhatsApp, dan laporan, dengan asumsi laporan dinyatakan pada bagian 8.

Verifikasi manual tambahan: login Google pada Android debug/release, pairing pelanggan–kasir, scan label cetak nyata, print failure/reprint, seluruh role, logout saat polling, dan pesan WhatsApp ke nomor uji. Uji yang hanya menggunakan mock provider tidak membuktikan pengiriman WhatsApp production.

## 24. Tahapan implementasi, deliverable, dan keputusan tersisa

### 24.1 Tahapan

1. Konfirmasi environment auth dan kontrak GET /auth/me; setup Bun/Hono, migrasi, app_users, dan role provisioning.
2. Master workflow, create order atomik, relasi pelanggan, nomor unik, dan label.
3. Antrean, resolve QR, transisi, completion, timeline, ownership, dan idempotensi.
4. Pembayaran manual, persistent outbox, dispatcher, dan adapter WhatsApp.
5. Integrasi Flutter enam layar dengan perubahan login Google dan field biaya manual.
6. P1 laporan owner, filter, indikator notifikasi; pengujian kontrak, beban, backup/restore.
7. Build executable/container, smoke test target platform, dan panduan operasional.

### 24.2 Deliverable implementasi

Source TypeScript, bun.lock, konfigurasi Bun/TypeScript, migrasi dengan checksum, OpenAPI 3.1 sesuai kontrak ini, .env.example tanpa secret, automated tests prioritas, Dockerfile multi-stage, executable per arsitektur, README integrasi Flutter/auth/printer, command role provisioning/backup/cleanup, dan hasil pengujian dengan bukti lingkungan.

Dokumen spesifikasi ini adalah acuan deliverable tersebut; source, OpenAPI executable, dan container belum dibuat oleh permintaan penulisan dokumen ini.

### 24.3 Keputusan yang wajib ditutup sebelum pilot

| Keputusan/input | Default yang telah disiapkan | Dampak jika berbeda |
| --- | --- | --- |
| Auth URL, issuer, audience, Google client ID yang diperbolehkan | Menggunakan kontrak PRD existing tanpa endpoint rekaan | Konfigurasi adapter dan Google Flutter |
| Workflow Satuan/Karpet | Satuan dengan setrika; Karpet tanpa setrika | Ubah master sebelum order baru dibuat |
| Tarif masing-masing layanan | Manual total rupiah | Revisi form Flutter; tarif otomatis memerlukan model tambahan |
| Pembayaran sesudah selesai | Belum didukung karena finalitas order | Perlu revisi ledger/finalitas sebelum digunakan |
| Penautan akun pelanggan | Kode akun sekali pakai yang ditunjukkan ke kasir | UI memerlukan layar/komponen kode |
| Perangkat/protokol printer | Flutter sebagai pengendali printer | Pilih paket dan ukuran label, uji fisik |
| Provider WhatsApp, template, delivery callback | Adapter generik dengan status pengiriman yang jujur | Implementasi dan uji provider nyata |
| Identitas owner/staff awal dan shift | Provisioning operator berdasarkan UUID | Tidak boleh diberikan lewat registrasi pelanggan |
| Definisi produktivitas yang diinginkan owner | Cohort assignment harian | Perhitungan bisa perlu assignment per tahap |
| Retensi data order/pribadi | Belum ditentukan | Tetapkan kebijakan sebelum rilis publik |

Seluruh keputusan di atas tetap terlihat sebagai asumsi/prasyarat. Tidak ada kredensial, client ID, tarif bisnis resmi, atau hasil performa yang diisi secara rekaan.

## 25. Referensi teknis resmi

Referensi diverifikasi saat penyusunan. Detail produk WashTrace berasal dari sumber bagian 1; API, skema tambahan, dan default operasional merupakan rancangan dalam dokumen ini.

- [Bun — SQLite](https://bun.sh/docs/runtime/sqlite): driver bun:sqlite, prepared statements, transaksi sinkron, dan WAL.
- [Hono — Bun](https://hono.dev/docs/getting-started/bun): menjalankan Hono pada Bun.
- [Bun — Compiler](https://bun.sh/docs/compiler): executable mandiri dan perbedaan build --compile dengan opsi AOT.
- [Bun — Single-file executable](https://bun.sh/docs/compiler/executables): bundling runtime dan target platform.
- [SQLite — Write-Ahead Logging](https://www.sqlite.org/wal.html): konkurensi, WAL, dan batas filesystem jaringan.
- [SQLite — VACUUM INTO](https://www.sqlite.org/lang_vacuum.html): snapshot konsisten untuk backup.

Kebijakan verifikasi Google dan sesi mengikuti PRD auth existing. Integrasi tidak memperluas alur ke Google API, Firebase Auth, OTP WhatsApp, atau penyimpanan password.

