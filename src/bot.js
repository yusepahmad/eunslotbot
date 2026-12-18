import {
  TOPIC_ROLES,
  buildGamesCatalog,
  findGame,
  inferTopicRole,
  normalizeTopicRole,
} from './config.js';
import { parseCoinAmount, isValidBet } from './game.js';
import {
  formatCoins,
  formatBetLimit,
  displayName,
  formatSpinReply,
  formatGamesInfo,
  formatRewardsInfo,
  formatBetsList,
  formatSaldo,
  formatDebtInfo,
  formatBandarBoard,
  formatHelp,
  formatWinnerBoard,
  formatLoserBoard,
  formatActivityLogSpin,
  formatActivityLogTopUp,
  formatActivityLogRepay,
  formatActivityLogAdmin,
  formatGeneralWinAnnouncement,
  formatTopicsList,
} from './format.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{1,32}$/;
const INSUFFICIENT_NOTICE_MS = 10_000;
const WRONG_TOPIC_NOTICE_MS = 10_000;
const MAX_REPLY_ATTEMPTS = 4;
const TRANSIENT_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

const GAME_HELPER_COMMANDS = new Set([
  'saldo',
  'taruhan',
  'topup',
  'top_up',
  'pinjam',
  'bayar',
  'bayar_hutang',
  'lunas',
  'hutang',
  'debt',
  'kasbon',
]);

const INFO_ONLY_COMMANDS = new Set([
  'start',
  'help',
  'bantuan',
  'game',
  'games',
  'info',
  'reward',
  'rewards',
  'hadiah',
]);

const WINNER_COMMANDS = new Set(['winner', 'winners', 'top']);
const LOSER_COMMANDS = new Set(['loser', 'losers']);
const BANDAR_COMMANDS = new Set(['bandar', 'top_hutang', 'penghutang']);
const ALWAYS_ALLOWED_TOPIC_COMMANDS = new Set(['id', 'topics', 'settopic', 'set_topic', 'isi', 'tambah']);

function errorCode(error) {
  return error?.response?.error_code ?? error?.code;
}

function errorDescription(error) {
  return String(error?.response?.description ?? error?.description ?? error?.message ?? '');
}

function isTransientError(error) {
  const code = errorCode(error);
  if (code === 429) return true;
  if (typeof code === 'number' && code >= 500) return true;
  if (TRANSIENT_CODES.has(code)) return true;
  return error?.name === 'TypeError' && /fetch failed/i.test(String(error?.message));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function profileFromUser(user) {
  return {
    userId: user.id,
    username: user.username ?? null,
    firstName: user.first_name ?? '',
  };
}

function parseCommand(text, allowedUsernames) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;

  const parts = trimmed.split(/\s+/);
  const [rawName, mention] = parts[0].slice(1).split('@');
  if (!rawName) return null;
  if (mention && !allowedUsernames.has(mention.toLowerCase())) return null;

  return {
    name: rawName.toLowerCase().replaceAll('-', '_'),
    args: parts.slice(1),
  };
}

/**
 * Mengembalikan game kalau command adalah aksi main game:
 * /play_<game> [taruhan] atau /play <game> [taruhan].
 * /play tanpa argumen hanya info daftar game (bukan aksi main).
 */
function resolveGameAction(name, args, games) {
  if (name === 'play') {
    if (args.length === 0) return null;
    return findGame(games, args[0]);
  }
  if (name.startsWith('play_')) {
    return findGame(games, name);
  }
  return null;
}

function isAllowedChat(message, config) {
  if (message.chat.type === 'private') return true;
  if (message.chat.type === 'group' || message.chat.type === 'supergroup') {
    return (
      config.allowedGroupIds.size === 0 || config.allowedGroupIds.has(message.chat.id)
    );
  }
  return false;
}

function isForumChat(message) {
  return Boolean(message?.chat?.is_forum);
}

function getTopicThreadId(message) {
  if (!isForumChat(message)) return null;
  if (!message.is_topic_message) return null;
  if (!Number.isInteger(message.message_thread_id) || message.message_thread_id <= 1) {
    return null;
  }
  return message.message_thread_id;
}

function extractTopicTitle(message) {
  return (
    message?.forum_topic_created?.name ??
    message?.forum_topic_edited?.name ??
    message?.reply_to_message?.forum_topic_created?.name ??
    ''
  );
}

function isForwarded(message) {
  return Boolean(
    message.forward_origin ||
      message.forward_from ||
      message.forward_from_chat ||
      message.forward_sender_name ||
      message.forward_date ||
      message.is_automatic_forward,
  );
}

async function withTelegramRetry(action) {
  let delayMs = 1000;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      if (!isTransientError(error) || attempt >= MAX_REPLY_ATTEMPTS) throw error;

      const retryAfter = error?.response?.parameters?.retry_after;
      const waitMs =
        errorCode(error) === 429 && Number.isFinite(retryAfter)
          ? retryAfter * 1000
          : delayMs;
      await sleep(waitMs);
      delayMs = Math.min(delayMs * 2, 8000);
    }
  }
}

function replyExtra(message) {
  const extra = {
    reply_parameters: {
      message_id: message.message_id,
      allow_sending_without_reply: true,
    },
  };
  const threadId = getTopicThreadId(message);
  if (threadId !== null) {
    extra.message_thread_id = threadId;
  }
  return extra;
}

function replyTo(ctx, message, text) {
  return withTelegramRetry(() => ctx.reply(text, replyExtra(message)));
}

function sendDiceTo(ctx, message, emoji) {
  return withTelegramRetry(() =>
    ctx.sendDice({
      emoji,
      ...replyExtra(message),
    }),
  );
}

function pruneThrottleMap(map, ttlMs, now) {
  if (map.size <= 1000) return;
  for (const [key, timestamp] of map) {
    if (now - timestamp >= ttlMs) {
      map.delete(key);
    }
  }
}

