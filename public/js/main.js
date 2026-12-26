// Точка входа Mini App: инициализация Telegram, авторизация, вкладки, офлайн-синхронизация.
import {
  apiRequest, flushQueue, readQueue, enqueueWorkout, isNetworkError, saveCache, loadCache,
} from './api.js';
import { Tracker } from './tracker.js';
import { requestMotionPermission } from './steps.js';
import {
  escapeHtml, formatDuration, formatDistance, formatNumber, openSheet, toast, haptic,
  plural, ICONS,
} from './ui.js';
import { initMapView } from './views/map.js';
import { renderHistory } from './views/history.js';
import { renderStats } from './views/stats.js';
import { renderProfile } from './views/profile.js';
import { renderAdmin } from './views/admin.js';

const tg = window.Telegram?.WebApp || null;

const state = {
  user: null,
  isAdmin: false,
  territory: [],
  workouts: [],
  offline: false,
  tab: 'map',
  views: {},
  mapView: null,
};

let tracker = null;
let syncing = false;

// ---------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------

function currentScheme() {
  if (tg?.colorScheme === 'dark' || tg?.colorScheme === 'light') return tg.colorScheme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme() {
  document.documentElement.dataset.theme = currentScheme();
  try { tg?.setHeaderColor?.('bg_color'); } catch { /* ignore */ }
  try { tg?.setBackgroundColor?.('bg_color'); } catch { /* ignore */ }
}

/** В полноэкранном режиме Telegram сверху видны кнопки «Закрыть»/«⋯» — опускаем интерфейс ниже. */
function applyFullscreenState() {
  let fullscreen = false;
  try { fullscreen = !!tg?.isFullscreen; } catch { fullscreen = false; }
  document.documentElement.classList.toggle('tg-fullscreen', fullscreen);
  state.mapView?.refreshInsets?.();
}

function setupTelegram() {
  if (!tg) return;
  try { tg.ready(); } catch { /* ignore */ }
  try { tg.expand(); } catch { /* ignore */ }
  try { tg.disableVerticalSwipes?.(); } catch { /* ignore */ }
  try {
    if (typeof tg.isVersionAtLeast === 'function' && tg.isVersionAtLeast('8.0')) tg.requestFullscreen?.();
  } catch { /* старая версия клиента */ }
  applyTheme();
  applyFullscreenState();
  try { tg.onEvent?.('themeChanged', applyTheme); } catch { /* ignore */ }
  try { tg.onEvent?.('fullscreenChanged', applyFullscreenState); } catch { /* ignore */ }
  try { tg.onEvent?.('contentSafeAreaChanged', () => state.mapView?.refreshInsets?.()); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Данные
// ---------------------------------------------------------------------------

function persistCache() {
  saveCache({
    user: state.user,
    isAdmin: state.isAdmin,
    territory: state.territory,
    workouts: state.workouts,
  });
}

function queueToSummary(w) {
  return {
    id: w.id,
    source: 'track',
    started_at: w.started_at,
    ended_at: w.ended_at,
    manual_date: null,
    duration_s: w.duration_s,
    steps: w.steps,
    distance_m: w.distance_m,
    calories: w.calories,
    steps_estimated: w.steps_estimated ? 1 : 0,
    note: null,
    has_route: Array.isArray(w.route) && w.route.length > 0,
    created_at: w.ended_at,
    updated_at: w.ended_at,
    pending: true,
    route: Array.isArray(w.route) ? w.route : [],
  };
}

function getWorkouts() {
  const serverIds = new Set(state.workouts.map((w) => w.id));
  const pending = readQueue().filter((w) => !serverIds.has(w.id)).map(queueToSummary);
  return [...state.workouts, ...pending];
}

function pendingCount() {
  const serverIds = new Set(state.workouts.map((w) => w.id));
  return readQueue().filter((w) => !serverIds.has(w.id)).length;
}

function netNote() {
  const parts = [];
  if (state.offline) parts.push('Офлайн');
  const pending = pendingCount();
  if (pending > 0) parts.push(`${pending} ${plural(pending, 'запись', 'записи', 'записей')} в очереди`);
  return parts.join(' · ');
}

async function refreshWorkouts() {
  try {
    const res = await apiRequest('/workouts');
    state.workouts = Array.isArray(res.workouts) ? res.workouts : [];
    state.offline = false;
    persistCache();
    state.mapView?.refreshPreview?.();
    return true;
  } catch (err) {
    if (isNetworkError(err) || err?.status === 0) {
      state.offline = true;
      return false;
    }
    throw err;
  }
}

async function saveWorkout(workout) {
  enqueueWorkout(workout);
  updateTabbarBadges();
  try {
    await flushQueue();
  } catch { /* ignore */ }
  const stillPending = readQueue().some((w) => w.id === workout.id);
  if (!stillPending) {
    const ok = await refreshWorkouts().catch(() => false);
    if (!ok && !state.workouts.some((w) => w.id === workout.id)) {
      state.workouts.unshift({
        id: workout.id,
        source: 'track',
        started_at: workout.started_at,
        ended_at: workout.ended_at,
        manual_date: null,
        duration_s: workout.duration_s,
        steps: workout.steps,
        distance_m: workout.distance_m,
        calories: workout.calories,
        steps_estimated: workout.steps_estimated ? 1 : 0,
        note: null,
        has_route: Array.isArray(workout.route) && workout.route.length > 0,
        created_at: workout.ended_at,
        updated_at: workout.ended_at,
      });
    }
  } else if (!navigator.onLine) {
    state.offline = true;
  }
  updateTabbarBadges();
  state.mapView?.refreshPreview?.();
  return { pending: stillPending };
}

async function updateProfile(body) {
  const res = await apiRequest('/profile', { method: 'PUT', body });
  state.user = res.user;
  tracker?.setProfile(state.user);
  persistCache();
  return state.user;
}

function applyTerritory(points) {
  state.territory = (points || []).map((p) => ({ lat: p.lat, lng: p.lng }));
  tracker?.setTerritory(state.territory);
  state.mapView?.setTerritory(state.territory);
  persistCache();
}

let retryTimer = null;
function scheduleSyncRetry(delayMs) {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    backgroundSync();
  }, delayMs);
}

async function backgroundSync() {
  if (syncing || !tracker) return;
  syncing = true;
  let needRetry = false;
  try {
    const wasOffline = state.offline;
    const beforePending = pendingCount();
    let res = { sent: 0, dropped: 0 };
    if (readQueue().length > 0) res = await flushQueue();
    await refreshWorkouts();
    const changed = res.sent > 0 || res.dropped > 0 || beforePending !== pendingCount() || wasOffline !== state.offline;
    if (changed) {
      if (state.tab === 'history') renderHistory(state.views.history, ctx);
      else if (state.tab === 'stats') renderStats(state.views.stats, ctx);
    }
    updateTabbarBadges();
    // Сеть только что появилась, но отправка могла не успеть (например, гонка после reconnect) — повторим.
    needRetry = state.offline || pendingCount() > 0;
  } catch (err) {
    console.warn('backgroundSync failed:', err?.message || err);
    needRetry = true;
  } finally {
    syncing = false;
  }
  if (needRetry) scheduleSyncRetry(state.offline ? 10000 : 2500);
}

// ---------------------------------------------------------------------------
// Вкладки
// ---------------------------------------------------------------------------

const TABS = [
  { id: 'map', label: 'Карта', icon: 'map' },
  { id: 'history', label: 'История', icon: 'history' },
  { id: 'stats', label: 'Статистика', icon: 'stats' },
  { id: 'profile', label: 'Профиль', icon: 'profile' },
];
const ADMIN_TAB = { id: 'admin', label: 'Админ', icon: 'admin' };

function buildTabbar() {
  const bar = document.getElementById('tabbar');
  const tabs = state.isAdmin ? [...TABS, ADMIN_TAB] : TABS;
  bar.innerHTML = tabs.map((t) => `
    <button type="button" class="tabbar__btn" data-tab="${t.id}" aria-label="${t.label}">
      <span class="tabbar__icon">${ICONS[t.icon]}${t.id === 'map' ? '<i class="tabbar__live" id="tab-live" hidden></i>' : ''}</span>
      <span class="tabbar__label">${t.label}</span>
    </button>`).join('');
  bar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) setTab(btn.dataset.tab);
  });
}

