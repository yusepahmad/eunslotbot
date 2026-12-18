# Bot Slot Uang Bohongan 🎰

Bot Telegram untuk teman-teman: saldo berupa **koin bohongan**, bukan uang asli. Pemain cukup mengirim emote slot 🎰 ke chat; bot membaca hasilnya, memotong taruhan, dan menambah saldo kalau menang.

## Kebutuhan

- Node.js 22.13 atau lebih baru
- Bot Telegram dari [@BotFather](https://t.me/BotFather) (token diisi ke `KEY_BOT`)

## Setup

```bash
npm install
cp .env.example .env   # lalu isi KEY_BOT (kalau .env belum ada)
npm start
```

1. Jalankan bot dulu dengan `ADMIN_IDS` kosong.
2. Chat bot di private, kirim `/id`, catat **ID kamu**.
3. Isi `ADMIN_IDS=<ID kamu>` di `.env`, lalu jalankan ulang `npm start`.

Semua perintah bot memakai long polling, jadi tidak perlu server publik. Hanya boleh ada satu bot yang berjalan dengan token yang sama.

## Tes pertama: private chat

1. Kirim `/start` → saldo awal muncul.
2. `/saldo`, `/taruhan 100`, `/taruhan 1.000` (titik ribuan boleh).
3. Kirim emote 🎰 beberapa kali → saldo berkurang saat kalah, bertambah saat menang.
4. Set taruhan lebih besar dari saldo, lalu kirim 🎰 → saldo tidak berubah dan bot memberi peringatan.
5. Sebagai admin: `/isi @username 5000` sebelum orangnya pernah chat bot → saldo itu masuk sekali saat dia pertama kali memakai bot.

## Tes di grup

Agar bot bisa melihat emote 🎰 yang dikirim user di grup, bot harus bisa membaca pesan biasa:

1. Di @BotFather, kirim `/setprivacy`, pilih bot, lalu **Disable**.
2. Keluarkan bot dari grup lalu masukkan lagi (atau jadikan admin grup) supaya pengaturan berlaku.
3. Di grup, kirim `/id@NamaBot` untuk melihat ID grup, lalu isi `ALLOWED_GROUP_IDS` di `.env` (opsional tapi disarankan). Kosong berarti semua grup diizinkan.
4. Jalankan ulang bot. Di grup, command bisa ditulis `/saldo@NamaBot` atau `/saldo`.

Saldo bersifat global per user: sama di private chat dan di semua grup.

## Command

### User

| Command / aksi | Fungsi |
|---|---|
| `/start` | Daftar, dapat saldo awal, lihat cara main |
| `/saldo` | Cek saldo dan taruhan saat ini |
| `/taruhan [jumlah]` | Lihat atau ubah taruhan per spin |
| Kirim emote 🎰 | Spin memakai taruhan tersimpan |
| `/top` | 5 saldo tertinggi |
| `/id` | Lihat ID Telegram kamu dan ID chat |

### Admin (`ADMIN_IDS`)

| Command | Fungsi |
|---|---|
| `/isi @username jumlah` | Set saldo ke jumlah tertentu (atau simpan klaim kalau belum pernah chat bot) |
| `/tambah @username jumlah` | Tambah saldo |
| Reply pesan user dengan `/isi jumlah` atau `/tambah jumlah` | Alternatif tanpa username |

`/isi` dan `/tambah` hanya untuk ID yang ada di `ADMIN_IDS`. Kalau target belum pernah chat bot dan hanya disebut lewat username, saldonya disimpan sebagai klaim pending sampai orang itu pertama kali memakai bot. Setelah user dikenal, lebih aman memakai reply karena username bisa berubah.

## Hadiah

Telegram hanya memberi nilai dadu 1–64; hanya empat kombinasi jackpot yang bisa dikenali. Pengali sudah termasuk modal. Pengaturan ada di `PAYOUT_TABLE` pada `src/config.js`.

| Nilai dadu | Kombinasi | Pengali |
|---|---|---|
| 64 | 7️⃣7️⃣7️⃣ | 30x |
| 1 | BAR BAR BAR | 15x |
| 22 | 🍇🍇🍇 | 8x |
| 43 | 🍋🍋🍋 | 5x |
| lainnya | kalah | 0 |

Rata-rata uang kembali sekitar 90,6% dari taruhan. Kalau saldo habis, admin bisa menambah lewat `/tambah`.

## Konfigurasi `.env`

| Variabel | Default | Keterangan |
|---|---|---|
| `KEY_BOT` | — | Token bot dari BotFather (wajib) |
| `ADMIN_IDS` | kosong | ID Telegram admin, pisahkan dengan koma |
| `DEFAULT_BALANCE` | `10000` | Saldo user baru |
| `DEFAULT_BET` | `100` | Taruhan awal |
| `MIN_BET` | `10` | Taruhan minimum |
| `MAX_BET` | `5000` | Taruhan maksimum |
| `ALLOWED_GROUP_IDS` | kosong | ID grup yang diizinkan (kosong = semua grup) |
| `DB_PATH` | `data/bot.sqlite` | Lokasi database SQLite (opsional) |

## Lain-lain

- Data tersimpan di `data/bot.sqlite`; folder `data/` dan `.env` tidak ikut git.
- Jalankan tes: `npm test`.
- Ini murni uang bohongan: tidak ada deposit, penarikan, atau uang asli.
- Kalau ada error di log, token bot disensor otomatis.
