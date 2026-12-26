// HTTP-клиент API, очередь офлайн-отправки и кэш последнего состояния.

const QUEUE_KEY = 'gps_tracker_queue_v1';
const CACHE_KEY = 'gps_tracker_cache_v1';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status; // 0 — нет сети / сервер недоступен
  }
}

export function isNetworkError(err) {
  return !!(err && (err.status === 0 || err.name === 'AbortError' || err instanceof TypeError));
}

export function getInitData() {
  return (typeof window !== 'undefined' && window.Telegram?.WebApp?.initData) || '';
}

export async function apiRequest(path, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': getInitData(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('Нет соединения с сервером', 0);
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try {
    data = await res.json();
  } catch { /* пустой или не-JSON ответ */ }

  if (!res.ok) throw new ApiError(data?.error || `Ошибка сервера (${res.status})`, res.status);
  return data;
}

// ---------------------------------------------------------------------------
// Очередь тренировок, сохранённых офлайн
// ---------------------------------------------------------------------------

export function readQueue() {
  try {
    const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(q) ? q : [];
  } catch {
    return [];
  }
}

function writeQueue(queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch { /* ignore */ }
}

export function enqueueWorkout(workout) {
  const queue = readQueue().filter((w) => w.id !== workout.id);
  queue.push(workout);
  writeQueue(queue);
  return queue.length;
}

export function isQueued(id) {
  return readQueue().some((w) => w.id === id);
}

/**
 * Отправляет накопленные офлайн тренировки.
 * Идемпотентно: повторная отправка того же id безопасна.
 * @returns {Promise<{sent: number, dropped: number, remaining: number}>}
 */
export async function flushQueue() {
  let queue = readQueue();
  let sent = 0;
  let dropped = 0;

  for (const workout of [...queue]) {
    try {
      await apiRequest('/workouts', { method: 'POST', body: workout });
      queue = queue.filter((w) => w.id !== workout.id);
      writeQueue(queue);
      sent += 1;
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) break; // нет сети — попробуем позже
      if (
        err instanceof ApiError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 401 &&
        err.status !== 429
      ) {
        // Сервер отклонил данные (неисправимая ошибка) — убираем из очереди, чтобы не застряла.
        console.warn('Queued workout rejected by server:', err.message, workout.id);
        queue = queue.filter((w) => w.id !== workout.id);
        writeQueue(queue);
        dropped += 1;
        continue;
      }
      break; // 401/429/5xx — повторим позже
    }
  }
  return { sent, dropped, remaining: queue.length };
}

// ---------------------------------------------------------------------------
// Кэш последнего успешного ответа /auth (для работы без сети)
// ---------------------------------------------------------------------------

export function saveCache(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...data, cachedAt: Date.now() }));
  } catch { /* ignore */ }
}

export function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !data.user || !Array.isArray(data.workouts)) return null;
    return data;
  } catch {
    return null;
  }
}