function updateTabbar() {
  for (const btn of document.querySelectorAll('.tabbar__btn')) {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }
}

function updateTabbarBadges() {
  const live = document.getElementById('tab-live');
  if (live) live.hidden = !(tracker && tracker.started);
}

function setTab(tab) {
  if (tab === 'admin' && !state.isAdmin) tab = 'map';
  if (!state.views[tab]) tab = 'map';
  state.tab = tab;
  for (const [id, el] of Object.entries(state.views)) el.classList.toggle('active', id === tab);
  updateTabbar();

  if (tab === 'map') {
    state.mapView?.invalidate();
  } else if (tab === 'history') {
    renderHistory(state.views.history, ctx);
    queueMicrotask(backgroundSync);
  } else if (tab === 'stats') {
    renderStats(state.views.stats, ctx);
    queueMicrotask(backgroundSync);
  } else if (tab === 'profile') {
    renderProfile(state.views.profile, ctx);
  } else if (tab === 'admin') {
    renderAdmin(state.views.admin, ctx);
  }
}

// ---------------------------------------------------------------------------
// Контекст для экранов
// ---------------------------------------------------------------------------

const ctx = {
  tg,
  icons: ICONS,
  tracker: null,
  isAdmin: () => state.isAdmin,
  getUser: () => state.user,
  getTerritory: () => state.territory,
  getWorkouts,
  netNote,
  setTab,
  saveWorkout,
  updateProfile,
  applyTerritory,
  refreshWorkouts,
};

