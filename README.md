# WashTrace Service

Backend bisnis WashTrace (Bun + Hono + TypeScript + SQLite). Autentikasi memakai Google Auth service existing; spesifikasi lengkap ada di `Spesifikasi-Teknis-Backend-WashTrace.md`.

## Menjalankan lokal

```sh
bun install
cp .env.example .env        # sesuaikan AUTH_BASE_URL / AUTH_ISSUER
bun run dev                 # http://localhost:3000, migrasi otomatis di non-production
bun run typecheck && bun test
```

- Swagger: `http://localhost:3000/docs` (`ENABLE_DOCS=false` untuk menonaktifkan)
- REST client: `api.http`

## Role

Login pertama (`GET /api/v1/me`) membuat akun `customer`. Role staff/owner hanya lewat operator:

```sh
bun src/main.ts provision-role --auth-user-id <uuid-auth> --role cashier --reason "Kasir baru" [--shift Pagi --station Kasir]
# di container:
docker compose run --rm washtrace-service provision-role --auth-user-id <uuid> --role owner --reason "..."
```

## Perintah

| Perintah | Fungsi |
| --- | --- |
| `serve` | API + dispatcher WhatsApp (bila `NOTIFICATION_ENABLED=true`) |
| `migrate` | Terapkan migrasi (checksum dicek) |
| `backup --output <path>` | `VACUUM INTO` + integrity/foreign key check + sha256 |
| `cleanup` | Hapus idempotensi dan kode penghubung kedaluwarsa |
| `healthcheck` | Cek `/health/live` lokal |

Contoh di container: `docker compose run --rm washtrace-service backup --output /backups/washtrace-$(date +%F).sqlite`.

## WhatsApp

Adapter `webhook` mengirim `POST` JSON (`to`, `text`, `template_key`, `parameters`, `notification_id`) dengan `Authorization: Bearer <WHATSAPP_API_TOKEN>` dan `Idempotency-Key: <notification_id>`. Cocok diteruskan lewat n8n ke provider WhatsApp mana pun. Status `accepted` berarti receiver menerima request, bukan pesan sampai ke pelanggan.

## Deploy (Docker Compose)

```sh
docker compose up -d --build   # migrate dijalankan dulu, lalu serve di 127.0.0.1:3040
```

## Web dan akses karyawan

Buka `http://localhost:3000/` atau, setelah deployment, `https://washtrace.nxt.my.id/`. Masuk menggunakan Google. Akun Google terverifikasi `wastraceowner@gmail.com` menjadi pemilik saat pertama masuk. Karyawan harus masuk sekali terlebih dahulu; pemilik kemudian dapat memilih peran kasir atau operasional, menonaktifkan akun, atau mengembalikannya ke pelanggan pada bagian **Akses karyawan**. Web saat ini menampilkan pesanan aktif dan laporan harian pemilik; pengelolaan transaksi masih melalui API.

Google OAuth client ID default adalah client ID WashTrace yang diberikan; atur `GOOGLE_CLIENT_ID` jika perlu. Di Google Cloud Console, tambahkan `https://washtrace.nxt.my.id` sebagai authorized JavaScript origin (tambahkan `http://localhost:3000` untuk pengembangan), dan konfigurasikan layar persetujuan serta pengguna uji jika aplikasi masih dalam mode testing. Domain dan HTTPS harus dikonfigurasi pada DNS dan reverse proxy; aplikasi ini tidak membuat DNS atau sertifikat. Jalankan migrasi sebelum memulai versi baru di production. Token Google diverifikasi melalui Google pada setiap permintaan dan disimpan hanya dalam memori tab browser; sesi berakhir saat token kedaluwarsa atau halaman dimuat ulang.
