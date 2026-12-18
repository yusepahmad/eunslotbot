export function formatCoins(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);

  const negative = number < 0;
  const digits = Math.trunc(Math.abs(number))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return negative ? `-${digits}` : digits;
}

export function formatSignedCoins(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  if (number > 0) return `+${formatCoins(number)}`;
  return formatCoins(number);
}

export function formatMultiplier(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return `${value}x`;
  return `${number}x`;
}

export function formatBetLimit(game) {
  const min = `minimal ${formatCoins(game.minBet)} koin`;
  if (game.maxBet === null || game.maxBet === undefined || !Number.isFinite(game.maxBet)) {
    return `${min} (tanpa batas maksimal)`;
  }
  return `${formatCoins(game.minBet)}–${formatCoins(game.maxBet)} koin`;
}

export function displayName(user) {
  if (user.username) return `@${user.username}`;
  const name = String(user.firstName ?? '').trim();
  return name || 'Tanpa nama';
}

export function formatSpinReply(result, game = null) {
  if (result.delta > 0) {
    return (
      `${result.label} — menang! +${formatCoins(result.delta)} koin ` +
      `(${formatMultiplier(result.multiplier)})\n` +
      `Saldo: ${formatCoins(result.balanceAfter)} koin`
    );
  }

  if (result.delta === 0 && result.multiplier > 0) {
    return (
      `${result.label} — balik modal! (${formatMultiplier(result.multiplier)})\n` +
      `Saldo: ${formatCoins(result.balanceAfter)} koin`
    );
  }

  const prefix = game && game.key !== 'slot' ? `${game.emoji} ` : '';
  return (
    `${prefix}Belum hoki. -${formatCoins(result.bet)} koin\n` +
    `Saldo: ${formatCoins(result.balanceAfter)} koin`
  );
}

function sortedPayoutEntries(payoutTable) {
  return Object.entries(payoutTable)
    .map(([diceValue, entry]) => ({
      diceValue: Number(diceValue),
      multiplier: entry.multiplier,
      label: entry.label,
    }))
    .sort((a, b) => b.multiplier - a.multiplier || b.diceValue - a.diceValue);
}

export function formatGamesInfo(games, userBets = null) {
  const lines = ['Daftar Game & Taruhan:', ''];

  for (const game of games.list) {
    const active = userBets?.[game.key];
    const betLine = active
      ? `Taruhan kamu: ${formatCoins(active.bet)} koin${active.isCustom ? '' : ' (default)'}`
      : `Taruhan default: ${formatCoins(game.defaultBet)} koin`;

    lines.push(
      `${game.emoji} ${game.name} — /${game.command}`,
      `  ${betLine} | Batas: ${formatBetLimit(game)}`,
    );
  }

  lines.push(
    '',
    'Cara main:',
    '• Kirim emoji langsung (🎰 🎳 🎯 ⚽ 🏀 🎲), ATAU',
    '• Ketik command /play_<game> (misal /play_bowling atau /play_bola 1000).',
    '• Lihat detail hadiah: /reward atau /reward <game>',
  );

  return lines.join('\n');
}

export function formatRewardsInfo(games, selectedGame = null) {
  if (selectedGame) {
    const entries = sortedPayoutEntries(selectedGame.payoutTable);
    const winChance = ((entries.length / selectedGame.maxDiceValue) * 100).toFixed(1);
    const lines = [
      `Hadiah ${selectedGame.emoji} ${selectedGame.name}`,
      `Command: /${selectedGame.command} | Peluang tidak kalah: ${entries.length}/${selectedGame.maxDiceValue} (${winChance}%)`,
      `Taruhan default: ${formatCoins(selectedGame.defaultBet)} koin (batas ${formatBetLimit(selectedGame)})`,
      '',
      'Pengali (sudah termasuk modal):',
    ];

    for (const entry of entries) {
      const note = entry.multiplier === 1 ? ' (balik modal)' : '';
      lines.push(`• ${entry.label} (nilai ${entry.diceValue}) → ${formatMultiplier(entry.multiplier)}${note}`);
    }
    lines.push('• Nilai lainnya → kalah (0x)');

    return lines.join('\n');
  }

  const lines = [
    'Daftar Reward Tiap Game (pengali sudah termasuk modal):',
    'Makin mudah menang, hadiah makin kecil.',
    '',
  ];

  for (const game of games.list) {
    const entries = sortedPayoutEntries(game.payoutTable);
    const summary = entries
      .map((entry) => `${entry.label.replace(/^[^\p{L}\p{N}]+/u, '').trim() || entry.label} ${formatMultiplier(entry.multiplier)}`)
      .join(', ');
    lines.push(`${game.emoji} ${game.name} (${entries.length}/${game.maxDiceValue}): ${summary}`);
  }

  lines.push('', 'Detail 1 game: /reward slot, /reward bola, /reward bowling, dll.');
  return lines.join('\n');
}

