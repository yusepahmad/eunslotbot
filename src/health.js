import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hostname } from 'node:os';

export const HEARTBEAT_INTERVAL_MS = 5_000;
export const HEALTH_STALE_MS = 45_000;
export const HEALTH_CHECK_INTERVAL_MS = 10_000;
export const HEALTH_ALERT_REPEAT_MS = 30 * 60 * 1000;

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function heartbeatPathFor(dbPath) {
  return join(dirname(dbPath), 'bot.heartbeat.json');
}

/**
 * Menulis heartbeat secara atomik dari event loop bot. Kalau event loop
 * macet atau proses mati, file ini akan basi dan terdeteksi watchdog.
 */
export function startHeartbeat(
  filePath,
  { intervalMs = HEARTBEAT_INTERVAL_MS, pid = process.pid, host = hostname(), getExtra = null } = {},
) {
  mkdirSync(dirname(filePath), { recursive: true });
  const startedAt = new Date().toISOString();
  let stopped = false;

  const write = () => {
    if (stopped) return;
    const extra = typeof getExtra === 'function' ? getExtra() : null;
    const payload = {
      ...(extra && typeof extra === 'object' ? extra : {}),
      pid,
      host,
      startedAt,
      heartbeatAt: new Date().toISOString(),
    };
    const tempPath = `${filePath}.${pid}.tmp`;
    writeFileSync(tempPath, JSON.stringify(payload));
    renameSync(tempPath, filePath);
  };

  write();
  const timer = setInterval(write, intervalMs);
  timer.unref?.();

  return {
    filePath,
    writeNow: write,
    stop({ removeFile = true } = {}) {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      if (removeFile) {
        try {
          rmSync(filePath, { force: true });
        } catch {
          // Abaikan: file heartbeat mungkin sudah tidak ada.
        }
      }
    },
  };
}

export function isProcessAlive(pid, kill = process.kill) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function readHeartbeat(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    const data = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!data || typeof data !== 'object') return null;
    if (!Number.isInteger(data.pid) || typeof data.heartbeatAt !== 'string') return null;
    const heartbeatMs = Date.parse(data.heartbeatAt);
    if (!Number.isFinite(heartbeatMs)) return null;
    return { ...data, heartbeatMs };
  } catch {
    return null;
  }
}

