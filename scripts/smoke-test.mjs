#!/usr/bin/env node
// Интеграционный smoke-тест API (локально против `wrangler dev` или против задеплоенного воркера).
//
// Переменные окружения:
//   BASE_URL        — например http://127.0.0.1:8787 или https://gps-tracker.<account>.workers.dev
//   BOT_TOKEN       — токен бота (тот же, что в .dev.vars / секретах воркера)
//   ADMIN_ID        — Telegram ID администратора (по умолчанию 42)
//   USER_ID         — Telegram ID обычного пользователя (по умолчанию 777)
//   WEBHOOK_SECRET  — необязательно: если задан, проверяется и вебхук
//
// Внимание: тест создаёт и удаляет тестовые записи, меняет и возвращает границу территории.

import { createHmac, randomUUID } from 'node:crypto';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = Number(process.env.ADMIN_ID || 42);
const USER_ID = Number(process.env.USER_ID || 777);
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

if (!BOT_TOKEN) {
  console.error('Нужна переменная окружения BOT_TOKEN');
  process.exit(1);
}

const DEFAULT_TERRITORY = [
  { lat: 53.679728, lng: 23.834515 },
  { lat: 53.679615, lng: 23.836005 },
  { lat: 53.678234, lng: 23.835623 },
  { lat: 53.678370, lng: 23.834132 },
];

function signInitData(user) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'smoke_test_query',
    user: JSON.stringify(user),
  });
  const dcs = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  params.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'));
  return params.toString();
}

const adminInit = signInitData({ id: ADMIN_ID, first_name: 'Админ', username: 'admin' });
const userInit = signInitData({ id: USER_ID, first_name: 'Тест', username: 'tester' });

