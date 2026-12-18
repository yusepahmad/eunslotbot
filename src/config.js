/**
 * Tabel hadiah slot. Kunci = nilai dadu Telegram (1-64),
 * pengali sudah termasuk modal. Ubah angka di sini kalau mau
 * mengatur ulang ekonomi koin.
 */
export const PAYOUT_TABLE = Object.freeze({
  64: Object.freeze({ multiplier: 30, label: '7️⃣7️⃣7️⃣' }),
  1: Object.freeze({ multiplier: 15, label: 'BAR BAR BAR' }),
  22: Object.freeze({ multiplier: 8, label: '🍇🍇🍇' }),
  43: Object.freeze({ multiplier: 5, label: '🍋🍋🍋' }),
});

function readInt(env, key, fallback, { min = 0 } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;

  const text = String(raw).trim();
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min) {
    throw new Error(`${key} harus berupa angka bulat minimal ${min}`);
  }
  return value;
}

function readIdSet(env, key, { allowNegative = false } = {}) {
  const raw = (env[key] ?? '').trim();
  const ids = new Set();
  if (!raw) return ids;

  const pattern = allowNegative ? /^-?\d+$/ : /^\d+$/;
  for (const part of raw.split(/[\s,]+/)) {
    if (!part) continue;
    const value = Number(part);
    if (!pattern.test(part) || !Number.isSafeInteger(value) || value === 0) {
      throw new Error(`${key} berisi ID yang tidak valid`);
    }
    ids.add(value);
  }
  return ids;
}

export function loadConfig(env = process.env) {
  const token = String(env.KEY_BOT ?? '').trim();
  if (!token) {
    throw new Error('KEY_BOT belum diisi di file .env');
  }

  const minBet = readInt(env, 'MIN_BET', 10, { min: 1 });
  const maxBet = readInt(env, 'MAX_BET', 5000, { min: 1 });
  const defaultBet = readInt(env, 'DEFAULT_BET', 100, { min: 1 });
  const defaultBalance = readInt(env, 'DEFAULT_BALANCE', 10000, { min: 0 });

  if (maxBet < minBet) {
    throw new Error('MAX_BET tidak boleh lebih kecil dari MIN_BET');
  }
  if (defaultBet < minBet || defaultBet > maxBet) {
    throw new Error('DEFAULT_BET harus di antara MIN_BET dan MAX_BET');
  }

  return Object.freeze({
    token,
    adminIds: readIdSet(env, 'ADMIN_IDS'),
    allowedGroupIds: readIdSet(env, 'ALLOWED_GROUP_IDS', { allowNegative: true }),
    defaultBalance,
    defaultBet,
    minBet,
    maxBet,
    payoutTable: PAYOUT_TABLE,
    dbPath: String(env.DB_PATH ?? '').trim() || 'data/bot.sqlite',
  });
}