export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} detik`;

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes} menit ${seconds} detik` : `${minutes} menit`;
  }

  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) {
    return remMinutes > 0 ? `${hours} jam ${remMinutes} menit` : `${hours} jam`;
  }

  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} hari ${remHours} jam` : `${days} hari`;
}

export function formatWib(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  try {
    const formatted = new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      dateStyle: 'medium',
      timeStyle: 'medium',
    }).format(date);
    return `${formatted} WIB`;
  } catch {
    return date.toISOString();
  }
}

export function evaluateHealth({
  heartbeat,
  now = Date.now(),
  staleMs = HEALTH_STALE_MS,
  alive = isProcessAlive,
}) {
  if (!heartbeat) {
    return {
      healthy: false,
      reason: 'heartbeat_missing',
      message: 'Heartbeat bot tidak ditemukan',
    };
  }

  if (!alive(heartbeat.pid)) {
    return {
      healthy: false,
      reason: 'process_not_running',
      message: `Proses bot (PID ${heartbeat.pid}) tidak berjalan`,
      pid: heartbeat.pid,
      host: heartbeat.host ?? null,
      startedAt: heartbeat.startedAt ?? null,
      lastHeartbeatAt: heartbeat.heartbeatAt,
      ageMs: null,
    };
  }

  const ageMs = Math.max(0, now - heartbeat.heartbeatMs);
  if (ageMs > staleMs) {
    return {
      healthy: false,
      reason: 'heartbeat_stale',
      message: `Heartbeat basi (${formatDuration(ageMs)})`,
      pid: heartbeat.pid,
      host: heartbeat.host ?? null,
      startedAt: heartbeat.startedAt ?? null,
      lastHeartbeatAt: heartbeat.heartbeatAt,
      ageMs,
    };
  }

  if (
    heartbeat.bots &&
    typeof heartbeat.bots === 'object' &&
    !Array.isArray(heartbeat.bots)
  ) {
    const notRunning = Object.entries(heartbeat.bots).filter(
      ([, status]) => status !== 'running',
    );
    if (notRunning.length > 0) {
      const detail = notRunning.map(([role, status]) => `${role} (${status})`).join(', ');
      return {
        healthy: false,
        reason: 'bot_not_running',
        message: `Bot belum berjalan: ${detail}`,
        pid: heartbeat.pid,
        host: heartbeat.host ?? null,
        startedAt: heartbeat.startedAt ?? null,
        lastHeartbeatAt: heartbeat.heartbeatAt,
        ageMs,
        notRunning: notRunning.map(([role, status]) => ({ role, status })),
      };
    }
  }

  return {
    healthy: true,
    pid: heartbeat.pid,
    host: heartbeat.host ?? null,
    startedAt: heartbeat.startedAt ?? null,
    lastHeartbeatAt: heartbeat.heartbeatAt,
    ageMs,
  };
}

export function checkBotHealth(filePath, options = {}) {
  return evaluateHealth({ heartbeat: readHeartbeat(filePath), ...options });
}

export function createMonitorState() {
  return { notifiedState: null, lastNotifiedAt: 0, downSince: null };
}

const STATE_LABEL = { up: 'up', down: 'down' };

/**
 * Memutuskan apakah perubahan health perlu dikirim ke topic log.
 * Mengembalikan null kalau tidak perlu kirim. State hanya berubah setelah
 * notifikasi benar-benar terkirim lewat commitNotification.
 */
export function planHealthNotification(
  state,
  health,
  now,
  { repeatMs = HEALTH_ALERT_REPEAT_MS } = {},
) {
  const current = health.healthy ? 'up' : 'down';
  if (current === 'down' && state.downSince === null) {
    state.downSince = now;
  }

  const isTransition = state.notifiedState !== current;
  const isReminder =
    current === 'down' &&
    state.notifiedState === 'down' &&
    now - state.lastNotifiedAt >= repeatMs;

  if (!isTransition && !isReminder) return null;

  let kind;
  if (current === 'up') {
    kind = state.notifiedState === 'down' ? 'recovered' : 'started';
  } else {
    kind = state.notifiedState === 'down' ? 'still_down' : 'down';
  }

  return {
    kind,
    current,
    state: STATE_LABEL[current],
    text: formatHealthNotification(kind, health, {
      now,
      downSince: state.downSince,
    }),
  };
}

export function commitNotification(state, current, now) {
  state.notifiedState = current;
  state.lastNotifiedAt = now;
  if (current === 'up') state.downSince = null;
}

export function formatHealthNotification(kind, health, { now, downSince = null } = {}) {
  const host = health.host || hostname();
  const lastSeen = health.lastHeartbeatAt
    ? `${formatWib(health.lastHeartbeatAt)} (${formatDuration(Math.max(0, now - Date.parse(health.lastHeartbeatAt)))} lalu)`
    : '-';

  if (kind === 'started') {
    return [
      '🟢 HEALTH MONITOR AKTIF',
      'Engine bot sehat dan heartbeat berjalan.',
      `PID: ${health.pid ?? '-'}`,
      `Heartbeat terakhir: ${formatDuration(health.ageMs ?? 0)} lalu`,
      `Host: ${host}`,
      '',
      'Alert health hanya dikirim ke topic ini.',
    ].join('\n');
  }

  if (kind === 'recovered') {
    const downtime = downSince !== null ? `Down selama: ${formatDuration(Math.max(0, now - downSince))}` : null;
    return [
      '✅ BOT ENGINE UP KEMBALI',
      'Engine bot sehat lagi dan heartbeat sudah masuk.',
      `PID: ${health.pid ?? '-'}`,
      `Heartbeat terakhir: ${formatDuration(health.ageMs ?? 0)} lalu`,
      ...(downtime ? [downtime] : []),
      `Host: ${host}`,
    ].join('\n');
  }

  if (kind === 'still_down') {
    const duration = downSince !== null ? formatDuration(Math.max(0, now - downSince)) : '-';
    return [
      '🚨 BOT ENGINE MASIH DOWN',
      `Sudah down selama: ${duration}`,
      `Alasan: ${health.message}`,
      `Terakhir heartbeat: ${lastSeen}`,
      `Host: ${host}`,
    ].join('\n');
  }

  return [
    '🚨 BOT ENGINE DOWN',
    `Alasan: ${health.message}`,
    `Terakhir heartbeat: ${lastSeen}`,
    `Terdeteksi: ${formatWib(now)}`,
    `Host: ${host}`,
    '',
    'Cek di server: tmux attach -t slotbot',
  ].join('\n');
}
