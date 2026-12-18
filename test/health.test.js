import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import {
  checkBotHealth,
  commitNotification,
  createMonitorState,
  evaluateHealth,
  formatDuration,
  heartbeatPathFor,
  planHealthNotification,
  readHeartbeat,
  startHeartbeat,
} from '../src/health.js';
import {
  fallbackTargetFromEnv,
  getLogTargets,
  runHealthCheck,
} from '../src/watchdog.js';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'eunslot-health-'));
}

test('heartbeat ditulis, terbaca, dan dihapus saat stop', () => {
  const dir = tempDir();
  try {
    const filePath = join(dir, 'bot.heartbeat.json');
    const heartbeat = startHeartbeat(filePath, { pid: process.pid, intervalMs: 60_000 });

    const data = readHeartbeat(filePath);
    assert.equal(data.pid, process.pid);
    assert.ok(Number.isFinite(Date.parse(data.heartbeatAt)));
    assert.ok(Number.isFinite(Date.parse(data.startedAt)));

    heartbeat.stop();
    assert.equal(readHeartbeat(filePath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('evaluateHealth membedakan missing, proses mati, heartbeat basi, dan sehat', () => {
  const now = 1_700_000_000_000;
  const base = {
    pid: 123,
    host: 'server',
    startedAt: new Date(now - 60_000).toISOString(),
    heartbeatAt: new Date(now - 3_000).toISOString(),
    heartbeatMs: now - 3_000,
  };

  assert.equal(evaluateHealth({ heartbeat: null, now }).reason, 'heartbeat_missing');

  const dead = evaluateHealth({ heartbeat: base, now, alive: () => false });
  assert.equal(dead.healthy, false);
  assert.equal(dead.reason, 'process_not_running');

  const stale = evaluateHealth({
    heartbeat: { ...base, heartbeatMs: now - 60_000, heartbeatAt: new Date(now - 60_000).toISOString() },
    now,
    staleMs: 45_000,
    alive: () => true,
  });
  assert.equal(stale.healthy, false);
  assert.equal(stale.reason, 'heartbeat_stale');
  assert.match(stale.message, /1 menit/);

  const healthy = evaluateHealth({ heartbeat: base, now, alive: () => true });
  assert.equal(healthy.healthy, true);
  assert.equal(healthy.ageMs, 3_000);
  assert.equal(healthy.pid, 123);
});

test('heartbeat menyimpan status bot dari getExtra dan bisa diperbarui dengan writeNow', () => {
  const dir = tempDir();
  try {
    const filePath = join(dir, 'bot.heartbeat.json');
    const status = { bots: { main: 'starting', slot: 'starting' } };
    const heartbeat = startHeartbeat(filePath, {
      pid: process.pid,
      intervalMs: 60_000,
      getExtra: () => ({ bots: { ...status.bots } }),
    });

    assert.deepEqual(readHeartbeat(filePath).bots, { main: 'starting', slot: 'starting' });
    status.bots.main = 'running';
    status.bots.slot = 'running';
    heartbeat.writeNow();
    assert.deepEqual(readHeartbeat(filePath).bots, { main: 'running', slot: 'running' });

    heartbeat.stop();
    heartbeat.writeNow();
    assert.equal(readHeartbeat(filePath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('evaluateHealth: semua bot dalam heartbeat harus berstatus running', () => {
  const now = 1_700_000_000_000;
  const base = {
    pid: 123,
    startedAt: new Date(now - 60_000).toISOString(),
    heartbeatAt: new Date(now).toISOString(),
    heartbeatMs: now,
    bots: { main: 'running', slot: 'starting', bowling: 'error' },
  };

  const degraded = evaluateHealth({ heartbeat: base, now, alive: () => true });
  assert.equal(degraded.healthy, false);
  assert.equal(degraded.reason, 'bot_not_running');
  assert.match(degraded.message, /slot \(starting\)/);
  assert.match(degraded.message, /bowling \(error\)/);

  const healthy = evaluateHealth({
    heartbeat: { ...base, bots: { main: 'running', slot: 'running' } },
    now,
    alive: () => true,
  });
  assert.equal(healthy.healthy, true);
});

test('checkBotHealth membaca file heartbeat', () => {
  const dir = tempDir();
  try {
    const filePath = join(dir, 'bot.heartbeat.json');
    const heartbeat = startHeartbeat(filePath, { pid: process.pid, intervalMs: 60_000 });

    const health = checkBotHealth(filePath);
    assert.equal(health.healthy, true);
    assert.equal(health.pid, process.pid);

    heartbeat.stop();
    assert.equal(checkBotHealth(filePath).reason, 'heartbeat_missing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('state machine: started, down, reminder, recovered', () => {
  const now = 1_700_000_000_000;
  const state = createMonitorState();
  const up = { healthy: true, pid: 42, ageMs: 1000, lastHeartbeatAt: new Date(now).toISOString(), host: 'h' };
  const down = {
    healthy: false,
    message: 'Proses bot (PID 42) tidak berjalan',
    lastHeartbeatAt: new Date(now).toISOString(),
    host: 'h',
  };

  let pending = planHealthNotification(state, up, now, { repeatMs: 60_000 });
  assert.equal(pending.kind, 'started');
  assert.match(pending.text, /HEALTH MONITOR AKTIF/);
  commitNotification(state, pending.current, now);
  assert.equal(state.notifiedState, 'up');

  assert.equal(planHealthNotification(state, up, now + 10_000, { repeatMs: 60_000 }), null);

  pending = planHealthNotification(state, down, now + 20_000, { repeatMs: 60_000 });
  assert.equal(pending.kind, 'down');
  assert.match(pending.text, /BOT ENGINE DOWN/);
  commitNotification(state, pending.current, now + 20_000);
  assert.equal(state.notifiedState, 'down');
  assert.equal(state.downSince, now + 20_000);

  assert.equal(planHealthNotification(state, down, now + 30_000, { repeatMs: 60_000 }), null);

  pending = planHealthNotification(state, down, now + 80_000, { repeatMs: 60_000 });
  assert.equal(pending.kind, 'still_down');
  assert.match(pending.text, /MASIH DOWN/);
  commitNotification(state, pending.current, now + 80_000);

  pending = planHealthNotification(state, up, now + 95_000, { repeatMs: 60_000 });
  assert.equal(pending.kind, 'recovered');
  assert.match(pending.text, /UP KEMBALI/);
  commitNotification(state, pending.current, now + 95_000);
  assert.equal(state.notifiedState, 'up');
  assert.equal(state.downSince, null);
});

test('formatDuration membaca detik, menit, jam, dan hari', () => {
  assert.equal(formatDuration(5_000), '5 detik');
  assert.equal(formatDuration(65_000), '1 menit 5 detik');
  assert.equal(formatDuration(3_600_000), '1 jam');
  assert.equal(formatDuration(90_000_000), '1 hari 1 jam');
});

test('getLogTargets hanya mengambil role log, memfilter grup, dan mendukung fallback', () => {
  const dir = tempDir();
  try {
    const dbPath = join(dir, 'bot.sqlite');
    const store = openDatabase(dbPath);
    store.setTopicRole({ chatId: -100, threadId: 55, role: 'log', title: 'LOG' });
    store.setTopicRole({ chatId: -100, threadId: 56, role: 'slot', title: 'SLOT' });
    store.setTopicRole({ chatId: -200, threadId: 66, role: 'log', title: 'LOG LAIN' });
    store.close();

    assert.deepEqual(
      getLogTargets({ dbPath, allowedGroupIds: new Set([-100]) }),
      [{ chatId: -100, threadId: 55 }],
    );

    assert.deepEqual(
      getLogTargets({
        dbPath,
        allowedGroupIds: new Set([-100]),
        fallback: { chatId: -100, threadId: 99 },
      }),
      [{ chatId: -100, threadId: 55 }],
    );

    const emptyDb = join(dir, 'kosong.sqlite');
    openDatabase(emptyDb).close();
    assert.deepEqual(
      getLogTargets({
        dbPath: emptyDb,
        allowedGroupIds: new Set([-100]),
        fallback: { chatId: -100, threadId: 99 },
      }),
      [{ chatId: -100, threadId: 99 }],
    );

    assert.equal(fallbackTargetFromEnv({ HEALTH_LOG_CHAT_ID: '-100', HEALTH_LOG_THREAD_ID: '99' }).threadId, 99);
    assert.equal(fallbackTargetFromEnv({ HEALTH_LOG_CHAT_ID: '-100' }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runHealthCheck mengirim alert up/down hanya ke topic log', async () => {
  const dir = tempDir();
  try {
    const dbPath = join(dir, 'bot.sqlite');
    const store = openDatabase(dbPath);
    store.setTopicRole({ chatId: -100, threadId: 55, role: 'log', title: 'LOG' });
    store.close();

    const heartbeatPath = join(dir, 'bot.heartbeat.json');
    const heartbeat = startHeartbeat(heartbeatPath, { pid: process.pid, intervalMs: 60_000 });

    const state = createMonitorState();
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return { status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) };
    };

    const first = await runHealthCheck({
      token: '123:rahasia',
      dbPath,
      heartbeatPath,
      allowedGroupIds: new Set([-100]),
      state,
      fetchImpl,
    });
    assert.equal(first.sent, true);
    assert.equal(first.pending.kind, 'started');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.chat_id, -100);
    assert.equal(calls[0].body.message_thread_id, 55);
    assert.match(calls[0].body.text, /HEALTH MONITOR AKTIF/);
    assert.equal(state.notifiedState, 'up');

    const quiet = await runHealthCheck({
      token: '123:rahasia',
      dbPath,
      heartbeatPath,
      allowedGroupIds: new Set([-100]),
      state,
      fetchImpl,
    });
    assert.equal(quiet.sent, false);
    assert.equal(calls.length, 1);

    heartbeat.stop();
    const down = await runHealthCheck({
      token: '123:rahasia',
      dbPath,
      heartbeatPath,
      allowedGroupIds: new Set([-100]),
      state,
      fetchImpl,
    });
    assert.equal(down.sent, true);
    assert.equal(down.pending.kind, 'down');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].body.message_thread_id, 55);
    assert.match(calls[1].body.text, /BOT ENGINE DOWN/);
    assert.equal(state.notifiedState, 'down');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
