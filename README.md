# Bot Game Koin Bohongan 🎰🎳🎯⚽🏀🎲

Bot Telegram untuk main bareng teman-teman dengan **koin bohongan**, bukan uang asli. Mendukung **6 game emoji animasi Telegram**: Slot, Bowling, Dart, Sepak Bola, Basket, dan Dadu — lengkap dengan sistem taruhan per game dan fitur **top-up berhutang ke bandar (bot)**.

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

## 6 Game & Tabel Hadiah

Makin mudah menang, pengali hadiahnya lebih kecil dan batas taruhan default-nya berbeda. Semua pengali **sudah termasuk modal**. Pengaturan ada di `DEFAULT_GAMES` pada `src/config.js`.

| Game | Emoji | Command Sticker | Default / Batas Taruhan | Kondisi Menang & Pengali |
|---|---|---|---|---|
| **Slot** | 🎰 | `/play_slot` | `100` (`10–5.000`) | `64` (7️⃣7️⃣7️⃣) `30x`, `1` (BAR) `15x`, `22` (🍇) `8x`, `43` (🍋) `5x` |
| **Bowling** | 🎳 | `/play_bowling` | `200` (`50–10.000`) | `6` (Strike) `3.5x`, `5` (Nyaris Strike) `1.5x` |
| **Dart** | 🎯 | `/play_dart` | `200` (`50–10.000`) | `6` (Bullseye) `3.5x`, `5` (Ring Dalam) `1.5x` |
| **Sepak Bola** | ⚽ | `/play_bola` | `500` (`100–20.000`) | `5` (Gol Pojok) `2.2x`, `4` (Gol) `1.8x` |
| **Basket** | 🏀 | `/play_basket` | `500` (`100–20.000`) | `5` (Swish) `2.2x`, `4` (Masuk Ring) `1.8x` |
| **Dadu** | 🎲 | `/play_dadu` | `500` (`100–20.000`) | `6` `2.5x`, `5` `1.5x`, `4` `1x` *(balik modal)* |

> **Cara main:** langsung kirim emoji game ke chat, **atau** gunakan command `/play_<game>` (mendukung juga tanda hubung seperti `/play-bowling` atau taruhan 1 ronde seperti `/play_bola 1000`). Jika belum pernah mengatur taruhan, bot otomatis memakai taruhan default game tersebut.

## Command

### User

| Command / aksi | Fungsi |
|---|---|
| `/start` | Daftar, dapat modal awal (`10.000` koin, bukan hutang), lihat ringkasan cara main |
| `/help` | Panduan lengkap cara bermain, atur taruhan, dan sistem hutang bandar |
| `/game` | Daftar semua game, command `/play_*`, dan batas taruhan |
| `/reward [game]` | Tabel hadiah & pengali semua game (atau detail 1 game, misal `/reward bola`) |
| `/saldo` | Cek saldo, hutang ke bandar, posisi bersih, dan taruhan per game |
| `/taruhan` | Lihat taruhan aktif semua game |
| `/taruhan <game> <jumlah>` | Ubah taruhan untuk 1 game (contoh: `/taruhan bowling 500`) |
| `/taruhan <jumlah>` | Ubah taruhan ke semua game yang rentangnya cocok |
| `/play_<game> [jumlah]` | Main lewat sticker bot (contoh: `/play_bowling`, `/play-bola 1000`) |
| Kirim emoji 🎰 🎳 🎯 ⚽ 🏀 🎲 | Main langsung memakai taruhan tersimpan / default |
| `/topup <jumlah>` *(atau `/top-up`)* | Pinjam koin ke bandar (menambah saldo & total hutang) |
| `/bayar <jumlah\|all>` | Bayar / cicil / lunasi hutang ke bandar pakai saldo |
| `/hutang` | Cek total hutang kamu & total piutang bandar |
| `/bandar` | Lihat daftar penghutang terbesar ke bandar |
| `/winner` | Papan juara: saldo terbanyak & paling banyak menang |
| `/loser` | Papan rungkad: hutang terbanyak & paling banyak kalah |
| `/top` | 5 saldo tertinggi (beserta catatan hutang jika ada) |
| `/topics` | Cek daftar mapping topic di grup forum |
| `/id` | Lihat ID Telegram kamu, chat, dan topic ini |

