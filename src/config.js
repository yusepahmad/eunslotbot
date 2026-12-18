/**
 * Tabel hadiah default slot (dipertahankan untuk kompatibilitas).
 * Kunci = nilai dadu Telegram (1-64), pengali sudah termasuk modal.
 */
export const PAYOUT_TABLE = Object.freeze({
  64: Object.freeze({ multiplier: 30, label: '7️⃣7️⃣7️⃣' }),
  1: Object.freeze({ multiplier: 15, label: 'BAR BAR BAR' }),
  22: Object.freeze({ multiplier: 8, label: '🍇🍇🍇' }),
  43: Object.freeze({ multiplier: 5, label: '🍋🍋🍋' }),
});

/**
 * Definisi 6 game emoji animasi resmi Telegram.
 * Makin mudah menang -> pengali hadiah lebih kecil, dan default/minimal taruhan berbeda.
 * Taruhan tidak punya batas maksimal; besar taruhan dibatasi saldo pemain.
 */
export const DEFAULT_GAMES = Object.freeze([
  Object.freeze({
    key: 'slot',
    emoji: '🎰',
    name: 'Slot',
    command: 'play_slot',
    aliases: Object.freeze(['slot', 'mesin', 'slots']),
    maxDiceValue: 64,
    defaultBet: 100,
    minBet: 10,
    maxBet: null,
    jackpotValues: Object.freeze([64, 1]),
    payoutTable: PAYOUT_TABLE,
  }),
  Object.freeze({
    key: 'bowling',
    emoji: '🎳',
    name: 'Bowling',
    command: 'play_bowling',
    aliases: Object.freeze(['bowling', 'boling']),
    maxDiceValue: 6,
    defaultBet: 200,
    minBet: 50,
    maxBet: null,
    jackpotValues: Object.freeze([6]),
    payoutTable: Object.freeze({
      6: Object.freeze({ multiplier: 3.5, label: '🎳 STRIKE!' }),
      5: Object.freeze({ multiplier: 1.5, label: '🎳 Nyaris Strike' }),
    }),
  }),
  Object.freeze({
    key: 'dart',
    emoji: '🎯',
    name: 'Dart',
    command: 'play_dart',
    aliases: Object.freeze(['dart', 'darts', 'panah']),
    maxDiceValue: 6,
    defaultBet: 200,
    minBet: 50,
    maxBet: null,
    jackpotValues: Object.freeze([6]),
    payoutTable: Object.freeze({
      6: Object.freeze({ multiplier: 3.5, label: '🎯 BULLSEYE!' }),
      5: Object.freeze({ multiplier: 1.5, label: '🎯 Ring Dalam' }),
    }),
  }),
  Object.freeze({
    key: 'bola',
    emoji: '⚽',
    name: 'Sepak Bola',
    command: 'play_bola',
    aliases: Object.freeze(['bola', 'sepakbola', 'football', 'soccer', 'ball']),
    maxDiceValue: 5,
    defaultBet: 500,
    minBet: 100,
    maxBet: null,
    jackpotValues: Object.freeze([5]),
    payoutTable: Object.freeze({
      5: Object.freeze({ multiplier: 2.2, label: '⚽ GOL POJOK!' }),
      4: Object.freeze({ multiplier: 1.8, label: '⚽ GOL!' }),
    }),
  }),
  Object.freeze({
    key: 'basket',
    emoji: '🏀',
    name: 'Basket',
    command: 'play_basket',
    aliases: Object.freeze(['basket', 'basketball']),
    maxDiceValue: 5,
    defaultBet: 500,
    minBet: 100,
    maxBet: null,
    jackpotValues: Object.freeze([5]),
    payoutTable: Object.freeze({
      5: Object.freeze({ multiplier: 2.2, label: '🏀 SWISH!' }),
      4: Object.freeze({ multiplier: 1.8, label: '🏀 Masuk Ring!' }),
    }),
  }),
  Object.freeze({
    key: 'dadu',
    emoji: '🎲',
    name: 'Dadu',
    command: 'play_dadu',
    aliases: Object.freeze(['dadu', 'dice']),
    maxDiceValue: 6,
    defaultBet: 500,
    minBet: 100,
    maxBet: null,
    jackpotValues: Object.freeze([6]),
    payoutTable: Object.freeze({
      6: Object.freeze({ multiplier: 2.5, label: '🎲 Mata 6' }),
      5: Object.freeze({ multiplier: 1.5, label: '🎲 Mata 5' }),
      4: Object.freeze({ multiplier: 1, label: '🎲 Mata 4' }),
    }),
  }),
]);

