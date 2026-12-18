export function formatCoins(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);

  const negative = number < 0;
  const digits = Math.trunc(Math.abs(number))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return negative ? `-${digits}` : digits;
}

export function displayName(user) {
  if (user.username) return `@${user.username}`;
  const name = String(user.firstName ?? '').trim();
  return name || 'Tanpa nama';
}

export function formatSpinReply(result) {
  if (result.multiplier > 0) {
    return (
      `${result.label} — menang! +${formatCoins(result.delta)} koin\n` +
      `Saldo: ${formatCoins(result.balanceAfter)} koin`
    );
  }
  return (
    `Belum hoki. -${formatCoins(result.bet)} koin\n` +
    `Saldo: ${formatCoins(result.balanceAfter)} koin`
  );
}
