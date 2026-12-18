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
 * Telegram hanya memberi nilai dadu 1-64. Hanya empat nilai jackpot yang
 * dikenali; sisanya dianggap kalah.
 */
export function getOutcome(diceValue, payoutTable = PAYOUT_TABLE) {
  const entry = Number.isInteger(diceValue) ? payoutTable[diceValue] : undefined;
  if (!entry) return { multiplier: 0, label: null };
  return { multiplier: entry.multiplier, label: entry.label };
}

export function calculatePayout(bet, multiplier) {
  if (!Number.isSafeInteger(bet) || bet < 0) {
    throw new Error('Taruhan tidak valid');
  }
  if (!Number.isSafeInteger(multiplier) || multiplier < 0) {
    throw new Error('Pengali tidak valid');
  }

  const payout = bet * multiplier;
  if (!Number.isSafeInteger(payout)) {
    throw new Error('Hadiah terlalu besar');
  }
  return payout;
}

/**
 * Menghitung hasil satu spin tanpa menyentuh database.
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

export function isValidBet(amount, { minBet, maxBet }) {
  return Number.isSafeInteger(amount) && amount >= minBet && amount <= maxBet;
}
