import { parseCoinAmount, isValidBet } from './game.js';
import { formatCoins, displayName, formatSpinReply } from './format.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_]{1,32}$/;
const INSUFFICIENT_NOTICE_MS = 10_000;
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

function errorCode(error) {
  return error?.response?.error_code ?? error?.code;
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

function parseCommand(text, botUsername) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;

  const parts = trimmed.split(/\s+/);
  const [name, mention] = parts[0].slice(1).split('@');
  if (!name) return null;
  if (mention && mention.toLowerCase() !== botUsername) return null;

  return { name: name.toLowerCase(), args: parts.slice(1) };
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

async function replyTo(ctx, message, text) {
  const extra = {
    reply_parameters: {
      message_id: message.message_id,
      allow_sending_without_reply: true,
    },
  };
  let delayMs = 1000;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await ctx.reply(text, extra);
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

export function attachHandlers(bot, { config, store, botUsername }) {
  const botName = botUsername.toLowerCase();
  const lastInsufficientNotice = new Map();

  function ensure(telegramUser) {
    return store.ensureUser(profileFromUser(telegramUser), {
      defaultBalance: config.defaultBalance,
      defaultBet: config.defaultBet,
    });
  }

  async function handleDice(ctx, message) {
    if (message.dice.emoji !== '🎰') return;
    if (!message.from || message.from.is_bot) return;
    if (message.sender_chat || message.via_bot || isForwarded(message)) return;

    const user = message.from;
    ensure(user);

    const result = store.settleSpin({
      chatId: message.chat.id,
      messageId: message.message_id,
      userId: user.id,
      diceValue: message.dice.value,
      payoutTable: config.payoutTable,
    });

    if (result.status === 'duplicate' || result.status === 'no_user') return;

    if (result.status === 'insufficient') {
      const key = `${message.chat.id}:${user.id}`;
      const now = Date.now();
      const last = lastInsufficientNotice.get(key) ?? 0;
      if (now - last < INSUFFICIENT_NOTICE_MS) return;

      if (lastInsufficientNotice.size > 1000) {
        for (const [mapKey, timestamp] of lastInsufficientNotice) {
          if (now - timestamp >= INSUFFICIENT_NOTICE_MS) {
            lastInsufficientNotice.delete(mapKey);
          }
        }
      }
      lastInsufficientNotice.set(key, now);

      await replyTo(
        ctx,
        message,
        `Saldo kurang untuk taruhan ${formatCoins(result.bet)} koin. ` +
          `Saldo kamu ${formatCoins(result.balance)} koin.`,
      );
      return;
    }

    await replyTo(ctx, message, formatSpinReply(result));
  }

  async function handleTaruhan(ctx, message, args) {
    const { user } = ensure(message.from);

    if (args.length === 0) {
      await replyTo(
        ctx,
        message,
        `Taruhan kamu: ${formatCoins(user.bet)} koin\n` +
          `Batas: ${formatCoins(config.minBet)}–${formatCoins(config.maxBet)} koin.\n` +
          `Ubah dengan: /taruhan ${formatCoins(config.defaultBet)}`,
      );
      return;
    }

    if (args.length > 1) {
      await replyTo(ctx, message, 'Format: /taruhan 100');
      return;
    }

    const amount = parseCoinAmount(args[0]);
    if (amount === null || !isValidBet(amount, config)) {
      await replyTo(
        ctx,
        message,
        `Taruhan harus angka bulat antara ${formatCoins(config.minBet)} ` +
          `dan ${formatCoins(config.maxBet)} koin.`,
      );
      return;
    }

    const updated = store.setBet(user.userId, amount);
    let text = `Taruhan diset ke ${formatCoins(updated.bet)} koin.`;
    if (updated.bet > updated.balance) {
      text +=
        `\nSaldo kamu ${formatCoins(updated.balance)} koin, jadi spin akan ` +
        'ditolak sampai saldo cukup.';
    }
    await replyTo(ctx, message, text);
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
    if (command === 'isi') {
      if (result.previousBalance === null) {
        await replyTo(ctx, message, `Saldo ${who} diset ke ${formatCoins(amount)} koin.`);
      } else {
        await replyTo(
          ctx,
          message,
          `Saldo ${who}: ${formatCoins(result.previousBalance)} → ` +
            `${formatCoins(result.user.balance)} koin.`,
        );
      }
      return;
    }

    if (result.previousBalance === null) {
      await replyTo(
        ctx,
        message,
        `Saldo ${who} diisi ${formatCoins(amount)} koin.`,
      );
    } else {
      await replyTo(
        ctx,
        message,
        `Saldo ${who}: ${formatCoins(result.previousBalance)} → ` +
          `${formatCoins(result.user.balance)} koin (+${formatCoins(amount)}).`,
      );
    }
  }

  async function handleCommand(ctx, message, { name, args }) {
    switch (name) {
      case 'start': {
        const { user } = ensure(message.from);
        await replyTo(
          ctx,
          message,
          `Halo, ${user.firstName || 'kamu'}! Ini uang bohongan, bukan uang asli.\n` +
            `Saldo kamu: ${formatCoins(user.balance)} koin.\n\n` +
            'Cara main:\n' +
            `1. Atur taruhan: /taruhan ${formatCoins(config.defaultBet)}\n` +
            '2. Kirim emote 🎰 ke chat.\n' +
            '3. Bot potong taruhan dan tambah saldo kalau menang.\n\n' +
            '/saldo — cek saldo\n' +
            '/taruhan [jumlah] — atur taruhan\n' +
            '/top — peringkat saldo',
        );
        return;
      }

      case 'saldo': {
        const { user } = ensure(message.from);
        await replyTo(
          ctx,
          message,
          `Saldo kamu: ${formatCoins(user.balance)} koin\n` +
            `Taruhan per spin: ${formatCoins(user.bet)} koin`,
        );
        return;
      }

      case 'taruhan': {
        await handleTaruhan(ctx, message, args);
        return;
      }

      case 'top': {
        const rows = store.getTopUsers(5);
        if (rows.length === 0) {
          await replyTo(ctx, message, 'Belum ada pemain.');
          return;
        }
        const lines = rows.map(
          (row, index) => `${index + 1}. ${displayName(row)} — ${formatCoins(row.balance)} koin`,
        );
        await replyTo(ctx, message, `Top 5 saldo:\n${lines.join('\n')}`);
        return;
      }

      case 'id': {
        await replyTo(
          ctx,
          message,
          `ID kamu: ${message.from.id}\nID chat ini: ${message.chat.id}`,
        );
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
    if (!message.from || message.from.is_bot) return;

    if (message.dice) {
      await handleDice(ctx, message);
      return;
    }

    if (typeof message.text === 'string' && message.text.startsWith('/')) {
      const parsed = parseCommand(message.text, botName);
      if (!parsed) return;
      await handleCommand(ctx, message, parsed);
    }
  });
}
