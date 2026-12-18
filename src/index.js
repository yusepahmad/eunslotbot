import { Telegraf } from 'telegraf';
import { loadConfig } from './config.js';
import { DEBT_INTEREST_CHECK_MS, openDatabase } from './db.js';
import { attachHandlers } from './bot.js';
import { heartbeatPathFor, startHeartbeat } from './health.js';

const GENERAL_COMMANDS = [
  { command: 'start', description: 'Mulai dan lihat saldo' },
  { command: 'help', description: 'Panduan main, taruhan, dan hutang' },
  { command: 'game', description: 'Daftar game dan batas taruhan' },
  { command: 'reward', description: 'Daftar hadiah dan pengali tiap game' },
  { command: 'saldo', description: 'Cek saldo, hutang, dan taruhan' },
  { command: 'taruhan', description: 'Lihat atau atur taruhan per game' },
  { command: 'topup', description: 'Top-up koin (hutang ke bandar)' },
  { command: 'bayar', description: 'Bayar atau lunasi hutang ke bandar' },
  { command: 'hutang', description: 'Cek total hutang ke bandar' },
  { command: 'bandar', description: 'Daftar penghutang terbesar ke bandar' },
  { command: 'winner', description: 'Papan juara saldo & paling banyak menang' },
  { command: 'loser', description: 'Papan rungkad hutang & paling banyak kalah' },
  { command: 'top', description: 'Peringkat saldo tertinggi' },
  { command: 'topics', description: 'Cek mapping topic di grup forum' },
  { command: 'id', description: 'Lihat ID Telegram kamu dan chat ini' },
];

const GAME_COMMANDS = [
  { command: 'start', description: 'Mulai dan lihat saldo' },
  { command: 'game', description: 'Daftar game dan batas taruhan' },
  { command: 'reward', description: 'Daftar hadiah dan pengali' },
  { command: 'saldo', description: 'Cek saldo, hutang, dan taruhan' },
  { command: 'taruhan', description: 'Lihat atau atur taruhan' },
  { command: 'topup', description: 'Top-up koin (hutang ke bandar)' },
  { command: 'bayar', description: 'Bayar atau lunasi hutang' },
  { command: 'hutang', description: 'Cek total hutang ke bandar' },
  { command: 'id', description: 'Lihat ID Telegram kamu dan chat ini' },
];

function makeRedactor(tokens) {
  const values = tokens.filter(Boolean);
  return (text) =>
    values.reduce((result, token) => result.replaceAll(token, '***'), String(text));
}

function safeErrorMessage(error, redact) {
  const code = error?.response?.error_code ?? error?.code;
  let message =
    error?.response?.description ?? error?.description ?? error?.message ?? String(error);
  message = redact(message);
  return code ? `[${code}] ${message}` : message;
}

function errorCode(error) {
  return error?.response?.error_code ?? error?.code;
}

async function getMeWithRetry(bot, logError) {
  let delayMs = 2000;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await bot.telegram.getMe();
    } catch (error) {
      const code = errorCode(error);
      // Token salah tidak akan sembuh dengan retry.
      if (code === 401 || code === 404) throw error;

      logError(
        `Gagal terhubung ke Telegram (percobaan ${attempt}, coba lagi dalam ${Math.round(delayMs / 1000)} detik)`,
        error,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs = Math.min(delayMs * 2, 30000);
    }
  }
}

function buildBotSpecs(config) {
  const specs = [{ role: 'main', token: config.token }];
  const seenTokens = new Set([config.token]);

  for (const game of config.games.list) {
    const token = config.gameBotTokens?.[game.key];
    if (!token) continue;
    if (seenTokens.has(token)) {
      console.warn(`Token bot ${game.key} sama dengan bot lain, dilewati.`);
      continue;
    }
    seenTokens.add(token);
    specs.push({ role: game.key, token });
  }

  return specs;
}

function commandsForRole(role, config, dedicatedGameKeys) {
  if (role === 'main') {
    const playCommands = config.games.list
      .filter((game) => !dedicatedGameKeys.has(game.key))
      .map((game) => ({
        command: game.command,
        description: `Main ${game.emoji} ${game.name}`,
      }));
    return [...playCommands, ...GENERAL_COMMANDS];
  }

  const game = config.games.list.find((entry) => entry.key === role);
  const ownCommand = game
    ? [{ command: game.command, description: `Main ${game.emoji} ${game.name}` }]
    : [];
  return [...ownCommand, ...GAME_COMMANDS];
}

