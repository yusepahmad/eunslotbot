import test from 'node:test';
import assert from 'node:assert/strict';
import { Telegraf, Telegram } from 'telegraf';
import { openDatabase } from '../src/db.js';
import { PAYOUT_TABLE, buildGamesCatalog } from '../src/config.js';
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
  const defaultBet = overrides.defaultBet ?? 100;
  const minBet = overrides.minBet ?? 10;
  const maxBet = overrides.maxBet ?? 5000;
  const config = {
    adminIds: new Set([999]),
    allowedGroupIds: new Set(),
    defaultBalance: 10000,
    defaultBet,
    minBet,
    maxBet,
    minTopup: 100,
    maxTopup: 1000000,
    replyDelayMs: 0,
    boardUpdateMs: 0,
    generalAnnounceMode: 'wins',
    payoutTable: PAYOUT_TABLE,
    games: buildGamesCatalog({
      slotDefaultBet: defaultBet,
      slotMinBet: minBet,
      slotMaxBet: maxBet,
    }),
    ...overrides,
  };

  nextTokenId += 1;
  const token = `123:fake_${nextTokenId}`;
  const bot = new Telegraf(token);
  bot.botInfo = BOT_INFO;

  const sent = [];
  const nextDiceValues = [];
  apiHandlers.set(token, async (method, payload) => {
    sent.push({ method, payload });
    const messageId = 5000 + sent.length;
    if (method === 'sendDice') {
      const value = nextDiceValues.length > 0 ? nextDiceValues.shift() : 6;
      return {
        message_id: messageId,
        date: 1700000000,
        chat: { id: payload.chat_id, type: 'private' },
        dice: { emoji: payload.emoji, value },
      };
    }
    return {
      message_id: messageId,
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

  function sendDice(emoji, value, { from = BUDI, chat = PRIVATE_CHAT, messageId: forcedId, ...rest } = {}) {
    if (forcedId !== undefined) {
      updateId += 1;
      const full = {
        message_id: forcedId,
        date: 1700000000 + updateId,
        chat,
        from,
        dice: { emoji, value },
        ...rest,
      };
      return bot
        .handleUpdate({ update_id: updateId, message: full })
        .then(() => full);
    }
    return send({ from, chat, dice: { emoji, value }, ...rest });
  }

  function sendSlot(value, options = {}) {
    return sendDice('🎰', value, options);
  }

  return {
    store,
    sent,
    nextDiceValues,
    send,
    sendText,
    sendDice,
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

test('multi-game: langsung kirim emoji memakai taruhan default masing-masing game', async () => {
  const app = setup();
  try {
    // 🎳 Bowling default 200, nilai 6 = 3.5x (+500) -> 10.500
    await app.sendDice('🎳', 6);
    assert.match(app.lastText(), /STRIKE! — menang! \+500 koin \(3\.5x\)/);
    assert.equal(app.store.getUser(1).balance, 10500);

    // ⚽ Bola default 500, nilai 5 = 2.2x (+600) -> 11.100
    await app.sendDice('⚽', 5);
    assert.match(app.lastText(), /GOL POJOK! — menang! \+600 koin \(2\.2x\)/);
    assert.equal(app.store.getUser(1).balance, 11100);

    // 🏀 Basket default 500, nilai 4 = 1.8x (+400) -> 11.500
    await app.sendDice('🏀', 4);
    assert.match(app.lastText(), /Masuk Ring! — menang! \+400 koin \(1\.8x\)/);
    assert.equal(app.store.getUser(1).balance, 11500);

    // 🎲 Dadu default 500, nilai 4 = 1x (balik modal) -> tetap 11.500
    await app.sendDice('🎲', 4);
    assert.match(app.lastText(), /Mata 4 — balik modal! \(1x\)/);
    assert.equal(app.store.getUser(1).balance, 11500);

    // 🎯 Dart default 200, nilai 2 = kalah (-200) -> 11.300
    await app.sendDice('🎯', 2);
    assert.match(app.lastText(), /🎯 Belum hoki\. -200 koin/);
    assert.equal(app.store.getUser(1).balance, 11300);
  } finally {
    app.close();
  }
});

test('command sticker /play_* dan /play-* mengirim sendDice dan menghitung hadiah', async () => {
  const app = setup();
  try {
    // /play-bowling (alias hyphen) pakai default 200 -> nilai 6 (3.5x, +500)
    app.nextDiceValues.push(6);
    await app.sendText('/play-bowling');
    const diceCall = app.sent.find((s) => s.method === 'sendDice');
    assert.equal(diceCall.payload.emoji, '🎳');
    assert.match(app.lastText(), /STRIKE! — menang! \+500 koin/);
    assert.equal(app.store.getUser(1).balance, 10500);

    // /play_bola 1000 (override taruhan sekali main) -> nilai 4 (1.8x, +800)
    app.nextDiceValues.push(4);
    await app.sendText('/play_bola 1000');
    assert.match(app.lastText(), /GOL! — menang! \+800 koin/);
    assert.equal(app.store.getUser(1).balance, 11300);
    // Taruhan tersimpan bola tetap default 500
    assert.equal(app.store.getGameBet(1, 'bola', 500), 500);

    // /play basket 2000 (pakai spasi) -> nilai 2 (kalah -2000)
    app.nextDiceValues.push(2);
    await app.sendText('/play basket 2.000');
    assert.match(app.lastText(), /🏀 Belum hoki\. -2\.000 koin/);
    assert.equal(app.store.getUser(1).balance, 9300);

    // Saldo kurang -> sendDice TIDAK dipanggil
    const sendDiceCountBefore = app.sent.filter((s) => s.method === 'sendDice').length;
    await app.sendText('/play_basket 10000');
    assert.equal(
      app.sent.filter((s) => s.method === 'sendDice').length,
      sendDiceCountBefore,
    );
    assert.match(app.lastText(), /Saldo kurang untuk main 🏀 Basket/);
  } finally {
    app.close();
  }
});

test('command /help, /game, /reward, dan /taruhan per game', async () => {
  const app = setup();
  try {
    await app.sendText('/help');
    assert.match(app.lastText(), /Panduan Bot Game Koin Bohongan/);
    assert.match(app.lastText(), /\/topup/);
    assert.match(app.lastText(), /\/play_bowling/);

    await app.sendText('/game');
    assert.match(app.lastText(), /Daftar Game & Taruhan/);
    assert.match(app.lastText(), /\/play_basket/);

    await app.sendText('/reward');
    assert.match(app.lastText(), /Daftar Reward Tiap Game/);

    await app.sendText('/reward bola');
    assert.match(app.lastText(), /Hadiah ⚽ Sepak Bola/);
    assert.match(app.lastText(), /2\.2x/);

    await app.sendText('/taruhan bowling 500');
    assert.match(app.lastText(), /Taruhan 🎳 Bowling diset ke 500 koin/);
    assert.equal(app.store.getGameBet(1, 'bowling', 200), 500);
    assert.equal(app.store.getGameBet(1, 'slot', 100), 100);

    // Taruhan 50 hanya cocok untuk slot, bowling, dart (bola/basket/dadu min 100)
    await app.sendText('/taruhan 50');
    assert.match(app.lastText(), /Di bawah taruhan minimum \(tidak diubah\)/);
    assert.equal(app.store.getGameBet(1, 'slot', 100), 50);
    assert.equal(app.store.getGameBet(1, 'bowling', 200), 50);
    assert.equal(app.store.getGameBet(1, 'bola', 500), 500);
  } finally {
    app.close();
  }
});

test('fitur /top-up (hutang bandar), /hutang, /bandar, /bayar, dan /top', async () => {
  const app = setup();
  try {
    await app.sendText('/start');

    await app.sendText('/top-up 5.000');
    assert.match(app.lastText(), /Top-up berhasil! \+5\.000 koin \(hutang ke bandar\)/);
    assert.match(app.lastText(), /Total hutang kamu: 5\.000 koin/);
    assert.equal(app.store.getUser(1).balance, 15000);
    assert.equal(app.store.getUser(1).debt, 5000);

    await app.sendText('/topup 10000', { from: SITI, chat: { id: 2, type: 'private' } });
    assert.equal(app.store.getUser(2).balance, 20000);
    assert.equal(app.store.getUser(2).debt, 10000);

    await app.sendText('/hutang');
    assert.match(app.lastText(), /Total hutang ke bandar: 5\.000 koin/);
    assert.match(app.lastText(), /Posisi bersih \(saldo - hutang\): \+10\.000 koin/);
    assert.match(app.lastText(), /Total piutang bandar: 15\.000 koin \(2 penghutang\)/);

    await app.sendText('/bandar');
    assert.match(app.lastText(), /1\. @siti — hutang 10\.000 koin/);
    assert.match(app.lastText(), /2\. @budi — hutang 5\.000 koin/);

    await app.sendText('/top');
    assert.match(app.lastText(), /1\. @siti — 20\.000 koin \(hutang 10\.000\)/);
    assert.match(app.lastText(), /2\. @budi — 15\.000 koin \(hutang 5\.000\)/);

    await app.sendText('/bayar 2000');
    assert.match(app.lastText(), /Pokok: 2\.000 koin/);
    assert.match(app.lastText(), /Bunga 12%: 240 koin/);
    assert.match(app.lastText(), /Total dibayar: 2\.240 koin/);
    assert.match(app.lastText(), /Sisa hutang kamu: 3\.000 koin/);
    assert.equal(app.store.getUser(1).balance, 12760);

    await app.sendText('/bayar all');
    assert.match(app.lastText(), /Hutang LUNAS! Pokok 3\.000 \+ bunga 12% 360 = 3\.360 koin/);
    assert.equal(app.store.getUser(1).debt, 0);
    assert.equal(app.store.getUser(1).balance, 9400);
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
    assert.match(app.lastText(), /Saldo kurang untuk taruhan 🎰 Slot 100 koin/);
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

test('grup forum: General diam total, game/command dibatasi per topic, log & live board otomatis', async () => {
  const forumChat = { id: -100601, type: 'supergroup', title: 'Forum Game', is_forum: true };
  const app = setup({ allowedGroupIds: new Set([-100601]) });

  function inTopic(threadId, title) {
    return {
      chat: forumChat,
      is_topic_message: true,
      message_thread_id: threadId,
      reply_to_message: {
        message_id: threadId,
        date: 1700000000,
        chat: forumChat,
        forum_topic_created: { name: title },
      },
    };
  }

  try {
    // 1. Di #General (tanpa is_topic_message) -> diam total untuk command dan emoji game
    await app.sendText('/start', { chat: forumChat });
    await app.sendText('/help', { chat: forumChat });
    await app.sendDice('⚽', 5, { chat: forumChat });
    assert.equal(app.sent.length, 0);

    // 2. Auto-deteksi topic LOG, THE WINNERSS, THE LOSERSS, INFO & PENGUMUMAN
    await app.sendText('init log', inTopic(10, 'LOG - GACORR'));
    await app.sendText('/winner', inTopic(11, 'THE WINNERSS'));
    assert.match(app.lastText(), /THE WINNERSS — Papan Juara/);
    assert.equal(app.sent.at(-1).payload.message_thread_id, 11);

    await app.sendText('/loser', inTopic(12, 'THE LOSERSS'));
    assert.match(app.lastText(), /THE LOSERSS — Papan Rungkad/);
    assert.equal(app.sent.at(-1).payload.message_thread_id, 12);

    await app.sendText('/help', inTopic(13, 'INFO & PENGUMUMAN'));
    assert.match(app.lastText(), /Panduan Bot Game Koin Bohongan/);
    assert.equal(app.sent.at(-1).payload.message_thread_id, 13);

    // 3. Di INFO & PENGUMUMAN tidak boleh main game
    await app.sendDice('🎰', 64, inTopic(13, 'INFO & PENGUMUMAN'));
    assert.match(app.lastText(), /Main 🎰 Slot hanya bisa di topic/);

    // 4. Di BALL - GACOR: tidak boleh bowling atau /help, tapi boleh ⚽ & /saldo & /topup
    await app.sendDice('🎳', 6, inTopic(20, 'BALL - GACOR'));
    assert.match(app.lastText(), /Main 🎳 Bowling hanya bisa di topic/);

    await app.sendText('/help', { ...inTopic(20, 'BALL - GACOR'), from: SITI });
    assert.match(app.lastText(), /hanya aktif di topic "INFO & PENGUMUMAN"/);

    // Main ⚽ di BALL - GACOR -> menang! Harus:
    // (a) balas di topic 20, (b) kirim log ke topic 10, (c) umumkan di #General (tanpa thread_id),
    // (d) edit live board di topic 11 & 12
    const beforeWin = app.sent.length;
    await app.sendDice('⚽', 5, inTopic(20, 'BALL - GACOR'));
    const afterWinCalls = app.sent.slice(beforeWin);

    const topicReply = afterWinCalls.find(
      (c) => c.method === 'sendMessage' && c.payload.message_thread_id === 20,
    );
    assert.ok(topicReply, 'harus membalas di topic BALL - GACOR');
    assert.match(topicReply.payload.text, /GOL POJOK! — menang! \+600 koin/);

    const logMsg = afterWinCalls.find(
      (c) => c.method === 'sendMessage' && c.payload.message_thread_id === 10,
    );
    assert.ok(logMsg, 'harus mengirim log ke LOG - GACORR');
    assert.match(logMsg.payload.text, /@budi MENANG di ⚽ Sepak Bola/);

    const generalMsg = afterWinCalls.find(
      (c) => c.method === 'sendMessage' && c.payload.message_thread_id === undefined,
    );
    assert.ok(generalMsg, 'harus mengirim pengumuman menang ke #General');
    assert.match(generalMsg.payload.text, /JACKPOT! @budi pecah di ⚽ Sepak Bola/);

    const editCalls = afterWinCalls.filter((c) => c.method === 'editMessageText');
    assert.equal(editCalls.length, 2, 'harus meng-update live board winner dan loser');

    // 5. /topup di topic game -> sukses & tercatat di LOG - GACORR
    const beforeTopUp = app.sent.length;
    await app.sendText('/topup 5000', inTopic(20, 'BALL - GACOR'));
    const afterTopUp = app.sent.slice(beforeTopUp);
    assert.ok(
      afterTopUp.some(
        (c) =>
          c.method === 'sendMessage' &&
          c.payload.message_thread_id === 10 &&
          /TOP-UP \+5\.000 koin/.test(c.payload.text),
      ),
      'top-up harus tercatat di LOG - GACORR',
    );

    // 6. Admin /settopic & /topics
    await app.sendText('/settopic bowling', {
      ...inTopic(21, 'Custom Bowling Room'),
      from: ADMIN,
    });
    assert.match(app.lastText(), /diset sebagai 🎳 Bowling \(bowling\)/);

    await app.sendText('/topics', inTopic(13, 'INFO & PENGUMUMAN'));
    assert.match(app.lastText(), /BALL - GACOR/);
    assert.match(app.lastText(), /THE WINNERSS/);
    assert.match(app.lastText(), /LOG - GACORR/);
  } finally {
    app.close();
  }
});

test('taruhan tanpa batas maksimal: hanya minimum dan saldo yang membatasi', async () => {
  const app = setup();
  try {
    await app.sendText('/start');

    // 50.000 jauh di atas batas lama 5.000, tetap boleh diset.
    await app.sendText('/taruhan slot 50000');
    assert.match(app.lastText(), /Taruhan 🎰 Slot diset ke 50\.000 koin/);
    assert.equal(app.store.getGameBet(1, 'slot', 100), 50000);

    // Saldo cukup: spin dengan taruhan 50.000 berhasil.
    app.store.setBalance({ target: { userId: 1 }, amount: 200000, adminId: 999, defaultBet: 100 });
    await app.sendSlot(64);
    assert.match(app.lastText(), /7️⃣7️⃣7️⃣ — menang! \+1\.450\.000 koin/);
    assert.equal(app.store.getUser(1).balance, 1650000);

    // 60.000 di atas semua minimum -> berlaku untuk semua game.
    await app.sendText('/taruhan 60000');
    assert.match(app.lastText(), /untuk semua game/);
    assert.equal(app.store.getGameBet(1, 'bola', 500), 60000);

    await app.sendText('/taruhan 5');
    assert.match(app.lastText(), /terlalu kecil/);

    await app.sendText('/taruhan slot 5');
    assert.match(app.lastText(), /minimal 10 koin \(tanpa batas maksimal/);
  } finally {
    app.close();
  }
});
