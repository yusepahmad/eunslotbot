import test from 'node:test';
import assert from 'node:assert/strict';
import { Telegraf, Telegram } from 'telegraf';
import { openDatabase } from '../src/db.js';
import { PAYOUT_TABLE, buildGamesCatalog, loadConfig } from '../src/config.js';
import { attachHandlers } from '../src/bot.js';

const apiHandlers = new Map();
let nextTokenId = 0;

Telegram.prototype.callApi = async function mockCallApi(method, payload) {
  const handler = apiHandlers.get(this.token);
  if (!handler) throw new Error('Panggilan API tanpa mock');
  return handler(method, payload);
};

const BOT_USERNAMES = {
  slot: 'eunslotslot_bot',
  bowling: 'eunslotbowlbot',
  dart: 'eunslotdartbot',
  bola: 'eunslotballbot',
  basket: 'eunslotbasketbot',
  dadu: 'eunslotdadubot',
  main: 'eunslotbot',
};

const BUDI = { id: 1, is_bot: false, first_name: 'Budi', username: 'budi' };
const SITI = { id: 2, is_bot: false, first_name: 'Siti', username: 'siti' };
const GROUP = { id: -100123, type: 'supergroup', title: 'Teman' };

function setup({ dedicated = ['slot'], boardUpdateMs = 0 } = {}) {
  const store = openDatabase(':memory:');
  const config = {
    adminIds: new Set([999]),
    allowedGroupIds: new Set(),
    defaultBalance: 10000,
    defaultBet: 100,
    minBet: 10,
    maxBet: 5000,
    minTopup: 100,
    maxTopup: 1000000,
    replyDelayMs: 0,
    boardUpdateMs,
    generalAnnounceMode: 'wins',
    payoutTable: PAYOUT_TABLE,
    games: buildGamesCatalog({ slotDefaultBet: 100, slotMinBet: 10, slotMaxBet: 5000 }),
    gameBotTokens: {},
  };

  const definitions = [
    { name: 'main', role: 'main', username: BOT_USERNAMES.main },
    ...dedicated.map((key) => ({ name: key, role: key, username: BOT_USERNAMES[key] })),
  ];

  let diceMessageSeq = 9000;
  const bots = {};

  for (const definition of definitions) {
    nextTokenId += 1;
    const token = `456:multi_${nextTokenId}`;
    const bot = new Telegraf(token);
    bot.botInfo = {
      id: 1000 + nextTokenId,
      is_bot: true,
      first_name: definition.name,
      username: definition.username,
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false,
    };

    const sent = [];
    const nextDiceValues = [];
    apiHandlers.set(token, async (method, payload) => {
      sent.push({ method, payload });
      if (method === 'sendDice') {
        diceMessageSeq += 1;
        const value = nextDiceValues.length > 0 ? nextDiceValues.shift() : 64;
        return {
          message_id: diceMessageSeq,
          date: 1700000000,
          chat: { id: payload.chat_id, type: 'supergroup' },
          dice: { emoji: payload.emoji, value },
        };
      }
      return {
        message_id: 5000 + sent.length,
        date: 1700000000,
        chat: { id: payload.chat_id, type: 'supergroup' },
        text: payload.text,
      };
    });

    bots[definition.name] = { ...definition, bot, sent, nextDiceValues };
  }

  const dedicatedGameKeys = new Set(dedicated);
  const gameBotUsernames = Object.fromEntries(
    Object.values(bots)
      .filter((entry) => entry.role !== 'main')
      .map((entry) => [entry.role, entry.username]),
  );
  const familyUsernames = new Set(Object.values(bots).map((entry) => entry.username.toLowerCase()));

  for (const entry of Object.values(bots)) {
    attachHandlers(entry.bot, {
      config,
      store,
      botUsername: entry.username,
      role: entry.role,
      familyUsernames,
      gameBotUsernames,
      dedicatedGameKeys,
    });
  }

  let updateSeq = 0;
  let messageSeq = 0;

  async function dispatch(entry, message) {
    updateSeq += 1;
    await entry.bot.handleUpdate({ update_id: updateSeq, message });
  }

  async function broadcast(fields) {
    messageSeq += 1;
    const message = {
      message_id: messageSeq,
      date: 1700000000 + messageSeq,
      chat: GROUP,
      from: BUDI,
      ...fields,
    };
    for (const entry of Object.values(bots)) {
      await dispatch(entry, { ...message });
    }
    return message;
  }

  async function sendPrivate(name, fields) {
    messageSeq += 1;
    const message = {
      message_id: messageSeq,
      date: 1700000000 + messageSeq,
      chat: { id: SITI.id, type: 'private' },
      from: SITI,
      ...fields,
    };
    await dispatch(bots[name], message);
    return message;
  }

  return { store, bots, broadcast, sendPrivate, close: () => store.close() };
}

function sendMessages(entry) {
  return entry.sent.filter((call) => call.method === 'sendMessage');
}

