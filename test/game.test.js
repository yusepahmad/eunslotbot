import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAYOUT_TABLE,
  DEFAULT_GAMES,
  buildGamesCatalog,
  findGame,
  inferTopicRole,
  normalizeTopicRole,
} from '../src/config.js';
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

test('pemetaan nilai dadu slot ke pengali', () => {
  assert.deepEqual(getOutcome(64), { multiplier: 30, label: '7️⃣7️⃣7️⃣' });
  assert.deepEqual(getOutcome(1), { multiplier: 15, label: 'BAR BAR BAR' });
  assert.deepEqual(getOutcome(22), { multiplier: 8, label: '🍇🍇🍇' });
  assert.deepEqual(getOutcome(43), { multiplier: 5, label: '🍋🍋🍋' });

  for (const value of [0, 2, 21, 23, 42, 44, 63, 65, 1.5, '64', null]) {
    assert.deepEqual(getOutcome(value), { multiplier: 0, label: null });
  }
});

test('katalog 6 game dan lookup alias/emoji/command bekerja', () => {
  const games = buildGamesCatalog();
  assert.equal(games.list.length, 6);
  assert.equal(DEFAULT_GAMES.length, 6);

  assert.equal(findGame(games, 'slot')?.emoji, '🎰');
  assert.equal(findGame(games, '🎳')?.key, 'bowling');
  assert.equal(findGame(games, 'boling')?.key, 'bowling');
  assert.equal(findGame(games, 'play_bowling')?.key, 'bowling');
  assert.equal(findGame(games, 'play-bola')?.key, 'bola');
  assert.equal(findGame(games, 'football')?.key, 'bola');
  assert.equal(findGame(games, 'basketball')?.key, 'basket');
  assert.equal(findGame(games, 'dice')?.key, 'dadu');
  assert.equal(findGame(games, 'panah')?.key, 'dart');
  assert.equal(findGame(games, 'tidak_ada'), null);
});

test('total pengembalian tabel slot sekitar 90%', () => {
  const total = Object.values(PAYOUT_TABLE).reduce((sum, entry) => sum + entry.multiplier, 0);
  assert.equal(total, 58);
});

test('calculatePayout mendukung pengali bulat dan desimal tanpa error floating-point', () => {
  assert.equal(calculatePayout(100, 30), 3000);
  assert.equal(calculatePayout(100, 0), 0);
  assert.equal(calculatePayout(100, 2.2), 220);
  assert.equal(calculatePayout(500, 1.8), 900);
  assert.equal(calculatePayout(200, 3.5), 700);
  assert.equal(calculatePayout(105, 1.5), 157);
  assert.throws(() => calculatePayout(-1, 5));
  assert.throws(() => calculatePayout(100, -1));
  assert.throws(() => calculatePayout(100, Number.NaN));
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

test('resolveSpin dadu balik modal (1x) dan bola pengali desimal (2.2x)', () => {
  const games = buildGamesCatalog();
  const dadu = games.byKey.get('dadu');
  const bola = games.byKey.get('bola');

  const draw = resolveSpin({ balance: 1000, bet: 500, diceValue: 4, payoutTable: dadu.payoutTable });
  assert.equal(draw.ok, true);
  assert.equal(draw.multiplier, 1);
  assert.equal(draw.payout, 500);
  assert.equal(draw.delta, 0);
  assert.equal(draw.balanceAfter, 1000);

  const goal = resolveSpin({ balance: 1000, bet: 500, diceValue: 5, payoutTable: bola.payoutTable });
  assert.equal(goal.ok, true);
  assert.equal(goal.multiplier, 2.2);
  assert.equal(goal.payout, 1100);
  assert.equal(goal.delta, 600);
  assert.equal(goal.balanceAfter, 1600);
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

  const unlimited = { minBet: 10, maxBet: null };
  assert.equal(isValidBet(10, unlimited), true);
  assert.equal(isValidBet(10_000_000_000, unlimited), true);
  assert.equal(isValidBet(9, unlimited), false);
});

test('inferTopicRole mengenali seluruh nama topic grup forum', () => {
  assert.equal(inferTopicRole('SLOT - GACOR'), 'slot');
  assert.equal(inferTopicRole('BALL - GACOR'), 'bola');
  assert.equal(inferTopicRole('BASKET - GACOR'), 'basket');
  assert.equal(inferTopicRole('LOG - GACORR'), 'log');
  assert.equal(inferTopicRole('DADU - GACOR'), 'dadu');
  assert.equal(inferTopicRole('BOWLING - GACOR'), 'bowling');
  assert.equal(inferTopicRole('DART - GACOR'), 'dart');
  assert.equal(inferTopicRole('INFO & PENGUMUMAN'), 'info');
  assert.equal(inferTopicRole('THE WINNERSS'), 'winner');
  assert.equal(inferTopicRole('THE LOSERSS'), 'loser');
  assert.equal(inferTopicRole('Obrolan Santai'), null);

  assert.equal(normalizeTopicRole('ball'), 'bola');
  assert.equal(normalizeTopicRole('winnerss'), 'winner');
  assert.equal(normalizeTopicRole('loserss'), 'loser');
});
