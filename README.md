# WA API Services

Node.js WhatsApp API server dengan dukungan multi-service: Baileys, whatsapp-web.js (WAWeb), dan Venom. Mendukung multi-session, webhook, autentikasi API key, pengiriman pesan (text, image, document, audio, video), serta stabilitas 24/7 dengan reconnect terkontrol.

## Setup

- Install dependencies: `npm i`
- Buat file `.env` di root:
  - `PORT=3000`
  - `API_KEY=your-secret-key` (opsional; jika tidak diset, rute tidak membutuhkan API key)
  - `URL_WEBHOOK=http://your-backend/webhook`
  - `WHATSAPP_SERVICE=baileys` (opsi: `baileys`, `waweb`, `venom`)
  - `BAILEYS_LOG_LEVEL=error` (opsi: `silent`, `error`, `info`)
  - `LOG_VERBOSE=0` (set `1` untuk log koneksi lebih detail)
- Jalankan server: `node Index.js`

## Autentikasi

- Semua endpoint dilindungi oleh header `x-api-key` bila `API_KEY` diset di `.env`.
- Header: `x-api-key: <API_KEY>`

## Pemilihan Service

- `WHATSAPP_SERVICE` menentukan implementasi koneksi:
  - `baileys`: @whiskeysockets/baileys (tanpa browser)
  - `waweb` atau `wawebjs`: whatsapp-web.js (Chromium)
  - `venom`: venom-bot

API seluruh service diseragamkan: event webhook, helper kirim pesan, health monitor, dan penghapusan folder session saat logout.

## Folder Session

- Kredensial tiap sesi disimpan di `sessions/<sessionId>`.
- Saat `disconnected` karena logout (device/API), folder `sessions/<sessionId>` dihapus agar scan ulang dengan `sessionId` yang sama selalu memunculkan QR baru.

## Endpoint

Base path: `http://<host>:<PORT>/`

- `POST /start-session`
  - Body: `{ "sessionId": "<id>" }`
  - Efek: Buat/inisialisasi sesi WhatsApp. QR akan dikirim via webhook (`event: qr`).
  - Response contoh: `{ "ok": true }` atau `{ "ok": true, "message": "session exists" }`

- `GET /status/:sessionId`
  - Mendapatkan status sesi.
  - Response contoh: `{ "sessionId": "<id>", "connected": true }`

- `DELETE /logout/:sessionId`
  - Logout sesi dan hapus folder `sessions/<id>`.
  - Response: `{ "ok": true }`

- `POST /set-webhook`
  - Body: `{ "url": "http://your-backend/webhook" }`
  - Mengatur URL webhook runtime (override `URL_WEBHOOK`).
  - Response: `{ "ok": true }`

- `POST /send-message`
  - Body:
    - `sessionId` (string, wajib)
    - `number` (string; boleh nomor `628xxx` atau JID seperti `xxx@c.us`, `xxx@s.whatsapp.net`, `xxx@g.us` untuk grup)
    - `type` (opsional: `text`, `image`, `document`/`file`, `audio`, `video`)
    - `message` (opsional untuk teks/caption)
    - `url` (opsional untuk media; server akan mengambil konten dari URL)
    - `fileName` (opsional untuk document/audio/video)
    - `mimetype` (opsional; default `application/octet-stream`)
    - `ptt` (opsional boolean; untuk audio sebagai voice note)
  - Response sukses: `{ "success": true, "message_id": "<id>", "number": "<jid>", "type": "<type>" }`
  - Response error umum:
    - 404: `{ "success": false, "error": "not_found", "message": "Session not found" }`
    - 409: `{ "success": false, "error": "session_not_connected", "message": "WhatsApp session not connected" }`
    - 500: `{ "success": false, "error": "send_failed", "message": "Failed to obtain message id" }` atau `{ "success": false, "error": "exception", "message": "<error string>" }`

## Webhook

Semua event webhook mengirim body JSON: `{ "sessionId": "<id>", "event": "<event>", ...payload }` ke `URL_WEBHOOK`.

Event yang dikirim:
- `qr`
  - Payload: `{ "qr": "<qr string>" }`
- `qr_limit_reached`
  - Payload: `{ "reason": "QR not scanned in time" }`
- `connecting`
  - Payload: `{}`
- `connected`
  - Payload: `{ "phone": "<msisdn>" }` (mis: `6281234567890`)
- `reconnecting`
  - Payload: `{}`
- `disconnected`
  - Payload: `{ "reason": "logged_out" }`
  - Catatan: Hanya dikirim jika benar‑benar logout (device/API), bukan karena gangguan jaringan.
- `incoming_message`
  - Payload: `{ "from": "<jid @c.us>", "type": "chat", "text": "...", "message_id": "<id>" }`
- `outgoing_message`
  - Payload: `{ "to": "<jid @c.us>", "type": "chat", "text": "...", "message_id": "<id>" }`
- `message_status`
  - Payload: `{ "message_id": "<id>", "to": "<jid @c.us>", "status": "PENDING|SENT|DELIVERED|READ|PLAYED", "sequence": <number>, "type": "chat" }`

Contoh penerimaan di backend (Laravel):
- `sessionId` dan `event` diambil langsung dari body.
- `payload` adalah seluruh field selain `sessionId` dan `event`.
- Mapping status dan pembaruan database mengikuti event.

## Stabilitas & Logging

- Reconnect terkontrol dengan exponential backoff + jitter; tidak berjalan bila koneksi sudah `open/connected`.
- Health monitor menjadwalkan reinit hanya ketika koneksi stale (>5 menit) dan tidak `connecting`.
- Logging terminal rapi satu baris; kontrol tingkat log internal Baileys via `BAILEYS_LOG_LEVEL`; set `LOG_VERBOSE=1` untuk melihat detail reinit/health.

## Catatan Media

- Untuk `image`, `document`/`file`, `audio`, `video`: masukkan `url` yang dapat di‑fetch publik.
- Server akan mengambil konten dari `url` (stream/arrayBuffer), dan mengirim ke WhatsApp sesuai tipe.

## Konvensi JID

- Nomor pengguna: `628xxxxxxxxxx@c.us` untuk WAWeb/Venom atau `@s.whatsapp.net` untuk Baileys secara internal; server menormalisasi output webhook ke `@c.us`.
- Grup: `xxxxxxxxxx-xxxxxxxxxx@g.us`. Kirim ke grup dengan `number` berakhiran `@g.us`.

## Perubahan Perilaku

- Tidak ada validasi “not registered number” di endpoint kirim pesan (request langsung dicoba selama sesi `connected`).
- Event `disconnected` hanya saat logout nyata; gangguan koneksi menghasilkan `reconnecting` dan reinit terjadwal.

## Tips Operasional

- Jalankan satu instance server untuk setiap `sessionId` yang aktif agar tidak terjadi konflik koneksi.
- Pastikan `URL_WEBHOOK` reachable dan cepat; gunakan retry di backend jika perlu.
- Gunakan `API_KEY` untuk melindungi endpoint dari akses tidak sah.
- Pastikan waktu sistem akurat dan jaringan tidak memblok WebSocket.