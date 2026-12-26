// E2E-проверка интерфейса Mini App в headless Chromium (Playwright).
// Запускается против локального `wrangler dev` с тестовым .dev.vars:
//   BOT_TOKEN=123456:TEST_BOT_TOKEN_FOR_LOCAL_DEV, ADMIN_IDS=42
//   node e2e/ui-smoke.mjs
// Сценарии: карта/трекинг/шаги/маршрут, пауза, выход за территорию и возврат,
// история и карта маршрута, статистика и диаграмма, профиль, офлайн-очередь,
// админ-панель (ручные записи, редактор территории).

import { chromium } from 'playwright';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const BOT_TOKEN = process.env.BOT_TOKEN || '123456:TEST_BOT_TOKEN_FOR_LOCAL_DEV';
const ADMIN_ID = Number(process.env.ADMIN_ID || 42);
const USER_ID = Number(process.env.USER_ID || 777);
const SHOTS_DIR = fileURLToPath(new URL('./screenshots/', import.meta.url));
mkdirSync(SHOTS_DIR, { recursive: true });

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAAMklEQVR42u3OMQEAAAgDoJnc6BpjDyQgt5cAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4NcA8QABAAH8V30AAAAASUVORK5CYII=',
  'base64',
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function signInitData(user) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'e2e_query',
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

function stubTelegramScript(initData) {
  return `(() => {
    const listeners = {};
    const calls = [];
    let fullscreen = false;
    window.__tgCalls = calls;
    const webApp = {
      initData: ${JSON.stringify(initData)},
      initDataUnsafe: {},
      version: '8.0',
      platform: 'ios',
      colorScheme: 'dark',
      themeParams: {},
      ready() {},
      expand() {},
      close() {},
      get isFullscreen() { return fullscreen; },
      isVersionAtLeast(v) { return Number(String(v).split('.')[0]) <= 8; },
      disableVerticalSwipes() { calls.push('disableVerticalSwipes'); },
      enableClosingConfirmation() { calls.push('enableClosingConfirmation'); },
      disableClosingConfirmation() { calls.push('disableClosingConfirmation'); },
      requestFullscreen() {
        calls.push('requestFullscreen');
        if (!fullscreen) {
          fullscreen = true;
          for (const cb of listeners.fullscreenChanged || []) {
            try { cb(); } catch (e) {}
          }
        }
      },
      exitFullscreen() {
        fullscreen = false;
        for (const cb of listeners.fullscreenChanged || []) {
          try { cb(); } catch (e) {}
        }
      },
      setHeaderColor() {},
      setBackgroundColor() {},
      onEvent(name, cb) { (listeners[name] = listeners[name] || []).push(cb); },
      offEvent(name, cb) { listeners[name] = (listeners[name] || []).filter((f) => f !== cb); },
      HapticFeedback: { notificationOccurred() {}, impactOccurred() {} },
    };
    window.Telegram = { WebApp: webApp };
  })();`;
}

