import { PAYOUT_TABLE } from './config.js';

/**
 * Menerima angka bulat positif, boleh memakai titik ribuan gaya Indonesia
 * ("1.000"). Mengembalikan null kalau formatnya tidak valid.
 */
export function parseCoinAmount(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!/^\d+$/.test(text) && !/^\d{1,3}(\.\d{3})+$/.test(text)) return null;

  const value = Number(text.replaceAll('.', ''));
  if (!Number.isSafeInteger(value)) return null;
  return value;
}

/**
 * Memetakan nilai dadu Telegram ke pengali hadiah.
 * Mendukung semua game Telegram (slot 1-64, bowling/dart/dadu 1-6, bola/basket 1-5).
 */
export function getOutcome(diceValue, payoutTable = PAYOUT_TABLE) {
  const entry = Number.isInteger(diceValue) ? payoutTable[diceValue] : undefined;
  if (!entry) return { multiplier: 0, label: null };
  return { multiplier: entry.multiplier, label: entry.label };
}

/**
 * Menghitung hadiah (sudah termasuk modal). Mendukung pengali desimal (misal 1.5, 2.2)
 * dengan pembulatan ke bawah yang stabil terhadap floating-point error (e.g. 100 * 2.2 = 220).
 */
export function calculatePayout(bet, multiplier) {
  if (!Number.isSafeInteger(bet) || bet < 0) {
    throw new Error('Taruhan tidak valid');
  }
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier < 0) {
    throw new Error('Pengali tidak valid');
  }

  // Skala 1000 menghindari artefak biner seperti 100 * 2.2 = 220.00000000000003
  // atau 300 * 1.1 = 330.00000000000006, lalu dibulatkan ke bawah.
  const scaledMultiplier = Math.round(multiplier * 1000);
  const raw = bet * scaledMultiplier;
  if (!Number.isSafeInteger(raw)) {
    throw new Error('Hadiah terlalu besar');
  }
  const payout = Math.floor(raw / 1000);
  if (!Number.isSafeInteger(payout)) {
    throw new Error('Hadiah terlalu besar');
  }
  return payout;
}

/**
 * Menghitung hasil satu ronde game tanpa menyentuh database.
 * payout sudah termasuk modal, delta = payout - taruhan.
 */
export function resolveSpin({ balance, bet, diceValue, payoutTable = PAYOUT_TABLE }) {
  if (!Number.isSafeInteger(balance) || balance < 0) {
    throw new Error('Saldo tidak valid');
  }
  if (!Number.isSafeInteger(bet) || bet <= 0) {
    throw new Error('Taruhan tidak valid');
  }

  if (balance < bet) {
    return { ok: false, reason: 'insufficient_balance', balance, bet };
  }

  const outcome = getOutcome(diceValue, payoutTable);
  const payout = calculatePayout(bet, outcome.multiplier);
  const delta = payout - bet;
  const balanceAfter = balance + delta;

  if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) {
    throw new Error('Saldo hasil spin tidak valid');
  }

  return {
    ok: true,
    bet,
    diceValue,
    multiplier: outcome.multiplier,
    label: outcome.label,
    payout,
    delta,
    balanceAfter,
  };
}

export function isValidBet(amount, { minBet, maxBet = null }) {
  if (!Number.isSafeInteger(amount) || amount < minBet) return false;
  if (maxBet === null || maxBet === undefined || maxBet === Infinity) return true;
  return amount <= maxBet;
}
