import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../src/db.js';
import { PAYOUT_TABLE, buildGamesCatalog } from '../src/config.js';

const DEFAULTS = { defaultBalance: 10000, defaultBet: 100 };
const ADMIN_ID = 999;

function profile(userId, username = null, firstName = 'User') {
  return { userId, username, firstName };
}

function sumLedger(store, userId) {
  return store.getLedger(userId).reduce((sum, entry) => sum + entry.delta, 0);
}

function withStore(fn) {
  const store = openDatabase(':memory:');
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

test('user baru mendapat saldo default (bukan hutang) dan pendaftaran ulang tidak menambah saldo', () => {
  withStore((store) => {
    const first = store.ensureUser(profile(1, 'budi'), DEFAULTS);
    assert.equal(first.created, true);
    assert.equal(first.user.balance, 10000);
    assert.equal(first.user.bet, 100);
    assert.equal(first.user.debt, 0);
    assert.equal(first.usedGrant, false);
    assert.equal(store.getLedger(1).length, 1);

    const second = store.ensureUser(profile(1, 'budi'), DEFAULTS);
    assert.equal(second.created, false);
    assert.equal(second.user.balance, 10000);
    assert.equal(second.user.debt, 0);
    assert.equal(store.getLedger(1).length, 1);
    assert.equal(sumLedger(store, 1), second.user.balance);
  });
});

test('klaim pending per username diberikan sekali dan menggantikan saldo default', () => {
  withStore((store) => {
    const pending = store.setBalance({
      target: { username: '@Budi' },
      amount: 5000,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(pending.status, 'pending');
    assert.equal(pending.username, 'budi');

    const claimed = store.ensureUser(profile(1, 'Budi'), DEFAULTS);
    assert.equal(claimed.created, true);
    assert.equal(claimed.usedGrant, true);
    assert.equal(claimed.user.balance, 5000);
    assert.equal(store.getLedger(1)[0].reason, 'saldo_awal_klaim');
    assert.equal(sumLedger(store, 1), 5000);

    const again = store.ensureUser(profile(1, 'budi'), DEFAULTS);
    assert.equal(again.usedGrant, false);
    assert.equal(again.user.balance, 5000);

    const other = store.ensureUser(profile(2, 'siti'), DEFAULTS);
    assert.equal(other.user.balance, 10000);
  });
});

test('tambah saldo pending diakumulasi, isi saldo pending menggantikan', () => {
  withStore((store) => {
    store.setBalance({
      target: { username: 'siti' },
      amount: 5000,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    const added = store.addBalance({
      target: { username: 'siti' },
      amount: 1000,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(added.status, 'pending');
    assert.equal(added.amount, 6000);

    const replaced = store.setBalance({
      target: { username: 'siti' },
      amount: 7000,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(replaced.amount, 7000);

    const claimed = store.ensureUser(profile(1, 'siti'), DEFAULTS);
    assert.equal(claimed.user.balance, 7000);
  });
});

test('admin bisa set dan tambah saldo user yang sudah dikenal lewat username', () => {
  withStore((store) => {
    store.ensureUser(profile(1, 'budi'), DEFAULTS);

    const set = store.setBalance({
      target: { username: '@Budi' },
      amount: 5000,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(set.status, 'user');
    assert.equal(set.previousBalance, 10000);
    assert.equal(set.user.balance, 5000);
    assert.equal(set.delta, -5000);

    const added = store.addBalance({
      target: { username: 'budi' },
      amount: 1250,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(added.user.balance, 6250);
    assert.equal(added.added, 1250);
    assert.equal(sumLedger(store, 1), 6250);
  });
});

test('admin bisa membuat user langsung lewat reply (ID) tanpa saldo default', () => {
  withStore((store) => {
    const created = store.setBalance({
      target: { userId: 2, username: 'siti', firstName: 'Siti' },
      amount: 7000,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(created.status, 'user');
    assert.equal(created.previousBalance, null);
    assert.equal(created.user.balance, 7000);

    const added = store.addBalance({
      target: { userId: 3, username: null, firstName: 'Tanpa Username' },
      amount: 500,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(added.user.balance, 500);
    assert.equal(added.user.username, null);
    assert.equal(sumLedger(store, 2), 7000);
    assert.equal(sumLedger(store, 3), 500);
  });
});

test('username yang dipakai user baru dilepas dari user lama', () => {
  withStore((store) => {
    store.ensureUser(profile(1, 'sama'), DEFAULTS);
    store.ensureUser(profile(2, 'sama'), DEFAULTS);

    assert.equal(store.getUser(1).username, null);
    assert.equal(store.getUser(2).username, 'sama');

    const result = store.setBalance({
      target: { username: 'sama' },
      amount: 1234,
      adminId: ADMIN_ID,
      defaultBet: 100,
    });
    assert.equal(result.user.userId, 2);
  });
});

test('spin menang, kalah, dan duplikat diproses dengan benar', () => {
  withStore((store) => {
    store.ensureUser(profile(1, 'budi'), { defaultBalance: 1000, defaultBet: 100 });

    const win = store.settleSpin({
      chatId: -100,
      messageId: 1,
      userId: 1,
      diceValue: 64,
      payoutTable: PAYOUT_TABLE,
    });
    assert.equal(win.status, 'ok');
    assert.equal(win.bet, 100);
    assert.equal(win.payout, 3000);
    assert.equal(win.delta, 2900);
    assert.equal(win.balanceBefore, 1000);
    assert.equal(win.balanceAfter, 3900);

    const duplicate = store.settleSpin({
      chatId: -100,
      messageId: 1,
      userId: 1,
      diceValue: 64,
      payoutTable: PAYOUT_TABLE,
    });
    assert.equal(duplicate.status, 'duplicate');
    assert.equal(store.getUser(1).balance, 3900);

    const loss = store.settleSpin({
      chatId: -100,
      messageId: 2,
      userId: 1,
      diceValue: 2,
      payoutTable: PAYOUT_TABLE,
    });
    assert.equal(loss.status, 'ok');
    assert.equal(loss.payout, 0);
    assert.equal(loss.delta, -100);
    assert.equal(loss.balanceAfter, 3800);

    assert.equal(store.getSpin(-100, 1).payout, 3000);
    assert.equal(store.getSpin(-100, 2).multiplier, 0);
    assert.equal(store.getSpin(-100, 3), null);
    assert.equal(sumLedger(store, 1), 3800);
  });
});

test('taruhan per game memakai default masing-masing dan bisa diatur terpisah', () => {
  const games = buildGamesCatalog();
  const bowling = games.byKey.get('bowling');
  const bola = games.byKey.get('bola');

  withStore((store) => {
    store.ensureUser(profile(1, 'budi'), DEFAULTS);

    // Belum diatur -> pakai default tiap game
    assert.equal(store.getGameBet(1, 'bowling', bowling.defaultBet), 200);
    assert.equal(store.getGameBet(1, 'bola', bola.defaultBet), 500);

    // Main bowling langsung pakai default 200 -> strike (3.5x = 700, delta +500)
    const strike = store.settleSpin({
      chatId: 1,
      messageId: 10,
      userId: 1,
      diceValue: 6,
      payoutTable: bowling.payoutTable,
      game: bowling.key,
      emoji: bowling.emoji,
      defaultBet: bowling.defaultBet,
    });
    assert.equal(strike.bet, 200);
    assert.equal(strike.payout, 700);
    assert.equal(strike.delta, 500);
    assert.equal(store.getSpin(1, 10).game, 'bowling');
    assert.equal(store.getSpin(1, 10).emoji, '🎳');

    // Ubah taruhan bola ke 1000 tanpa mengubah slot atau bowling
    store.setGameBet(1, 'bola', 1000);
    const bets = store.getUserBets(1, games.list);
    assert.equal(bets.slot.bet, 100);
    assert.equal(bets.bowling.bet, 200);
    assert.equal(bets.bola.bet, 1000);
    assert.equal(bets.bola.isCustom, true);
    assert.equal(bets.bowling.isCustom, false);

    // Main bola dengan override bet 2000 (tidak mengubah tersimpan 1000)
    const goal = store.settleSpin({
      chatId: 1,
      messageId: 11,
      userId: 1,
      diceValue: 5,
      payoutTable: bola.payoutTable,
      game: bola.key,
      emoji: bola.emoji,
      defaultBet: bola.defaultBet,
      betOverride: 2000,
    });
    assert.equal(goal.bet, 2000);
    assert.equal(goal.payout, 4400);
    assert.equal(goal.delta, 2400);
    assert.equal(store.getGameBet(1, 'bola', bola.defaultBet), 1000);
    assert.equal(sumLedger(store, 1), store.getUser(1).balance);
  });
});

test('top-up hutang ke bandar, bayar cicilan, bayar all, dan ringkasan bandar', () => {
  withStore((store) => {
    store.ensureUser(profile(1, 'budi'), { defaultBalance: 1000, defaultBet: 100 });
    store.ensureUser(profile(2, 'siti'), { defaultBalance: 1000, defaultBet: 100 });

    const topup1 = store.topUpDebt({ userId: 1, amount: 5000 });
    assert.equal(topup1.status, 'ok');
    assert.equal(topup1.user.balance, 6000);
    assert.equal(topup1.user.debt, 5000);

    store.topUpDebt({ userId: 2, amount: 8000 });

    const summary = store.getBandarSummary();
    assert.equal(summary.totalDebt, 13000);
    assert.equal(summary.debtorCount, 2);

    const debtors = store.getTopDebtors(5);
    assert.deepEqual(
      debtors.map((u) => [u.username, u.debt]),
      [
        ['siti', 8000],
        ['budi', 5000],
      ],
    );

    // Cicil sebagian: pokok 2.000 + bunga bayar 12% (240) = 2.240
    const partial = store.repayDebt({ userId: 1, amount: 2000 });
    assert.equal(partial.status, 'ok');
    assert.equal(partial.paid, 2000);
    assert.equal(partial.fee, 240);
    assert.equal(partial.totalCost, 2240);
    assert.equal(partial.remainingDebt, 3000);
    assert.equal(partial.fullyPaid, false);
    assert.equal(partial.user.balance, 3760);

    // Bayar melebihi sisa hutang -> pokok dibatasi 3.000 + bunga 12% (360)
    const lunas = store.repayDebt({ userId: 1, amount: 10000 });
    assert.equal(lunas.status, 'ok');
    assert.equal(lunas.paid, 3000);
    assert.equal(lunas.fee, 360);
    assert.equal(lunas.totalCost, 3360);
    assert.equal(lunas.remainingDebt, 0);
    assert.equal(lunas.fullyPaid, true);
    assert.equal(lunas.user.balance, 400);

    // Bayar lagi saat sudah lunas
    const noDebt = store.repayDebt({ userId: 1, payAll: true });
    assert.equal(noDebt.status, 'no_debt');

    // Ledger tetap konsisten dengan saldo akhir
    assert.equal(sumLedger(store, 1), store.getUser(1).balance);
    assert.equal(sumLedger(store, 2), store.getUser(2).balance);
  });
});

test('migrasi otomatis dari database versi lama tanpa kolom debt/game/emoji', () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'eunslot-mig-'));
  const dbPath = join(tmpDir, 'legacy.sqlite');
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE users (
        user_id INTEGER PRIMARY KEY,
        username TEXT,
        first_name TEXT NOT NULL DEFAULT '',
        balance INTEGER NOT NULL CHECK (balance >= 0),
        bet INTEGER NOT NULL CHECK (bet > 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE spins (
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
      INSERT INTO users VALUES (1, 'lama', 'Lama', 5000, 100, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO spins (chat_id, message_id, user_id, bet, dice_value, multiplier, payout, created_at)
        VALUES (1, 1, 1, 100, 64, 30, 3000, '2026-01-01T00:00:00Z');
    `);
    legacy.close();

    const store = openDatabase(dbPath);
    try {
      const user = store.getUser(1);
      assert.equal(user.balance, 5000);
      assert.equal(user.debt, 0);

      const spin = store.getSpin(1, 1);
      assert.equal(spin.game, 'slot');
      assert.equal(spin.emoji, '🎰');

      const topup = store.topUpDebt({ userId: 1, amount: 2000 });
      assert.equal(topup.user.balance, 7000);
      assert.equal(topup.user.debt, 2000);
    } finally {
      store.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('spin ditolak saat saldo kurang tanpa mencatat spin atau mengubah saldo', () => {
  withStore((store) => {
    store.ensureUser(profile(1, 'budi'), { defaultBalance: 500, defaultBet: 100 });
    store.setBet(1, 500);

    const loss = store.settleSpin({
      chatId: 1,
      messageId: 10,
      userId: 1,
      diceValue: 5,
      payoutTable: PAYOUT_TABLE,
    });
    assert.equal(loss.balanceAfter, 0);

    const ledgerBefore = store.getLedger(1).length;
    const rejected = store.settleSpin({
      chatId: 1,
      messageId: 11,
      userId: 1,
      diceValue: 64,
      payoutTable: PAYOUT_TABLE,
    });
    assert.deepEqual(rejected, {
      status: 'insufficient',
      balance: 0,
      bet: 500,
      game: 'slot',
      emoji: '🎰',
    });
    assert.equal(store.getUser(1).balance, 0);
    assert.equal(store.getSpin(1, 11), null);
    assert.equal(store.getLedger(1).length, ledgerBefore);
    assert.equal(sumLedger(store, 1), 0);
  });
});

test('top users diurutkan berdasarkan saldo terbesar', () => {
  withStore((store) => {
    store.ensureUser(profile(1, 'budi'), { defaultBalance: 500, defaultBet: 100 });
    store.ensureUser(profile(2, 'siti'), { defaultBalance: 900, defaultBet: 100 });
    store.ensureUser(profile(3, 'andi'), { defaultBalance: 700, defaultBet: 100 });

    const top = store.getTopUsers(2);
    assert.deepEqual(
      top.map((user) => user.username),
      ['siti', 'andi'],
    );
  });
});

test('chat_topics menyimpan role, board_message_id, dan mencegah duplikat role per grup', () => {
  withStore((store) => {
    const saved = store.setTopicRole({
      chatId: -100,
      threadId: 10,
      role: 'winner',
      title: 'THE WINNERSS',
    });
    assert.equal(saved.role, 'winner');
    assert.equal(saved.title, 'THE WINNERSS');
    assert.equal(saved.boardMessageId, null);

    store.setTopicBoardMessageId(-100, 10, 777);
    assert.equal(store.getTopicByRole(-100, 'winner').boardMessageId, 777);

    // Pindahkan role winner ke thread lain -> thread lama terhapus otomatis
    store.setTopicRole({ chatId: -100, threadId: 20, role: 'winner', title: 'WINNER BARU' });
    assert.equal(store.getTopic(-100, 10), null);
    assert.equal(store.getTopicByRole(-100, 'winner').threadId, 20);

    store.clearTopicRole(-100, 20);
    assert.equal(store.getChatTopics(-100).length, 0);
  });
});

test('statistik winner & loser menghitung saldo, hutang, jumlah menang, dan jumlah kalah', () => {
  const games = buildGamesCatalog();
  const bola = games.byKey.get('bola');

  withStore((store) => {
    store.ensureUser(profile(1, 'budi'), { defaultBalance: 5000, defaultBet: 100 });
    store.ensureUser(profile(2, 'siti'), { defaultBalance: 5000, defaultBet: 100 });

    // Budi menang 2x di bola
    store.settleSpin({
      chatId: -100,
      messageId: 1,
      userId: 1,
      diceValue: 5,
      payoutTable: bola.payoutTable,
      game: 'bola',
      emoji: '⚽',
      defaultBet: 500,
    });
    store.settleSpin({
      chatId: -100,
      messageId: 2,
      userId: 1,
      diceValue: 4,
      payoutTable: bola.payoutTable,
      game: 'bola',
      emoji: '⚽',
      defaultBet: 500,
    });

    // Siti kalah 2x dan top-up hutang 3000
    store.settleSpin({
      chatId: -100,
      messageId: 3,
      userId: 2,
      diceValue: 1,
      payoutTable: bola.payoutTable,
      game: 'bola',
      emoji: '⚽',
      defaultBet: 500,
    });
    store.settleSpin({
      chatId: -100,
      messageId: 4,
      userId: 2,
      diceValue: 2,
      payoutTable: bola.payoutTable,
      game: 'bola',
      emoji: '⚽',
      defaultBet: 500,
    });
    store.topUpDebt({ userId: 2, amount: 3000 });

    const winners = store.getWinnerBoardStats(5);
    assert.equal(winners.topBalance[0].username, 'siti'); // 7000 (karena topup 3000)
    assert.equal(winners.topWins.length, 1);
    assert.equal(winners.topWins[0].username, 'budi');
    assert.equal(winners.topWins[0].totalWins, 2);

    const losers = store.getLoserBoardStats(5);
    assert.equal(losers.topDebt.length, 1);
    assert.equal(losers.topDebt[0].username, 'siti');
    assert.equal(losers.topDebt[0].debt, 3000);
    assert.equal(losers.topLosses.length, 1);
    assert.equal(losers.topLosses[0].username, 'siti');
    assert.equal(losers.topLosses[0].totalLosses, 2);
  });
});
