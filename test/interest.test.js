import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';

const HOUR_MS = 60 * 60 * 1000;
const DEFAULTS = { defaultBalance: 1000, defaultBet: 100 };

function profile(userId, username) {
  return { userId, username, firstName: 'User' };
}

test('bunga hutang 2% per jam, majemuk, dibulatkan ke atas, dan tidak dihitung sebelum 1 jam', () => {
  const store = openDatabase(':memory:');
  try {
    store.ensureUser(profile(1, 'budi'), DEFAULTS);
    assert.equal(store.getUser(1).debtInterestAt, null);

    const topup = store.topUpDebt({ userId: 1, amount: 100 });
    assert.equal(topup.status, 'ok');
    assert.equal(topup.user.debt, 100);
    const anchor = Date.parse(topup.user.debtInterestAt);
    assert.ok(Number.isFinite(anchor));

    assert.equal(store.applyDebtInterest({ now: anchor + HOUR_MS - 1000 }).usersUpdated, 0);
    assert.equal(store.getUser(1).debt, 100);

    const twoHours = store.applyDebtInterest({ now: anchor + 2 * HOUR_MS + 30 * 60 * 1000 });
    assert.equal(twoHours.usersUpdated, 1);
    assert.equal(twoHours.totalInterest, 5);
    assert.equal(store.getUser(1).debt, 105);
    assert.equal(
      Date.parse(store.getUser(1).debtInterestAt),
      anchor + 2 * HOUR_MS,
    );

    // Sisa 30 menit tidak dihitung sampai genap 1 jam berikutnya.
    assert.equal(store.applyDebtInterest({ now: anchor + 2 * HOUR_MS + 59 * 60 * 1000 }).usersUpdated, 0);
    assert.equal(store.getUser(1).debt, 105);

    const thirdHour = store.applyDebtInterest({ now: anchor + 3 * HOUR_MS });
    assert.equal(thirdHour.usersUpdated, 1);
    assert.equal(thirdHour.totalInterest, 3); // ceil(105 * 2%) = 3
    assert.equal(store.getUser(1).debt, 108);
  } finally {
    store.close();
  }
});

test('hutang kecil tetap kena minimal 1 koin per jam', () => {
  const store = openDatabase(':memory:');
  try {
    store.ensureUser(profile(2, 'siti'), DEFAULTS);
    const topup = store.topUpDebt({ userId: 2, amount: 10 });
    const anchor = Date.parse(topup.user.debtInterestAt);
    store.applyDebtInterest({ now: anchor + HOUR_MS });
    assert.equal(store.getUser(2).debt, 11);
  } finally {
    store.close();
  }
});

test('bayar sebagian mempertahankan jadwal bunga; lunas menghapus jadwal', () => {
  const store = openDatabase(':memory:');
  try {
    store.ensureUser(profile(3, 'andi'), DEFAULTS);
    const topup = store.topUpDebt({ userId: 3, amount: 100 });
    const anchor = Date.parse(topup.user.debtInterestAt);
    store.applyDebtInterest({ now: anchor + HOUR_MS });
    const afterInterestAnchor = store.getUser(3).debtInterestAt;
    assert.equal(store.getUser(3).debt, 102);

    const partial = store.repayDebt({ userId: 3, amount: 50 });
    assert.equal(partial.status, 'ok');
    assert.equal(store.getUser(3).debt, 52);
    assert.equal(store.getUser(3).debtInterestAt, afterInterestAnchor);

    const full = store.repayDebt({ userId: 3, payAll: true });
    assert.equal(full.status, 'ok');
    assert.equal(full.fullyPaid, true);
    assert.equal(store.getUser(3).debt, 0);
    assert.equal(store.getUser(3).debtInterestAt, null);

    const before = store.getUser(3).debt;
    store.applyDebtInterest({ now: anchor + 10 * HOUR_MS });
    assert.equal(store.getUser(3).debt, before);
  } finally {
    store.close();
  }
});

test('bayar hutang kena bunga 12% dari pokok, saldo kurang ditolak, /bayar all maksimal sesuai saldo', () => {
  const store = openDatabase(':memory:');
  try {
    store.ensureUser(profile(1, 'eko'), DEFAULTS);
    store.topUpDebt({ userId: 1, amount: 500 });
    store.setBalance({ target: { userId: 1 }, amount: 100, adminId: 999, defaultBet: 100 });

    // Pokok 100 + bunga 12% = 112, saldo cuma 100 -> ditolak.
    const insufficient = store.repayDebt({ userId: 1, amount: 100 });
    assert.equal(insufficient.status, 'insufficient');
    assert.equal(insufficient.fee, 12);
    assert.equal(insufficient.requiredCost, 112);
    assert.equal(insufficient.minCost, 2);
    assert.equal(store.getUser(1).balance, 100);
    assert.equal(store.getUser(1).debt, 500);

    // /bayar all dengan saldo 100: pokok 89 + bunga 11 = 100.
    const partialAll = store.repayDebt({ userId: 1, payAll: true });
    assert.equal(partialAll.status, 'ok');
    assert.equal(partialAll.paid, 89);
    assert.equal(partialAll.fee, 11);
    assert.equal(partialAll.totalCost, 100);
    assert.equal(partialAll.remainingDebt, 411);
    assert.equal(partialAll.fullyPaid, false);
    assert.equal(store.getUser(1).balance, 0);

    // Saldo 0: belum cukup untuk pokok 1 + bunga 1 = 2.
    const noBalance = store.repayDebt({ userId: 1, payAll: true });
    assert.equal(noBalance.status, 'insufficient');
    assert.equal(noBalance.minCost, 2);
    assert.equal(noBalance.requiredCost, 2);

    // Pembulatan bunga ke atas: pokok 1 -> bunga 1.
    store.setBalance({ target: { userId: 1 }, amount: 10, adminId: 999, defaultBet: 100 });
    const small = store.repayDebt({ userId: 1, amount: 1 });
    assert.equal(small.status, 'ok');
    assert.equal(small.paid, 1);
    assert.equal(small.fee, 1);
    assert.equal(small.totalCost, 2);
    assert.equal(store.getUser(1).balance, 8);
    assert.equal(store.getUser(1).debt, 410);
  } finally {
    store.close();
  }
});

test('tambah hutang saat masih ada hutang tidak mereset jadwal bunga', () => {
  const store = openDatabase(':memory:');
  try {
    store.ensureUser(profile(4, 'dina'), DEFAULTS);
    const first = store.topUpDebt({ userId: 4, amount: 100 });
    const anchor = Date.parse(first.user.debtInterestAt);
    store.applyDebtInterest({ now: anchor + HOUR_MS });
    const currentAnchor = store.getUser(4).debtInterestAt;

    store.topUpDebt({ userId: 4, amount: 50 });
    assert.equal(store.getUser(4).debt, 152);
    assert.equal(store.getUser(4).debtInterestAt, currentAnchor);
  } finally {
    store.close();
  }
});