export function attachHandlers(
  bot,
  {
    config,
    store,
    botUsername,
    role = 'main',
    familyUsernames = null,
    gameBotUsernames = {},
    dedicatedGameKeys = new Set(),
  },
) {
  const botName = botUsername.toLowerCase();
  const isMain = role === 'main';
  const dedicatedGames = new Set(dedicatedGameKeys ?? []);
  const allowedMentions = new Set(
    [...(familyUsernames ?? []), botName].map((name) => String(name).toLowerCase()),
  );
  const games =
    config.games ??
    buildGamesCatalog({
      slotDefaultBet: config.defaultBet,
      slotMinBet: config.minBet,
    });
  const minTopup = config.minTopup ?? 100;
  const maxTopup = config.maxTopup ?? 1_000_000;
  const replyDelayMs = config.replyDelayMs ?? 0;
  const boardUpdateMs = config.boardUpdateMs ?? 0;
  const generalAnnounceMode = config.generalAnnounceMode ?? 'wins';

  const effectiveConfig = {
    ...config,
    games,
    minTopup,
    maxTopup,
    replyDelayMs,
    boardUpdateMs,
    generalAnnounceMode,
  };

  const lastInsufficientNotice = new Map();
  const lastWrongTopicNotice = new Map();
  const playLocks = new Map();
  const boardSyncTimers = new Map();
  const boardSyncLocks = new Map();

  function withUserPlayLock(userId, task) {
    const previous = playLocks.get(userId) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(task);
    const cleanup = current.finally(() => {
      if (playLocks.get(userId) === cleanup) {
        playLocks.delete(userId);
      }
    });
    playLocks.set(userId, cleanup);
    return current;
  }

  function withBoardLock(chatId, task) {
    const previous = boardSyncLocks.get(chatId) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(task);
    const cleanup = current.finally(() => {
      if (boardSyncLocks.get(chatId) === cleanup) {
        boardSyncLocks.delete(chatId);
      }
    });
    boardSyncLocks.set(chatId, cleanup);
    return current;
  }

  function ensure(telegramUser) {
    return store.ensureUser(profileFromUser(telegramUser), {
      defaultBalance: config.defaultBalance,
      defaultBet: config.defaultBet,
    });
  }

  function gameNamesHint() {
    return games.list.map((g) => g.key).join(', ');
  }

  function roleNamesHint() {
    return [...Object.keys(TOPIC_ROLES), 'off'].join(', ');
  }

  function ownsGame(gameKey) {
    return isMain ? !dedicatedGames.has(gameKey) : role === gameKey;
  }

  function gameBotNote() {
    const entries = games.list
      .filter((game) => gameBotUsernames[game.key])
      .map((game) => `${game.emoji} ${game.name}: @${gameBotUsernames[game.key]}`);
    if (entries.length === 0) return '';
    return (
      '\n\nBot khusus game:\n' +
      entries.join('\n') +
      '\nDi private chat, main tiap game lewat botnya masing-masing.'
    );
  }

  async function notifyWrongGameBot(ctx, message, game) {
    const target = gameBotUsernames[game.key];
    const ownGame = !isMain ? games.byKey.get(role) : null;
    const prefix = ownGame ? `Bot ini khusus ${ownGame.emoji} ${ownGame.name}. ` : '';
    const text = target
      ? `${prefix}Main ${game.emoji} ${game.name} lewat @${target}. ` +
        `Chat bot itu untuk main ${game.name}.`
      : `${prefix}Main ${game.emoji} ${game.name} belum aktif di bot ini.`;
    await replyTo(ctx, message, text);
  }

  function topicDisplayLabel(chatId, roleKey, fallback) {
    const mapped = store.getTopicByRole(chatId, roleKey);
    if (mapped?.title) return `"${mapped.title}"`;
    return fallback ?? TOPIC_ROLES[roleKey]?.label ?? roleKey;
  }

  function syncTopicFromMessage(message) {
    const threadId = getTopicThreadId(message);
    if (threadId === null) return null;

    const chatId = message.chat.id;
    const detectedTitle = extractTopicTitle(message);
    let topic = store.getTopic(chatId, threadId);

    if (topic) {
      if (detectedTitle && detectedTitle !== topic.title) {
        store.updateTopicTitle(chatId, threadId, detectedTitle);
        topic = { ...topic, title: detectedTitle };
      }
      return topic;
    }

    if (detectedTitle) {
      const inferredRole = inferTopicRole(detectedTitle);
      if (inferredRole) {
        return store.setTopicRole({
          chatId,
          threadId,
          role: inferredRole,
          title: detectedTitle,
        });
      }
    }

    return null;
  }

  async function notifyWrongTopic(ctx, message, text) {
    const threadId = getTopicThreadId(message) ?? 0;
    const key = `${message.chat.id}:${threadId}:${message.from.id}`;
    const now = Date.now();
    const last = lastWrongTopicNotice.get(key) ?? 0;
    if (now - last < WRONG_TOPIC_NOTICE_MS) return;

    pruneThrottleMap(lastWrongTopicNotice, WRONG_TOPIC_NOTICE_MS, now);
    lastWrongTopicNotice.set(key, now);
    await replyTo(ctx, message, text);
  }

  async function sendToTopic(chatId, threadId, text) {
    const extra = threadId !== null ? { message_thread_id: threadId } : undefined;
    return withTelegramRetry(() => bot.telegram.sendMessage(chatId, text, extra));
  }

  async function sendActivityLog(chatId, text) {
    if (!text) return;
    const logTopic = store.getTopicByRole(chatId, 'log');
    if (!logTopic) return;
    try {
      await sendToTopic(chatId, logTopic.threadId, text);
    } catch {
      // Jangan sampai gagal log mengganggu alur utama game.
    }
  }

  async function announceWinInGeneral(chatId, isForum, user, result, game) {
    if (!isForum || result.delta <= 0) return;
    if (generalAnnounceMode === 'jackpot' && !game.jackpotValues?.includes(result.diceValue)) {
      return;
    }
    const text = formatGeneralWinAnnouncement(user, result, game);
    try {
      // Tanpa message_thread_id agar Telegram mengirim ke topic #General.
      await sendToTopic(chatId, null, text);
    } catch {
      // Abaikan jika gagal kirim pengumuman.
    }
  }

  async function syncSingleBoard(chatId, role) {
    const topic = store.getTopicByRole(chatId, role);
    if (!topic) return;

    const text =
      role === 'winner'
        ? formatWinnerBoard(store.getWinnerBoardStats(5))
        : formatLoserBoard(store.getLoserBoardStats(5));

    if (topic.boardMessageId) {
      try {
        await withTelegramRetry(() =>
          bot.telegram.editMessageText(chatId, topic.boardMessageId, undefined, text),
        );
        return;
      } catch (error) {
        const desc = errorDescription(error).toLowerCase();
        if (desc.includes('message is not modified')) return;
        // Jika pesan lama dihapus atau tidak ditemukan, buat pesan baru di bawah.
        store.setTopicBoardMessageId(chatId, topic.threadId, null);
      }
    }

    try {
      const sent = await sendToTopic(chatId, topic.threadId, text);
      if (sent?.message_id) {
        store.setTopicBoardMessageId(chatId, topic.threadId, sent.message_id);
      }
    } catch {
      // Abaikan error kirim board agar tidak memutus alur game.
    }
  }

  function syncBoardsNow(chatId) {
    return withBoardLock(chatId, async () => {
      await syncSingleBoard(chatId, 'winner');
      await syncSingleBoard(chatId, 'loser');
    });
  }

  async function scheduleBoardsSync(chatId) {
    const hasWinner = Boolean(store.getTopicByRole(chatId, 'winner'));
    const hasLoser = Boolean(store.getTopicByRole(chatId, 'loser'));
    if (!hasWinner && !hasLoser) return;

    if (boardUpdateMs <= 0) {
      await syncBoardsNow(chatId);
      return;
    }

    if (boardSyncTimers.has(chatId)) return;
    const timer = setTimeout(() => {
      boardSyncTimers.delete(chatId);
      syncBoardsNow(chatId).catch(() => {});
    }, boardUpdateMs);
    if (typeof timer.unref === 'function') timer.unref();
    boardSyncTimers.set(chatId, timer);
  }

  async function notifyInsufficient(ctx, message, { bet, balance, game }) {
    const key = `${message.chat.id}:${message.from.id}`;
    const now = Date.now();
    const last = lastInsufficientNotice.get(key) ?? 0;
    if (now - last < INSUFFICIENT_NOTICE_MS) return;

    pruneThrottleMap(lastInsufficientNotice, INSUFFICIENT_NOTICE_MS, now);
    lastInsufficientNotice.set(key, now);

    const gameLabel = game ? ` ${game.emoji} ${game.name}` : '';
    await replyTo(
      ctx,
      message,
      `Saldo kurang untuk taruhan${gameLabel} ${formatCoins(bet)} koin. ` +
        `Saldo kamu ${formatCoins(balance)} koin.\n` +
        'Ketik /topup <jumlah> untuk pinjam koin ke bandar, atau turunkan /taruhan.',
    );
  }

  /**
   * Memeriksa apakah aksi game/command boleh dijalankan di topic saat ini.
   * Mengembalikan true jika diizinkan; jika tidak, mengirim peringatan singkat
   * dan mengembalikan false.
   */
  async function checkGameTopicAccess(ctx, message, topic, game) {
    if (!isForumChat(message)) return true;
    if (topic?.role === game.key) return true;

    const targetLabel = topicDisplayLabel(message.chat.id, game.key, `${game.emoji} ${game.name}`);
    await notifyWrongTopic(
      ctx,
      message,
      `Main ${game.emoji} ${game.name} hanya bisa di topic ${targetLabel}!`,
    );
    return false;
  }

  async function checkCommandTopicAccess(ctx, message, topic, commandName, args) {
    if (!isForumChat(message)) return true;

    if (ALWAYS_ALLOWED_TOPIC_COMMANDS.has(commandName)) return true;

    const role = topic?.role ?? null;
    const isGameTopic = Boolean(role && TOPIC_ROLES[role]?.kind === 'game');
    const chatId = message.chat.id;

    if (commandName.startsWith('play_')) {
      const game = findGame(games, commandName);
      if (!game) return true;
      return checkGameTopicAccess(ctx, message, topic, game);
    }

    if (commandName === 'play') {
      if (args.length === 0) {
        if (isGameTopic) {
          const game = games.byKey.get(role);
          await replyTo(
            ctx,
            message,
            `Di topic ini kamu bisa main ${game.emoji} ${game.name} dengan /${game.command} atau kirim emoji ${game.emoji}.`,
          );
          return false;
        }
        const infoLabel = topicDisplayLabel(chatId, 'info', 'INFO & PENGUMUMAN');
        await notifyWrongTopic(
          ctx,
          message,
          `Pilih topic game masing-masing untuk bermain, atau cek daftar game di topic ${infoLabel}.`,
        );
        return false;
      }
      const selected = findGame(games, args[0]);
      if (!selected) return true;
      return checkGameTopicAccess(ctx, message, topic, selected);
    }

    if (INFO_ONLY_COMMANDS.has(commandName)) {
      if (role === 'info') return true;
      const infoLabel = topicDisplayLabel(chatId, 'info', 'INFO & PENGUMUMAN');
      await notifyWrongTopic(
        ctx,
        message,
        `Command /${commandName} hanya aktif di topic ${infoLabel}!`,
      );
      return false;
    }

    if (WINNER_COMMANDS.has(commandName)) {
      if (role === 'winner') return true;
      const winnerLabel = topicDisplayLabel(chatId, 'winner', 'THE WINNERSS');
      await notifyWrongTopic(
        ctx,
        message,
        `Peringkat juara hanya aktif di topic ${winnerLabel}!`,
      );
      return false;
    }

    if (LOSER_COMMANDS.has(commandName)) {
      if (role === 'loser') return true;
      const loserLabel = topicDisplayLabel(chatId, 'loser', 'THE LOSERSS');
      await notifyWrongTopic(
        ctx,
        message,
        `Peringkat rungkad/hutang hanya aktif di topic ${loserLabel}!`,
      );
      return false;
    }

    if (BANDAR_COMMANDS.has(commandName)) {
      if (role === 'loser' || role === 'info') return true;
      const loserLabel = topicDisplayLabel(chatId, 'loser', 'THE LOSERSS');
      await notifyWrongTopic(
        ctx,
        message,
        `Buku hutang bandar aktif di topic ${loserLabel} atau ${topicDisplayLabel(chatId, 'info', 'INFO & PENGUMUMAN')}!`,
      );
      return false;
    }

    if (GAME_HELPER_COMMANDS.has(commandName)) {
      if (role === 'info' || isGameTopic) return true;
      if (
        role === 'loser' &&
        (commandName === 'hutang' || commandName === 'debt' || commandName === 'kasbon')
      ) {
        return true;
      }
      const infoLabel = topicDisplayLabel(chatId, 'info', 'INFO & PENGUMUMAN');
      await notifyWrongTopic(
        ctx,
        message,
        `Command /${commandName} aktif di topic game atau ${infoLabel}!`,
      );
      return false;
    }

    return true;
  }

  async function finalizeSpinSideEffects(message, userProfile, result, game) {
    const chatId = message.chat.id;
    const isForum = isForumChat(message);
    if (!isForum) return;

    const tasks = [
      sendActivityLog(chatId, formatActivityLogSpin(userProfile, result, game)),
      announceWinInGeneral(chatId, isForum, userProfile, result, game),
    ];
    // Hanya bot utama yang memiliki pesan board winner/loser dan boleh
    // mengeditnya. Bot game memberi tahu bot utama lewat pesan spin yang
    // ikut terlihat di grup (lihat handler pesan di bawah).
    if (isMain) {
      tasks.push(scheduleBoardsSync(chatId));
    }
    await Promise.all(tasks);
  }

  async function handleDice(ctx, message, topic) {
    const game = games.byEmoji.get(message.dice.emoji);
    if (!game) return;
    if (!message.from || message.from.is_bot) return;
    if (message.sender_chat || message.via_bot || isForwarded(message)) return;

    if (!(await checkGameTopicAccess(ctx, message, topic, game))) return;

    const telegramUser = message.from;
    const { user } = ensure(telegramUser);

    const result = store.settleSpin({
      chatId: message.chat.id,
      messageId: message.message_id,
      userId: telegramUser.id,
      diceValue: message.dice.value,
      payoutTable: game.payoutTable,
      game: game.key,
      emoji: game.emoji,
      defaultBet: game.defaultBet,
    });

    if (result.status === 'duplicate' || result.status === 'no_user') return;

    if (result.status === 'insufficient') {
      await notifyInsufficient(ctx, message, {
        bet: result.bet,
        balance: result.balance,
        game,
      });
      return;
    }

    if (replyDelayMs > 0) {
      await sleep(replyDelayMs);
    }

    await replyTo(ctx, message, formatSpinReply(result, game));
    await finalizeSpinSideEffects(message, user, result, game);
  }

  async function handlePlayCommand(ctx, message, game, args) {
    if (args.length > 1) {
      await replyTo(
        ctx,
        message,
        `Format: /${game.command} atau /${game.command} ${formatCoins(game.defaultBet)}`,
      );
      return;
    }

    let betOverride = null;
    if (args.length === 1) {
      const parsedAmount = parseCoinAmount(args[0]);
      if (parsedAmount === null || !isValidBet(parsedAmount, game)) {
        await replyTo(
          ctx,
          message,
          `Taruhan ${game.emoji} ${game.name} minimal ${formatCoins(game.minBet)} koin ` +
            '(tanpa batas maksimal, asal saldo cukup).',
        );
        return;
      }
      betOverride = parsedAmount;
    }

    const { user } = ensure(message.from);

    // Lock per user hanya saat cek saldo -> sendDice -> settleSpin
    // agar spam command bersamaan tidak bisa lolos cek saldo dua kali.
    const outcome = await withUserPlayLock(user.userId, async () => {
      const freshUser = store.getUser(user.userId);
      const effectiveBet =
        betOverride ?? store.getGameBet(user.userId, game.key, game.defaultBet);

      if (freshUser.balance < effectiveBet) {
        return {
          status: 'insufficient',
          bet: effectiveBet,
          balance: freshUser.balance,
        };
      }

      const diceMessage = await sendDiceTo(ctx, message, game.emoji);
      const diceValue = diceMessage?.dice?.value;
      if (!Number.isInteger(diceValue)) {
        throw new Error('Respons sendDice tidak memiliki nilai dadu');
      }

      const result = store.settleSpin({
        chatId: diceMessage.chat?.id ?? message.chat.id,
        messageId: diceMessage.message_id,
        userId: user.userId,
        diceValue,
        payoutTable: game.payoutTable,
        game: game.key,
        emoji: game.emoji,
        defaultBet: game.defaultBet,
        betOverride,
      });

      return { status: result.status, result, diceMessage };
    });

    if (outcome.status === 'duplicate' || outcome.status === 'no_user') return;

    if (outcome.status === 'insufficient') {
      await replyTo(
        ctx,
        message,
        `Saldo kurang untuk main ${game.emoji} ${game.name} ` +
          `(taruhan ${formatCoins(outcome.bet)} koin, saldo ${formatCoins(outcome.balance)} koin).\n` +
          'Ketik /topup <jumlah> untuk pinjam koin ke bandar, atau turunkan /taruhan.',
      );
      return;
    }

    if (replyDelayMs > 0) {
      await sleep(replyDelayMs);
    }

    // Pastikan balasan tetap mengarah ke topic yang benar
    const replyTarget = {
      ...outcome.diceMessage,
      chat: message.chat,
      is_topic_message: message.is_topic_message,
      message_thread_id: message.message_thread_id,
    };
    await replyTo(ctx, replyTarget, formatSpinReply(outcome.result, game));
    await finalizeSpinSideEffects(message, user, outcome.result, game);
  }

  async function handleTaruhan(ctx, message, args) {
    const { user } = ensure(message.from);

    if (args.length === 0) {
      const bets = store.getUserBets(user.userId, games.list);
      await replyTo(ctx, message, formatBetsList(games, bets));
      return;
    }

    if (args.length === 1) {
      const maybeGame = findGame(games, args[0]);
      if (maybeGame) {
        const currentBet = store.getGameBet(user.userId, maybeGame.key, maybeGame.defaultBet);
        await replyTo(
          ctx,
          message,
          `Taruhan ${maybeGame.emoji} ${maybeGame.name}: ${formatCoins(currentBet)} koin\n` +
            `Batas: ${formatBetLimit(maybeGame)} ` +
            `(default ${formatCoins(maybeGame.defaultBet)}).\n` +
            `Ubah dengan: /taruhan ${maybeGame.key} ${formatCoins(maybeGame.defaultBet)}`,
        );
        return;
      }

      const amount = parseCoinAmount(args[0]);
      if (amount === null) {
        await replyTo(
          ctx,
          message,
          `Format: /taruhan <game> <jumlah> atau /taruhan <jumlah>\n` +
            `Game tersedia: ${gameNamesHint()}`,
        );
        return;
      }

      const matching = games.list.filter((g) => isValidBet(amount, g));
      if (matching.length === 0) {
        const lowestMin = Math.min(...games.list.map((g) => g.minBet));
        await replyTo(
          ctx,
          message,
          `Taruhan ${formatCoins(amount)} koin terlalu kecil. ` +
            `Taruhan minimum terkecil adalah ${formatCoins(lowestMin)} koin ` +
            '(tidak ada batas maksimal).\n' +
            'Cek taruhan minimum tiap game dengan /taruhan.',
        );
        return;
      }

      for (const game of matching) {
        store.setGameBet(user.userId, game.key, amount);
      }

      const updatedUser = store.getUser(user.userId);
      let text;
      if (matching.length === games.list.length) {
        text = `Taruhan diset ke ${formatCoins(amount)} koin untuk semua game.`;
      } else {
        const skipped = games.list.filter((g) => !isValidBet(amount, g));
        text =
          `Taruhan diset ke ${formatCoins(amount)} koin untuk: ` +
          `${matching.map((g) => `${g.emoji} ${g.name}`).join(', ')}.\n` +
          `Di bawah taruhan minimum (tidak diubah): ${skipped.map((g) => `${g.emoji} ${g.name}`).join(', ')}.`;
      }

      if (amount > updatedUser.balance) {
        text +=
          `\nSaldo kamu ${formatCoins(updatedUser.balance)} koin, jadi main akan ` +
          'ditolak sampai saldo cukup (bisa /topup).';
      }
      await replyTo(ctx, message, text);
      return;
    }

    if (args.length === 2) {
      const game = findGame(games, args[0]);
      if (!game) {
        await replyTo(
          ctx,
          message,
          `Game "${args[0]}" tidak ditemukan.\nPilihan game: ${gameNamesHint()}`,
        );
        return;
      }

      const amount = parseCoinAmount(args[1]);
      if (amount === null || !isValidBet(amount, game)) {
        await replyTo(
          ctx,
          message,
          `Taruhan ${game.emoji} ${game.name} minimal ${formatCoins(game.minBet)} koin ` +
            '(tanpa batas maksimal, asal saldo cukup).',
        );
        return;
      }

      const { user: updated } = store.setGameBet(user.userId, game.key, amount);
      let text = `Taruhan ${game.emoji} ${game.name} diset ke ${formatCoins(amount)} koin.`;
      if (amount > updated.balance) {
        text +=
          `\nSaldo kamu ${formatCoins(updated.balance)} koin, jadi main akan ` +
          'ditolak sampai saldo cukup (bisa /topup).';
      }
      await replyTo(ctx, message, text);
      return;
    }

    await replyTo(ctx, message, 'Format: /taruhan <game> <jumlah> (contoh: /taruhan bola 1000)');
  }

  async function handleTopUp(ctx, message, args) {
    const { user } = ensure(message.from);

    if (args.length !== 1) {
      await replyTo(
        ctx,
        message,
        `Format: /topup <jumlah> (atau /top-up <jumlah>)\n` +
          `Batas per transaksi: ${formatCoins(minTopup)}–${formatCoins(maxTopup)} koin.\n` +
          'Catatan: Top-up akan dicatat sebagai hutang kamu ke bandar.\n' +
          `Total hutang kamu saat ini: ${formatCoins(user.debt)} koin.`,
      );
      return;
    }

    const amount = parseCoinAmount(args[0]);
    if (amount === null || amount < minTopup || amount > maxTopup) {
      await replyTo(
        ctx,
        message,
        `Jumlah top-up harus angka bulat antara ${formatCoins(minTopup)} ` +
          `dan ${formatCoins(maxTopup)} koin (contoh: /topup 5000).`,
      );
      return;
    }

    const result = store.topUpDebt({ userId: user.userId, amount });
    await replyTo(
      ctx,
      message,
      `Top-up berhasil! +${formatCoins(result.amount)} koin (hutang ke bandar).\n` +
        `Saldo: ${formatCoins(result.previousBalance)} → ${formatCoins(result.user.balance)} koin\n` +
        `Total hutang kamu: ${formatCoins(result.user.debt)} koin\n` +
        'Bayar kapan saja dengan /bayar <jumlah> atau /bayar all.',
    );

    if (isForumChat(message)) {
      await Promise.all([
        sendActivityLog(message.chat.id, formatActivityLogTopUp(result.user, result)),
        scheduleBoardsSync(message.chat.id),
      ]);
    }
  }

  async function handleBayar(ctx, message, command, args) {
    const { user } = ensure(message.from);
    const payAllShortcut = command === 'lunas' && args.length === 0;

    if (!payAllShortcut && args.length !== 1) {
      await replyTo(
        ctx,
        message,
        `Total hutang kamu ke bandar: ${formatCoins(user.debt)} koin ` +
          `(saldo: ${formatCoins(user.balance)} koin).\n` +
          'Format: /bayar <jumlah> atau /bayar all\n' +
          'Setiap pembayaran hutang dikenakan bunga 12% dari pokok yang dibayar.',
      );
      return;
    }

    const arg = (args[0] ?? '').toLowerCase();
    const payAll = payAllShortcut || arg === 'all' || arg === 'semua' || arg === 'lunas';

    let amount = null;
    if (!payAll) {
      amount = parseCoinAmount(args[0]);
      if (amount === null || amount <= 0) {
        await replyTo(ctx, message, 'Format: /bayar <jumlah> (contoh: /bayar 5000) atau /bayar all');
        return;
      }
    }

    const result = store.repayDebt({ userId: user.userId, amount, payAll });

    if (result.status === 'no_debt') {
      await replyTo(ctx, message, 'Kamu tidak punya hutang ke bandar. Aman!');
      return;
    }

    if (result.status === 'insufficient') {
      const text = payAll
        ? `Saldo kamu ${formatCoins(result.balance)} koin belum cukup untuk membayar hutang. ` +
          `Minimal butuh ${formatCoins(result.minCost)} koin (pokok 1 koin + bunga 12%).\n` +
          `Hutang kamu: ${formatCoins(result.debt)} koin.`
        : `Saldo tidak cukup untuk bayar hutang. ` +
          `Untuk bayar pokok ${formatCoins(result.requested)} + bunga 12% ` +
          `(${formatCoins(result.fee)} koin) butuh ${formatCoins(result.requiredCost)} koin, ` +
          `sedangkan saldo kamu ${formatCoins(result.balance)} koin.\n` +
          `Hutang kamu: ${formatCoins(result.debt)} koin.\n` +
          'Gunakan /bayar all untuk membayar sesuai saldo yang tersedia.';
      await replyTo(ctx, message, text);
      return;
    }

    if (result.fullyPaid) {
      await replyTo(
        ctx,
        message,
        `Hutang LUNAS! Pokok ${formatCoins(result.paid)} + bunga 12% ` +
          `${formatCoins(result.fee)} = ${formatCoins(result.totalCost)} koin dibayar ke bandar. 🎉\n` +
          `Saldo: ${formatCoins(result.previousBalance)} → ${formatCoins(result.user.balance)} koin\n` +
          'Total hutang kamu: 0 koin',
      );
    } else {
      await replyTo(
        ctx,
        message,
        `Pembayaran hutang diterima.\n` +
          `Pokok: ${formatCoins(result.paid)} koin\n` +
          `Bunga 12%: ${formatCoins(result.fee)} koin\n` +
          `Total dibayar: ${formatCoins(result.totalCost)} koin\n` +
          `Saldo: ${formatCoins(result.previousBalance)} → ${formatCoins(result.user.balance)} koin\n` +
          `Sisa hutang kamu: ${formatCoins(result.remainingDebt)} koin`,
      );
    }

    if (isForumChat(message)) {
      await Promise.all([
        sendActivityLog(message.chat.id, formatActivityLogRepay(result.user, result)),
        scheduleBoardsSync(message.chat.id),
      ]);
    }
  }

  async function handleSetTopic(ctx, message, args) {
    if (!config.adminIds.has(message.from.id)) {
      await replyTo(ctx, message, 'Command ini khusus admin.');
      return;
    }

    const threadId = getTopicThreadId(message);
    if (threadId === null) {
      await replyTo(ctx, message, 'Jalankan /settopic di dalam topic grup forum (bukan di General/private).');
      return;
    }

    if (args.length !== 1) {
      await replyTo(ctx, message, `Format: /settopic <role>\nRole tersedia: ${roleNamesHint()}`);
      return;
    }

    const raw = args[0].trim().toLowerCase();
    const chatId = message.chat.id;

    if (raw === 'off' || raw === 'clear' || raw === 'none') {
      store.clearTopicRole(chatId, threadId);
      await replyTo(ctx, message, `Mapping topic #${threadId} dihapus.`);
      return;
    }

    const role = normalizeTopicRole(raw);
    if (!role) {
      await replyTo(ctx, message, `Role "${args[0]}" tidak dikenali.\nPilihan: ${roleNamesHint()}`);
      return;
    }

    const title = extractTopicTitle(message);
    const saved = store.setTopicRole({ chatId, threadId, role, title });
    await replyTo(
      ctx,
      message,
      `Topic #${saved.threadId}${saved.title ? ` ("${saved.title}")` : ''} diset sebagai ${TOPIC_ROLES[role].label} (${role}).`,
    );

    if (role === 'winner' || role === 'loser') {
      await syncSingleBoard(chatId, role);
    }
  }

  async function handleAdminBalance(ctx, message, command, args) {
    if (!config.adminIds.has(message.from.id)) {
      await replyTo(ctx, message, 'Command ini khusus admin.');
      return;
    }

    const usage =
      `Format: /${command} @username jumlah\n` +
      `Atau reply pesan user dengan: /${command} jumlah`;

    const first = args[0];
    let target = null;
    let amountRaw = null;

    if (first && first.startsWith('@')) {
      if (args.length !== 2) {
        await replyTo(ctx, message, usage);
        return;
      }
      const username = first.slice(1);
      if (!USERNAME_PATTERN.test(username)) {
        await replyTo(ctx, message, 'Username tidak valid. Contoh: /isi @nama_user 5000');
        return;
      }
      target = { username };
      amountRaw = args[1];
    } else if (args.length === 1 && message.reply_to_message?.from) {
      const replyUser = message.reply_to_message.from;
      if (replyUser.is_bot) {
        await replyTo(ctx, message, 'Tidak bisa menargetkan bot.');
        return;
      }
      target = profileFromUser(replyUser);
      amountRaw = first;
    } else {
      await replyTo(ctx, message, usage);
      return;
    }

    const amount = parseCoinAmount(amountRaw);
    if (amount === null || (command === 'tambah' && amount === 0)) {
      await replyTo(ctx, message, 'Jumlah harus angka bulat (contoh: 5000 atau 5.000).');
      return;
    }

    const adminId = message.from.id;
    const result =
      command === 'isi'
        ? store.setBalance({ target, amount, adminId, defaultBet: config.defaultBet })
        : store.addBalance({ target, amount, adminId, defaultBet: config.defaultBet });

    if (result.status === 'pending') {
      const username = `@${result.username}`;
      if (command === 'isi') {
        await replyTo(
          ctx,
          message,
          `${username} belum pernah chat bot. Saldo ${formatCoins(result.amount)} koin ` +
            'disimpan dan diberikan saat pertama kali dia memakai bot.',
        );
      } else {
        await replyTo(
          ctx,
          message,
          `${username} belum pernah chat bot. Tambahan ${formatCoins(amount)} koin ` +
            `disimpan; total klaim pending ${formatCoins(result.amount)} koin.`,
        );
      }
      return;
    }

    const who = displayName(result.user);
    let logDetail;
    if (command === 'isi') {
      if (result.previousBalance === null) {
        logDetail = `diset ke ${formatCoins(amount)} koin`;
        await replyTo(ctx, message, `Saldo ${who} ${logDetail}.`);
      } else {
        logDetail = `${formatCoins(result.previousBalance)} → ${formatCoins(result.user.balance)} koin`;
        await replyTo(ctx, message, `Saldo ${who}: ${logDetail}.`);
      }
    } else if (result.previousBalance === null) {
      logDetail = `diisi ${formatCoins(amount)} koin`;
      await replyTo(ctx, message, `Saldo ${who} ${logDetail}.`);
    } else {
      logDetail = `${formatCoins(result.previousBalance)} → ${formatCoins(result.user.balance)} koin (+${formatCoins(amount)})`;
      await replyTo(ctx, message, `Saldo ${who}: ${logDetail}.`);
    }

    if (isForumChat(message)) {
      await Promise.all([
        sendActivityLog(
          message.chat.id,
          formatActivityLogAdmin(command, result.user, logDetail),
        ),
        scheduleBoardsSync(message.chat.id),
      ]);
    }
  }

  async function handleCommand(ctx, message, topic, { name, args }) {
    if (!(await checkCommandTopicAccess(ctx, message, topic, name, args))) {
      return;
    }

    if (name.startsWith('play_')) {
      const game = findGame(games, name);
      if (game) {
        await handlePlayCommand(ctx, message, game, args);
        return;
      }
    }

    switch (name) {
      case 'start': {
        const { user } = ensure(message.from);
        await replyTo(
          ctx,
          message,
          `Halo, ${user.firstName || 'kamu'}! Ini uang bohongan, bukan uang asli.\n` +
            `Saldo kamu: ${formatCoins(user.balance)} koin` +
            (user.debt > 0 ? ` (hutang: ${formatCoins(user.debt)} koin)` : ' (modal awal bukan hutang)') +
            '.\n\n' +
            'Cara main:\n' +
            '1. Masuk ke topic game masing-masing lalu kirim emoji: 🎰 🎳 🎯 ⚽ 🏀 🎲\n' +
            '2. Atau pakai command: /play_slot, /play_bowling, /play_dart, /play_bola, /play_basket, /play_dadu\n' +
            '3. Langsung main pakai taruhan default, atau atur lewat /taruhan.\n' +
            '4. Saldo habis? Pinjam ke bandar lewat /topup <jumlah>.\n\n' +
            '/help — panduan lengkap\n' +
            '/game — daftar game & taruhan\n' +
            '/reward — daftar hadiah tiap game\n' +
            '/saldo — cek saldo & hutang' +
            gameBotNote(),
        );
        return;
      }

      case 'help':
      case 'bantuan': {
        await replyTo(ctx, message, formatHelp(effectiveConfig) + gameBotNote());
        return;
      }

      case 'game':
      case 'games':
      case 'info': {
        const { user } = ensure(message.from);
        const bets = store.getUserBets(user.userId, games.list);
        await replyTo(ctx, message, formatGamesInfo(games, bets) + gameBotNote());
        return;
      }

      case 'reward':
      case 'rewards':
      case 'hadiah': {
        if (args.length > 0) {
          const selected = findGame(games, args[0]);
          if (!selected) {
            await replyTo(
              ctx,
              message,
              `Game "${args[0]}" tidak ditemukan.\nPilihan game: ${gameNamesHint()}`,
            );
            return;
          }
          await replyTo(ctx, message, formatRewardsInfo(games, selected));
          return;
        }
        await replyTo(ctx, message, formatRewardsInfo(games));
        return;
      }

      case 'play': {
        if (args.length === 0) {
          await replyTo(
            ctx,
            message,
            'Pilih game untuk dimainkan:\n' +
              games.list.map((g) => `• /${g.command} — ${g.emoji} ${g.name}`).join('\n') +
              '\n\nContoh dengan taruhan khusus: /play_bola 1000',
          );
          return;
        }
        const selected = findGame(games, args[0]);
        if (!selected) {
          await replyTo(
            ctx,
            message,
            `Game "${args[0]}" tidak ditemukan.\nPilihan: ${gameNamesHint()}`,
          );
          return;
        }
        await handlePlayCommand(ctx, message, selected, args.slice(1));
        return;
      }

      case 'saldo': {
        const { user } = ensure(message.from);
        const bets = store.getUserBets(user.userId, games.list);
        await replyTo(ctx, message, formatSaldo(user, games, bets));
        return;
      }

      case 'taruhan': {
        await handleTaruhan(ctx, message, args);
        return;
      }

      case 'topup':
      case 'top_up':
      case 'pinjam': {
        await handleTopUp(ctx, message, args);
        return;
      }

      case 'bayar':
      case 'bayar_hutang':
      case 'lunas': {
        await handleBayar(ctx, message, name, args);
        return;
      }

      case 'hutang':
      case 'debt':
      case 'kasbon': {
        const { user } = ensure(message.from);
        const arg = (args[0] ?? '').toLowerCase();
        if (arg === 'all' || arg === 'semua') {
          const debtors = store.getTopDebtors(10);
          const summary = store.getBandarSummary();
          await replyTo(ctx, message, formatBandarBoard(debtors, summary));
          return;
        }
        const summary = store.getBandarSummary();
        await replyTo(ctx, message, formatDebtInfo(user, summary));
        return;
      }

      case 'bandar':
      case 'top_hutang':
      case 'penghutang': {
        const debtors = store.getTopDebtors(10);
        const summary = store.getBandarSummary();
        await replyTo(ctx, message, formatBandarBoard(debtors, summary));
        return;
      }

      case 'winner':
      case 'winners': {
        const stats = store.getWinnerBoardStats(5);
        const sent = await replyTo(ctx, message, formatWinnerBoard(stats));
        if (isForumChat(message) && topic?.role === 'winner') {
          if (!topic.boardMessageId && sent?.message_id) {
            store.setTopicBoardMessageId(message.chat.id, topic.threadId, sent.message_id);
          } else {
            await scheduleBoardsSync(message.chat.id);
          }
        }
        return;
      }

      case 'loser':
      case 'losers': {
        const stats = store.getLoserBoardStats(5);
        const sent = await replyTo(ctx, message, formatLoserBoard(stats));
        if (isForumChat(message) && topic?.role === 'loser') {
          if (!topic.boardMessageId && sent?.message_id) {
            store.setTopicBoardMessageId(message.chat.id, topic.threadId, sent.message_id);
          } else {
            await scheduleBoardsSync(message.chat.id);
          }
        }
        return;
      }

      case 'top': {
        if (isForumChat(message) && topic?.role === 'winner') {
          const stats = store.getWinnerBoardStats(5);
          const sent = await replyTo(ctx, message, formatWinnerBoard(stats));
          if (!topic.boardMessageId && sent?.message_id) {
            store.setTopicBoardMessageId(message.chat.id, topic.threadId, sent.message_id);
          } else {
            await scheduleBoardsSync(message.chat.id);
          }
          return;
        }
        const rows = store.getTopUsers(5);
        if (rows.length === 0) {
          await replyTo(ctx, message, 'Belum ada pemain.');
          return;
        }
        const lines = rows.map((row, index) => {
          const debtTag = row.debt > 0 ? ` (hutang ${formatCoins(row.debt)})` : '';
          return `${index + 1}. ${displayName(row)} — ${formatCoins(row.balance)} koin${debtTag}`;
        });
        await replyTo(ctx, message, `Top 5 saldo:\n${lines.join('\n')}`);
        return;
      }

      case 'topics': {
        if (!isForumChat(message)) {
          await replyTo(ctx, message, 'Command /topics hanya berlaku di grup forum (yang punya topic).');
          return;
        }
        const topics = store.getChatTopics(message.chat.id);
        await replyTo(ctx, message, formatTopicsList(topics, TOPIC_ROLES));
        return;
      }

      case 'settopic':
      case 'set_topic': {
        await handleSetTopic(ctx, message, args);
        return;
      }

      case 'id': {
        const threadId = getTopicThreadId(message);
        let text = `ID kamu: ${message.from.id}\nID chat ini: ${message.chat.id}`;
        if (threadId !== null) {
          const roleText = topic?.role ? ` (${TOPIC_ROLES[topic.role]?.label ?? topic.role})` : ' (belum terhubung)';
          text += `\nID topic ini: ${threadId}${roleText}`;
        }
        await replyTo(ctx, message, text);
        return;
      }

      case 'isi':
      case 'tambah': {
        await handleAdminBalance(ctx, message, name, args);
        return;
      }

      default:
        return;
    }
  }

  bot.on('message', async (ctx) => {
    const message = ctx.message;
    if (!message || !message.chat) return;
    if (!isAllowedChat(message, config)) return;

    const isForum = isForumChat(message);
    const threadId = getTopicThreadId(message);
    const isPrivate = message.chat.type === 'private';

    // Hanya bot utama yang boleh menulis mapping topic dan board board-an
    // (pesan board milik bot utama, bot lain tidak bisa mengeditnya).
    let topic = null;
    if (isForum && threadId !== null) {
      topic = isMain
        ? syncTopicFromMessage(message)
        : store.getTopic(message.chat.id, threadId);
    }

    if (message.forum_topic_created || message.forum_topic_edited) {
      if (
        isMain &&
        isForum &&
        topic &&
        (topic.role === 'winner' || topic.role === 'loser')
      ) {
        await syncSingleBoard(message.chat.id, topic.role);
      }
      return;
    }

    if (!message.from || message.from.is_bot) return;

    // Di grup forum, topic #General hanya untuk ngobrol: diam total.
    if (isForum && threadId === null) {
      return;
    }

    if (message.dice) {
      const game = games.byEmoji.get(message.dice.emoji);
      if (!game) return;

      if (ownsGame(game.key)) {
        await handleDice(ctx, message, topic);
        return;
      }

      // Bot utama tidak memproses spin game milik bot khusus, tapi tetap
      // memicu refresh board winner/loser setelah ada aktivitas.
      if (isMain) {
        if (
          isForum &&
          !message.sender_chat &&
          !message.via_bot &&
          !isForwarded(message)
        ) {
          await scheduleBoardsSync(message.chat.id);
        }
        if (isPrivate) {
          await notifyWrongGameBot(ctx, message, game);
        }
      } else if (isPrivate) {
        await notifyWrongGameBot(ctx, message, game);
      }
      return;
    }

    if (typeof message.text === 'string' && message.text.startsWith('/')) {
      const parsed = parseCommand(message.text, allowedMentions);
      if (!parsed) return;

      const gameAction = resolveGameAction(parsed.name, parsed.args, games);
      if (gameAction) {
        if (ownsGame(gameAction.key)) {
          await handleCommand(ctx, message, topic, parsed);
          return;
        }

        if (isMain) {
          if (isForum && !message.sender_chat) {
            await scheduleBoardsSync(message.chat.id);
          }
          if (isPrivate) {
            await notifyWrongGameBot(ctx, message, gameAction);
          }
        } else if (isPrivate) {
          await notifyWrongGameBot(ctx, message, gameAction);
        }
        return;
      }

      // Command umum hanya dijawab bot utama di grup. Di private chat,
      // bot game juga melayani command umum supaya nyaman dipakai.
      if (isMain || isPrivate) {
        await handleCommand(ctx, message, topic, parsed);
      }
    }
  });
}
