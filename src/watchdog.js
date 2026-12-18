import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import {
  HEALTH_ALERT_REPEAT_MS,
  HEALTH_CHECK_INTERVAL_MS,
  HEALTH_STALE_MS,
  checkBotHealth,
  commitNotification,
  createMonitorState,
  heartbeatPathFor,
  planHealthNotification,
  sleep,
} from './health.js';

const NO_TARGET_LOG_INTERVAL_MS = 5 * 60 * 1000;
const ERROR_LOG_INTERVAL_MS = 5 * 60 * 1000;

export function fallbackTargetFromEnv(env = process.env) {
  const chatId = Number(String(env.HEALTH_LOG_CHAT_ID ?? '').trim());
  const threadId = Number(String(env.HEALTH_LOG_THREAD_ID ?? '').trim());
  if (!Number.isSafeInteger(chatId) || chatId === 0) return null;
  if (!Number.isSafeInteger(threadId) || threadId <= 0) return null;
  return { chatId, threadId };
}

/**
 * Hanya mengambil topic dengan role "log". Tidak pernah mengirim ke General
 * atau topic lain.
 */
export function getLogTargets({ dbPath, allowedGroupIds = new Set(), fallback = null }) {
  const targets = [];
  const seen = new Set();

  const addTarget = (chatId, threadId) => {
    if (!Number.isSafeInteger(chatId) || chatId === 0) return;
    if (!Number.isSafeInteger(threadId) || threadId <= 0) return;
    if (allowedGroupIds.size > 0 && !allowedGroupIds.has(chatId)) return;
    const key = `${chatId}:${threadId}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ chatId, threadId });
  };

  if (existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 3000');
      const rows = db
        .prepare("SELECT chat_id, thread_id FROM chat_topics WHERE role = 'log'")
        .all();
      for (const row of rows) {
        addTarget(Number(row.chat_id), Number(row.thread_id));
      }
    } catch {
      // Kalau database sedang tidak bisa dibaca, coba target fallback.
    } finally {
      try {
        db?.close();
      } catch {
        // Abaikan error saat menutup database read-only.
      }
    }
  }

  if (targets.length === 0 && fallback) {
    addTarget(fallback.chatId, fallback.threadId);
  }

  return targets;
}

function redact(text, token) {
  const value = String(text ?? '');
  return token ? value.replaceAll(token, '***') : value;
}

/**
 * Kirim satu pesan ke topic tertentu lewat Bot API langsung (tanpa Telegraf).
 * Retry untuk gangguan jaringan, 429, dan error 5xx.
 */
export async function sendTelegramMessage({
  token,
  chatId,
  threadId,
  text,
  fetchImpl = fetch,
  maxAttempts = 3,
}) {
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const body = JSON.stringify({
    chat_id: chatId,
    message_thread_id: threadId,
    text,
  });
  let delayMs = 1500;

  for (let attempt = 1; ; attempt += 1) {
    let response;
    let payload = null;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(15000),
      });
      payload = await response.json().catch(() => null);
    } catch (error) {
      if (attempt >= maxAttempts) {
        const wrapped = new Error(redact(error?.message ?? error, token));
        wrapped.code = error?.code;
        throw wrapped;
      }
      await sleep(delayMs);
      delayMs *= 2;
      continue;
    }

    if (payload?.ok) return payload.result;

    const code = payload?.error_code ?? response.status;
    const description = payload?.description ?? 'respons Telegram tidak valid';
    const retryable = code === 429 || code >= 500 || !payload;

    if (retryable && attempt < maxAttempts) {
      const retryAfter = payload?.parameters?.retry_after;
      const waitMs =
        code === 429 && Number.isFinite(retryAfter)
          ? Math.min(retryAfter * 1000, 30000)
          : delayMs;
      await sleep(waitMs);
      delayMs *= 2;
      continue;
    }

    const error = new Error(redact(`Telegram API ${code}: ${description}`, token));
    error.code = code;
    throw error;
  }
}

export async function runHealthCheck({
  token,
  dbPath,
  heartbeatPath,
  allowedGroupIds = new Set(),
  fallbackTarget = null,
  state = createMonitorState(),
  now = Date.now(),
  staleMs = HEALTH_STALE_MS,
  repeatMs = HEALTH_ALERT_REPEAT_MS,
  fetchImpl = fetch,
}) {
  const health = checkBotHealth(heartbeatPath, { now, staleMs });
  const pending = planHealthNotification(state, health, now, { repeatMs });

  if (!pending) {
    return { health, pending: null, sent: false, targets: 0, errors: [] };
  }

  const targets = getLogTargets({ dbPath, allowedGroupIds, fallback: fallbackTarget });
  if (targets.length === 0) {
    return { health, pending, sent: false, targets: 0, errors: [] };
  }

  const errors = [];
  let sent = false;
  for (const target of targets) {
    try {
      await sendTelegramMessage({
        token,
        chatId: target.chatId,
        threadId: target.threadId,
        text: pending.text,
        fetchImpl,
      });
      sent = true;
    } catch (error) {
      errors.push(error);
    }
  }

  if (sent) {
    commitNotification(state, pending.current, now);
  }

  return { health, pending, sent, targets: targets.length, errors };
}

async function main() {
  const config = loadConfig(process.env);
  const heartbeatPath = heartbeatPathFor(config.dbPath);
  const fallbackTarget = fallbackTargetFromEnv(process.env);
  const state = createMonitorState();

  console.log(
    `Health monitor aktif. Cek ${Math.round(HEALTH_CHECK_INTERVAL_MS / 1000)} dtk, ` +
      `stale ${Math.round(HEALTH_STALE_MS / 1000)} dtk. Alert hanya ke topic log.`,
  );

  let stopping = false;
  process.once('SIGINT', () => {
    stopping = true;
  });
  process.once('SIGTERM', () => {
    stopping = true;
  });

  let lastNoTargetLog = 0;
  let lastErrorKey = '';
  let lastErrorLogAt = 0;

  while (!stopping) {
    try {
      const result = await runHealthCheck({
        token: config.token,
        dbPath: config.dbPath,
        heartbeatPath,
        allowedGroupIds: config.allowedGroupIds,
        fallbackTarget,
        state,
      });

      if (result.pending && result.targets === 0) {
        const now = Date.now();
        if (now - lastNoTargetLog >= NO_TARGET_LOG_INTERVAL_MS) {
          console.log(
            '[health] Topic log belum terpetakan. Di topic LOG kirim /settopic log, ' +
              'atau isi HEALTH_LOG_CHAT_ID dan HEALTH_LOG_THREAD_ID.',
          );
          lastNoTargetLog = now;
        }
      }

      for (const error of result.errors) {
        const message = redact(error?.message ?? error, config.token);
        const key = `${error?.code ?? ''}:${message}`;
        const now = Date.now();
        if (key !== lastErrorKey || now - lastErrorLogAt >= ERROR_LOG_INTERVAL_MS) {
          console.error(`[health] Gagal kirim alert: ${message}`);
          lastErrorKey = key;
          lastErrorLogAt = now;
        }
      }

      if (result.sent) {
        console.log(`[health] Alert terkirim: ${result.pending.kind}`);
      }
    } catch (error) {
      console.error(`[health] Cek health gagal: ${redact(error?.message ?? error, config.token)}`);
    }

    await sleep(HEALTH_CHECK_INTERVAL_MS);
  }

  console.log('Health monitor berhenti.');
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((error) => {
    console.error('Health monitor fatal:', String(error?.message ?? error));
    process.exitCode = 1;
  });
}