export function formatBetsList(games, userBets) {
  const lines = ['Taruhan kamu saat ini:'];

  for (const game of games.list) {
    const entry = userBets[game.key];
    const tag = entry.isCustom ? '' : ' (default)';
    lines.push(
      `• ${game.emoji} ${game.name}: ${formatCoins(entry.bet)} koin${tag} ` +
        `(batas ${formatBetLimit(game)})`,
    );
  }

  lines.push(
    '',
    'Cara ubah taruhan:',
    '• 1 game: /taruhan bola 1000 atau /taruhan slot 200',
    '• Semua game: /taruhan 500',
    '• Sekali main tanpa ubah default: /play_bola 1000',
  );

  return lines.join('\n');
}

export function formatSaldo(user, games, userBets) {
  const net = user.balance - user.debt;
  const lines = [
    `Saldo kamu: ${formatCoins(user.balance)} koin`,
    `Hutang ke bandar: ${formatCoins(user.debt)} koin`,
    `Posisi bersih: ${formatSignedCoins(net)} koin`,
    '',
    'Taruhan per game:',
  ];

  for (const game of games.list) {
    const entry = userBets[game.key];
    const tag = entry.isCustom ? '' : ' (default)';
    lines.push(`• ${game.emoji} ${game.name}: ${formatCoins(entry.bet)} koin${tag}`);
  }

  return lines.join('\n');
}

export function formatDebtInfo(user, summary) {
  const net = user.balance - user.debt;
  const lines = [
    `Catatan Hutang (${displayName(user)})`,
    `Saldo saat ini: ${formatCoins(user.balance)} koin`,
    `Total hutang ke bandar: ${formatCoins(user.debt)} koin`,
    `Posisi bersih (saldo - hutang): ${formatSignedCoins(net)} koin`,
  ];

  if (user.debt === 0) {
    lines.push('', 'Kamu bebas hutang ke bandar! 🎉');
  } else {
    lines.push(
      '',
      'Cara bayar hutang:',
      '• /bayar 5000 — cicil sebagian',
      '• /bayar all — bayar semaksimal mungkin / lunas',
      '• Bunga hutang: 2% per jam dari sisa hutang (dihitung per jam).',
      '• Bunga bayar hutang: 12% dari pokok yang dibayar (ditambahkan saat /bayar).',
    );
  }

  lines.push(
    '',
    `Total piutang bandar: ${formatCoins(summary.totalDebt)} koin (${summary.debtorCount} penghutang)`,
    'Lihat daftar penghutang: /bandar',
  );

  return lines.join('\n');
}

export function formatBandarBoard(debtors, summary) {
  const lines = [
    'Buku Hutang Bandar 🏦',
    `Total piutang beredar: ${formatCoins(summary.totalDebt)} koin (${summary.debtorCount} pemain)`,
  ];

  if (debtors.length === 0) {
    lines.push('', 'Belum ada pemain yang berhutang ke bandar.');
    return lines.join('\n');
  }

  lines.push('', 'Penghutang terbesar:');
  debtors.forEach((user, index) => {
    lines.push(
      `${index + 1}. ${displayName(user)} — hutang ${formatCoins(user.debt)} koin ` +
        `(saldo ${formatCoins(user.balance)})`,
    );
  });

  return lines.join('\n');
}

