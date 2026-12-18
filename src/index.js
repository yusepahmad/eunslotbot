import { Telegraf } from 'telegraf';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { attachHandlers } from './bot.js';

const USER_COMMANDS = [
  { command: 'start', description: 'Mulai dan lihat saldo' },
  { command: 'saldo', description: 'Cek saldo koin' },
  { command: 'taruhan', description: 'Lihat atau atur taruhan' },
  { command: 'top', description: 'Peringkat saldo' },
  { command: 'id', description: 'Lihat ID Telegram kamu dan chat ini' },
];

function safeErrorMessage(error, token) {
  const code = error?.response?.error_code ?? error?.code;
  let message =
    error?.response?.description ?? error?.description ?? error?.message ?? String(error);
  message = String(message).replaceAll(token, '***');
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

async function main() {
  const config = loadConfig(process.env);
  const store = openDatabase(config.dbPath);
  const bot = new Telegraf(config.token);

  const logError = (label, error) => {
    console.error(`${label}: ${safeErrorMessage(error, config.token)}`);
  };

  bot.catch((error) => logError('Bot error', error));

  let me;
  try {
    me = await getMeWithRetry(bot, logError);
  } catch (error) {
    logError('Gagal terhubung ke Telegram (cek KEY_BOT)', error);
    store.close();
    process.exitCode = 1;
    return;
  }

  bot.botInfo = me;
  attachHandlers(bot, { config, store, botUsername: me.username });

  try {
    await bot.telegram.setMyCommands(USER_COMMANDS);
  } catch (error) {
    logError('Gagal mendaftarkan menu command', error);
  }

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\nMenghentikan bot (${signal})...`);
    bot.stop(signal);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await bot.launch({ dropPendingUpdates: false }, () => {
      console.log(`Bot @${me.username} jalan. Tekan Ctrl+C untuk berhenti.`);
    });
  } catch (error) {
    logError('Bot berhenti karena error', error);
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

main();