let passed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ✗ ${name}\n      ${err?.message || err}`);
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message || 'Условие не выполнено');
}

async function call(path, { method = 'GET', body, initData, raw = false } = {}) {
  const headers = {};
  if (initData) headers['X-Telegram-Init-Data'] = initData;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (raw) return { status: res.status, text: await res.text(), res };
  let data = null;
  try {
    data = await res.json();
  } catch { /* ignore */ }
  return { status: res.status, data, res };
}

const TERRITORY_SQUARE = [
  { lat: 53.6790, lng: 23.8345 },
  { lat: 53.6790, lng: 23.8355 },
  { lat: 53.6785, lng: 23.8355 },
  { lat: 53.6785, lng: 23.8345 },
];

const runId = Date.now().toString(36);
const trackId = `smoke-track-${runId}`;
const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(BASE_URL);
const originalTerritory = [];

async function main() {
  console.log(`BASE_URL: ${BASE_URL}\n`);

  console.log('1. Health и статика');
  await check('GET /api/health → 200 ok', async () => {
    const r = await call('/api/health');
    assert(r.status === 200 && r.data?.ok === true, `status=${r.status}`);
  });
  await check('GET / отдаёт index.html', async () => {
    const r = await call('/', { raw: true });
    assert(r.status === 200 && r.text.includes('GPS-трекер тренировок'), `status=${r.status}`);
  });
  await check('статика JS/CSS/Leaflet доступна', async () => {
    for (const path of ['/js/main.js', '/js/tracker.js', '/css/app.css', '/vendor/leaflet/leaflet.js']) {
      const r = await call(path, { raw: true });
      assert(r.status === 200 && r.text.length > 100, `${path}: status=${r.status}`);
    }
  });
  await check('несуществующий путь → 404', async () => {
    const r = await call('/definitely-missing-page.html', { raw: true });
    assert(r.status === 404, `status=${r.status}`);
  });

  console.log('\n2. Авторизация и подпись initData');
  await check('без initData → 401', async () => {
    const r = await call('/api/auth', { method: 'POST' });
    assert(r.status === 401, `status=${r.status}`);
  });
  await check('поддельная подпись → 401', async () => {
    const r = await call('/api/auth', { method: 'POST', initData: adminInit.replace('admin', 'hacker') });
    assert(r.status === 401, `status=${r.status}`);
  });
  await check('просроченный auth_date → 401', async () => {
    const user = { id: ADMIN_ID, first_name: 'Админ' };
    const old = Math.floor(Date.now() / 1000) - 3 * 86400;
    const params = new URLSearchParams({ auth_date: String(old), user: JSON.stringify(user) });
    const dcs = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    params.set('hash', createHmac('sha256', secret).update(dcs).digest('hex'));
    const r = await call('/api/auth', { method: 'POST', initData: params.toString() });
    assert(r.status === 401, `status=${r.status}`);
  });
  await check('админ: isAdmin=true, территория по умолчанию, профиль создан', async () => {
    const r = await call('/api/auth', { method: 'POST', initData: adminInit });
    assert(r.status === 200, `status=${r.status}`);
    assert(r.data.isAdmin === true, 'isAdmin должен быть true');
    assert(r.data.user.id === ADMIN_ID, 'неверный id');
    assert(r.data.user.weight_kg === 70 && r.data.user.daily_goal === 9000, 'профиль по умолчанию');
    assert(Array.isArray(r.data.territory) && r.data.territory.length === 4, 'территория по умолчанию');
    assert(Array.isArray(r.data.workouts), 'workouts должен быть массивом');
  });
  await check('обычный пользователь: isAdmin=false', async () => {
    const r = await call('/api/auth', { method: 'POST', initData: userInit });
    assert(r.status === 200 && r.data.isAdmin === false, 'isAdmin должен быть false');
  });

  console.log('\n3. Профиль');
  await check('PUT /api/profile сохраняет значения', async () => {
    const body = { height_cm: 181.5, weight_kg: 76.2, step_length_cm: 74.5, daily_goal: 11000 };
    const r = await call('/api/profile', { method: 'PUT', initData: userInit, body });
    assert(r.status === 200, `status=${r.status}`);
    assert(r.data.user.height_cm === 181.5 && r.data.user.weight_kg === 76.2, 'значения не сохранились');
    assert(r.data.user.daily_goal === 11000 && r.data.user.step_length_cm === 74.5, 'цель/шаг не сохранились');
    const again = await call('/api/auth', { method: 'POST', initData: userInit });
    assert(again.data.user.weight_kg === 76.2, 'профиль не пережил повторный вход');
  });
  await check('некорректный профиль → 400', async () => {
    const r = await call('/api/profile', { method: 'PUT', initData: userInit, body: { height_cm: 181, weight_kg: 5, step_length_cm: 70, daily_goal: 9000 } });
    assert(r.status === 400, `status=${r.status}`);
  });

  console.log('\n4. Тренировки');
  await check('POST /api/workouts сохраняет тренировку', async () => {
    const now = Date.now();
    const body = {
      id: trackId,
      started_at: new Date(now - 3600_000).toISOString(),
      ended_at: new Date(now - 1800_000).toISOString(),
      duration_s: 1800,
      steps: 4200,
      distance_m: 3250.5,
      calories: 210.4,
      steps_estimated: 0,
      route: [
        [[53.6788, 23.835, now - 3600_000], [53.6789, 23.8351, now - 3599_000]],
        [[53.6787, 23.835, now - 3500_000], [53.6786, 23.8352, now - 3499_000]],
      ],
    };
    const r = await call('/api/workouts', { method: 'POST', initData: userInit, body });
    assert(r.status === 201 && r.data.ok && r.data.duplicate === false, `status=${r.status} ${JSON.stringify(r.data)}`);
  });
  await check('повторная отправка того же id идемпотентна', async () => {
    const r = await call('/api/workouts', { method: 'POST', initData: userInit, body: { id: trackId, started_at: new Date().toISOString(), ended_at: new Date().toISOString(), duration_s: 1, steps: 1, distance_m: 1, calories: 1, route: [] } });
    assert(r.status === 200 && r.data.duplicate === true, `status=${r.status} ${JSON.stringify(r.data)}`);
  });
  await check('некорректные данные тренировки → 400', async () => {
    const base = { id: `bad-${runId}`, started_at: new Date().toISOString(), ended_at: new Date().toISOString(), duration_s: 10, steps: 10, distance_m: 10, calories: 1, route: [] };
    const bad = [
      { ...base, steps: -5 },
      { ...base, ended_at: new Date(Date.now() - 999999).toISOString() },
      { ...base, route: [[[200, 23, 1]]] },
      { ...base, id: 'x' },
      { ...base, duration_s: 1.5 },
    ];
    for (const body of bad) {
      const r = await call('/api/workouts', { method: 'POST', initData: userInit, body });
      assert(r.status === 400, `ожидался 400, получен ${r.status} для ${JSON.stringify(body).slice(0, 80)}`);
    }
  });
  await check('GET /api/workouts содержит тренировку с has_route', async () => {
    const r = await call('/api/workouts', { initData: userInit });
    const w = r.data.workouts.find((x) => x.id === trackId);
    assert(r.status === 200 && w, 'тренировка не найдена');
    assert(w.has_route === true && w.route === undefined, 'в списке должен быть has_route без route');
    assert(w.steps === 4200 && w.distance_m === 3250.5 && w.source === 'track', 'поля не совпали');
  });
  await check('GET /api/workouts/:id возвращает маршрут', async () => {
    const r = await call(`/api/workouts/${trackId}`, { initData: userInit });
    assert(r.status === 200 && Array.isArray(r.data.workout.route), `status=${r.status}`);
    assert(r.data.workout.route.length === 2 && r.data.workout.route[0].length === 2, 'маршрут не совпал');
  });
  await check('чужая тренировка недоступна (404)', async () => {
    const r = await call(`/api/workouts/${trackId}`, { initData: adminInit });
    assert(r.status === 404, `status=${r.status}`);
  });
  await check('админ не видит тренировку пользователя в своём списке', async () => {
    const r = await call('/api/workouts', { initData: adminInit });
    assert(r.status === 200 && !r.data.workouts.some((x) => x.id === trackId), 'произошла утечка данных');
  });

  console.log('\n5. Админ-панель: доступ и ручные записи');
  await check('обычный пользователь получает 403 на /api/admin/*', async () => {
    const checks = [
      ['/api/admin/manual', 'GET'],
      ['/api/admin/manual', 'POST'],
      ['/api/admin/manual/m_123', 'PUT'],
      ['/api/admin/manual/m_123', 'DELETE'],
      ['/api/admin/workouts/smoke-x', 'PUT'],
      ['/api/admin/territory', 'PUT'],
    ];
    for (const [path, method] of checks) {
      const r = await call(path, { method, initData: userInit, body: method === 'GET' || method === 'DELETE' ? undefined : { date: '2026-12-26', steps: 1, points: TERRITORY_SQUARE } });
      assert(r.status === 403, `${method} ${path}: status=${r.status}`);
    }
  });
  let manualId = null;
  await check('админ добавляет ручную запись себе', async () => {
    const r = await call('/api/admin/manual', {
      method: 'POST', initData: adminInit,
      body: { date: '2026-12-26', steps: 3000, distance_m: 2400, duration_s: 1800, note: 'Утренняя разминка' },
    });
    assert(r.status === 201, `status=${r.status} ${JSON.stringify(r.data)}`);
    const e = r.data.entry;
    manualId = e.id;
    assert(e.source === 'manual' && e.manual_date === '2026-12-26', 'неверный тип/дата');
    assert(e.steps === 3000 && e.distance_m === 2400 && e.duration_s === 1800, 'значения не совпали');
    assert(e.note === 'Утренняя разминка', 'заметка не сохранилась');
    assert(e.calories > 100 && e.calories < 400, `неожиданные калории: ${e.calories}`);
    assert(e.started_at.startsWith('2026-12-26'), 'started_at должен соответствовать дате');
  });
  await check('ручная запись видна в общем списке тренировок админа', async () => {
    const r = await call('/api/workouts', { initData: adminInit });
    const w = r.data.workouts.find((x) => x.id === manualId);
    assert(w && w.source === 'manual' && w.has_route === true, 'ручная запись не найдена или без маршрута');
  });
  await check('ручная запись получает маршрут-круги по территории (1 круг ≈ 440 м)', async () => {
    const r = await call(`/api/workouts/${manualId}`, { initData: adminInit });
    assert(r.status === 200, `status=${r.status}`);
    const route = r.data.workout.route;
    assert(Array.isArray(route) && route.length === 1 && Array.isArray(route[0]), 'ожидался один сегмент маршрута');
    const pts = route[0];
    assert(pts.length === 1801, `ожидалось 1801 точка (старт + 1800 с), получено ${pts.length}`);
    for (const p of pts) {
      assert(p.length === 3 && Number.isFinite(p[2]), 'точка маршрута должна быть [lat, lng, ts]');
      assert(p[0] > 53.6775 && p[0] < 53.6796 && p[1] > 23.847 && p[1] < 23.8495, `точка вне территории: ${p[0]}, ${p[1]}`);
    }
    // 2400 м = 5 полных кругов + 200 м → последняя точка заметно отличается от первой
    const first = pts[0];
    const last = pts[pts.length - 1];
    assert(Math.abs(first[0] - last[0]) + Math.abs(first[1] - last[1]) > 0.0002, 'маршрут должен заканчиваться на частичном круге');
    // временные метки соответствуют дате записи и растут
    assert(pts[0][2] < pts[pts.length - 1][2], 'метки времени должны возрастать');
    assert(pts[0][2] >= Date.parse('2026-12-26T00:00:00.000Z'), 'маршрут должен начинаться в дату записи');
  });
  await check('ручная запись админа не видна обычному пользователю', async () => {
    const r = await call('/api/workouts', { initData: userInit });
    assert(!r.data.workouts.some((x) => x.id === manualId), 'утечка ручной записи');
  });
  await check('GET /api/admin/manual возвращает список', async () => {
    const r = await call('/api/admin/manual', { initData: adminInit });
    assert(r.status === 200 && r.data.entries.some((x) => x.id === manualId), 'запись отсутствует в списке');
  });
  await check('некорректные ручные записи → 400', async () => {
    const bad = [
      { date: '2026-13-40', steps: 100 },
      { date: '2026-12-26', steps: 0, distance_m: 0, duration_s: 0 },
      { date: '2026-12-26', steps: 12.5 },
      { date: '2026-12-26', steps: -1 },
      { date: '2026-12-26', steps: 100, note: 123 },
      { date: '2026-12-26', steps: 100, calories: -5 },
      { date: '2026-12-26', steps: 100, calories: 'abc' },
    ];
    for (const body of bad) {
      const r = await call('/api/admin/manual', { method: 'POST', initData: adminInit, body });
      assert(r.status === 400, `ожидался 400 для ${JSON.stringify(body)}, получен ${r.status}`);
    }
  });
  await check('админ редактирует ручную запись и задаёт калории вручную', async () => {
    const r = await call(`/api/admin/manual/${manualId}`, {
      method: 'PUT', initData: adminInit,
      body: { date: '2026-12-25', steps: 4500, distance_m: 3600, duration_s: 2400, calories: 777, note: 'Исправлено' },
    });
    assert(r.status === 200, `status=${r.status}`);
    assert(r.data.entry.steps === 4500 && r.data.entry.manual_date === '2026-12-25' && r.data.entry.note === 'Исправлено', 'изменения не применились');
    assert(r.data.entry.calories === 777, `калории не переопределились: ${r.data.entry.calories}`);
  });
  await check('PUT /api/admin/workouts/:id редактирует ручную запись (шаги, дистанция, время, калории)', async () => {
    const r = await call(`/api/admin/workouts/${manualId}`, {
      method: 'PUT', initData: adminInit,
      body: { date: '2026-12-25', steps: 4600, distance_m: 3600, duration_s: 2400, calories: 555, note: 'Через общий редактор' },
    });
    assert(r.status === 200, `status=${r.status} ${JSON.stringify(r.data)}`);
    assert(r.data.entry.steps === 4600 && r.data.entry.calories === 555 && r.data.entry.duration_s === 2400 && r.data.entry.distance_m === 3600, 'значения не обновились');
    assert(r.data.entry.note === 'Через общий редактор' && r.data.entry.source === 'manual', 'заметка/тип не совпали');
  });
  await check('PUT /api/admin/workouts/:id: чужая тренировка → 404', async () => {
    const r = await call(`/api/admin/workouts/${trackId}`, {
      method: 'PUT', initData: adminInit,
      body: { steps: 1, distance_m: 10, duration_s: 10, calories: 1 },
    });
    assert(r.status === 404, `status=${r.status}`);
  });
  if (isLocal) {
    const adminTrackId = `smoke-admin-track-${runId}`;
    await check('админ редактирует свою трековую тренировку (маршрут сохраняется)', async () => {
      const now = Date.now();
      const create = await call('/api/workouts', {
        method: 'POST', initData: adminInit,
        body: {
          id: adminTrackId,
          started_at: new Date(now - 600_000).toISOString(),
          ended_at: new Date(now).toISOString(),
          duration_s: 600, steps: 900, distance_m: 850, calories: 60, steps_estimated: 0,
          route: [[[53.6786, 23.8482, now - 600_000], [53.6787, 23.8483, now - 599_000]]],
        },
      });
      assert(create.status === 201, `создание: status=${create.status}`);
      const badUpd = await call(`/api/admin/workouts/${adminTrackId}`, { method: 'PUT', initData: adminInit, body: { steps: 0, distance_m: 0, duration_s: 0 } });
      assert(badUpd.status === 400, `пустые метрики: status=${badUpd.status}`);
      const upd = await call(`/api/admin/workouts/${adminTrackId}`, {
        method: 'PUT', initData: adminInit,
        body: { steps: 333, distance_m: 1000, duration_s: 600, calories: 88 },
      });
      assert(upd.status === 200, `status=${upd.status} ${JSON.stringify(upd.data)}`);
      const e = upd.data.entry;
      assert(e.source === 'track' && e.steps === 333 && e.distance_m === 1000 && e.duration_s === 600 && e.calories === 88, 'метрики не обновились');
      assert(e.has_route === true, 'маршрут должен сохраниться');
      const detail = await call(`/api/workouts/${adminTrackId}`, { initData: adminInit });
      assert(detail.status === 200 && detail.data.workout.route.length === 1 && detail.data.workout.route[0].length === 2, 'маршрут повреждён');
      assert(detail.data.workout.steps === 333 && detail.data.workout.calories === 88, 'детальная запись не обновилась');
    });
  } else {
    console.log('  (позитивное редактирование трековой тренировки пропущено: не локальный сервер)');
  }
  await check('нельзя редактировать/удалить чужую или трековую запись через /api/admin/manual', async () => {
    const r1 = await call(`/api/admin/manual/${trackId}`, { method: 'PUT', initData: adminInit, body: { date: '2026-12-25', steps: 1 } });
    assert(r1.status === 404, `PUT track: status=${r1.status}`);
    const r2 = await call(`/api/admin/manual/${trackId}`, { method: 'DELETE', initData: adminInit });
    assert(r2.status === 404, `DELETE track: status=${r2.status}`);
    const still = await call(`/api/workouts/${trackId}`, { initData: userInit });
    assert(still.status === 200, 'трековая тренировка должна остаться на месте');
  });
  await check('админ удаляет ручную запись', async () => {
    const r = await call(`/api/admin/manual/${manualId}`, { method: 'DELETE', initData: adminInit });
    assert(r.status === 200 && r.data.ok === true, `status=${r.status}`);
    const again = await call(`/api/admin/manual/${manualId}`, { method: 'DELETE', initData: adminInit });
    assert(again.status === 404, `повторное удаление: status=${again.status}`);
    const list = await call('/api/admin/manual', { initData: adminInit });
    assert(!list.data.entries.some((x) => x.id === manualId), 'запись всё ещё в списке');
  });

  console.log('\n6. Админ-панель: территория');
  await check('админ читает текущую территорию', async () => {
    const r = await call('/api/territory', { initData: adminInit });
    assert(r.status === 200 && Array.isArray(r.data.points), `status=${r.status}`);
    originalTerritory.push(...r.data.points);
  });
  await check('админ изменяет границу, изменения видны всем', async () => {
    const r = await call('/api/admin/territory', { method: 'PUT', initData: adminInit, body: { points: TERRITORY_SQUARE } });
    assert(r.status === 200 && r.data.points.length === 4, `status=${r.status} ${JSON.stringify(r.data)}`);
    const t = await call('/api/territory', { initData: userInit });
    assert(t.data.points.length === 4 && t.data.points[0].lat === 53.679, 'новая граница не применилась');
  });
  await check('некорректная граница → 400', async () => {
    const bad = [
      { points: [{ lat: 53.67, lng: 23.83 }, { lat: 53.68, lng: 23.84 }] },
      { points: [{ lat: 53.67, lng: 23.83 }, { lat: 53.67001, lng: 23.83001 }, { lat: 53.67002, lng: 23.83002 }] },
      { points: [{ lat: 999, lng: 23.83 }, { lat: 53.67, lng: 23.84 }, { lat: 53.68, lng: 23.83 }] },
      { points: 'nope' },
    ];
    for (const body of bad) {
      const r = await call('/api/admin/territory', { method: 'PUT', initData: adminInit, body });
      assert(r.status === 400, `ожидался 400, получен ${r.status}`);
    }
  });
  await check('возврат границы по умолчанию', async () => {
    const restore = originalTerritory.length >= 3 ? originalTerritory : DEFAULT_TERRITORY;
    const r = await call('/api/admin/territory', { method: 'PUT', initData: adminInit, body: { points: restore } });
    assert(r.status === 200 && r.data.points.length === restore.length, `status=${r.status}`);
  });

  console.log('\n7. Вебхук бота');
  await check('POST /telegram/webhook без секрета → 403', async () => {
    const res = await fetch(`${BASE_URL}/telegram/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert(res.status === 403, `status=${res.status}`);
  });
  if (WEBHOOK_SECRET) {
    await check('POST /telegram/webhook с неверным секретом → 403', async () => {
      const res = await fetch(`${BASE_URL}/telegram/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wrong' }, body: '{}' });
      assert(res.status === 403, `status=${res.status}`);
    });
    await check('POST /telegram/webhook /start с верным секретом → 200 ok', async () => {
      const update = {
        update_id: 1,
        message: {
          message_id: 1, date: Math.floor(Date.now() / 1000), text: '/start',
          chat: { id: ADMIN_ID, type: 'private' }, from: { id: ADMIN_ID, first_name: 'Админ' },
        },
      };
      const res = await fetch(`${BASE_URL}/telegram/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET }, body: JSON.stringify(update) });
      assert(res.status === 200 && (await res.text()) === 'ok', `status=${res.status}`);
    });
  } else {
    console.log('  (пропущено: WEBHOOK_SECRET не задан)');
  }

  console.log(`\nИтог: ${passed} успешно, ${failures.length} с ошибками.`);
  if (failures.length) {
    for (const f of failures) console.log(`\n✗ ${f.name}\n  ${f.err?.stack || f.err}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