// ---------------------------------------------------------------------------
// Восстановление незавершённой тренировки
// ---------------------------------------------------------------------------

function maybeRestoreSession() {
  const saved = Tracker.peekSession();
  if (!saved) return;

  const stepLenM = Math.max(0.3, (Number(state.user?.step_length_cm) || 70) / 100);
  const steps = saved.sensorActive ? (saved.sensorSteps || 0) : Math.round((saved.distanceM || 0) / stepLenM);
  const startedStr = new Date(saved.startedAt).toLocaleString('ru-RU', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });

  const content = `
    <p class="sheet-text">Приложение было закрыто во время тренировки. Можно продолжить её с сохранённого места.</p>
    <div class="stat-grid">
      <div class="stat-tile"><div class="stat-tile__label">Начата</div><div class="stat-tile__value stat-tile__value--sm">${escapeHtml(startedStr)}</div></div>
      <div class="stat-tile"><div class="stat-tile__label">Время</div><div class="stat-tile__value">${escapeHtml(formatDuration((saved.elapsedMs || 0) / 1000))}</div></div>
      <div class="stat-tile"><div class="stat-tile__label">Дистанция</div><div class="stat-tile__value">${escapeHtml(formatDistance(saved.distanceM || 0))}</div></div>
      <div class="stat-tile"><div class="stat-tile__label">Шаги</div><div class="stat-tile__value">${escapeHtml(formatNumber(steps))}${saved.sensorActive ? '' : ' <small>≈</small>'}</div></div>
    </div>
    <p class="hint-text">Пока приложение было закрыто, время и путь не записывались.</p>`;

  openSheet({
    title: 'Найдена незавершённая тренировка',
    content,
    dismissible: false,
    actions: [
      {
        label: 'Удалить',
        kind: 'secondary',
        onClick: (close) => {
          Tracker.discardSession();
          close();
          toast('Незавершённая тренировка удалена', 'info');
        },
      },
      {
        label: 'Восстановить',
        kind: 'primary',
        onClick: (close) => {
          close();
          restoreSavedSession(saved);
        },
      },
    ],
  });
}