export const TOPIC_ROLES = Object.freeze({
  slot: Object.freeze({ key: 'slot', label: '🎰 Slot', kind: 'game', gameKey: 'slot' }),
  bowling: Object.freeze({ key: 'bowling', label: '🎳 Bowling', kind: 'game', gameKey: 'bowling' }),
  dart: Object.freeze({ key: 'dart', label: '🎯 Dart', kind: 'game', gameKey: 'dart' }),
  bola: Object.freeze({ key: 'bola', label: '⚽ Sepak Bola', kind: 'game', gameKey: 'bola' }),
  basket: Object.freeze({ key: 'basket', label: '🏀 Basket', kind: 'game', gameKey: 'basket' }),
  dadu: Object.freeze({ key: 'dadu', label: '🎲 Dadu', kind: 'game', gameKey: 'dadu' }),
  info: Object.freeze({ key: 'info', label: '📢 Info & Pengumuman', kind: 'info' }),
  winner: Object.freeze({ key: 'winner', label: '🏆 The Winners', kind: 'winner' }),
  loser: Object.freeze({ key: 'loser', label: '😭 The Losers', kind: 'loser' }),
  log: Object.freeze({ key: 'log', label: '📁 Log Aktivitas', kind: 'log' }),
});

const TOPIC_ROLE_ALIASES = Object.freeze({
  slot: 'slot',
  slots: 'slot',
  bowling: 'bowling',
  boling: 'bowling',
  dart: 'dart',
  darts: 'dart',
  panah: 'dart',
  bola: 'bola',
  ball: 'bola',
  football: 'bola',
  soccer: 'bola',
  basket: 'basket',
  basketball: 'basket',
  dadu: 'dadu',
  dice: 'dadu',
  info: 'info',
  pengumuman: 'info',
  winner: 'winner',
  winners: 'winner',
  winnerss: 'winner',
  menang: 'winner',
  loser: 'loser',
  losers: 'loser',
  loserss: 'loser',
  kalah: 'loser',
  log: 'log',
  logs: 'log',
});

export function normalizeTopicRole(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replaceAll('-', '_');
  return TOPIC_ROLE_ALIASES[key] ?? null;
}

/**
 * Menebak role topic otomatis dari nama topic di Telegram Forum
 * (misal "BALL - GACOR", "THE WINNERSS", "INFO & PENGUMUMAN", "LOG - GACORR").
 */
export function inferTopicRole(topicName) {
  if (typeof topicName !== 'string') return null;
  const name = topicName.trim().toLowerCase();
  if (!name) return null;

  if (/\bslot\w*/.test(name)) return 'slot';
  if (/\bbowl\w*|\bboling\w*/.test(name)) return 'bowling';
  if (/\bdart\w*|\bpanah\w*/.test(name)) return 'dart';
  if (/\bbasket\w*/.test(name)) return 'basket';
  if (/\bball\w*|\bbola\w*|\bfootball\w*|\bsoccer\w*/.test(name)) return 'bola';
  if (/\bdadu\w*|\bdice\w*/.test(name)) return 'dadu';
  if (/\binfo\w*|\bpengumuman\w*/.test(name)) return 'info';
  if (/\bwinner\w*|\bjuara\w*/.test(name)) return 'winner';
  if (/\bloser\w*|\bpenghutang\w*/.test(name)) return 'loser';
  if (/\blog\w*/.test(name)) return 'log';
  return null;
}