async function main() {
  const config = loadConfig(process.env);
  const store = openDatabase(config.dbPath);
  const specs = buildBotSpecs(config);
  const instances = specs.map((spec) => ({ ...spec, bot: new Telegraf(spec.token) }));
  const redact = makeRedactor(instances.map((instance) => instance.token));

  const logError = (label, error) => {
    console.error(`${label}: ${safeErrorMessage(error, redact)}`);
  };

  for (const instance of instances) {
    instance.bot.catch((error) => logError(`Bot error (${instance.role})`, error));
  }

  const initialized = await Promise.all(
    instances.map(async (instance) => {
      try {
        const me = await getMeWithRetry(instance.bot, (label, error) =>
          logError(`[${instance.role}] ${label}`, error),
        );
        return { ...instance, me };
      } catch (error) {
        logError(`Gagal inisialisasi bot ${instance.role}`, error);
        return { ...instance, error };
      }
    }),
  );

  const mainInstance = initialized.find((instance) => instance.role === 'main');
  if (!mainInstance || mainInstance.error) {
    logError('Bot utama gagal terhubung (cek KEY_BOT)', mainInstance?.error ?? new Error('tidak diketahui'));
    store.close();
    process.exitCode = 1;
    return;
  }

  const active = initialized.filter((instance) => !instance.error);
  const failedRoles = initialized
    .filter((instance) => instance.error)
    .map((instance) => instance.role);
  if (failedRoles.length > 0) {
    console.error(`Bot game dilewati karena gagal inisialisasi: ${failedRoles.join(', ')}`);
  }

  const dedicatedGameKeys = new Set(
    active.filter((instance) => instance.role !== 'main').map((instance) => instance.role),
  );
  const gameBotUsernames = Object.fromEntries(
    active
      .filter((instance) => instance.role !== 'main')
      .map((instance) => [instance.role, instance.me.username]),
  );
  const familyUsernames = new Set(
    active.map((instance) => instance.me.username.toLowerCase()),
  );

  for (const instance of active) {
    instance.bot.botInfo = instance.me;
    attachHandlers(instance.bot, {
      config,
      store,
      botUsername: instance.me.username,
      role: instance.role,
      familyUsernames,
      gameBotUsernames,
      dedicatedGameKeys,
    });
  }

  // Status semua bot ikut heartbeat: kalau satu bot mati/error, watchdog
  // akan menganggap engine tidak sehat dan memberi alert.
  const botStatuses = Object.fromEntries(
    initialized.map((instance) => [instance.role, instance.error ? 'error' : 'starting']),
  );
  const heartbeat = startHeartbeat(heartbeatPathFor(config.dbPath), {
    getExtra: () => ({ bots: { ...botStatuses } }),
  });

  const applyDebtInterest = () => {
    try {
      const result = store.applyDebtInterest();
      if (result.usersUpdated > 0) {
        console.log(
          `Bunga hutang 2%/jam diterapkan ke ${result.usersUpdated} penghutang ` +
            `(total +${result.totalInterest} koin).`,
        );
      }
    } catch (error) {
      logError('Gagal menerapkan bunga hutang', error);
    }
  };
  applyDebtInterest();
  const interestTimer = setInterval(applyDebtInterest, DEBT_INTEREST_CHECK_MS);
  interestTimer.unref?.();

  for (const instance of active) {
    try {
      await instance.bot.telegram.setMyCommands(
        commandsForRole(instance.role, config, dedicatedGameKeys),
      );
    } catch (error) {
      logError(`Gagal mendaftarkan menu command (${instance.role})`, error);
    }
  }

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\nMenghentikan semua bot (${signal})...`);
    clearInterval(interestTimer);
    heartbeat.stop();
    for (const instance of active) {
      try {
        instance.bot.stop(signal);
      } catch {
        // Abaikan error stop satu bot; bot lain tetap dihentikan.
      }
    }
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  const launches = active.map(async (instance) => {
    try {
      await instance.bot.launch({ dropPendingUpdates: false }, () => {
        botStatuses[instance.role] = 'running';
        heartbeat.writeNow();
        console.log(`Bot @${instance.me.username} (${instance.role}) jalan.`);
      });
    } catch (error) {
      botStatuses[instance.role] = 'error';
      heartbeat.writeNow();
      logError(
        `Bot @${instance.me.username} (${instance.role}) berhenti karena error`,
        error,
      );
      process.exitCode = 1;
    }
  });

  try {
    await Promise.all(launches);
  } finally {
    clearInterval(interestTimer);
    heartbeat.stop();
    store.close();
  }
}

main();