function restoreSavedSession(saved) {
  try { tg?.requestFullscreen?.(); } catch { /* ignore */ }
  // Разрешение на датчики движения запрашиваем в контексте клика.
  requestMotionPermission().catch(() => {});
  const ok = tracker.restore(saved);
  if (!ok) {
    toast('Не удалось восстановить тренировку', 'error');
    return;
  }
  try { tg?.enableClosingConfirmation?.(); } catch { /* ignore */ }
  setTab('map');
  updateTabbarBadges();
  toast('Тренировка восстановлена — запись продолжается', 'ok');
  haptic('success');
}

// ---------------------------------------------------------------------------
// Экран ошибки
// ---------------------------------------------------------------------------

function showFatal(message) {
  const boot = document.getElementById('boot');
  if (boot) boot.hidden = true;
  const shell = document.getElementById('shell');
  if (shell) shell.hidden = true;
  const fatal = document.getElementById('fatal');
  if (!fatal) return;
  fatal.hidden = false;
  fatal.innerHTML = '<div class="fatal__icon">📡</div><h1>Не удалось запустить</h1><p></p>';
  fatal.querySelector('p').textContent = message;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn--primary';
  btn.textContent = 'Повторить';
  btn.addEventListener('click', () => window.location.reload());
  fatal.appendChild(btn);
}

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------

async function boot() {
  document.documentElement.dataset.theme = currentScheme();

  if (!tg || !tg.initData) {
    showFatal('Откройте приложение через Telegram-бота: найдите бота и нажмите кнопку «Открыть GPS-трекер».');
    return;
  }

  setupTelegram();

  let data = null;
  try {
    data = await apiRequest('/auth', { method: 'POST' });
    saveCache(data);
    state.offline = false;
  } catch (err) {
    const cache = loadCache();
    if ((err?.status === 0 || isNetworkError(err)) && cache) {
      data = cache;
      state.offline = true;
    } else if (err?.status === 401) {
      showFatal('Не удалось проверить данные Telegram. Закройте приложение и откройте его заново из бота.');
      return;
    } else {
      showFatal(err?.message || 'Ошибка загрузки данных. Попробуйте ещё раз позже.');
      return;
    }
  }

  state.user = data.user;
  state.isAdmin = !!data.isAdmin;
  state.territory = Array.isArray(data.territory) ? data.territory : [];
  state.workouts = Array.isArray(data.workouts) ? data.workouts : [];

  tracker = new Tracker({ profile: state.user, territory: state.territory });
  ctx.tracker = tracker;

  state.views = {
    map: document.getElementById('view-map'),
    history: document.getElementById('view-history'),
    stats: document.getElementById('view-stats'),
    profile: document.getElementById('view-profile'),
    admin: document.getElementById('view-admin'),
  };

  document.getElementById('boot').hidden = true;
  document.getElementById('shell').hidden = false;

  state.mapView = initMapView(state.views.map, ctx);
  buildTabbar();
  tracker.on('state', updateTabbarBadges);

  setTab('map');
  updateTabbarBadges();

  window.addEventListener('online', () => {
    toast('Соединение восстановлено', 'ok', 1800);
    backgroundSync();
  });
  window.addEventListener('offline', () => {
    state.offline = true;
    toast('Нет сети — данные сохраняются на устройстве', 'warn', 3200);
    updateTabbarBadges();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && tracker) backgroundSync();
  });
  setInterval(() => {
    if (pendingCount() > 0 || state.offline) backgroundSync();
  }, 25000);

  if (navigator.onLine) backgroundSync();

  maybeRestoreSession();
}

boot().catch((err) => {
  console.error('Boot failed:', err);
  showFatal('Непредвиденная ошибка при запуске. Попробуйте перезапустить приложение.');
});
