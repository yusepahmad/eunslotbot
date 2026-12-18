import test from 'node:test';
import assert from 'node:assert/strict';
import { Telegraf, Telegram } from 'telegraf';
import { openDatabase } from '../src/db.js';
import { PAYOUT_TABLE } from '../src/config.js';
import { attachHandlers } from '../src/bot.js';

// Telegraf membuat instance Telegram baru untuk tiap update, jadi mock
// dipasang di prototype dan dipilih berdasarkan token unik tiap tes.
const apiHandlers = new Map();
let nextTokenId = 0;

Telegram.prototype.callApi = async function mockCallApi(method, payload) {
  const handler = apiHandlers.get(this.token);
  if (!handler) throw new Error('Panggilan API tanpa mock');
  return handler(method, payload);
};

const BOT_INFO = {
  id: 999,
  is_bot: true,
  first_name: 'Slot',
  username: 'slot_bot',
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false,
};

const ADMIN = { id: 999, is_bot: false, first_name: 'Admin', username: 'admin' };
const BUDI = { id: 1, is_bot: false, first_name: 'Budi', username: 'budi' };
const SITI = { id: 2, is_bot: false, first_name: 'Siti', username: 'siti' };
const PRIVATE_CHAT = { id: 1, type: 'private' };

function setup(overrides = {}) {
  const store = openDatabase(':memory:');
  const config = {
    adminIds: new Set([999]),
    allowedGroupIds: new Set(),
    defaultBalance: 10000,
    defaultBet: 100,
    minBet: 10,
    maxBet: 5000,
    payoutTable: PAYOUT_TABLE,
    ...overrides,
  };

  nextTokenId += 1;
  const token = `123:fake_${nextTokenId}`;
  const bot = new Telegraf(token);
  bot.botInfo = BOT_INFO;

  const sent = [];
  apiHandlers.set(token, async (method, payload) => {
    sent.push({ method, payload });
    return {
      message_id: 5000 + sent.length,
      date: 1700000000,
      chat: { id: payload.chat_id, type: 'private' },
      text: payload.text,
    };
  });

  attachHandlers(bot, { config, store, botUsername: BOT_INFO.username });

  let updateId = 0;
  let messageId = 0;

  async function send(message) {
    updateId += 1;
    messageId += 1;
    const full = {
      message_id: messageId,
      date: 1700000000 + updateId,
      chat: PRIVATE_CHAT,
      from: BUDI,
      ...message,
    };
    await bot.handleUpdate({ update_id: updateId, message: full });
    return full;
  }

  function sendText(text, { from = BUDI, chat = PRIVATE_CHAT, ...rest } = {}) {
    return send({ text, from, chat, ...rest });
  }

  function sendSlot(value, { from = BUDI, chat = PRIVATE_CHAT, messageId: forcedId, ...rest } = {}) {
    if (forcedId !== undefined) {
      updateId += 1;
      const full = {
        message_id: forcedId,
        date: 1700000000 + updateId,
        chat,
        from,
        dice: { emoji: '🎰', value },
        ...rest,
      };
      return bot
        .handleUpdate({ update_id: updateId, message: full })
        .then(() => full);
    }
    return send({ from, chat, dice: { emoji: '🎰', value }, ...rest });
  }

  return {
    store,
    sent,
    send,
    sendText,
    sendSlot,
    lastText: () => sent.at(-1)?.payload.text ?? '',
    close: () => {
      apiHandlers.delete(token);
      store.close();
    },
  };
}

test('private chat: start, atur taruhan, spin menang dan kalah', async () => {
  const app = setup();
  try {
    await app.sendText('/start', { chat: PRIVATE_CHAT });
    assert.match(app.lastText(), /Saldo kamu: 10\.000 koin/);
    assert.equal(app.store.getUser(1).balance, 10000);

    await app.sendText('/taruhan 500');
    assert.match(app.lastText(), /Taruhan diset ke 500 koin/);
    assert.equal(app.store.getUser(1).bet, 500);

    await app.sendSlot(64);
    assert.match(app.lastText(), /7️⃣7️⃣7️⃣ — menang! \+14\.500 koin/);
    assert.match(app.lastText(), /Saldo: 24\.500 koin/);
    assert.equal(app.store.getUser(1).balance, 24500);

    await app.sendSlot(2);
    assert.match(app.lastText(), /Belum hoki\. -500 koin/);
    assert.match(app.lastText(), /Saldo: 24\.000 koin/);
    assert.equal(app.store.getUser(1).balance, 24000);
  } finally {
    app.close();
  }
});