export function buildGamesCatalog({ slotDefaultBet, slotMinBet } = {}) {
  const list = DEFAULT_GAMES.map((game) => {
    if (game.key !== 'slot') return game;
    return Object.freeze({
      ...game,
      defaultBet: slotDefaultBet ?? game.defaultBet,
      minBet: slotMinBet ?? game.minBet,
      maxBet: null,
    });
  });

  const byKey = new Map();
  const byEmoji = new Map();
  const byAlias = new Map();

  for (const game of list) {
    byKey.set(game.key, game);
    byEmoji.set(game.emoji, game);
    byAlias.set(game.key, game);
    byAlias.set(game.command, game);
    for (const alias of game.aliases) {
      byAlias.set(alias, game);
    }
  }

  return Object.freeze({
    list: Object.freeze(list),
    byKey,
    byEmoji,
    byAlias,
  });
}

export function findGame(games, query) {
  if (!query || typeof query !== 'string') return null;
  const trimmed = query.trim();
  if (!trimmed) return null;
  if (games.byEmoji.has(trimmed)) return games.byEmoji.get(trimmed);
  const normalized = trimmed.toLowerCase().replace(/^play[_-]/, '');
  return games.byAlias.get(normalized) ?? null;
}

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

/**
 * Token bot khusus per game. Kalau kosong, game tersebut tetap ditangani
 * bot utama (KEY_BOT).
 */
export const GAME_BOT_TOKEN_ENV = Object.freeze({
  slot: 'SLOT_BOT_TOKEN',
  bowling: 'BOWLING_BOT_TOKEN',
  dart: 'DART_BOT_TOKEN',
  bola: 'BOLA_BOT_TOKEN',
  basket: 'BASKET_BOT_TOKEN',
  dadu: 'DADU_BOT_TOKEN',
});

export function loadConfig(env = process.env) {
  const token = String(env.KEY_BOT ?? '').trim();
  if (!token) {
    throw new Error('KEY_BOT belum diisi di file .env');
  }

  const gameBotTokens = {};
  for (const [gameKey, envKey] of Object.entries(GAME_BOT_TOKEN_ENV)) {
    const gameToken = String(env[envKey] ?? '').trim();
    if (gameToken) gameBotTokens[gameKey] = gameToken;
  }

  const minBet = readInt(env, 'MIN_BET', 10, { min: 1 });
  const defaultBet = readInt(env, 'DEFAULT_BET', 100, { min: 1 });
  const defaultBalance = readInt(env, 'DEFAULT_BALANCE', 10000, { min: 0 });
  const minTopup = readInt(env, 'MIN_TOPUP', 100, { min: 1 });
  const maxTopup = readInt(env, 'MAX_TOPUP', 1000000, { min: 1 });
  const replyDelayMs = readInt(env, 'REPLY_DELAY_MS', 3000, { min: 0 });
  const boardUpdateMs = readInt(env, 'BOARD_UPDATE_MS', 3000, { min: 0 });
  const generalAnnounceMode =
    String(env.GENERAL_ANNOUNCE_MODE ?? 'wins').trim().toLowerCase() === 'jackpot'
      ? 'jackpot'
      : 'wins';

  if (defaultBet < minBet) {
    throw new Error('DEFAULT_BET tidak boleh lebih kecil dari MIN_BET');
  }
  if (maxTopup < minTopup) {
    throw new Error('MAX_TOPUP tidak boleh lebih kecil dari MIN_TOPUP');
  }

  const games = buildGamesCatalog({
    slotDefaultBet: defaultBet,
    slotMinBet: minBet,
  });

  return Object.freeze({
    token,
    adminIds: readIdSet(env, 'ADMIN_IDS'),
    allowedGroupIds: readIdSet(env, 'ALLOWED_GROUP_IDS', { allowNegative: true }),
    defaultBalance,
    defaultBet,
    minBet,
    minTopup,
    maxTopup,
    replyDelayMs,
    boardUpdateMs,
    generalAnnounceMode,
    payoutTable: PAYOUT_TABLE,
    games,
    gameBotTokens,
    dbPath: String(env.DB_PATH ?? '').trim() || 'data/bot.sqlite',
  });
}
