import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { PAYOUT_TABLE } from '../src/config.js';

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

test('user baru mendapat saldo default dan pendaftaran ulang tidak menambah saldo', () => {
  withStore((store) => {
    const first = store.ensureUser(profile(1, 'budi'), DEFAULTS);
    assert.equal(first.created, true);
    assert.equal(first.user.balance, 10000);
    assert.equal(first.user.bet, 100);
    assert.equal(first.usedGrant, false);
    assert.equal(store.getLedger(1).length, 1);

    const second = store.ensureUser(profile(1, 'budi'), DEFAULTS);
    assert.equal(second.created, false);
    assert.equal(second.user.balance, 10000);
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
    assert.deepEqual(rejected, { status: 'insufficient', balance: 0, bet: 500 });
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