test('loadConfig membaca token bot per game yang diisi', () => {
  const config = loadConfig({
    KEY_BOT: 'main-token',
    SLOT_BOT_TOKEN: 'slot-token',
    DADU_BOT_TOKEN: 'dadu-token',
  });
  assert.deepEqual(config.gameBotTokens, { slot: 'slot-token', dadu: 'dadu-token' });

  const withoutGameBots = loadConfig({ KEY_BOT: 'main-token' });
  assert.deepEqual(withoutGameBots.gameBotTokens, {});
});

test('grup: spin slot hanya diproses bot slot, balance dipotong sekali', async () => {
  const app = setup();
  try {
    await app.broadcast({ dice: { emoji: '🎰', value: 64 } });

    assert.equal(app.store.getUser(1).balance, 12900);
    assert.equal(sendMessages(app.bots.main).length, 0);
    const slotMessages = sendMessages(app.bots.slot);
    assert.equal(slotMessages.length, 1);
    assert.match(slotMessages[0].payload.text, /7️⃣7️⃣7️⃣ — menang!/);
    assert.match(slotMessages[0].payload.text, /Saldo: 12\.900 koin/);
  } finally {
    app.close();
  }
});

test('grup: command umum hanya dijawab bot utama, bot game diam', async () => {
  const app = setup();
  try {
    await app.broadcast({ text: '/saldo' });
    assert.equal(sendMessages(app.bots.main).length, 1);
    assert.equal(sendMessages(app.bots.slot).length, 0);
    assert.match(sendMessages(app.bots.main)[0].payload.text, /Saldo kamu: 10\.000 koin/);

    await app.broadcast({ text: '/saldo@eunslotslot_bot' });
    assert.equal(sendMessages(app.bots.main).length, 2);
    assert.equal(sendMessages(app.bots.slot).length, 0);
  } finally {
    app.close();
  }
});

test('grup: /play_slot diproses bot slot; mention bot utama tetap diterima', async () => {
  const app = setup();
  try {
    app.bots.slot.nextDiceValues.push(64);
    await app.broadcast({ text: '/play_slot 100' });

    assert.equal(sendMessages(app.bots.main).length, 0);
    assert.equal(
      app.bots.slot.sent.filter((call) => call.method === 'sendDice').length,
      1,
    );
    assert.equal(sendMessages(app.bots.slot).length, 1);
    assert.equal(app.store.getUser(1).balance, 12900);

    app.bots.slot.nextDiceValues.push(2);
    await app.broadcast({ text: '/play_slot@eunslotbot 100' });
    assert.equal(sendMessages(app.bots.main).length, 0);
    assert.equal(
      app.bots.slot.sent.filter((call) => call.method === 'sendDice').length,
      2,
    );
    assert.equal(app.store.getUser(1).balance, 12800);
  } finally {
    app.close();
  }
});

test('private: bot utama mengarahkan ke bot game; bot game melayani command umum', async () => {
  const app = setup();
  try {
    await app.sendPrivate('main', { dice: { emoji: '🎰', value: 64 } });
    assert.equal(app.store.getUser(SITI.id), null);
    assert.equal(sendMessages(app.bots.main).length, 1);
    assert.match(sendMessages(app.bots.main)[0].payload.text, /@eunslotslot_bot/);
    // Pesan di atas adalah hint, bukan hasil spin.
    assert.doesNotMatch(sendMessages(app.bots.main)[0].payload.text, /menang!/);

    await app.sendPrivate('slot', { text: '/saldo' });
    assert.match(sendMessages(app.bots.slot).at(-1).payload.text, /Saldo kamu: 10\.000 koin/);

    await app.sendPrivate('slot', { dice: { emoji: '🎰', value: 64 } });
    assert.equal(app.store.getUser(SITI.id).balance, 12900);
    assert.match(sendMessages(app.bots.slot).at(-1).payload.text, /7️⃣7️⃣7️⃣ — menang!/);
  } finally {
    app.close();
  }
});

test('forum: bot utama yang memiliki dan mengedit board, bot game tidak', async () => {
  const app = setup({ boardUpdateMs: 0 });
  const forum = { id: -100777, type: 'supergroup', title: 'Forum', is_forum: true };
  try {
    app.store.setTopicRole({ chatId: forum.id, threadId: 400, role: 'slot', title: 'SLOT' });
    app.store.setTopicRole({
      chatId: forum.id,
      threadId: 448,
      role: 'winner',
      title: 'THE WINNERSS',
    });

    await app.broadcast({
      chat: forum,
      message_thread_id: 400,
      is_topic_message: true,
      dice: { emoji: '🎰', value: 64 },
    });

    const mainSent = sendMessages(app.bots.main);
    assert.ok(mainSent.some((call) => call.payload.message_thread_id === 448));
    assert.ok(mainSent.every((call) => call.payload.message_thread_id !== 400));

    const slotSent = sendMessages(app.bots.slot);
    assert.ok(slotSent.some((call) => call.payload.message_thread_id === 400));
    assert.ok(slotSent.every((call) => call.payload.message_thread_id !== 448));
    assert.ok(slotSent.some((call) => call.payload.message_thread_id === undefined));

    assert.ok(app.store.getTopicByRole(forum.id, 'winner').boardMessageId);
    assert.equal(app.store.getUser(1).balance, 12900);
  } finally {
    app.close();
  }
});
