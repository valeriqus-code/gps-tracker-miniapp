// Cloudflare Worker: REST API для Mini App + вебхук Telegram-бота + раздача статики.
import { verifyInitData, parseAdminIds } from './auth.js';
import { handleWebhook } from './bot.js';
import { DEFAULT_TERRITORY } from './territory.js';
import { buildManualRoute } from './manual-route.js';

const DEG = Math.PI / 180;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function errorResponse(message, status) {
  return jsonResponse({ error: message }, status);
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function num(v, min, max) {
  return isNum(v) && v >= min && v <= max ? v : null;
}

function int(v, min, max) {
  return isNum(v) && Number.isInteger(v) && v >= min && v <= max ? v : null;
}

function clip(value, maxLen) {
  return typeof value === 'string' ? value.slice(0, maxLen) : null;
}

async function readJson(request, maxBytes) {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new HttpError(413, 'Слишком большой запрос');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Некорректный JSON');
  }
}

// ---------------------------------------------------------------------------
// Валидация
// ---------------------------------------------------------------------------

function toIso(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function isValidDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 2000 && y <= 2100;
}

function parseProfile(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Некорректные данные');
  const height = num(body.height_cm, 100, 250);
  if (height === null) throw new HttpError(400, 'Рост должен быть от 100 до 250 см');
  const weight = num(body.weight_kg, 30, 250);
  if (weight === null) throw new HttpError(400, 'Вес должен быть от 30 до 250 кг');
  const stepLength = num(body.step_length_cm, 30, 120);
  if (stepLength === null) throw new HttpError(400, 'Длина шага должна быть от 30 до 120 см');
  const goal = int(body.daily_goal, 1000, 100000);
  if (goal === null) throw new HttpError(400, 'Цель по шагам должна быть от 1 000 до 100 000');
  return {
    height: Math.round(height * 10) / 10,
    weight: Math.round(weight * 10) / 10,
    stepLength: Math.round(stepLength * 10) / 10,
    goal,
  };
}

function parseRoute(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > 2000) throw new HttpError(400, 'Некорректный маршрут');
  const out = [];
  let total = 0;
  for (const seg of raw) {
    if (!Array.isArray(seg)) throw new HttpError(400, 'Некорректный маршрут');
    total += seg.length;
    if (total > 30000) throw new HttpError(400, 'Слишком длинный маршрут');
    const clean = [];
    for (const pt of seg) {
      if (!Array.isArray(pt) || pt.length < 3) throw new HttpError(400, 'Некорректная точка маршрута');
      const [lat, lng, ts] = pt;
      if (!isNum(lat) || lat < -90 || lat > 90 || !isNum(lng) || lng < -180 || lng > 180) {
        throw new HttpError(400, 'Некорректные координаты в маршруте');
      }
      if (!isNum(ts) || ts <= 0) throw new HttpError(400, 'Некорректная метка времени в маршруте');
      clean.push([Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6, Math.round(ts)]);
    }
    if (clean.length) out.push(clean);
  }
  return out;
}

function parseTrackPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Некорректные данные');
  if (typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.id)) {
    throw new HttpError(400, 'Некорректный идентификатор тренировки');
  }
  const startedAt = toIso(body.started_at);
  if (!startedAt) throw new HttpError(400, 'Некорректное время начала');
  const endedAt = toIso(body.ended_at);
  if (!endedAt) throw new HttpError(400, 'Некорректное время окончания');
  if (Date.parse(endedAt) < Date.parse(startedAt)) throw new HttpError(400, 'Время окончания раньше времени начала');

  const duration = int(body.duration_s, 0, 172800);
  if (duration === null) throw new HttpError(400, 'Некорректная длительность');
  const steps = int(body.steps, 0, 500000);
  if (steps === null) throw new HttpError(400, 'Некорректное количество шагов');
  const distance = num(body.distance_m, 0, 1000000);
  if (distance === null) throw new HttpError(400, 'Некорректная дистанция');
  const calories = num(body.calories, 0, 100000);
  if (calories === null) throw new HttpError(400, 'Некорректные калории');

  return {
    id: body.id,
    startedAt,
    endedAt,
    duration,
    steps,
    distance: Math.round(distance * 10) / 10,
    calories: Math.round(calories),
    stepsEstimated: body.steps_estimated ? 1 : 0,
    route: JSON.stringify(parseRoute(body.route)),
  };
}