test('saldo kurang tidak mengubah saldo dan peringatan dibatasi', async () => {
  const app = setup({ defaultBalance: 100 });
  try {
    await app.sendText('/start');
    await app.sendSlot(2); // kalah, saldo jadi 0
    assert.equal(app.store.getUser(1).balance, 0);

    const before = app.sent.length;
    await app.sendSlot(64); // jackpot tapi tidak punya saldo
    assert.equal(app.sent.length, before + 1);
    assert.match(app.lastText(), /Saldo kurang untuk taruhan 100 koin/);
    assert.equal(app.store.getUser(1).balance, 0);

    await app.sendSlot(64); // masih dalam jeda peringatan
    assert.equal(app.sent.length, before + 1);
    assert.equal(app.store.getUser(1).balance, 0);
  } finally {
    app.close();
  }
});

test('update yang diproses ulang tidak menghitung spin dua kali', async () => {
  const app = setup();
  try {
    await app.sendText('/start');
    await app.sendSlot(64, { messageId: 77 });
    assert.equal(app.store.getUser(1).balance, 12900);

    const countBefore = app.sent.length;
    await app.sendSlot(64, { messageId: 77 });
    assert.equal(app.store.getUser(1).balance, 12900);
    assert.equal(app.sent.length, countBefore);
  } finally {
    app.close();
  }
});

test('admin mengisi klaim pending dan menambah saldo lewat username atau reply', async () => {
  const app = setup();
  try {
    await app.sendText('/isi @budi 5000', { from: BUDI });
    assert.match(app.lastText(), /khusus admin/);

    await app.sendText('/isi @BUDI 5000', { from: ADMIN, chat: { id: 999, type: 'private' } });
    assert.match(app.lastText(), /@budi belum pernah chat bot/);
    assert.match(app.lastText(), /5\.000 koin/);

    await app.sendText('/start');
    assert.match(app.lastText(), /Saldo kamu: 5\.000 koin/);

    await app.sendText('/tambah @budi 500', { from: ADMIN, chat: { id: 999, type: 'private' } });
    assert.equal(app.store.getUser(1).balance, 5500);
    assert.match(app.lastText(), /5\.000 → 5\.500 koin/);

    await app.sendText('/tambah 250', {
      from: ADMIN,
      chat: { id: 999, type: 'private' },
      reply_to_message: {
        message_id: 1,
        date: 1700000000,
        chat: PRIVATE_CHAT,
        from: BUDI,
        text: 'halo',
      },
    });
    assert.equal(app.store.getUser(1).balance, 5750);

    await app.sendText('/isi @siti 7000', { from: ADMIN, chat: { id: 999, type: 'private' } });
    await app.sendText('/tambah @siti 1000', { from: ADMIN, chat: { id: 999, type: 'private' } });
    assert.match(app.lastText(), /total klaim pending 8\.000 koin/);

    await app.sendText('/start', { from: SITI, chat: { id: 2, type: 'private' } });
    assert.equal(app.store.getUser(2).balance, 8000);
  } finally {
    app.close();
  }
});

test('grup: hanya grup yang diizinkan, sesama saldo global, forwarded diabaikan', async () => {
  const groupChat = { id: -100123, type: 'supergroup', title: 'Teman' };
  const otherGroup = { id: -100999, type: 'supergroup', title: 'Lain' };
  const app = setup({ allowedGroupIds: new Set([-100123]) });
  try {
    await app.sendSlot(64, { chat: groupChat });
    assert.equal(app.store.getUser(1).balance, 12900);
    assert.equal(app.sent.at(-1).payload.chat_id, -100123);

    await app.sendText('/saldo@slot_bot', { chat: groupChat });
    assert.match(app.lastText(), /Saldo kamu: 12\.900 koin/);

    const countBefore = app.sent.length;
    await app.sendText('/saldo@bot_lain', { chat: groupChat });
    assert.equal(app.sent.length, countBefore);

    await app.sendText('/start', { chat: otherGroup });
    assert.equal(app.store.getUser(1).balance, 12900);
    assert.equal(app.sent.length, countBefore);

    await app.sendSlot(64, {
      chat: groupChat,
      forward_origin: { type: 'user', date: 1700000000, sender_user: BUDI },
    });
    assert.equal(app.store.getUser(1).balance, 12900);
    assert.equal(app.sent.length, countBefore);
  } finally {
    app.close();
  }
});
