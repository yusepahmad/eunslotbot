import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { getOutcome, calculatePayout } from './game.js';

export const DEBT_INTEREST_RATE_PERCENT = 2;
export const DEBT_REPAY_FEE_PERCENT = 12;
export const DEBT_INTEREST_CHECK_MS = 60_000;
const HOUR_MS = 60 * 60 * 1000;

function repayFeeFor(principal) {
  return Math.ceil((principal * DEBT_REPAY_FEE_PERCENT) / 100);
}

function repayTotalFor(principal) {
  return principal + repayFeeFor(principal);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  user_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT NOT NULL DEFAULT '',
  balance INTEGER NOT NULL CHECK (balance >= 0),
  bet INTEGER NOT NULL CHECK (bet > 0),
  debt INTEGER NOT NULL DEFAULT 0 CHECK (debt >= 0),
  debt_interest_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_balance ON users(balance DESC);

CREATE TABLE IF NOT EXISTS user_bets (
  user_id INTEGER NOT NULL REFERENCES users(user_id),
  game TEXT NOT NULL,
  bet INTEGER NOT NULL CHECK (bet > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, game)
);

CREATE TABLE IF NOT EXISTS pending_grants (
  username TEXT PRIMARY KEY,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(user_id),
  game TEXT NOT NULL DEFAULT 'slot',
  emoji TEXT NOT NULL DEFAULT '🎰',
  bet INTEGER NOT NULL CHECK (bet > 0),
  dice_value INTEGER NOT NULL,
  multiplier REAL NOT NULL,
  payout INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_spins_user ON spins(user_id, id);

CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(user_id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id, id);

CREATE TABLE IF NOT EXISTS chat_topics (
  chat_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  board_message_id INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_topics_role ON chat_topics(chat_id, role);
`;

function migrateSchema(db) {
  const userColumns = new Set(
    db.prepare('PRAGMA table_info(users)').all().map((column) => column.name),
  );
  if (!userColumns.has('debt')) {
    db.exec('ALTER TABLE users ADD COLUMN debt INTEGER NOT NULL DEFAULT 0 CHECK (debt >= 0)');
  }
  if (!userColumns.has('debt_interest_at')) {
    db.exec('ALTER TABLE users ADD COLUMN debt_interest_at TEXT');
    // Hutang yang sudah ada mulai dihitung bunga sejak migrasi ini.
    db.prepare('UPDATE users SET debt_interest_at = ? WHERE debt > 0').run(nowIso());
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_debt ON users(debt DESC)');

  const spinColumns = new Set(
    db.prepare('PRAGMA table_info(spins)').all().map((column) => column.name),
  );
  if (!spinColumns.has('game')) {
    db.exec("ALTER TABLE spins ADD COLUMN game TEXT NOT NULL DEFAULT 'slot'");
  }
  if (!spinColumns.has('emoji')) {
    db.exec("ALTER TABLE spins ADD COLUMN emoji TEXT NOT NULL DEFAULT '🎰'");
  }
}

export function normalizeUsername(value) {
  if (typeof value !== 'string') return null;
  const username = value.trim().replace(/^@/, '').toLowerCase();
  return username || null;
}

function nowIso() {
  return new Date().toISOString();
}

function toUser(row) {
  if (!row) return null;
  return {
    userId: row.user_id,
    username: row.username,
    firstName: row.first_name,
    balance: row.balance,
    bet: row.bet,
    debt: row.debt ?? 0,
    debtInterestAt: row.debt_interest_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSpin(row) {
  if (!row) return null;
  return {
    id: row.id,
    chatId: row.chat_id,
    messageId: row.message_id,
    userId: row.user_id,
    game: row.game ?? 'slot',
    emoji: row.emoji ?? '🎰',
    bet: row.bet,
    diceValue: row.dice_value,
    multiplier: row.multiplier,
    payout: row.payout,
    createdAt: row.created_at,
  };
}

function toLedgerEntry(row) {
  return {
    id: row.id,
    userId: row.user_id,
    delta: row.delta,
    reason: row.reason,
    ref: row.ref,
    createdAt: row.created_at,
  };
}

function toTopic(row) {
  if (!row) return null;
  return {
    chatId: row.chat_id,
    threadId: row.thread_id,
    role: row.role,
    title: row.title ?? '',
    boardMessageId: row.board_message_id ?? null,
    updatedAt: row.updated_at,
  };
}

function toUserStats(row) {
  return {
    userId: row.user_id,
    username: row.username,
    firstName: row.first_name,
    balance: row.balance,
    debt: row.debt ?? 0,
    totalWins: row.total_wins ?? 0,
    totalLosses: row.total_losses ?? 0,
    totalSpins: row.total_spins ?? 0,
    totalProfit: row.total_profit ?? 0,
  };
}

function assertUserId(userId) {
  if (!Number.isSafeInteger(userId) || userId === 0) {
    throw new Error('ID user tidak valid');
  }
}

function assertAmount(amount, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(amount) || amount < (allowZero ? 0 : 1)) {
    throw new Error(allowZero ? 'Jumlah tidak valid' : 'Jumlah harus lebih dari 0');
  }
}

export function openDatabase(path) {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
  }
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  migrateSchema(db);

  return createStore(db);
}

function createStore(db) {
  const stmts = {
    selectUser: db.prepare('SELECT * FROM users WHERE user_id = ?'),
    selectUserByUsername: db.prepare(
      'SELECT * FROM users WHERE username = ? ORDER BY updated_at DESC LIMIT 1',
    ),
    insertUser: db.prepare(`
      INSERT INTO users
        (user_id, username, first_name, balance, bet, debt, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?)
    `),
    updateProfile: db.prepare(
      'UPDATE users SET username = ?, first_name = ?, updated_at = ? WHERE user_id = ?',
    ),
    clearUsername: db.prepare(
      'UPDATE users SET username = NULL WHERE username = ? AND user_id != ?',
    ),
    updateBet: db.prepare('UPDATE users SET bet = ?, updated_at = ? WHERE user_id = ?'),
    updateBalance: db.prepare(
      'UPDATE users SET balance = ?, updated_at = ? WHERE user_id = ?',
    ),
    updateBalanceDebtInterest: db.prepare(
      'UPDATE users SET balance = ?, debt = ?, debt_interest_at = ?, updated_at = ? WHERE user_id = ?',
    ),
    updateDebtAndInterest: db.prepare(
      'UPDATE users SET debt = ?, debt_interest_at = ?, updated_at = ? WHERE user_id = ?',
    ),
    updateDebtInterestAt: db.prepare(
      'UPDATE users SET debt_interest_at = ?, updated_at = ? WHERE user_id = ?',
    ),
    selectDebtors: db.prepare('SELECT * FROM users WHERE debt > 0'),
    selectGameBet: db.prepare('SELECT bet FROM user_bets WHERE user_id = ? AND game = ?'),
    selectAllGameBets: db.prepare('SELECT game, bet FROM user_bets WHERE user_id = ?'),
    upsertGameBet: db.prepare(`
      INSERT INTO user_bets (user_id, game, bet, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, game) DO UPDATE SET
        bet = excluded.bet,
        updated_at = excluded.updated_at
    `),
    selectPending: db.prepare('SELECT * FROM pending_grants WHERE username = ?'),
    deletePending: db.prepare('DELETE FROM pending_grants WHERE username = ?'),
    upsertPending: db.prepare(`
      INSERT INTO pending_grants (username, amount, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(username) DO UPDATE SET
        amount = excluded.amount,
        created_by = excluded.created_by,
        updated_at = excluded.updated_at
    `),
    insertLedger: db.prepare(
      'INSERT INTO ledger (user_id, delta, reason, ref, created_at) VALUES (?, ?, ?, ?, ?)',
    ),
    selectLedger: db.prepare('SELECT * FROM ledger WHERE user_id = ? ORDER BY id ASC'),
    insertSpin: db.prepare(`
      INSERT INTO spins
        (chat_id, message_id, user_id, game, emoji, bet, dice_value, multiplier, payout, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    selectSpin: db.prepare('SELECT * FROM spins WHERE chat_id = ? AND message_id = ?'),
    topUsers: db.prepare(
      'SELECT * FROM users ORDER BY balance DESC, user_id ASC LIMIT ?',
    ),
    topDebtors: db.prepare(
      'SELECT * FROM users WHERE debt > 0 ORDER BY debt DESC, user_id ASC LIMIT ?',
    ),
    bandarSummary: db.prepare(`
      SELECT
        COUNT(*) AS total_users,
        COALESCE(SUM(balance), 0) AS total_balance,
        COALESCE(SUM(debt), 0) AS total_debt,
        COALESCE(SUM(CASE WHEN debt > 0 THEN 1 ELSE 0 END), 0) AS debtor_count
      FROM users
    `),
    selectTopic: db.prepare('SELECT * FROM chat_topics WHERE chat_id = ? AND thread_id = ?'),
    selectTopicByRole: db.prepare(
      'SELECT * FROM chat_topics WHERE chat_id = ? AND role = ? ORDER BY updated_at DESC LIMIT 1',
    ),
    selectChatTopics: db.prepare(
      'SELECT * FROM chat_topics WHERE chat_id = ? ORDER BY role ASC, thread_id ASC',
    ),
    deleteRoleDuplicates: db.prepare(
      'DELETE FROM chat_topics WHERE chat_id = ? AND role = ? AND thread_id != ?',
    ),
    upsertTopic: db.prepare(`
      INSERT INTO chat_topics (chat_id, thread_id, role, title, board_message_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(chat_id, thread_id) DO UPDATE SET
        role = excluded.role,
        title = CASE WHEN excluded.title != '' THEN excluded.title ELSE chat_topics.title END,
        board_message_id = CASE
          WHEN chat_topics.role = excluded.role THEN chat_topics.board_message_id
          ELSE NULL
        END,
        updated_at = excluded.updated_at
    `),
    updateTopicTitle: db.prepare(
      'UPDATE chat_topics SET title = ?, updated_at = ? WHERE chat_id = ? AND thread_id = ?',
    ),
    updateTopicBoardMessageId: db.prepare(
      'UPDATE chat_topics SET board_message_id = ?, updated_at = ? WHERE chat_id = ? AND thread_id = ?',
    ),
    deleteTopic: db.prepare('DELETE FROM chat_topics WHERE chat_id = ? AND thread_id = ?'),
    topBalanceWithStats: db.prepare(`
      SELECT
        u.user_id, u.username, u.first_name, u.balance, u.debt,
        COUNT(s.id) AS total_spins,
        COALESCE(SUM(CASE WHEN s.payout > s.bet THEN 1 ELSE 0 END), 0) AS total_wins,
        COALESCE(SUM(CASE WHEN s.payout < s.bet THEN 1 ELSE 0 END), 0) AS total_losses,
        COALESCE(SUM(s.payout - s.bet), 0) AS total_profit
      FROM users u
      LEFT JOIN spins s ON s.user_id = u.user_id
      GROUP BY u.user_id
      ORDER BY u.balance DESC, u.user_id ASC
      LIMIT ?
    `),
    topWinsWithStats: db.prepare(`
      SELECT
        u.user_id, u.username, u.first_name, u.balance, u.debt,
        COUNT(s.id) AS total_spins,
        SUM(CASE WHEN s.payout > s.bet THEN 1 ELSE 0 END) AS total_wins,
        SUM(CASE WHEN s.payout < s.bet THEN 1 ELSE 0 END) AS total_losses,
        COALESCE(SUM(s.payout - s.bet), 0) AS total_profit
      FROM users u
      INNER JOIN spins s ON s.user_id = u.user_id
      GROUP BY u.user_id
      HAVING total_wins > 0
      ORDER BY total_wins DESC, total_profit DESC, u.user_id ASC
      LIMIT ?
    `),
    topDebtWithStats: db.prepare(`
      SELECT
        u.user_id, u.username, u.first_name, u.balance, u.debt,
        COUNT(s.id) AS total_spins,
        COALESCE(SUM(CASE WHEN s.payout > s.bet THEN 1 ELSE 0 END), 0) AS total_wins,
        COALESCE(SUM(CASE WHEN s.payout < s.bet THEN 1 ELSE 0 END), 0) AS total_losses,
        COALESCE(SUM(s.payout - s.bet), 0) AS total_profit
      FROM users u
      LEFT JOIN spins s ON s.user_id = u.user_id
      WHERE u.debt > 0
      GROUP BY u.user_id
      ORDER BY u.debt DESC, u.user_id ASC
      LIMIT ?
    `),
    topLossesWithStats: db.prepare(`
      SELECT
        u.user_id, u.username, u.first_name, u.balance, u.debt,
        COUNT(s.id) AS total_spins,
        SUM(CASE WHEN s.payout > s.bet THEN 1 ELSE 0 END) AS total_wins,
        SUM(CASE WHEN s.payout < s.bet THEN 1 ELSE 0 END) AS total_losses,
        COALESCE(SUM(s.payout - s.bet), 0) AS total_profit
      FROM users u
      INNER JOIN spins s ON s.user_id = u.user_id
      GROUP BY u.user_id
      HAVING total_losses > 0
      ORDER BY total_losses DESC, total_profit ASC, u.user_id ASC
      LIMIT ?
    `),
  };

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Abaikan error rollback supaya error asli tetap dilempar.
      }
      throw error;
    }
  }

  function addLedger(userId, delta, reason, ref, now) {
    stmts.insertLedger.run(userId, delta, reason, ref, now);
  }

  function createUserByAdmin({ userId, username, firstName, balance, bet, adminId, reason, now }) {
    if (username) {
      stmts.clearUsername.run(username, userId);
      stmts.deletePending.run(username);
    }
    stmts.insertUser.run(userId, username, firstName, balance, bet, now, now);
    addLedger(userId, balance, reason, `admin:${adminId}`, now);
    return stmts.selectUser.get(userId);
  }

  function resolveStoredBet(userRow, gameKey, defaultBet) {
    const custom = stmts.selectGameBet.get(userRow.user_id, gameKey);
    if (custom) return custom.bet;
    if (gameKey === 'slot') return userRow.bet;
    return defaultBet ?? userRow.bet;
  }

  /**
   * Mendaftarkan user kalau belum ada. User baru mendapat klaim pending
   * (kalau username-nya punya) atau saldo default (bukan hutang).
   */
  function ensureUser(profile, { defaultBalance, defaultBet }) {
    assertUserId(profile.userId);
    assertAmount(defaultBalance, { allowZero: true });

    const userId = profile.userId;
    const username = normalizeUsername(profile.username);
    const firstName = String(profile.firstName ?? '').trim();

    return transaction(() => {
      const now = nowIso();
      const existing = stmts.selectUser.get(userId);

      if (existing) {
        if (username) {
          stmts.clearUsername.run(username, userId);
        }
        stmts.updateProfile.run(username, firstName, now, userId);
        return {
          user: toUser(stmts.selectUser.get(userId)),
          created: false,
          usedGrant: false,
        };
      }

      const grant = username ? stmts.selectPending.get(username) : undefined;
      const openingBalance = grant ? grant.amount : defaultBalance;

      if (username) {
        stmts.clearUsername.run(username, userId);
        stmts.deletePending.run(username);
      }

      stmts.insertUser.run(userId, username, firstName, openingBalance, defaultBet, now, now);
      addLedger(
        userId,
        openingBalance,
        grant ? 'saldo_awal_klaim' : 'saldo_awal',
        grant ? `admin:${grant.created_by}` : null,
        now,
      );

      return {
        user: toUser(stmts.selectUser.get(userId)),
        created: true,
        usedGrant: Boolean(grant),
      };
    });
  }

  function getUser(userId) {
    return toUser(stmts.selectUser.get(userId));
  }

  function getGameBet(userId, gameKey, defaultBet) {
    const row = stmts.selectUser.get(userId);
    if (!row) return defaultBet;
    return resolveStoredBet(row, gameKey, defaultBet);
  }

  function getUserBets(userId, gamesList) {
    const row = stmts.selectUser.get(userId);
    const customMap = new Map(
      stmts.selectAllGameBets.all(userId).map((item) => [item.game, item.bet]),
    );

    const result = {};
    for (const game of gamesList) {
      if (customMap.has(game.key)) {
        result[game.key] = { bet: customMap.get(game.key), isCustom: true };
      } else if (game.key === 'slot' && row) {
        result[game.key] = { bet: row.bet, isCustom: row.bet !== game.defaultBet };
      } else {
        result[game.key] = { bet: game.defaultBet, isCustom: false };
      }
    }
    return result;
  }

  function setGameBet(userId, gameKey, bet) {
    assertUserId(userId);
    assertAmount(bet);

    return transaction(() => {
      const existing = stmts.selectUser.get(userId);
      if (!existing) return null;
      const now = nowIso();
      stmts.upsertGameBet.run(userId, gameKey, bet, now);
      if (gameKey === 'slot') {
        stmts.updateBet.run(bet, now, userId);
      }
      return {
        user: toUser(stmts.selectUser.get(userId)),
        game: gameKey,
        bet,
      };
    });
  }

  function setBet(userId, bet) {
    const updated = setGameBet(userId, 'slot', bet);
    return updated ? updated.user : null;
  }

  /**
   * Menyelesaikan satu ronde game secara atomik.
   * Status: ok | duplicate | insufficient | no_user
   */
  function settleSpin({
    chatId,
    messageId,
    userId,
    diceValue,
    payoutTable,
    game = 'slot',
    emoji = '🎰',
    defaultBet,
    betOverride = null,
  }) {
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(messageId)) {
      throw new Error('ID pesan tidak valid');
    }
    assertUserId(userId);
    if (betOverride !== null && betOverride !== undefined) {
      assertAmount(betOverride);
    }

    return transaction(() => {
      const already = stmts.selectSpin.get(chatId, messageId);
      if (already) {
        return { status: 'duplicate' };
      }

      const row = stmts.selectUser.get(userId);
      if (!row) {
        return { status: 'no_user' };
      }

      const balanceBefore = row.balance;
      const bet =
        betOverride !== null && betOverride !== undefined
          ? betOverride
          : resolveStoredBet(row, game, defaultBet);

      if (balanceBefore < bet) {
        return { status: 'insufficient', balance: balanceBefore, bet, game, emoji };
      }

      const outcome = getOutcome(diceValue, payoutTable);
      const payout = calculatePayout(bet, outcome.multiplier);
      const delta = payout - bet;
      const balanceAfter = balanceBefore + delta;

      if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) {
        throw new Error('Saldo hasil spin tidak valid');
      }

      const now = nowIso();
      stmts.updateBalance.run(balanceAfter, now, userId);
      const info = stmts.insertSpin.run(
        chatId,
        messageId,
        userId,
        game,
        emoji,
        bet,
        diceValue,
        outcome.multiplier,
        payout,
        now,
      );
      addLedger(
        userId,
        delta,
        'spin',
        game === 'slot' ? `${chatId}:${messageId}` : `${game}:${chatId}:${messageId}`,
        now,
      );

      return {
        status: 'ok',
        spinId: Number(info.lastInsertRowid),
        game,
        emoji,
        balanceBefore,
        balanceAfter,
        bet,
        diceValue,
        multiplier: outcome.multiplier,
        label: outcome.label,
        payout,
        delta,
      };
    });
  }

  /**
   * User top-up koin dengan berhutang ke bandar (bot).
   * Saldo dan total hutang sama-sama bertambah sebesar amount.
   */
  function topUpDebt({ userId, amount }) {
    assertUserId(userId);
    assertAmount(amount);

    return transaction(() => {
      const row = stmts.selectUser.get(userId);
      if (!row) return { status: 'no_user' };

      const nextBalance = row.balance + amount;
      const nextDebt = (row.debt ?? 0) + amount;
      if (!Number.isSafeInteger(nextBalance) || !Number.isSafeInteger(nextDebt)) {
        throw new Error('Jumlah terlalu besar');
      }

      const now = nowIso();
      const nextInterestAt =
        (row.debt ?? 0) === 0 || !row.debt_interest_at ? now : row.debt_interest_at;
      stmts.updateBalanceDebtInterest.run(nextBalance, nextDebt, nextInterestAt, now, userId);
      addLedger(userId, amount, 'topup_hutang', 'bandar', now);

      return {
        status: 'ok',
        user: toUser(stmts.selectUser.get(userId)),
        amount,
        previousBalance: row.balance,
        previousDebt: row.debt ?? 0,
      };
    });
  }

  /**
   * User membayar atau mencicil hutang ke bandar menggunakan saldo yang dimiliki.
   * Setiap pembayaran dikenakan bunga 12% dari pokok yang dibayar (dibulatkan
   * ke atas), jadi saldo yang dipotong = pokok + bunga.
   */
  function repayDebt({ userId, amount = null, payAll = false }) {
    assertUserId(userId);
    if (!payAll) {
      assertAmount(amount);
    }

    return transaction(() => {
      const row = stmts.selectUser.get(userId);
      if (!row) return { status: 'no_user' };

      const currentDebt = row.debt ?? 0;
      if (currentDebt === 0) {
        return { status: 'no_debt', user: toUser(row) };
      }

      const insufficient = (requestedPrincipal) => {
        const fee = repayFeeFor(requestedPrincipal);
        return {
          status: 'insufficient',
          user: toUser(row),
          balance: row.balance,
          debt: currentDebt,
          requested: requestedPrincipal,
          fee,
          requiredCost: requestedPrincipal + fee,
          minCost: repayTotalFor(1),
        };
      };

      let principal;
      if (payAll) {
        if (row.balance >= repayTotalFor(currentDebt)) {
          principal = currentDebt;
        } else {
          principal = Math.min(
            currentDebt,
            Math.floor((row.balance * 100) / (100 + DEBT_REPAY_FEE_PERCENT)),
          );
          while (principal > 0 && repayTotalFor(principal) > row.balance) {
            principal -= 1;
          }
          while (
            principal < currentDebt &&
            repayTotalFor(principal + 1) <= row.balance
          ) {
            principal += 1;
          }
          if (principal <= 0) return insufficient(1);
        }
      } else {
        principal = Math.min(amount, currentDebt);
        if (row.balance < repayTotalFor(principal)) {
          return insufficient(principal);
        }
      }

      const fee = repayFeeFor(principal);
      const totalCost = principal + fee;
      const nextBalance = row.balance - totalCost;
      const nextDebt = currentDebt - principal;
      const now = nowIso();
      const nextInterestAt =
        nextDebt === 0 ? null : (row.debt_interest_at ?? now);
      stmts.updateBalanceDebtInterest.run(nextBalance, nextDebt, nextInterestAt, now, userId);
      addLedger(userId, -principal, 'bayar_hutang', 'bandar', now);
      if (fee > 0) {
        addLedger(userId, -fee, 'bunga_bayar_hutang', 'bandar', now);
      }

      const updatedUser = toUser(stmts.selectUser.get(userId));
      return {
        status: 'ok',
        user: updatedUser,
        paid: principal,
        fee,
        totalCost,
        previousBalance: row.balance,
        previousDebt: currentDebt,
        remainingDebt: nextDebt,
        fullyPaid: nextDebt === 0,
      };
    });
  }

  function findTargetRow(target) {
    if (target.userId !== undefined && target.userId !== null) {
      return stmts.selectUser.get(target.userId);
    }
    const username = normalizeUsername(target.username);
    return username ? stmts.selectUserByUsername.get(username) : undefined;
  }

  /**
   * Admin menetapkan saldo ke jumlah tertentu. Kalau target belum dikenal
   * dan hanya diberi username, simpan sebagai klaim pending.
   */
  function setBalance({ target, amount, adminId, defaultBet }) {
    assertAmount(amount, { allowZero: true });
    assertUserId(adminId);
    if (target.userId !== undefined && target.userId !== null) {
      assertUserId(target.userId);
    }
    assertAmount(defaultBet);

    const username = normalizeUsername(target.username);

    return transaction(() => {
      const now = nowIso();
      const row = findTargetRow(target);

      if (row) {
        const previousBalance = row.balance;
        const delta = amount - previousBalance;
        stmts.updateBalance.run(amount, now, row.user_id);
        addLedger(row.user_id, delta, 'admin_set', `admin:${adminId}`, now);
        return {
          status: 'user',
          user: toUser(stmts.selectUser.get(row.user_id)),
          previousBalance,
          delta,
        };
      }

      if (target.userId !== undefined && target.userId !== null) {
        const created = createUserByAdmin({
          userId: target.userId,
          username,
          firstName: String(target.firstName ?? '').trim(),
          balance: amount,
          bet: defaultBet,
          adminId,
          reason: 'admin_set',
          now,
        });
        return {
          status: 'user',
          user: toUser(created),
          previousBalance: null,
          delta: amount,
        };
      }

      if (!username) {
        throw new Error('Target saldo tidak valid');
      }

      const pending = stmts.selectPending.get(username);
      stmts.upsertPending.run(username, amount, adminId, now, now);
      return {
        status: 'pending',
        username,
        amount,
        previousPending: pending ? pending.amount : null,
      };
    });
  }

  /**
   * Admin menambah saldo. Target yang belum dikenal dengan username saja
   * disimpan sebagai klaim pending dan ditambahkan ke klaim sebelumnya.
   */
  function addBalance({ target, amount, adminId, defaultBet }) {
    assertAmount(amount);
    assertUserId(adminId);
    if (target.userId !== undefined && target.userId !== null) {
      assertUserId(target.userId);
    }
    assertAmount(defaultBet);

    const username = normalizeUsername(target.username);

    return transaction(() => {
      const now = nowIso();
      const row = findTargetRow(target);

      if (row) {
        const previousBalance = row.balance;
        const nextBalance = previousBalance + amount;
        if (!Number.isSafeInteger(nextBalance)) {
          throw new Error('Saldo terlalu besar');
        }
        stmts.updateBalance.run(nextBalance, now, row.user_id);
        addLedger(row.user_id, amount, 'admin_add', `admin:${adminId}`, now);
        return {
          status: 'user',
          user: toUser(stmts.selectUser.get(row.user_id)),
          previousBalance,
          added: amount,
        };
      }

      if (target.userId !== undefined && target.userId !== null) {
        const created = createUserByAdmin({
          userId: target.userId,
          username,
          firstName: String(target.firstName ?? '').trim(),
          balance: amount,
          bet: defaultBet,
          adminId,
          reason: 'admin_add',
          now,
        });
        return {
          status: 'user',
          user: toUser(created),
          previousBalance: null,
          added: amount,
        };
      }

      if (!username) {
        throw new Error('Target saldo tidak valid');
      }

      const pending = stmts.selectPending.get(username);
      const previousPending = pending ? pending.amount : null;
      const total = (previousPending ?? 0) + amount;
      if (!Number.isSafeInteger(total)) {
        throw new Error('Saldo terlalu besar');
      }
      stmts.upsertPending.run(username, total, adminId, now, now);
      return {
        status: 'pending',
        username,
        amount: total,
        previousPending,
      };
    });
  }

  function getTopUsers(limit = 5) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new Error('Limit tidak valid');
    }
    return stmts.topUsers.all(limit).map(toUser);
  }

  /**
   * Bunga hutang 2% per jam, berbunga majemuk per jam dan dibulatkan ke atas
   * per jam (minimal 1 koin). Keterlambatan proses (misal bot sempat mati)
   * dikejar dari waktu bunga terakhir, bukan dihitung ulang dari sekarang.
   */
  function applyDebtInterest({ now = Date.now() } = {}) {
    const nowMs = typeof now === 'number' ? now : new Date(now).getTime();
    if (!Number.isFinite(nowMs)) throw new Error('Waktu bunga tidak valid');
    const nowText = new Date(nowMs).toISOString();
    const maxDebt = 9_000_000_000_000_000;

    return transaction(() => {
      let usersUpdated = 0;
      let totalInterest = 0;
      const details = [];

      for (const row of stmts.selectDebtors.all()) {
        const currentDebt = row.debt ?? 0;
        if (currentDebt <= 0) continue;

        if (!row.debt_interest_at) {
          stmts.updateDebtInterestAt.run(nowText, nowText, row.user_id);
          continue;
        }

        const lastMs = Date.parse(row.debt_interest_at);
        if (!Number.isFinite(lastMs) || nowMs <= lastMs) continue;

        const hours = Math.floor((nowMs - lastMs) / HOUR_MS);
        if (hours <= 0) continue;

        let newDebt = currentDebt;
        for (let hour = 0; hour < hours; hour += 1) {
          if (newDebt >= maxDebt) {
            newDebt = maxDebt;
            break;
          }
          const interestThisHour = Math.ceil(
            (newDebt * DEBT_INTEREST_RATE_PERCENT) / 100,
          );
          if (
            !Number.isSafeInteger(interestThisHour) ||
            !Number.isSafeInteger(newDebt + interestThisHour)
          ) {
            newDebt = maxDebt;
            break;
          }
          newDebt += interestThisHour;
        }

        const interest = newDebt - currentDebt;
        if (interest <= 0) continue;

        const nextInterestAt = new Date(lastMs + hours * HOUR_MS).toISOString();
        stmts.updateDebtAndInterest.run(newDebt, nextInterestAt, nowText, row.user_id);
        usersUpdated += 1;
        totalInterest += interest;
        details.push({
          userId: row.user_id,
          hours,
          previousDebt: currentDebt,
          interest,
          newDebt,
        });
      }

      return { usersUpdated, totalInterest, details };
    });
  }

  function getTopDebtors(limit = 10) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new Error('Limit tidak valid');
    }
    return stmts.topDebtors.all(limit).map(toUser);
  }

  function getBandarSummary() {
    const row = stmts.bandarSummary.get();
    return {
      totalUsers: row.total_users,
      totalBalance: row.total_balance,
      totalDebt: row.total_debt,
      debtorCount: row.debtor_count,
    };
  }

  function getTopic(chatId, threadId) {
    return toTopic(stmts.selectTopic.get(chatId, threadId));
  }

  function getTopicByRole(chatId, role) {
    return toTopic(stmts.selectTopicByRole.get(chatId, role));
  }

  function getChatTopics(chatId) {
    return stmts.selectChatTopics.all(chatId).map(toTopic);
  }

  function setTopicRole({ chatId, threadId, role, title = '' }) {
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(threadId) || threadId <= 0) {
      throw new Error('ID topic tidak valid');
    }
    const cleanTitle = String(title ?? '').trim();

    return transaction(() => {
      const now = nowIso();
      stmts.deleteRoleDuplicates.run(chatId, role, threadId);
      stmts.upsertTopic.run(chatId, threadId, role, cleanTitle, null, now);
      return toTopic(stmts.selectTopic.get(chatId, threadId));
    });
  }

  function updateTopicTitle(chatId, threadId, title) {
    const cleanTitle = String(title ?? '').trim();
    if (!cleanTitle) return;
    stmts.updateTopicTitle.run(cleanTitle, nowIso(), chatId, threadId);
  }

  function setTopicBoardMessageId(chatId, threadId, boardMessageId) {
    stmts.updateTopicBoardMessageId.run(boardMessageId ?? null, nowIso(), chatId, threadId);
  }

  function clearTopicRole(chatId, threadId) {
    stmts.deleteTopic.run(chatId, threadId);
  }

  function getWinnerBoardStats(limit = 5) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new Error('Limit tidak valid');
    }
    return {
      topBalance: stmts.topBalanceWithStats.all(limit).map(toUserStats),
      topWins: stmts.topWinsWithStats.all(limit).map(toUserStats),
    };
  }

  function getLoserBoardStats(limit = 5) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new Error('Limit tidak valid');
    }
    return {
      topDebt: stmts.topDebtWithStats.all(limit).map(toUserStats),
      topLosses: stmts.topLossesWithStats.all(limit).map(toUserStats),
      summary: getBandarSummary(),
    };
  }

  function getLedger(userId) {
    return stmts.selectLedger.all(userId).map(toLedgerEntry);
  }

  function getSpin(chatId, messageId) {
    return toSpin(stmts.selectSpin.get(chatId, messageId));
  }

  function close() {
    db.close();
  }

  return {
    ensureUser,
    getUser,
    getGameBet,
    getUserBets,
    setGameBet,
    setBet,
    settleSpin,
    topUpDebt,
    repayDebt,
    applyDebtInterest,
    setBalance,
    addBalance,
    getTopUsers,
    getTopDebtors,
    getBandarSummary,
    getTopic,
    getTopicByRole,
    getChatTopics,
    setTopicRole,
    updateTopicTitle,
    setTopicBoardMessageId,
    clearTopicRole,
    getWinnerBoardStats,
    getLoserBoardStats,
    getLedger,
    getSpin,
    close,
  };
}