function metForSpeed(kmh) {
  if (!(kmh >= 1.5)) return 2.0;
  if (kmh < 4.5) return 2.8;
  if (kmh < 5.5) return 3.5;
  if (kmh < 6.5) return 5.0;
  if (kmh < 8) return 7.0;
  if (kmh < 10) return 9.0;
  if (kmh < 12) return 11.0;
  return 12.5;
}

function estimateCalories(weightKg, durationS, distanceM) {
  if (!(durationS > 0)) return 0;
  const kmh = distanceM > 0 ? (distanceM / durationS) * 3.6 : 0;
  return Math.round(metForSpeed(kmh) * (weightKg || 70) * (durationS / 3600));
}

/** Общие числовые метрики тренировки: шаги, дистанция, время, калории (необязательное переопределение). */
function parseMetricsPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Некорректные данные');
  const steps = int(body.steps ?? 0, 0, 500000);
  if (steps === null) throw new HttpError(400, 'Шаги: целое число от 0 до 500 000');
  const distance = num(body.distance_m ?? 0, 0, 1000000);
  if (distance === null) throw new HttpError(400, 'Дистанция: от 0 до 1000 км');
  const duration = int(body.duration_s ?? 0, 0, 172800);
  if (duration === null) throw new HttpError(400, 'Время: от 0 до 48 часов');
  if (steps === 0 && distance === 0 && duration === 0) {
    throw new HttpError(400, 'Заполните хотя бы одно поле: шаги, дистанцию или время');
  }
  let calories = null;
  if (body.calories !== undefined && body.calories !== null && body.calories !== '') {
    calories = num(body.calories, 0, 100000);
    if (calories === null) throw new HttpError(400, 'Калории: число от 0 до 100 000');
    calories = Math.round(calories);
  }
  return { steps, distanceM: Math.round(distance * 10) / 10, duration, calories };
}

function parseManualPayload(body, weightKg) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Некорректные данные');
  const date = body.date;
  if (!isValidDateKey(date)) throw new HttpError(400, 'Укажите корректную дату');
  const metrics = parseMetricsPayload(body);
  let note = body.note ?? null;
  if (note !== null) {
    if (typeof note !== 'string') throw new HttpError(400, 'Заметка должна быть строкой');
    note = note.trim().slice(0, 200) || null;
  }
  return {
    date,
    steps: metrics.steps,
    distanceM: metrics.distanceM,
    duration: metrics.duration,
    note,
    calories: metrics.calories === null
      ? estimateCalories(weightKg, metrics.duration, metrics.distanceM)
      : metrics.calories,
  };
}

function polygonAreaM2(points) {
  if (points.length < 3) return 0;
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const mPerLat = 110540;
  const mPerLng = 111320 * Math.cos(lat0 * DEG);
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a.lng * mPerLng * (b.lat * mPerLat) - b.lng * mPerLng * (a.lat * mPerLat);
  }
  return Math.abs(area) / 2;
}

function parseTerritory(body) {
  const raw = body?.points;
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 200) {
    throw new HttpError(400, 'Граница должна состоять минимум из 3 точек');
  }
  const points = raw.map((p) => {
    if (!p || !isNum(p.lat) || !isNum(p.lng) || p.lat < -90 || p.lat > 90 || p.lng < -180 || p.lng > 180) {
      throw new HttpError(400, 'Некорректные координаты точки границы');
    }
    return { lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 };
  });
  if (polygonAreaM2(points) < 50) throw new HttpError(400, 'Граница слишком маленькая — проверьте точки');
  return points;
}

// ---------------------------------------------------------------------------
// Доступ к БД
// ---------------------------------------------------------------------------

function publicUser(row) {
  return {
    id: row.telegram_id,
    username: row.username || null,
    first_name: row.first_name || null,
    last_name: row.last_name || null,
    height_cm: row.height_cm,
    weight_kg: row.weight_kg,
    step_length_cm: row.step_length_cm,
    daily_goal: row.daily_goal,
  };
}