export function formatHelp(config) {
  const lines = [
    'Panduan Bot Game Koin Bohongan 🎰',
    `Modal awal pemain baru: ${formatCoins(config.defaultBalance)} koin (bukan hutang).`,
    'Ini murni koin virtual untuk seru-seruan, bukan uang asli.',
    '',
    '1. Cara Bermain (6 Game):',
    '• Kirim emoji langsung ke chat: 🎰 🎳 🎯 ⚽ 🏀 🎲',
    '• Atau pakai command sticker: /play_slot, /play_bowling, /play_dart, /play_bola, /play_basket, /play_dadu',
    '• Langsung main tanpa atur taruhan = otomatis pakai taruhan default game tersebut.',
    '• Mau taruhan khusus 1 ronde? Tambah angka, contoh: /play_bola 1000',
    '• Tidak ada batas maksimal taruhan; selama saldo cukup. Taruhan minimum tiap game tetap berlaku.',
    '',
    '2. Cara Atur Taruhan (Nge-bet):',
    '• /taruhan — lihat taruhan aktif & batas tiap game',
    '• /taruhan <game> <jumlah> — ubah taruhan 1 game (contoh: /taruhan bowling 500)',
    '• /taruhan <jumlah> — ubah taruhan semua game yang masuk batas',
    '',
    '3. Top-Up & Hutang ke Bandar:',
    `• /topup <jumlah> (atau /top-up <jumlah>) — pinjam koin ke bandar (${formatCoins(config.minTopup)}–${formatCoins(config.maxTopup)} per transaksi, menambah saldo & hutang)`,
    '• /bayar <jumlah> atau /bayar all — bayar / lunasi hutang pakai saldo (kena bunga 12% dari pokok yang dibayar)',
    '• /hutang — cek total hutang & posisi bersih kamu',
    '• /bandar — lihat daftar penghutang terbesar ke bandar',
    '• Hutang kena bunga 2% per jam dari sisa hutang (dihitung per jam).',
    '',
    '4. Info & Peringkat:',
    '• /game — daftar semua game & taruhan default',
    '• /reward [game] — tabel hadiah & pengali tiap game',
    '• /saldo — cek saldo, hutang, dan taruhan',
    '• /top & /winner — peringkat saldo & paling banyak menang',
    '• /loser & /bandar — peringkat hutang & paling banyak kalah',
    '• /topics — cek mapping topic di grup forum',
    '• /id — lihat ID Telegram kamu, chat, dan topic ini',
    '',
    '5. Aturan Topic Grup Forum:',
    '• #General khusus ngobrol (command & emoji game nonaktif, hanya pengumuman menang).',
    '• Main tiap game hanya di topic-nya masing-masing (misal ⚽ di BALL, 🎳 di BOWLING).',
    '• Command info (/help, /game, /reward) aktif di INFO & PENGUMUMAN.',
    '• Papan peringkat aktif di THE WINNERSS & THE LOSERSS.',
  ];

  return lines.join('\n');
}

export function formatWinnerBoard({ topBalance, topWins }) {
  const lines = ['🏆 THE WINNERSS — Papan Juara', ''];

  lines.push('💰 Paling Banyak Duit (Top Saldo):');
  if (topBalance.length === 0) {
    lines.push('• Belum ada pemain.');
  } else {
    topBalance.forEach((user, index) => {
      const winNote = user.totalWins > 0 ? ` | menang ${user.totalWins}x` : '';
      const debtNote = user.debt > 0 ? ` | hutang ${formatCoins(user.debt)}` : '';
      lines.push(
        `${index + 1}. ${displayName(user)} — ${formatCoins(user.balance)} koin${winNote}${debtNote}`,
      );
    });
  }

  lines.push('', '🔥 Paling Banyak Menang (Top Win):');
  if (topWins.length === 0) {
    lines.push('• Belum ada yang menang.');
  } else {
    topWins.forEach((user, index) => {
      lines.push(
        `${index + 1}. ${displayName(user)} — ${user.totalWins}x menang ` +
          `(net main ${formatSignedCoins(user.totalProfit)} koin)`,
      );
    });
  }

  return lines.join('\n');
}

export function formatLoserBoard({ topDebt, topLosses, summary }) {
  const lines = [
    '😭 THE LOSERSS — Papan Rungkad',
    `Total piutang bandar: ${formatCoins(summary.totalDebt)} koin (${summary.debtorCount} penghutang)`,
    '',
    '🏦 Paling Banyak Hutang ke Bandar:',
  ];

  if (topDebt.length === 0) {
    lines.push('• Belum ada yang berhutang ke bandar.');
  } else {
    topDebt.forEach((user, index) => {
      lines.push(
        `${index + 1}. ${displayName(user)} — hutang ${formatCoins(user.debt)} koin ` +
          `(saldo ${formatCoins(user.balance)})`,
      );
    });
  }

  lines.push('', '💀 Paling Banyak Kalah (Top Lose):');
  if (topLosses.length === 0) {
    lines.push('• Belum ada yang kalah.');
  } else {
    topLosses.forEach((user, index) => {
      lines.push(
        `${index + 1}. ${displayName(user)} — ${user.totalLosses}x kalah ` +
          `(net main ${formatSignedCoins(user.totalProfit)} koin)`,
      );
    });
  }

  return lines.join('\n');
}

