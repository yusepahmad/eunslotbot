import test from 'node:test';
import assert from 'node:assert/strict';
import { PAYOUT_TABLE } from '../src/config.js';
import {
  parseCoinAmount,
  getOutcome,
  calculatePayout,
  resolveSpin,
  isValidBet,
} from '../src/game.js';

test('parseCoinAmount menerima angka bulat dan titik ribuan', () => {
  assert.equal(parseCoinAmount('100'), 100);
  assert.equal(parseCoinAmount(' 5000 '), 5000);
  assert.equal(parseCoinAmount('1.000'), 1000);
  assert.equal(parseCoinAmount('12.345.678'), 12345678);
  assert.equal(parseCoinAmount('0'), 0);
});

test('parseCoinAmount menolak format yang tidak valid', () => {
  for (const value of ['', 'abc', '-5', '10.5', '1.2', '1.00', '10k', null, undefined, 100]) {
    assert.equal(parseCoinAmount(value), null, `seharusnya ditolak: ${String(value)}`);
  }
});

test('pemetaan nilai dadu ke pengali', () => {
  assert.deepEqual(getOutcome(64), { multiplier: 30, label: '7️⃣7️⃣7️⃣' });
  assert.deepEqual(getOutcome(1), { multiplier: 15, label: 'BAR BAR BAR' });
  assert.deepEqual(getOutcome(22), { multiplier: 8, label: '🍇🍇🍇' });
  assert.deepEqual(getOutcome(43), { multiplier: 5, label: '🍋🍋🍋' });

  for (const value of [0, 2, 21, 23, 42, 44, 63, 65, 1.5, '64', null]) {
    assert.deepEqual(getOutcome(value), { multiplier: 0, label: null });
  }
});

test('total pengembalian tabel default sekitar 90%', () => {
  const total = Object.values(PAYOUT_TABLE).reduce((sum, entry) => sum + entry.multiplier, 0);
  assert.equal(total, 58);
});

test('calculatePayout mengalikan taruhan dengan pengali', () => {
  assert.equal(calculatePayout(100, 30), 3000);
  assert.equal(calculatePayout(100, 0), 0);
  assert.throws(() => calculatePayout(-1, 5));
  assert.throws(() => calculatePayout(100, -1));
});

test('resolveSpin menang: payout termasuk modal', () => {
  const result = resolveSpin({ balance: 1000, bet: 100, diceValue: 64 });
  assert.deepEqual(result, {
    ok: true,
    bet: 100,
    diceValue: 64,
    multiplier: 30,
    label: '7️⃣7️⃣7️⃣',
    payout: 3000,
    delta: 2900,
    balanceAfter: 3900,
  });
});

test('resolveSpin kalah: hanya taruhan yang hilang', () => {
  const result = resolveSpin({ balance: 1000, bet: 100, diceValue: 2 });
  assert.deepEqual(result, {
    ok: true,
    bet: 100,
    diceValue: 2,
    multiplier: 0,
    label: null,
    payout: 0,
    delta: -100,
    balanceAfter: 900,
  });
});

test('resolveSpin menolak spin kalau saldo kurang, walau hasilnya jackpot', () => {
  const result = resolveSpin({ balance: 50, bet: 100, diceValue: 64 });
  assert.deepEqual(result, {
    ok: false,
    reason: 'insufficient_balance',
    balance: 50,
    bet: 100,
  });
});

test('isValidBet memeriksa batas taruhan', () => {
  const limits = { minBet: 10, maxBet: 5000 };
  assert.equal(isValidBet(10, limits), true);
  assert.equal(isValidBet(5000, limits), true);
  assert.equal(isValidBet(9, limits), false);
  assert.equal(isValidBet(5001, limits), false);
  assert.equal(isValidBet(10.5, limits), false);
});