function manualRow(row) {
  return {
    id: row.id,
    source: 'manual',
    manual_date: row.manual_date,
    started_at: row.started_at,
    ended_at: row.ended_at,
    duration_s: row.duration_s,
    steps: row.steps,
    distance_m: row.distance_m,
    calories: row.calories,
    steps_estimated: 0,
    note: row.note,
    has_route: !!(row.route && row.route !== '' && row.route !== '[]'),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function trackRow(row) {
  return {
    id: row.id,
    source: 'track',
    manual_date: null,
    started_at: row.started_at,
    ended_at: row.ended_at,
    duration_s: row.duration_s,
    steps: row.steps,
    distance_m: row.distance_m,
    calories: row.calories,
    steps_estimated: row.steps_estimated ? 1 : 0,
    note: row.note || null,
    has_route: !!(row.route && row.route !== '[]'),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function saveManualUpdate(env, userId, id, body, profile) {
  const data = parseManualPayload(body, profile.weight_kg);
  const startedAt = `${data.date}T00:00:00.000Z`;
  const endedAt = new Date(Date.parse(startedAt) + data.duration * 1000).toISOString();
  const route = buildManualRoute({
    territory: await getTerritory(env),
    distanceM: data.distanceM,
    durationS: data.duration,
    steps: data.steps,
    stepLengthM: (profile.step_length_cm || 70) / 100,
    startMs: Date.parse(startedAt),
  });
  await env.DB.prepare(
    `UPDATE workouts
        SET started_at = ?, ended_at = ?, manual_date = ?, duration_s = ?, steps = ?, distance_m = ?,
            calories = ?, note = ?, route = ?, updated_at = datetime('now')
      WHERE id = ? AND user_id = ? AND source = 'manual'`,
  ).bind(
    startedAt, endedAt, data.date, data.duration, data.steps, data.distanceM,
    data.calories, data.note, route ? JSON.stringify(route) : null, id, userId,
  ).run();
  return env.DB.prepare('SELECT * FROM workouts WHERE id = ? AND user_id = ?').bind(id, userId).first();
}

async function listWorkouts(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT id, source, started_at, ended_at, manual_date, duration_s, steps, distance_m, calories,
            steps_estimated, note, created_at, updated_at,
            CASE WHEN route IS NOT NULL AND route NOT IN ('', '[]') THEN 1 ELSE 0 END AS has_route
       FROM workouts
      WHERE user_id = ?
      ORDER BY started_at DESC
      LIMIT 3000`,
  ).bind(userId).all();
  return (results || []).map((r) => ({
    ...r,
    steps_estimated: r.steps_estimated ? 1 : 0,
    has_route: !!r.has_route,
  }));
}

async function getTerritory(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'territory'").first();
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed) && parsed.length >= 3 && parsed.every((p) => isNum(p?.lat) && isNum(p?.lng))) {
        return parsed;
      }
    }
  } catch (err) {
    console.error('Failed to read territory:', err?.message || err);
  }
  return DEFAULT_TERRITORY;
}

/** Проверяет подпись initData и возвращает пользователя (создавая запись при первом входе). */
async function authenticate(request, env) {
  if (!env.BOT_TOKEN) throw new HttpError(500, 'Сервер не настроен: отсутствует BOT_TOKEN');
  const initData = request.headers.get('X-Telegram-Init-Data') || '';
  const result = await verifyInitData(initData, env.BOT_TOKEN);
  if (!result.ok) throw new HttpError(401, 'Не авторизовано');

  const tgUser = result.user;
  await env.DB.prepare(
    `INSERT INTO users (telegram_id, username, first_name, last_name)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET
       username = excluded.username,
       first_name = excluded.first_name,
       last_name = excluded.last_name`,
  ).bind(tgUser.id, clip(tgUser.username, 64), clip(tgUser.first_name, 128), clip(tgUser.last_name, 128)).run();

  const profile = await env.DB.prepare('SELECT * FROM users WHERE telegram_id = ?').bind(tgUser.id).first();
  if (!profile) throw new HttpError(500, 'Не удалось получить профиль');
  return { profile, tgUser, isAdmin: parseAdminIds(env.ADMIN_IDS).has(tgUser.id) };
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function handleApi(request, env, url) {
  const method = request.method.toUpperCase();
  const path = url.pathname.replace(/\/+$/, '') || '/api';

  if (path === '/api/health' && method === 'GET') return jsonResponse({ ok: true });

  const { profile, tgUser, isAdmin } = await authenticate(request, env);
  const userId = tgUser.id;

  // --- Профиль и начальные данные ---
  if ((path === '/api/auth' || path === '/api/me') && (method === 'GET' || method === 'POST')) {
    const [territory, workouts] = await Promise.all([getTerritory(env), listWorkouts(env, userId)]);
    return jsonResponse({
      user: publicUser(profile),
      isAdmin,
      territory,
      workouts,
      serverTime: new Date().toISOString(),
    });
  }

  if (path === '/api/territory' && method === 'GET') {
    return jsonResponse({ points: await getTerritory(env) });
  }

  if (path === '/api/profile' && method === 'PUT') {
    const body = await readJson(request, 4 * 1024);
    const data = parseProfile(body);
    await env.DB.prepare(
      `UPDATE users
          SET height_cm = ?, weight_kg = ?, step_length_cm = ?, daily_goal = ?, updated_at = datetime('now')
        WHERE telegram_id = ?`,
    ).bind(data.height, data.weight, data.stepLength, data.goal, userId).run();
    const updated = await env.DB.prepare('SELECT * FROM users WHERE telegram_id = ?').bind(userId).first();
    return jsonResponse({ user: publicUser(updated) });
  }

  // --- Тренировки ---
  if (path === '/api/workouts' && method === 'GET') {
    return jsonResponse({ workouts: await listWorkouts(env, userId) });
  }

  if (path === '/api/workouts' && method === 'POST') {
    const body = await readJson(request, 2_500_000);
    const data = parseTrackPayload(body);
    const res = await env.DB.prepare(
      `INSERT INTO workouts
         (id, user_id, source, started_at, ended_at, duration_s, steps, distance_m, calories, steps_estimated, route)
       VALUES (?, ?, 'track', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, id) DO NOTHING`,
    ).bind(
      data.id, userId, data.startedAt, data.endedAt, data.duration, data.steps,
      data.distance, data.calories, data.stepsEstimated, data.route,
    ).run();
    const duplicate = !(res.meta && res.meta.changes > 0);
    return jsonResponse({ ok: true, id: data.id, duplicate }, duplicate ? 200 : 201);
  }

  const workoutMatch = path.match(/^\/api\/workouts\/([A-Za-z0-9_-]{1,80})$/);
  if (workoutMatch && method === 'GET') {
    const row = await env.DB.prepare('SELECT * FROM workouts WHERE id = ? AND user_id = ?').bind(workoutMatch[1], userId).first();
    if (!row) throw new HttpError(404, 'Тренировка не найдена');
    let route = [];
    if (row.route) {
      try {
        const parsed = JSON.parse(row.route);
        if (Array.isArray(parsed)) route = parsed;
      } catch { /* повреждённый маршрут игнорируем */ }
    }
    // Ручные записи: маршрут-круги всегда строим по актуальной территории и текущей модели ходьбы
    // (детерминированно), чтобы даже старые записи и записи после смены границы выглядели корректно.
    if (row.source === 'manual') {
      try {
        const generated = buildManualRoute({
          territory: await getTerritory(env),
          distanceM: row.distance_m,
          durationS: row.duration_s,
          steps: row.steps,
          stepLengthM: (profile.step_length_cm || 70) / 100,
          startMs: Date.parse(row.started_at) || Date.now(),
        });
        if (generated) route = generated;
      } catch { /* маршрут не критичен для ответа */ }
    }
    const { route: _rawRoute, ...rest } = row;
    return jsonResponse({
      workout: {
        ...rest,
        steps_estimated: row.steps_estimated ? 1 : 0,
        has_route: route.length > 0,
        route,
      },
    });
  }

  // --- Админ-панель (только для ADMIN_IDS) ---
  if (path === '/api/admin' || path.startsWith('/api/admin/')) {
    if (!isAdmin) throw new HttpError(403, 'Доступ запрещён');

    if (path === '/api/admin/manual') {
      if (method === 'GET') {
        const { results } = await env.DB.prepare(
          `SELECT id, source, manual_date, started_at, ended_at, duration_s, steps, distance_m, calories, note, route, created_at, updated_at
             FROM workouts
            WHERE user_id = ? AND source = 'manual'
            ORDER BY manual_date DESC, created_at DESC`,
        ).bind(userId).all();
        return jsonResponse({ entries: (results || []).map(manualRow) });
      }
      if (method === 'POST') {
        const body = await readJson(request, 8 * 1024);
        const data = parseManualPayload(body, profile.weight_kg);
        const id = 'm_' + crypto.randomUUID();
        const startedAt = `${data.date}T00:00:00.000Z`;
        const endedAt = new Date(Date.parse(startedAt) + data.duration * 1000).toISOString();
        const route = buildManualRoute({
          territory: await getTerritory(env),
          distanceM: data.distanceM,
          durationS: data.duration,
          steps: data.steps,
          stepLengthM: (profile.step_length_cm || 70) / 100,
          startMs: Date.parse(startedAt),
        });
        await env.DB.prepare(
          `INSERT INTO workouts
             (id, user_id, source, started_at, ended_at, manual_date, duration_s, steps, distance_m, calories, steps_estimated, route, note)
           VALUES (?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        ).bind(
          id, userId, startedAt, endedAt, data.date, data.duration, data.steps,
          data.distanceM, data.calories, route ? JSON.stringify(route) : null, data.note,
        ).run();
        const row = await env.DB.prepare('SELECT * FROM workouts WHERE id = ? AND user_id = ?').bind(id, userId).first();
        return jsonResponse({ entry: manualRow(row) }, 201);
      }
      throw new HttpError(405, 'Метод не поддерживается');
    }

    const manualMatch = path.match(/^\/api\/admin\/manual\/([A-Za-z0-9_-]{1,80})$/);
    if (manualMatch) {
      const id = manualMatch[1];
      const existing = await env.DB.prepare(
        "SELECT * FROM workouts WHERE id = ? AND user_id = ? AND source = 'manual'",
      ).bind(id, userId).first();
      if (!existing) throw new HttpError(404, 'Ручная запись не найдена');

      if (method === 'PUT' || method === 'PATCH') {
        const body = await readJson(request, 8 * 1024);
        const row = await saveManualUpdate(env, userId, id, body, profile);
        return jsonResponse({ entry: manualRow(row) });
      }
      if (method === 'DELETE') {
        await env.DB.prepare("DELETE FROM workouts WHERE id = ? AND user_id = ? AND source = 'manual'").bind(id, userId).run();
        return jsonResponse({ ok: true });
      }
      throw new HttpError(405, 'Метод не поддерживается');
    }

    // Редактирование любой своей тренировки (трековой или ручной): шаги, дистанция, время, калории.
    const adminWorkoutMatch = path.match(/^\/api\/admin\/workouts\/([A-Za-z0-9_-]{1,80})$/);
    if (adminWorkoutMatch) {
      if (method !== 'PUT' && method !== 'PATCH') throw new HttpError(405, 'Метод не поддерживается');
      const id = adminWorkoutMatch[1];
      const existing = await env.DB.prepare('SELECT * FROM workouts WHERE id = ? AND user_id = ?').bind(id, userId).first();
      if (!existing) throw new HttpError(404, 'Тренировка не найдена');
      const body = await readJson(request, 8 * 1024);
      if (existing.source === 'manual') {
        const row = await saveManualUpdate(env, userId, id, body, profile);
        return jsonResponse({ entry: manualRow(row) });
      }
      const metrics = parseMetricsPayload(body);
      const calories = metrics.calories === null
        ? estimateCalories(profile.weight_kg, metrics.duration, metrics.distanceM)
        : metrics.calories;
      await env.DB.prepare(
        `UPDATE workouts
            SET steps = ?, distance_m = ?, duration_s = ?, calories = ?, updated_at = datetime('now')
          WHERE id = ? AND user_id = ? AND source = 'track'`,
      ).bind(metrics.steps, metrics.distanceM, metrics.duration, calories, id, userId).run();
      const row = await env.DB.prepare('SELECT * FROM workouts WHERE id = ? AND user_id = ?').bind(id, userId).first();
      return jsonResponse({ entry: trackRow(row) });
    }

    if (path === '/api/admin/territory' && method === 'PUT') {
      const body = await readJson(request, 32 * 1024);
      const points = parseTerritory(body);
      await env.DB.prepare(
        "INSERT INTO settings (key, value) VALUES ('territory', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).bind(JSON.stringify(points)).run();
      return jsonResponse({ ok: true, points });
    }

    throw new HttpError(404, 'Не найдено');
  }

  throw new HttpError(404, 'Не найдено');
}

// ---------------------------------------------------------------------------
// Точка входа
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/') || url.pathname === '/api') {
        return await handleApi(request, env, url);
      }
      if (url.pathname === '/telegram/webhook') {
        return await handleWebhook(request, env);
      }
      return await env.ASSETS.fetch(request);
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err.message, err.status);
      console.error('Unhandled error:', err?.stack || err);
      return errorResponse('Внутренняя ошибка сервера', 500);
    }
  },
};