export function formatActivityLogSpin(user, result, game) {
  const who = displayName(user);
  if (result.delta > 0) {
    const isJackpot = game.jackpotValues?.includes(result.diceValue);
    const icon = isJackpot ? '🎉' : '🟢';
    return (
      `${icon} ${who} MENANG di ${game.emoji} ${game.name} — ${result.label} (${formatMultiplier(result.multiplier)})\n` +
      `Taruhan ${formatCoins(result.bet)} → +${formatCoins(result.delta)} koin | Saldo: ${formatCoins(result.balanceAfter)}`
    );
  }
  if (result.delta === 0 && result.multiplier > 0) {
    return (
      `🟡 ${who} BALIK MODAL di ${game.emoji} ${game.name} — ${result.label} (${formatMultiplier(result.multiplier)})\n` +
      `Taruhan ${formatCoins(result.bet)} | Saldo: ${formatCoins(result.balanceAfter)}`
    );
  }
  return (
    `🔴 ${who} KALAH di ${game.emoji} ${game.name} | -${formatCoins(result.bet)} koin | ` +
    `Saldo: ${formatCoins(result.balanceAfter)}`
  );
}

export function formatActivityLogTopUp(user, result) {
  return (
    `🏦 ${displayName(user)} TOP-UP +${formatCoins(result.amount)} koin (hutang bandar)\n` +
    `Saldo: ${formatCoins(result.user.balance)} | Total hutang: ${formatCoins(result.user.debt)}`
  );
}

export function formatActivityLogRepay(user, result) {
  const status = result.fullyPaid
    ? 'LUNAS 🎉'
    : `sisa hutang ${formatCoins(result.remainingDebt)}`;
  const cost =
    result.fee !== undefined
      ? `pokok ${formatCoins(result.paid)} + bunga 12% ${formatCoins(result.fee)} = ${formatCoins(result.totalCost)}`
      : `${formatCoins(result.paid)}`;
  return (
    `💸 ${displayName(user)} BAYAR HUTANG ${cost} koin (${status})\n` +
    `Saldo: ${formatCoins(result.user.balance)}`
  );
}

export function formatActivityLogAdmin(command, targetUser, detail) {
  return `🛠️ Admin /${command} ${displayName(targetUser)}: ${detail}`;
}

export function formatGeneralWinAnnouncement(user, result, game) {
  const who = displayName(user);
  const isJackpot = game.jackpotValues?.includes(result.diceValue);
  if (isJackpot) {
    return (
      `🎉 JACKPOT! ${who} pecah di ${game.emoji} ${game.name}!\n` +
      `${result.label} (${formatMultiplier(result.multiplier)}) — menang +${formatCoins(result.delta)} koin!\n` +
      `Saldo sekarang: ${formatCoins(result.balanceAfter)} koin`
    );
  }
  return (
    `🔥 ${who} menang di ${game.emoji} ${game.name}! ` +
    `${result.label} (${formatMultiplier(result.multiplier)}) +${formatCoins(result.delta)} koin ` +
    `(Saldo: ${formatCoins(result.balanceAfter)})`
  );
}

export function formatTopicsList(topics, roles) {
  const byRole = new Map(topics.map((topic) => [topic.role, topic]));
  const lines = ['Daftar Mapping Topic Grup Ini:', ''];

  for (const role of Object.values(roles)) {
    const mapped = byRole.get(role.key);
    if (mapped) {
      const titleText = mapped.title ? ` "${mapped.title}"` : '';
      lines.push(`• ${role.label} (${role.key}) → Topic #${mapped.threadId}${titleText}`);
    } else {
      lines.push(`• ${role.label} (${role.key}) → belum terhubung`);
    }
  }

  lines.push(
    '',
    'Topic otomatis dikenali saat ada pesan pertama, atau admin bisa ketik /settopic <role> di dalam topic tersebut.',
  );
  return lines.join('\n');
}
