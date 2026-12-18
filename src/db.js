import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { getOutcome, calculatePayout } from './game.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  user_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT NOT NULL DEFAULT '',
  balance INTEGER NOT NULL CHECK (balance >= 0),
  bet INTEGER NOT NULL CHECK (bet > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_balance ON users(balance DESC);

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
  bet INTEGER NOT NULL CHECK (bet > 0),
  dice_value INTEGER NOT NULL,
  multiplier INTEGER NOT NULL,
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
`;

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
        (user_id, username, first_name, balance, bet, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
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
        (chat_id, message_id, user_id, bet, dice_value, multiplier, payout, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    selectSpin: db.prepare('SELECT * FROM spins WHERE chat_id = ? AND message_id = ?'),
    topUsers: db.prepare(
      'SELECT * FROM users ORDER BY balance DESC, user_id ASC LIMIT ?',
    ),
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

  /**
   * Mendaftarkan user kalau belum ada. User baru mendapat klaim pending
   * (kalau username-nya punya) atau saldo default.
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

  function setBet(userId, bet) {
    assertUserId(userId);
    assertAmount(bet);

    return transaction(() => {
      const existing = stmts.selectUser.get(userId);
      if (!existing) return null;
      stmts.updateBet.run(bet, nowIso(), userId);
      return toUser(stmts.selectUser.get(userId));
    });
  }

  /**
   * Menyelesaikan satu spin secara atomik.
   * Status: ok | duplicate | insufficient | no_user
   */
  function settleSpin({ chatId, messageId, userId, diceValue, payoutTable }) {
    if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(messageId)) {
      throw new Error('ID pesan tidak valid');
    }
    assertUserId(userId);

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
      const bet = row.bet;
      if (balanceBefore < bet) {
        return { status: 'insufficient', balance: balanceBefore, bet };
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
        bet,
        diceValue,
        outcome.multiplier,
        payout,
        now,
      );
      addLedger(userId, delta, 'spin', `${chatId}:${messageId}`, now);

      return {
        status: 'ok',
        spinId: Number(info.lastInsertRowid),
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
    setBet,
    settleSpin,
    setBalance,
    addBalance,
    getTopUsers,
    getLedger,
    getSpin,
    close,
  };
}