### Admin (`ADMIN_IDS`)

| Command | Fungsi |
|---|---|
| `/settopic <role>` | Set role topic grup forum secara manual (`slot`, `bowling`, `dart`, `bola`, `basket`, `dadu`, `info`, `winner`, `loser`, `log`, `off`) |
| `/isi @username jumlah` | Set saldo ke jumlah tertentu (bukan hutang; simpan klaim jika belum pernah chat bot) |
| `/tambah @username jumlah` | Tambah saldo (bukan hutang) |
| Reply pesan user dengan `/isi jumlah` atau `/tambah jumlah` | Alternatif tanpa username |

## Aturan Grup Forum (Per Topic)

Jika grup Telegram mengaktifkan fitur **Topics (Forum)**:
- **`# General`**: khusus ngobrol (semua command & emoji game diabaikan diam-diam; bot hanya mengirim pengumuman menang/jackpot ke `# General`).
- **Topic Game** (`SLOT`, `BALL`, `BASKET`, `DADU`, `BOWLING`, `DART`): hanya game di topic tersebut yang boleh dimainkan, ditambah command bantu (`/saldo`, `/taruhan`, `/topup`, `/bayar`, `/hutang`).
- **`INFO & PENGUMUMAN`**: khusus command info (`/start`, `/help`, `/game`, `/reward`, `/saldo`, `/taruhan`, `/topup`, `/bayar`, `/hutang`, `/bandar`).
- **`THE WINNERSS` & `THE LOSERSS`**: papan skor live otomatis (bot meng-edit 1 pesan secara otomatis saat ada aktivitas) serta command `/winner` dan `/loser`.
- **`LOG - GACORR`**: log otomatis untuk setiap permainan, top-up hutang, bayar hutang, dan perubahan saldo admin.
- Topic otomatis dikenali dari namanya saat ada pesan pertama, atau admin bisa mengatur manual lewat `/settopic <role>`.

## Konfigurasi `.env`

| Variabel | Default | Keterangan |
|---|---|---|
| `KEY_BOT` | — | Token bot dari BotFather (wajib) |
| `ADMIN_IDS` | kosong | ID Telegram admin, pisahkan dengan koma |
| `DEFAULT_BALANCE` | `10000` | Modal awal user baru (bukan hutang) |
| `DEFAULT_BET` | `100` | Taruhan awal game Slot |
| `MIN_BET` | `10` | Taruhan minimum game Slot |
| `MAX_BET` | `5000` | Taruhan maksimum game Slot |
| `MIN_TOPUP` | `100` | Minimal top-up hutang per transaksi |
| `MAX_TOPUP` | `1000000` | Maksimal top-up hutang per transaksi |
| `REPLY_DELAY_MS` | `3000` | Jeda sebelum bot balas hasil game (biar animasi selesai dulu) |
| `BOARD_UPDATE_MS` | `3000` | Jeda gabung update papan skor live `THE WINNERSS` & `THE LOSERSS` |
| `GENERAL_ANNOUNCE_MODE` | `wins` | Pengumuman ke `# General`: `wins` (semua menang) atau `jackpot` (hasil tertinggi saja) |
| `ALLOWED_GROUP_IDS` | kosong | ID grup yang diizinkan (kosong = semua grup) |
| `DB_PATH` | `data/bot.sqlite` | Lokasi database SQLite (opsional) |

## Lain-lain

- Data tersimpan di `data/bot.sqlite` dengan migrasi otomatis untuk kolom baru.
- Jalankan tes: `npm test`.
- Ini murni koin bohongan: tidak ada deposit, penarikan, atau uang asli.
- Kalau ada error di log, token bot disensor otomatis.