const results = { passed: 0, failed: [] };
async function step(name, fn) {
  try {
    await fn();
    results.passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.failed.push({ name, err });
    console.log(`  ✗ ${name}\n      ${String(err?.message || err).split('\n').slice(0, 4).join('\n      ')}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Условие не выполнено');
}
const digitStr = (s) => (s || '').replace(/\D/g, '');
const num = (s) => Number(digitStr(s) || 0);

async function openApp(browser, { name, initData, geolocation }) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    geolocation,
    permissions: ['geolocation'],
    hasTouch: true,
    isMobile: true,
  });
  await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: stubTelegramScript(initData) }),
  );
  await context.route('**/server.arcgisonline.com/**', (route) =>
    route.fulfill({ contentType: 'image/png', body: TILE_PNG }),
  );
  await context.route('**/tile.openstreetmap.org/**', (route) =>
    route.fulfill({ contentType: 'image/png', body: TILE_PNG }),
  );

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}\n${(err.stack || '').split('\n').slice(1, 5).join('\n')}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (/net::ERR_|ERR_INTERNET_DISCONNECTED/i.test(text)) return; // ожидаемо в офлайн-тесте
    errors.push(`console.error: ${text}`);
  });
  await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
  await page.locator('#shell:not([hidden])').waitFor({ timeout: 10000 });
  await page.locator('#leaflet-map.leaflet-container').waitFor({ timeout: 8000 });
  await sleep(600);
  console.log(`\nОткрыто приложение: ${name}`);
  return { context, page, errors };
}

async function confirmStart(page) {
  await page.locator('#btn-start').click();
  const sheet = page.locator('.modal-overlay .sheet');
  await sheet.waitFor({ timeout: 3000 });
  assert((await sheet.locator('.sheet__title').textContent()) === 'Важно перед стартом', 'нет уведомления перед стартом');
  await sheet.locator('.btn', { hasText: 'Понятно, старт' }).click();
}

async function waitStatus(page, expected, timeout = 8000) {
  await page.waitForFunction(
    (exp) => document.querySelector('#status-text')?.textContent?.trim() === exp,
    expected,
    { timeout },
  );
}

/** Ожидание состояния «не на тренировке»: «Готов к старту» или предпросмотр «Последняя тренировка». */
async function waitIdle(page, timeout = 10000) {
  await page.waitForFunction(
    () => {
      const s = document.querySelector('#status-text')?.textContent?.trim();
      return s === 'Готов к старту' || s === 'Последняя тренировка';
    },
    null,
    { timeout },
  );
}

async function startWalkSensor(page, freqHz = 2.0, amp = 2.6) {
  await page.evaluate(({ freqHz, amp }) => {
    if (window.__walkTimer) clearInterval(window.__walkTimer);
    const t0 = performance.now();
    window.__walkTimer = setInterval(() => {
      const t = performance.now() - t0;
      const z = 9.80665 + amp * Math.sin((t / 1000) * 2 * Math.PI * freqHz);
      const ev = new Event('devicemotion');
      ev.accelerationIncludingGravity = { x: 0.25 * Math.sin(t / 700), y: 0.9, z };
      window.dispatchEvent(ev);
    }, 20);
  }, { freqHz, amp });
}

async function walkGeo(context, positions, intervalMs = 300) {
  for (const pos of positions) {
    await context.setGeolocation({ latitude: pos.lat, longitude: pos.lng, accuracy: 6 });
    await sleep(intervalMs);
  }
}

// Центр актуальной территории (полигон из админ-панели).
const SITE_CENTER = { lat: 53.67858225, lng: 23.8481875 };

/**
 * План выхода за границу территории: берём текущий полигон из API, середину его ребра P0–P1
 * и внешнюю нормаль. Точки идут шагом 1.7 м (≈20 км/ч, в пределах фильтра 25 км/ч):
 * от 4 м внутри до 13 м снаружи (за буфером 10 м) и обратно.
 */
async function boundaryWalkPlan(initData) {
  const res = await api('/api/territory', initData);
  const pts = res.data.points;
  const center = {
    lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length,
    lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length,
  };
  const mLat = 111320;
  const mLng = 111320 * Math.cos((center.lat * Math.PI) / 180);
  const xy = pts.map((p) => [(p.lng - center.lng) * mLng, (p.lat - center.lat) * mLat]);
  const mx = (xy[0][0] + xy[1][0]) / 2;
  const my = (xy[0][1] + xy[1][1]) / 2;
  const len = Math.hypot(mx, my) || 1;
  const nx = mx / len;
  const ny = my / len;
  const at = (offset) => ({
    lat: center.lat + (my + ny * offset) / mLat,
    lng: center.lng + (mx + nx * offset) / mLng,
  });
  const out = [];
  for (let k = 0; k <= 10; k++) out.push(at(-4 + 1.7 * k)); // -4 … +13 м
  const back = [];
  for (let k = 9; k >= -2; k--) back.push(at(-4 + 1.7 * k)); // +11.3 … -7.4 м
  return { start: at(-4), out, back };
}

function todayKeyMoscow() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(new Date());
}

async function api(path, initData) {
  const res = await fetch(BASE_URL + path, { headers: { 'X-Telegram-Init-Data': initData } });
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function main() {
  const userInit = signInitData({ id: USER_ID, first_name: 'Тест', username: 'tester' });
  const adminInit = signInitData({ id: ADMIN_ID, first_name: 'Админ', username: 'admin' });
  const browser = await chromium.launch({ headless: true });
  const runId = Date.now().toString(36);

  // =========================================================================
  // ПОЛЬЗОВАТЕЛЬ: трекинг, граница, история, статистика, профиль, офлайн
  // =========================================================================
  const userGeo = { latitude: SITE_CENTER.lat, longitude: SITE_CENTER.lng, accuracy: 6 };
  const { context, page, errors } = await openApp(browser, {
    name: 'обычный пользователь',
    initData: userInit,
    geolocation: userGeo,
  });

  console.log('\n1. Карта и старт');
  await step('4 вкладки, без админ-панели', async () => {
    assert((await page.locator('.tabbar__btn').count()) === 4, 'должно быть 4 вкладки');
    assert((await page.locator('.tabbar__btn[data-tab="admin"]').count()) === 0, 'админ-вкладка не должна показываться');
  });
  await step('карта, граница территории и элементы HUD отрисованы', async () => {
    assert((await page.locator('.leaflet-overlay-pane path[stroke="#fbbf24"]').count()) >= 1, 'нет полигона территории');
    for (const sel of ['#hud-steps', '#hud-time', '#hud-dist', '#hud-speed', '#hud-pace', '#hud-kcal', '#btn-start']) {
      assert((await page.locator(sel).count()) === 1, `нет элемента ${sel}`);
    }
    assert((await page.locator('#hud-time').textContent()) === '00:00', 'таймер должен быть 00:00');
    await page.screenshot({ path: join(SHOTS_DIR, '01-map-idle.png') });
  });

  await step('в полноэкранном режиме HUD и заголовки опущены ниже кнопок Telegram', async () => {
    assert(await page.evaluate(() => document.documentElement.classList.contains('tg-fullscreen')), 'не включён класс tg-fullscreen');
    const hudBox = await page.locator('#hud').boundingBox();
    assert(hudBox.y >= 64, `HUD слишком близко к верхнему краю: ${hudBox.y}px (ожидалось ≥ 64px)`);
    await page.locator('.tabbar__btn[data-tab="history"]').click();
    await page.locator('#view-history .page-header h1').waitFor({ timeout: 3000 });
    const titleBox = await page.locator('#view-history .page-header h1').boundingBox();
    assert(titleBox.y >= 60, `заголовок вкладки не опущен под кнопки Telegram: ${titleBox.y}px`);
    await page.locator('.tabbar__btn[data-tab="map"]').click();
    await sleep(300);
  });

  await step('переключение слоя карты (спутник ↔ схема)', async () => {
    await page.locator('#fab-layers').click();
    await sleep(250);
    assert((await page.locator('#fab-layers').getAttribute('aria-pressed')) === 'true', 'слой не переключился на схему');
    await page.locator('#fab-layers').click();
    await sleep(250);
    assert((await page.locator('#fab-layers').getAttribute('aria-pressed')) === 'false', 'слой не вернулся к спутнику');
  });

  await step('перед стартом показывается предупреждение о фоне и экране', async () => {
    await page.locator('#btn-start').click();
    const sheet = page.locator('.modal-overlay .sheet');
    await sheet.waitFor({ timeout: 3000 });
    assert((await sheet.locator('.sheet__title').textContent()) === 'Важно перед стартом', 'неверный заголовок');
    const text = await sheet.textContent();
    assert(/не отслеживает в фоне/i.test(text), 'нет предупреждения о фоне');
    assert(/Экран не будет гаснуть/i.test(text), 'нет предупреждения про экран');
    assert((await sheet.locator('.notice-list li').count()) >= 5, 'мало пунктов');
    await page.screenshot({ path: join(SHOTS_DIR, '02-notice.png') });
    await sheet.locator('.btn', { hasText: 'Понятно, старт' }).click();
    await waitStatus(page, 'Идёт запись');
  });

  await step('запрошены полноэкранный режим, запрет свайпа и подтверждение закрытия', async () => {
    const calls = await page.evaluate(() => window.__tgCalls);
    for (const call of ['disableVerticalSwipes', 'requestFullscreen', 'enableClosingConfirmation']) {
      assert(calls.includes(call), `не вызван ${call}: ${JSON.stringify(calls)}`);
    }
  });

  await step('шаги считаются по датчику движения (DeviceMotion), пометки «примерно» нет', async () => {
    await startWalkSensor(page);
    await sleep(2200);
    const steps = num(await page.locator('#hud-steps').textContent());
    assert(steps >= 2, `шагов слишком мало: ${steps}`);
    assert(await page.locator('#est-badge').isHidden(), 'бейдж «примерно» не должен показываться при работающем датчике');
  });

  await step('движение внутри территории: дистанция, цветная линия со свечением, легенда, таймер', async () => {
    const base = SITE_CENTER;
    const positions = [];
    for (let i = 1; i <= 7; i++) {
      positions.push({ lat: base.lat + i * 0.000011, lng: base.lng + i * 0.000009 });
    }
    await walkGeo(context, positions, 300);
    await sleep(700);
    const dist = num(await page.locator('#hud-dist').textContent());
    const time = await page.locator('#hud-time').textContent();
    assert(dist >= 6, `дистанция слишком мала: ${dist} м`);
    assert(digitStr(time).length > 0 && time !== '00:00', `таймер не идёт: ${time}`);
    assert((await page.locator('.route-line--core').count()) >= 1, 'нет цветной линии маршрута');
    assert((await page.locator('.route-line--glow').count()) >= 1, 'нет свечения под линией маршрута');
    const coreStroke = await page.locator('.route-line--core').first().getAttribute('stroke');
    assert(['#ffd60a', '#ff9f0a', '#ff453a'].includes(coreStroke), `неожиданный цвет линии: ${coreStroke}`);
    assert(await page.locator('#route-legend').isVisible(), 'легенда скорости линии не показана');
    const speed = await page.locator('#hud-speed').textContent();
    assert(speed !== '0,0 км/ч', `скорость не отображается: ${speed}`);
    await page.screenshot({ path: join(SHOTS_DIR, '03-map-tracking.png') });
  });

  await step('пауза останавливает таймер и шаги, «Продолжить» возобновляет', async () => {
    await page.locator('#btn-pause').click();
    await waitStatus(page, 'Пауза');
    const t1 = await page.locator('#hud-time').textContent();
    const s1 = num(await page.locator('#hud-steps').textContent());
    await sleep(1300);
    const t2 = await page.locator('#hud-time').textContent();
    const s2 = num(await page.locator('#hud-steps').textContent());
    assert(t1 === t2, `таймер шёл на паузе: ${t1} → ${t2}`);
    assert(s1 === s2, `шаги считались на паузе: ${s1} → ${s2}`);
    assert((await page.locator('#btn-pause').textContent()).includes('Продолжить'), 'кнопка должна стать «Продолжить»');
    await page.locator('#btn-pause').click();
    await waitStatus(page, 'Идёт запись');
  });

  await step('стоп: подтверждение, итоги, сохранение на сервере', async () => {
    const before = (await api('/api/workouts', userInit)).data.workouts.length;
    await page.locator('#btn-stop').click();
    const confirmSheet = page.locator('.modal-overlay .sheet');
    await confirmSheet.waitFor({ timeout: 3000 });
    assert((await confirmSheet.locator('.sheet__title').textContent()) === 'Завершить тренировку?', 'нет подтверждения стопа');
    await confirmSheet.locator('.btn', { hasText: 'Завершить' }).click();
    await page.waitForFunction(() => document.querySelector('.sheet__title')?.textContent === 'Тренировка завершена', null, { timeout: 5000 });
    const text = await page.locator('.sheet').textContent();
    assert(text.includes('Тренировка сохранена'), 'нет сообщения о сохранении');
    assert(num(await page.locator('.summary-hero__value').textContent()) >= 2, 'в итогах нет шагов');
    await page.screenshot({ path: join(SHOTS_DIR, '05-summary.png') });
    await page.locator('.sheet .btn', { hasText: 'Готово' }).click();
    await waitIdle(page);
    await sleep(500);
    const calls = await page.evaluate(() => window.__tgCalls);
    assert(calls.includes('disableClosingConfirmation'), 'подтверждение закрытия не отключено после стопа');
    const after = (await api('/api/workouts', userInit)).data.workouts.length;
    assert(after === before + 1, `тренировка не сохранилась на сервере (${before} → ${after})`);
    // После остановки HUD и карта показывают последнюю тренировку (а не нули)
    assert((await page.locator('#status-text').textContent()).trim() === 'Последняя тренировка', 'ожидался предпросмотр последней тренировки');
    assert(num(await page.locator('#hud-steps').textContent()) >= 2, 'в HUD должны остаться шаги последней тренировки');
    assert(num(await page.locator('#hud-dist').textContent()) >= 6, 'в HUD должна остаться дистанция последней тренировки');
    assert((await page.locator('.route-line--core').count()) >= 1, 'маршрут последней тренировки должен оставаться на карте');
    assert(await page.locator('#route-legend').isVisible(), 'легенда маршрута должна остаться видимой');
  });

  console.log('\n2. Выход за границу территории');
  await step('старт у границы территории и выход за буфер 10 м → авто-пауза', async () => {
    const plan = await boundaryWalkPlan(userInit);
    await context.setGeolocation({ latitude: plan.start.lat, longitude: plan.start.lng, accuracy: 6 });
    await sleep(300);
    await confirmStart(page);
    await waitStatus(page, 'Идёт запись');
    await sleep(300);

    await walkGeo(context, plan.out, 300);
    await sleep(400);

    await waitStatus(page, 'Вне территории — пауза');
    assert(await page.locator('#zone-banner').isVisible(), 'баннер «вне территории» не показан');
    assert((await page.locator('.route-line--outside').count()) >= 1, 'нет оранжевого пунктира снаружи');
    assert((await page.locator('.route-line--core').count()) >= 1, 'нет цветной линии на участке внутри территории');
    await page.screenshot({ path: join(SHOTS_DIR, '08-map-outside.png') });

    const t1 = await page.locator('#hud-time').textContent();
    const d1 = num(await page.locator('#hud-dist').textContent());
    await sleep(1400);
    const t2 = await page.locator('#hud-time').textContent();
    const d2 = num(await page.locator('#hud-dist').textContent());
    assert(t1 === t2, `таймер шёл вне территории: ${t1} → ${t2}`);
    assert(d1 === d2, `дистанция росла вне территории: ${d1} → ${d2}`);

    // возвращаемся тем же темпом
    await walkGeo(context, plan.back, 300);
    await sleep(500);

    await waitStatus(page, 'Идёт запись');
    assert(await page.locator('#zone-banner').isHidden(), 'баннер вне территории не скрылся');
    const d3 = num(await page.locator('#hud-dist').textContent());
    assert(d3 > d2, `после возврата дистанция не продолжила расти: ${d2} → ${d3}`);
    assert((await page.locator('.route-line--core').count()) >= 2, 'маршрут внутри должен разбиться на 2 сегмента (до выхода и после возврата)');
    await page.screenshot({ path: join(SHOTS_DIR, '09-map-returned.png') });
  });

  await step('завершение второй тренировки', async () => {
    await page.locator('#btn-stop').click();
    const confirmSheet = page.locator('.modal-overlay .sheet');
    await confirmSheet.locator('.btn', { hasText: 'Завершить' }).click();
    await page.waitForFunction(() => document.querySelector('.sheet__title')?.textContent === 'Тренировка завершена', null, { timeout: 5000 });
    await page.locator('.sheet .btn', { hasText: 'Готово' }).click();
    await waitIdle(page);
  });

  console.log('\n3. История и маршрут');
  await step('история показывает тренировки, карточка открывает маршрут на карте', async () => {
    await page.locator('.tabbar__btn[data-tab="history"]').click();
    await page.locator('.workout-card').first().waitFor({ timeout: 4000 });
    assert((await page.locator('.workout-card').count()) >= 2, 'в истории меньше двух тренировок');
    const firstText = await page.locator('.workout-card').first().textContent();
    assert(/шаг/.test(firstText) && /км|м/.test(firstText), 'в карточке нет метрик');
    await page.screenshot({ path: join(SHOTS_DIR, '06-history.png') });

    await page.locator('.workout-card').first().click();
    await page.locator('.sheet .detail-map.leaflet-container').waitFor({ timeout: 5000 });
    await sleep(600);
    assert((await page.locator('.detail-map .route-line--core').count()) >= 1, 'на мини-карте нет маршрута');
    assert((await page.locator('.detail-map .route-line--glow').count()) >= 1, 'на мини-карте нет свечения маршрута');
    await page.screenshot({ path: join(SHOTS_DIR, '07-history-detail.png') });
    await page.locator('.sheet .btn', { hasText: 'Закрыть' }).click();
    await sleep(300);
  });

  console.log('\n4. Статистика');
  await step('цель по шагам, переключение периодов, диаграмма и таблица', async () => {
    await page.locator('.tabbar__btn[data-tab="stats"]').click();
    await page.locator('.goal-card').waitFor({ timeout: 4000 });
    assert(/из\s+[\d\s\u00a0]+\s+шаг/.test(await page.locator('.goal-info').textContent()), 'нет подписи цели');
    await page.locator('.chart-svg').waitFor({ timeout: 3000 });

    await page.locator('#stats-periods [data-period="week"]').click();
    await sleep(150);
    assert((await page.locator('.bar-hit').count()) === 7, 'на неделе должно быть 7 столбцов');
    assert((await page.locator('.chart-goal').count()) === 1, 'нет линии цели');
    await page.screenshot({ path: join(SHOTS_DIR, '12-stats-week.png') });

    // подсказка при наведении/тапе
    const todayHit = page.locator('.bar-hit').last();
    await todayHit.scrollIntoViewIfNeeded();
    await todayHit.hover({ force: true });
    await sleep(150);
    const tipVisible = await page.evaluate(() => {
      const tip = document.querySelector('.chart-tip');
      return !!tip && !tip.hidden;
    });
    if (!tipVisible) {
      await todayHit.click({ force: true });
      await sleep(150);
    }
    assert(await page.evaluate(() => !document.querySelector('.chart-tip')?.hidden), 'подсказка диаграммы не появилась');
    await page.screenshot({ path: join(SHOTS_DIR, '13-stats-week-tip.png') });

    await page.locator('.chart-table summary').click();
    assert((await page.locator('.chart-table tbody tr').count()) === 7, 'в таблице должно быть 7 строк');

    await page.locator('#stats-periods [data-period="month"]').click();
    await sleep(150);
    const daysInMonth = Number(new Intl.DateTimeFormat('en', { month: 'numeric', year: 'numeric', timeZone: 'Europe/Moscow' }).format(new Date()) ? new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate() : 30);
    assert(daysInMonth >= 28, 'не удалось определить число дней');
    assert((await page.locator('.bar-hit').count()) >= 28, 'в месяце мало столбцов');

    await page.locator('#stats-periods [data-period="day"]').click();
    await sleep(150);
    assert((await page.locator('.bar-hit').count()) === 7, 'за день должно быть 7 последних дней');
    assert((await page.locator('.goal-info__hero').textContent()).length > 0, 'нет героя-числа');
  });

  console.log('\n5. Профиль');
  await step('профиль: пересчёт шага по росту и сохранение веса', async () => {
    await page.locator('.tabbar__btn[data-tab="profile"]').click();
    await page.locator('#profile-form').waitFor({ timeout: 3000 });
    await page.locator('#pf-height').fill('180');
    await page.locator('#pf-calc-step').click();
    const stepVal = Number(await page.locator('#pf-step').inputValue());
    assert(Math.abs(stepVal - 74.3) < 0.2, `длина шага по росту 180 см: ${stepVal}`);
    await page.locator('#pf-weight').fill('78.5');
    await page.locator('#pf-save').click();
    await page.locator('.toast', { hasText: 'Профиль сохранён' }).waitFor({ timeout: 4000 });
    await page.screenshot({ path: join(SHOTS_DIR, '11-profile.png') });
    const check = await api('/api/auth', userInit);
    assert(check.data.user.weight_kg === 78.5, `вес не сохранился: ${check.data.user.weight_kg}`);
  });

  console.log('\n6. Офлайн-режим и очередь отправки');
  await step('без сети тренировка сохраняется локально, после возврата сети — отправляется', async () => {
    await page.locator('.tabbar__btn[data-tab="map"]').click();
    await sleep(300);
    await context.setOffline(true);
    await sleep(400);

    const offlineStart = { lat: SITE_CENTER.lat - 0.00008, lng: SITE_CENTER.lng - 0.0001 };
    await context.setGeolocation({ latitude: offlineStart.lat, longitude: offlineStart.lng, accuracy: 6 });
    await sleep(300);
    await confirmStart(page);
    await waitStatus(page, 'Идёт запись');
    const positions = [];
    for (let i = 1; i <= 5; i++) {
      positions.push({ lat: offlineStart.lat + i * 0.000011, lng: offlineStart.lng + i * 0.000008 });
    }
    await walkGeo(context, positions, 300);
    await sleep(500);

    await page.locator('#btn-stop').click();
    const confirmSheet = page.locator('.modal-overlay .sheet');
    await confirmSheet.locator('.btn', { hasText: 'Завершить' }).click();
    await page.waitForFunction(() => document.querySelector('.sheet__title')?.textContent === 'Тренировка завершена', null, { timeout: 6000 });
    const summaryText = await page.locator('.sheet').textContent();
    assert(summaryText.includes('Нет сети') || summaryText.includes('сохранена на устройстве'), 'нет сообщения об офлайн-сохранении');
    await page.screenshot({ path: join(SHOTS_DIR, '10-summary-offline.png') });
    await page.locator('.sheet .btn', { hasText: 'Готово' }).click();
    await waitIdle(page);

    await page.locator('.tabbar__btn[data-tab="history"]').click();
    await page.locator('.workout-card').first().waitFor({ timeout: 3000 });
    assert((await page.locator('.badge-pending').count()) >= 1, 'нет пометки «ожидает отправки»');
    const note = await page.locator('.page-header .header-note').textContent();
    assert(/Офлайн/.test(note) && /очеред/i.test(note), `некорректная заметка в шапке: ${note}`);

    const before = (await api('/api/workouts', userInit)).data.workouts.length;
    await context.setOffline(false);
    await page.waitForFunction(() => document.querySelectorAll('.badge-pending').length === 0, null, { timeout: 8000 });
    await sleep(300);
    const after = (await api('/api/workouts', userInit)).data.workouts.length;
    assert(after === before + 1, `офлайн-тренировка не долетела на сервер (${before} → ${after})`);
    assert((await page.locator('.page-header .header-note').count()) === 0, 'заметка об офлайне не исчезла');
    await page.screenshot({ path: join(SHOTS_DIR, '14-history-after-sync.png') });
  });

  await step('восстановление тренировки после закрытия/перезагрузки приложения', async () => {
    await page.locator('.tabbar__btn[data-tab="map"]').click();
    await sleep(300);
    const restoreStart = { lat: SITE_CENTER.lat + 0.00006, lng: SITE_CENTER.lng - 0.00008 };
    await context.setGeolocation({ latitude: restoreStart.lat, longitude: restoreStart.lng, accuracy: 6 });
    await sleep(300);
    await confirmStart(page);
    await waitStatus(page, 'Идёт запись');
    const positions = [];
    for (let i = 1; i <= 5; i++) {
      positions.push({ lat: restoreStart.lat + i * 0.000011, lng: restoreStart.lng + i * 0.000008 });
    }
    await walkGeo(context, positions, 300);
    await sleep(500);
    const distBefore = num(await page.locator('#hud-dist').textContent());
    const stepsBefore = num(await page.locator('#hud-steps').textContent());
    assert(distBefore >= 4, `до перезагрузки слишком малая дистанция: ${distBefore}`);

    // ждём автосохранение (каждые 3 с), затем «закрываем» приложение
    await sleep(3300);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#shell:not([hidden])').waitFor({ timeout: 10000 });
    const sheet = page.locator('.modal-overlay .sheet');
    await sheet.waitFor({ timeout: 5000 });
    assert((await sheet.locator('.sheet__title').textContent()) === 'Найдена незавершённая тренировка', 'нет предложения восстановить тренировку');
    const restoreText = await sheet.textContent();
    assert(restoreText.includes('Восстановить') && restoreText.includes('Удалить'), 'нет кнопок восстановления');
    await page.screenshot({ path: join(SHOTS_DIR, '18-restore-prompt.png') });
    await sheet.locator('.btn', { hasText: 'Восстановить' }).click();
    await waitStatus(page, 'Идёт запись', 8000);
    await sleep(600);
    const distAfter = num(await page.locator('#hud-dist').textContent());
    const stepsAfter = num(await page.locator('#hud-steps').textContent());
    assert(Math.abs(distAfter - distBefore) <= 2, `дистанция не восстановилась: ${distBefore} → ${distAfter}`);
    assert(stepsAfter >= stepsBefore, `шаги не восстановились: ${stepsBefore} → ${stepsAfter}`);
    assert((await page.locator('.route-line--core').count()) >= 1, 'маршрут не восстановлен на карте');
    const calls = await page.evaluate(() => window.__tgCalls);
    assert(calls.includes('enableClosingConfirmation'), 'подтверждение закрытия не включено после восстановления');
    await page.screenshot({ path: join(SHOTS_DIR, '19-restored.png') });

    await page.locator('#btn-stop').click();
    const confirmSheet = page.locator('.modal-overlay .sheet');
    await confirmSheet.locator('.btn', { hasText: 'Завершить' }).click();
    await page.waitForFunction(() => document.querySelector('.sheet__title')?.textContent === 'Тренировка завершена', null, { timeout: 6000 });
    await page.locator('.sheet .btn', { hasText: 'Готово' }).click();
    await waitIdle(page);
  });

  await step('без датчика шаги оцениваются по дистанции и подписываются «примерно»', async () => {
    const estStart = { lat: SITE_CENTER.lat - 0.00005, lng: SITE_CENTER.lng + 0.00006 };
    await context.setGeolocation({ latitude: estStart.lat, longitude: estStart.lng, accuracy: 6 });
    await sleep(300);
    await confirmStart(page);
    await waitStatus(page, 'Идёт запись');
    const positions = [];
    for (let i = 1; i <= 5; i++) {
      positions.push({ lat: estStart.lat + i * 0.000011, lng: estStart.lng + i * 0.000008 });
    }
    await walkGeo(context, positions, 300);
    // датчик движения не шлёт данные — через 6 секунд должен включиться режим оценки
    await sleep(6400);
    assert(await page.locator('#est-badge').isVisible(), 'пометка «примерно» не показана');
    assert((await page.locator('#est-badge').textContent()).includes('примерно'), 'нет подписи «примерно»');
    const steps = num(await page.locator('#hud-steps').textContent());
    const dist = num(await page.locator('#hud-dist').textContent());
    assert(steps > 0 && dist > 0, `нет оценки шагов: шаги=${steps}, дистанция=${dist}`);
    await page.screenshot({ path: join(SHOTS_DIR, '20-map-estimated.png') });

    await page.locator('#btn-stop').click();
    const confirmSheet = page.locator('.modal-overlay .sheet');
    await confirmSheet.locator('.btn', { hasText: 'Завершить' }).click();
    await page.waitForFunction(() => document.querySelector('.sheet__title')?.textContent === 'Тренировка завершена', null, { timeout: 6000 });
    const text = await page.locator('.sheet').textContent();
    assert(text.includes('примерно'), 'в итогах нет пометки «примерно»');
    await page.locator('.sheet .btn', { hasText: 'Готово' }).click();
    await waitIdle(page);
  });

  await step('нет ошибок в консоли и необработанных исключений (пользователь)', async () => {
    assert(errors.length === 0, `ошибки страницы:\n${errors.join('\n')}`);
  });
  await context.close();

  // =========================================================================
  // АДМИНИСТРАТОР: ручные записи и редактор территории
  // =========================================================================
  const adminGeo = { latitude: SITE_CENTER.lat, longitude: SITE_CENTER.lng, accuracy: 6 };
  const adminApp = await openApp(browser, {
    name: 'администратор',
    initData: adminInit,
    geolocation: adminGeo,
  });
  const ap = adminApp.page;

  console.log('\n7. Админ-панель: ручные записи');
  await step('вкладка «Админ» есть только у администратора', async () => {
    assert((await ap.locator('.tabbar__btn').count()) === 5, 'у админа должно быть 5 вкладок');
    assert((await ap.locator('.tabbar__btn[data-tab="admin"]').count()) === 1, 'нет вкладки админ');
  });

  const manualNote = `UI тест ${runId}`;
  let createdId = null;

  await step('добавление ручной записи через форму: связанные дистанция, время, скорость, темп, калории', async () => {
    await ap.locator('.tabbar__btn[data-tab="admin"]').click();
    await ap.locator('#manual-form').waitFor({ timeout: 4000 });
    await ap.locator('#mf-date').fill(todayKeyMoscow());
    await ap.locator('#mf-steps').fill('1234');
    await ap.locator('#mf-dist').fill('0.9');
    await ap.locator('#mf-time').fill('12');
    // 0.9 км за 12 мин → 4.5 км/ч, темп 13:20, калории считаются сами (≈49)
    assert((await ap.locator('#mf-speed').inputValue()) === '4.5', `скорость не рассчиталась: ${await ap.locator('#mf-speed').inputValue()}`);
    assert((await ap.locator('#mf-pace-min').inputValue()) === '13' && (await ap.locator('#mf-pace-sec').inputValue()) === '20', 'темп не рассчитался из дистанции и времени');
    assert((await ap.locator('#mf-kcal').inputValue()) === '49', `авто-калории: ${await ap.locator('#mf-kcal').inputValue()}`);
    // ручные калории фиксируются и не перезаписываются
    await ap.locator('#mf-kcal').fill('123');
    // скорость 6 км/ч при 12 мин → дистанция 1.2 км, темп 10:00
    await ap.locator('#mf-speed').fill('6');
    assert((await ap.locator('#mf-dist').inputValue()) === '1.2', `дистанция от скорости: ${await ap.locator('#mf-dist').inputValue()}`);
    assert((await ap.locator('#mf-pace-min').inputValue()) === '10' && (await ap.locator('#mf-pace-sec').inputValue()) === '0', 'темп от скорости не пересчитался');
    assert((await ap.locator('#mf-kcal').inputValue()) === '123', 'ручные калории перезаписались');
    // темп 5:30 /км → скорость 10.91 км/ч, дистанция за 12 мин ≈ 2.182 км
    await ap.locator('#mf-pace-min').fill('5');
    await ap.locator('#mf-pace-sec').fill('30');
    assert((await ap.locator('#mf-speed').inputValue()) === '10.91', `скорость от темпа: ${await ap.locator('#mf-speed').inputValue()}`);
    assert((await ap.locator('#mf-dist').inputValue()) === '2.182', `дистанция от темпа: ${await ap.locator('#mf-dist').inputValue()}`);
    await ap.locator('#mf-note').fill(manualNote);
    await ap.locator('#mf-submit').click();
    await ap.locator('.toast', { hasText: 'Запись добавлена' }).waitFor({ timeout: 4000 });
    await ap.locator('.admin-entry', { hasText: manualNote }).waitFor({ timeout: 4000 });
    await ap.screenshot({ path: join(SHOTS_DIR, '15-admin-manual.png') });

    const list = await api('/api/admin/manual', adminInit);
    const entry = list.data.entries.find((e) => e.note === manualNote);
    assert(entry, 'запись не найдена на сервере');
    createdId = entry.id;
    assert(entry.steps === 1234 && entry.distance_m === 2182 && entry.duration_s === 720, `поля не совпали: ${JSON.stringify(entry)}`);
    assert(entry.calories === 123, `калории не сохранились: ${entry.calories}`);
    assert(entry.manual_date === todayKeyMoscow(), 'дата не совпала');
    assert(entry.source === 'manual', 'тип должен быть manual');
    const det = await api(`/api/workouts/${createdId}`, adminInit);
    assert(det.data.workout.has_route === true && Array.isArray(det.data.workout.route) && det.data.workout.route.length === 1, 'у записи должен быть маршрут-круги');
    assert(det.data.workout.route[0].length === 721, `ожидалась 721 точка маршрута (720 с + старт), получено ${det.data.workout.route[0].length}`);
  });

  await step('редактирование ручной записи в админ-панели', async () => {
    const row = ap.locator('.admin-entry', { hasText: manualNote });
    await row.locator('[data-action="edit"]').click();
    assert((await ap.locator('#mf-steps').inputValue()) === '1234', 'форма не заполнилась для редактирования');
    assert((await ap.locator('#mf-speed').inputValue()) === '10.91', `скорость не подставилась: ${await ap.locator('#mf-speed').inputValue()}`);
    assert((await ap.locator('#mf-pace-min').inputValue()) === '5' && (await ap.locator('#mf-pace-sec').inputValue()) === '30', 'темп не подставился');
    assert((await ap.locator('#mf-kcal').inputValue()) === '123', 'калории не подставились');
    assert((await ap.locator('#mf-submit').textContent()) === 'Сохранить изменения', 'кнопка не переключилась в режим правки');
    await ap.locator('#mf-steps').fill('2000');
    // вернём скорость 6 км/ч → дистанция 1.2 км
    await ap.locator('#mf-speed').fill('6');
    assert((await ap.locator('#mf-dist').inputValue()) === '1.2', `дистанция при правке: ${await ap.locator('#mf-dist').inputValue()}`);
    await ap.locator('#mf-submit').click();
    await ap.locator('.toast', { hasText: 'Запись обновлена' }).waitFor({ timeout: 4000 });
    await ap.waitForFunction(
      (id) => (document.querySelector(`.admin-entry[data-id="${id}"]`)?.textContent || '').replace(/\s+/g, ' ').includes('2 000'),
      createdId,
      { timeout: 4000 },
    );
    const list = await api('/api/admin/manual', adminInit);
    const entry = list.data.entries.find((e) => e.id === createdId);
    assert(entry && entry.steps === 2000 && entry.distance_m === 1200 && entry.duration_s === 720 && entry.calories === 123, `изменение не сохранилось: ${JSON.stringify(entry)}`);
    assert(entry.has_route === true, 'после правки маршрут-круги должен сохраниться');
    assert(!/вручную|администратор/i.test(await ap.locator('#view-admin').textContent()), 'в админ-панели осталась пометка «вручную»');
  });

  await step('запись показана как последняя тренировка: HUD, круги на карте и мини-карта без пометок', async () => {
    await ap.locator('.tabbar__btn[data-tab="map"]').click();
    await ap.waitForFunction(() => document.querySelector('#status-text')?.textContent?.trim() === 'Последняя тренировка', null, { timeout: 8000 });
    await sleep(600);
    assert(num(await ap.locator('#hud-steps').textContent()) === 2000, `шаги в HUD: ${await ap.locator('#hud-steps').textContent()}`);
    assert((await ap.locator('#hud-time').textContent()).trim() === '12:00', `время в HUD: ${await ap.locator('#hud-time').textContent()}`);
    assert(/1[,.]20\s*км/.test(await ap.locator('#hud-dist').textContent()), `дистанция в HUD: ${await ap.locator('#hud-dist').textContent()}`);
    assert((await ap.locator('#hud-speed').textContent()).includes('6,0'), `скорость в HUD: ${await ap.locator('#hud-speed').textContent()}`);
    assert((await ap.locator('#hud-pace').textContent()).includes('10:00'), `темп в HUD: ${await ap.locator('#hud-pace').textContent()}`);
    assert(num(await ap.locator('#hud-kcal').textContent()) === 123, `калории в HUD: ${await ap.locator('#hud-kcal').textContent()}`);
    assert((await ap.locator('.route-line--core').count()) >= 1, 'на карте не нарисованы круги записи');
    assert((await ap.locator('.route-line--glow').count()) >= 1, 'нет свечения линии кругов');
    assert(await ap.locator('#route-legend').isVisible(), 'легенда линии не показана');
    await ap.screenshot({ path: join(SHOTS_DIR, '19-manual-preview.png') });

    await ap.locator('.tabbar__btn[data-tab="history"]').click();
    await ap.locator('.workout-card').first().waitFor({ timeout: 4000 });
    const cardText = await ap.locator('.workout-card').first().textContent();
    assert(/Тренировка/.test(cardText), `карточка записи: ${cardText}`);
    const historyText = await ap.locator('#view-history').textContent();
    assert(!/вручную|администратор|Ручная/i.test(historyText), 'в истории осталась пометка о ручной записи');
    assert((await ap.locator('.badge-manual').count()) === 0, 'найден бейдж «вручную»');
    await ap.locator('.workout-card').first().click();
    await ap.locator('.sheet .detail-map.leaflet-container').waitFor({ timeout: 5000 });
    await sleep(600);
    assert((await ap.locator('.detail-map .route-line--core').count()) >= 1, 'на мини-карте нет кругов записи');
    const detailText = await ap.locator('.sheet').textContent();
    assert(!/вручную|администратор|Ручная запись/i.test(detailText), 'в карточке тренировки осталась пометка о ручной записи');
    assert(detailText.includes('Скорость') && detailText.includes('6,0 км/ч'), 'в карточке нет скорости');
    await ap.screenshot({ path: join(SHOTS_DIR, '20-manual-detail.png') });
    await ap.locator('.sheet .btn', { hasText: 'Закрыть' }).click();
    await sleep(300);
  });

  await step('запись входит в общую статистику', async () => {
    await ap.locator('.tabbar__btn[data-tab="stats"]').click();
    await ap.locator('.goal-card').waitFor({ timeout: 4000 });
    const hero = num(await ap.locator('.goal-info__hero').textContent());
    assert(hero === 2000, `в статистике за сегодня должно быть 2 000 шагов, получено ${hero}`);
    const weekTotal = num(await ap.locator('.stat-tile').first().locator('.stat-tile__value').textContent());
    assert(weekTotal >= 2000, `недельная статистика не учитывает запись: ${weekTotal}`);
    const statsText = await ap.locator('#view-stats').textContent();
    assert(!/вручную|администратор/i.test(statsText), 'в статистике осталась пометка о ручной записи');
    await ap.locator('.tabbar__btn[data-tab="admin"]').click();
    await ap.locator(`.admin-entry[data-id="${createdId}"]`).waitFor({ timeout: 5000 });
  });

  await step('удаление записи с подтверждением', async () => {
    const row = ap.locator(`.admin-entry[data-id="${createdId}"]`);
    await row.locator('[data-action="delete"]').click();
    const sheet = ap.locator('.modal-overlay .sheet');
    await sheet.waitFor({ timeout: 3000 });
    assert((await sheet.locator('.sheet__title').textContent()) === 'Удалить запись?', 'нет подтверждения удаления');
    await sheet.locator('.btn', { hasText: 'Удалить' }).click();
    await ap.locator('.toast', { hasText: 'Запись удалена' }).waitFor({ timeout: 4000 });
    await ap.waitForFunction((id) => !document.querySelector(`.admin-entry[data-id="${id}"]`), createdId, { timeout: 4000 });
    const list = await api('/api/admin/manual', adminInit);
    assert(!list.data.entries.some((e) => e.id === createdId), 'запись не удалена на сервере');
  });

  console.log('\n8. Админ-панель: визуальный редактор метрик тренировки из истории');
  await step('админ редактирует трековую тренировку: шаги, дистанция, время, скорость, темп, калории', async () => {
    await ap.locator('.tabbar__btn[data-tab="map"]').click();
    await sleep(300);
    await confirmStart(ap);
    await waitStatus(ap, 'Идёт запись');
    const positions = [];
    for (let i = 1; i <= 5; i++) {
      positions.push({ lat: SITE_CENTER.lat + i * 0.000011, lng: SITE_CENTER.lng + i * 0.000008 });
    }
    await walkGeo(adminApp.context, positions, 300);
    await sleep(400);
    await ap.locator('#btn-stop').click();
    const confirmSheet = ap.locator('.modal-overlay .sheet');
    await confirmSheet.locator('.btn', { hasText: 'Завершить' }).click();
    await ap.waitForFunction(() => document.querySelector('.sheet__title')?.textContent === 'Тренировка завершена', null, { timeout: 6000 });
    await ap.locator('.sheet .btn', { hasText: 'Готово' }).click();
    await waitIdle(ap);
    await sleep(400);

    const before = (await api('/api/workouts', adminInit)).data.workouts.find((w) => w.source === 'track');
    assert(before, 'трековая тренировка админа не найдена на сервере');
    assert(before.has_route === true, 'у тренировки должен быть маршрут');

    await ap.locator('.tabbar__btn[data-tab="history"]').click();
    await ap.locator('.workout-card').first().waitFor({ timeout: 4000 });
    await ap.locator('.workout-card').first().click();
    const detail = ap.locator('.modal-overlay .sheet');
    await detail.waitFor({ timeout: 4000 });
    assert((await detail.locator('.btn', { hasText: 'Редактировать' }).count()) === 1, 'у админа нет кнопки «Редактировать» в карточке');
    await detail.locator('.btn', { hasText: 'Редактировать' }).click();
    await ap.waitForFunction(
      () => [...document.querySelectorAll('.sheet__title')].some((el) => el.textContent === 'Редактировать тренировку'),
      null,
      { timeout: 4000 },
    );
    await sleep(300);

    await ap.locator('#we-steps').fill('555');
    await ap.locator('#we-time').fill('10');
    await ap.locator('#we-dist').fill('1');
    // 1 км за 10 мин → 6 км/ч, темп 10:00
    assert((await ap.locator('#we-speed').inputValue()) === '6', `скорость не рассчиталась: ${await ap.locator('#we-speed').inputValue()}`);
    assert((await ap.locator('#we-pace-min').inputValue()) === '10' && (await ap.locator('#we-pace-sec').inputValue()) === '0', 'темп не рассчитался');
    // скорость 12 км/ч при 10 мин → дистанция 2 км, темп 5:00
    await ap.locator('#we-speed').fill('12');
    assert((await ap.locator('#we-dist').inputValue()) === '2', `дистанция от скорости: ${await ap.locator('#we-dist').inputValue()}`);
    assert((await ap.locator('#we-pace-min').inputValue()) === '5' && (await ap.locator('#we-pace-sec').inputValue()) === '0', 'темп от скорости не пересчитался');
    // темп 6:00 /км → скорость 10 км/ч, дистанция за 10 мин ≈ 1.667 км
    await ap.locator('#we-pace-min').fill('6');
    await ap.locator('#we-pace-sec').fill('0');
    assert((await ap.locator('#we-speed').inputValue()) === '10', `скорость от темпа: ${await ap.locator('#we-speed').inputValue()}`);
    assert((await ap.locator('#we-dist').inputValue()) === '1.667', `дистанция от темпа: ${await ap.locator('#we-dist').inputValue()}`);
    await ap.locator('#we-kcal').fill('123');
    await ap.screenshot({ path: join(SHOTS_DIR, '18-admin-editor.png') });

    await ap.locator('.modal-overlay:has(#workout-editor-form) .sheet__actions .btn', { hasText: 'Сохранить' }).click();
    await ap.locator('.toast', { hasText: 'Тренировка обновлена' }).waitFor({ timeout: 5000 });
    await sleep(600);

    const det = await api(`/api/workouts/${before.id}`, adminInit);
    const w = det.data.workout;
    assert(w.steps === 555 && w.duration_s === 600 && w.distance_m === 1667 && w.calories === 123, `метрики не сохранились: ${JSON.stringify({ steps: w.steps, duration: w.duration_s, dist: w.distance_m, kcal: w.calories })}`);
    assert(Array.isArray(w.route) && w.route.length >= 1, 'маршрут потерялся после редактирования');
    assert(w.source === 'track', 'тип тренировки изменился');
    await ap.waitForFunction(
      () => (document.querySelector('.workout-card')?.textContent || '').replace(/\s+/g, ' ').includes('555'),
      null,
      { timeout: 4000 },
    );
  });

  console.log('\n9. Админ-панель: редактор территории');
  await step('карта территории: 4 вершины и список точек', async () => {
    await ap.locator('.tabbar__btn[data-tab="admin"]').click();
    await ap.locator('#admin-tabs').waitFor({ timeout: 4000 });
    await ap.locator('#admin-tabs [data-admin-tab="territory"]').click();
    await ap.locator('#admin-map.leaflet-container').waitFor({ timeout: 5000 });
    await sleep(700);
    assert((await ap.locator('.vtx-icon').count()) === 4, `ожидалось 4 маркера, получено ${await ap.locator('.vtx-icon').count()}`);
    assert((await ap.locator('.territory-row').count()) === 4, 'в списке должно быть 4 точки');
    await ap.screenshot({ path: join(SHOTS_DIR, '16-admin-territory.png') });
  });

  await step('клик по карте добавляет точку, перетаскивание меняет координаты, удаление убирает', async () => {
    const mapBox = await ap.locator('#admin-map').boundingBox();
    // клик в левом нижнем углу карты (вдали от маркеров и кнопок зума)
    await ap.mouse.click(mapBox.x + 36, mapBox.y + mapBox.height - 40);
    await ap.waitForFunction(() => document.querySelectorAll('.vtx-icon').length === 5, null, { timeout: 3000 });
    assert((await ap.locator('.territory-row').count()) === 5, 'новая точка не попала в список');

    const firstBefore = await ap.locator('.territory-row__coords').first().textContent();
    const marker = ap.locator('.vtx-icon').first();
    const box = await marker.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await ap.mouse.move(cx, cy);
    await ap.mouse.down();
    await ap.mouse.move(cx + 22, cy + 14, { steps: 6 });
    await ap.mouse.up();
    await sleep(400);
    const firstAfter = await ap.locator('.territory-row__coords').first().textContent();
    assert(firstAfter !== firstBefore, `координаты вершины не изменились после перетаскивания (${firstBefore})`);
    assert((await ap.locator('.vtx-icon').count()) === 5, 'количество маркеров изменилось после перетаскивания');

    await ap.locator('.territory-row').last().locator('[data-action="remove"]').click();
    await ap.waitForFunction(() => document.querySelectorAll('.vtx-icon').length === 4, null, { timeout: 3000 });
    assert((await ap.locator('.territory-row').count()) === 4, 'точка не удалилась из списка');
  });

  await step('«По умолчанию» и сохранение границы на сервере', async () => {
    await ap.locator('#terr-default').click();
    await sleep(400);
    assert((await ap.locator('.territory-row__coords').first().textContent()).trim() === '53.679383, 23.847796', 'граница по умолчанию не подставилась');
    await ap.screenshot({ path: join(SHOTS_DIR, '17-admin-territory-edited.png') });
    await ap.locator('#terr-save').click();
    await ap.locator('.toast', { hasText: 'Граница территории обновлена' }).waitFor({ timeout: 4000 });
    const terr = await api('/api/territory', adminInit);
    assert(terr.data.points.length === 4 && terr.data.points[0].lat === 53.679383 && terr.data.points[0].lng === 23.847796, 'граница на сервере не совпала');
  });

  await step('статистика и история у админа открываются без ошибок', async () => {
    await ap.locator('.tabbar__btn[data-tab="stats"]').click();
    await ap.locator('.goal-card').waitFor({ timeout: 4000 });
    await ap.locator('.tabbar__btn[data-tab="history"]').click();
    await ap.locator('.page-header h1', { hasText: 'История' }).waitFor({ timeout: 4000 });
  });

  await step('нет ошибок в консоли и необработанных исключений (админ)', async () => {
    assert(adminApp.errors.length === 0, `ошибки страницы:\n${adminApp.errors.join('\n')}`);
  });

  await adminApp.context.close();
  await browser.close();

  console.log(`\nИтог E2E: ${results.passed} успешно, ${results.failed.length} с ошибками.`);
  if (results.failed.length) {
    for (const f of results.failed) console.log(`\n✗ ${f.name}\n${f.err?.stack || f.err}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('E2E crashed:', err);
  process.exit(1);
});
