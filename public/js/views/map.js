// Экран 1: карта (спутник/схема), граница территории, HUD и управление тренировкой.
import {
  escapeHtml, formatNumber, formatDuration, formatDurationWords, formatDistance, formatSpeed,
  formatPace, formatCalories, toast, openSheet, confirmDialog, vibrate, haptic, plural,
} from '../ui.js';
import { requestMotionPermission } from '../steps.js';
import { polygonMean } from '../geo.js';
import { buildRouteRuns, ROUTE_CLASS_COLORS, ROUTE_GLOW_COLOR, ROUTE_CLASS_LABELS } from '../route-pace.js';
import { avgSpeedKmh, avgPaceSecPerKm } from '../calc.js';
import { apiRequest } from '../api.js';

// Запасной центр, если территория ещё не загружена (центр полигона по умолчанию).
const DEFAULT_CENTER = [53.67858225, 23.8481875];

const TILE_SATELLITE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const TILE_LABELS =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
const TILE_OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

const STATUS_TEXT = {
  idle: 'Готов к старту',
  searching: 'Поиск GPS…',
  running: 'Идёт запись',
  paused: 'Пауза',
  outside: 'Вне территории — пауза',
};

// Вне территории — оранжевый пунктир (в зачёт не идёт).
const OUTSIDE_STYLE = {
  pane: 'routeOutside',
  color: '#fb923c',
  weight: 3,
  opacity: 0.9,
  dashArray: '3 7',
  lineJoin: 'round',
  lineCap: 'round',
  interactive: false,
  className: 'route-line route-line--outside',
};
// Внутри территории — толстая тёплая линия со свечением, цвет по скорости.
const ROUTE_GLOW_STYLE = {
  pane: 'routeGlow',
  color: ROUTE_GLOW_COLOR,
  weight: 17,
  opacity: 0.32,
  lineJoin: 'round',
  lineCap: 'round',
  interactive: false,
  className: 'route-line route-line--inside route-line--glow',
};
const ROUTE_CORE_STYLE = {
  pane: 'routeCore',
  weight: 6.5,
  opacity: 0.96,
  lineJoin: 'round',
  lineCap: 'round',
  interactive: false,
  className: 'route-line route-line--inside route-line--core',
};

const NOTICE_HTML = `
  <ul class="notice-list">
    <li><b>Приложение не отслеживает в фоне.</b> Когда экран выключен или Mini App свёрнут, GPS-запись останавливается. Держите приложение открытым.</li>
    <li><b>Экран не будет гаснуть</b> во время тренировки — мы запросим блокировку сна (Wake Lock). На некоторых устройствах это недоступно.</li>
    <li><b>Засчитывается только территория стадиона</b> (жёлтая граница + запас GPS 10 м). Вышли за границу — таймер автоматически встаёт на паузу, вернулись — продолжается. Время и путь снаружи не учитываются.</li>
    <li>Точки с <b>погрешностью хуже 25 м</b> и скачки быстрее <b>25 км/ч</b> отбрасываются.</li>
    <li><b>Шаги</b> считаются по акселерометру. Если датчик недоступен, они оцениваются по дистанции и длине шага и помечаются «≈ примерно».</li>
    <li>Прогресс сохраняется каждые 3 секунды — после закрытия тренировку можно восстановить.</li>
  </ul>`;

const TEMPLATE = `
  <div class="map-wrap">
    <div id="leaflet-map" class="leaflet-map"></div>

    <div class="hud" id="hud">
      <div class="hud-top">
        <span class="status-chip" id="status-chip" data-status="idle"><i class="dot"></i><span id="status-text">Готов к старту</span></span>
        <span class="hud-badges">
          <span class="badge badge-est" id="est-badge" hidden>≈ примерно</span>
          <span class="badge" id="gps-badge">GPS</span>
        </span>
      </div>
      <div class="hud-main">
        <div class="hud-cell hud-cell--big"><span class="hud-label">Шаги</span><span class="hud-value" id="hud-steps">0</span></div>
        <div class="hud-cell"><span class="hud-label">Время</span><span class="hud-value" id="hud-time">00:00</span></div>
        <div class="hud-cell"><span class="hud-label">Дистанция</span><span class="hud-value" id="hud-dist">0 м</span></div>
      </div>
      <div class="hud-sub">
        <div><span>Скорость</span><b id="hud-speed">0,0 км/ч</b></div>
        <div><span>Темп</span><b id="hud-pace">—</b></div>
        <div><span>Калории</span><b id="hud-kcal">0 ккал</b></div>
      </div>
    </div>

    <div class="zone-banner" id="zone-banner" hidden>⚠ Вы вне территории — отсчёт на паузе. Вернитесь в зону.</div>
    <div class="gps-warning" id="gps-warning" hidden></div>

    <div class="route-legend" id="route-legend" hidden aria-label="Цвет линии маршрута зависит от скорости">
      <span class="route-legend__title">Темп линии</span>
      <span class="route-legend__item"><i style="background:${ROUTE_CLASS_COLORS[0]}"></i>${ROUTE_CLASS_LABELS[0]}</span>
      <span class="route-legend__item"><i style="background:${ROUTE_CLASS_COLORS[1]}"></i>${ROUTE_CLASS_LABELS[1]}</span>
      <span class="route-legend__item"><i style="background:${ROUTE_CLASS_COLORS[2]}"></i>${ROUTE_CLASS_LABELS[2]}</span>
      <span class="route-legend__unit">км/ч</span>
    </div>

    <div class="map-fabs">
      <button type="button" class="fab is-active" id="fab-locate" aria-label="Центрировать на мне" title="Центрировать на мне"></button>
      <button type="button" class="fab" id="fab-layers" aria-label="Переключить слой карты" aria-pressed="false" title="Спутник / схема"></button>
    </div>

    <div class="controls">
      <button type="button" class="btn-track btn-start" id="btn-start">Старт</button>
      <button type="button" class="btn-track btn-pause" id="btn-pause" hidden>Пауза</button>
      <button type="button" class="btn-track btn-stop" id="btn-stop" hidden>Стоп</button>
    </div>
  </div>`;

function pluralSteps(n) {
  return plural(n, 'шаг', 'шага', 'шагов');
}

export function initMapView(container, ctx) {
  const L = window.L;
  const tracker = ctx.tracker;
  container.innerHTML = TEMPLATE;

  const $ = (sel) => container.querySelector(sel);
  const refs = {
    mapEl: $('#leaflet-map'),
    hud: $('#hud'),
    statusChip: $('#status-chip'),
    statusText: $('#status-text'),
    estBadge: $('#est-badge'),
    gpsBadge: $('#gps-badge'),
    steps: $('#hud-steps'),
    time: $('#hud-time'),
    dist: $('#hud-dist'),
    speed: $('#hud-speed'),
    pace: $('#hud-pace'),
    kcal: $('#hud-kcal'),
    zoneBanner: $('#zone-banner'),
    gpsWarning: $('#gps-warning'),
    routeLegend: $('#route-legend'),
    fabLocate: $('#fab-locate'),
    fabLayers: $('#fab-layers'),
    btnStart: $('#btn-start'),
    btnPause: $('#btn-pause'),
    btnStop: $('#btn-stop'),
  };
  refs.fabLocate.innerHTML = ctx.icons.locate;
  refs.fabLayers.innerHTML = ctx.icons.layers;

  // ------------------------------------------------------------------ карта

  const territoryCenter = (points) => {
    if (Array.isArray(points) && points.length >= 3) {
      const mean = polygonMean(points);
      return [mean.lat, mean.lng];
    }
    return DEFAULT_CENTER;
  };
  const initialCenter = territoryCenter(ctx.getTerritory());

  const map = L.map(refs.mapEl, {
    zoomControl: false,
    attributionControl: false,
    minZoom: 14,
    maxZoom: 20,
    zoomSnap: 0.25,
    zoomDelta: 0.5,
  });
  map.setView(initialCenter, 17);

  // Атрибуция — в левом нижнем углу, над панелью кнопок «Старт/Пауза/Стоп»
  L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);

  const labelsPane = map.createPane('labels');
  labelsPane.style.zIndex = '350';
  labelsPane.style.pointerEvents = 'none';
  labelsPane.style.opacity = '0.9';

  const satelliteLayer = L.tileLayer(TILE_SATELLITE, {
    maxZoom: 20,
    maxNativeZoom: 19,
    attribution: 'Спутник: Esri, Maxar, Earthstar Geographics',
  }).addTo(map);
  const labelsLayer = L.tileLayer(TILE_LABELS, {
    pane: 'labels',
    maxZoom: 20,
    maxNativeZoom: 19,
    attribution: '© Esri, HERE, Garmin, OpenStreetMap',
  }).addTo(map);
  const osmLayer = L.tileLayer(TILE_OSM, {
    maxZoom: 20,
    maxNativeZoom: 19,
    attribution: '© OpenStreetMap contributors',
  });

  // ------------------------------------------------------------------ территория

  let territoryPoints = ctx.getTerritory().map((p) => ({ lat: p.lat, lng: p.lng }));
  const territoryLayer = L.polygon(
    territoryPoints.map((p) => [p.lat, p.lng]),
    {
      color: '#fbbf24',
      weight: 2.5,
      opacity: 0.95,
      fillColor: '#fbbf24',
      fillOpacity: 0.07,
      dashArray: '6 7',
      lineJoin: 'round',
      interactive: false,
    },
  ).addTo(map);

  let pendingFit = false;
  // В полноэкранном режиме HUD опущен на 56px ниже — на столько же сдвигаем и отступ карты (fallback).
  const fullscreenExtraTop = () => (document.documentElement.classList.contains('tg-fullscreen') ? 56 : 0);

  // Отступ сверху = фактическая нижняя граница HUD (учитывает safe-area, кнопки Telegram и т.п.).
  function topPaddingPx() {
    const hudRect = refs.hud.getBoundingClientRect();
    const mapRect = refs.mapEl.getBoundingClientRect();
    if (hudRect.height > 0 && mapRect.height > 0) {
      return Math.max(178, Math.ceil(hudRect.bottom - mapRect.top) + 18);
    }
    return 178 + fullscreenExtraTop();
  }

  // Вписываем территорию в видимую область между HUD и кнопками управления.
  function fitTerritory(animate = false) {
    if (territoryPoints.length < 3) {
      map.setView(territoryCenter(territoryPoints), 17, { animate });
      return;
    }
    const bounds = L.latLngBounds(territoryPoints.map((p) => [p.lat, p.lng]));
    map.fitBounds(bounds, {
      paddingTopLeft: [28, topPaddingPx()],
      paddingBottomRight: [28, 112],
      maxZoom: 18,
      animate,
    });
  }

  function setTerritory(points) {
    territoryPoints = (points || []).map((p) => ({ lat: p.lat, lng: p.lng }));
    territoryLayer.setLatLngs(territoryPoints.map((p) => [p.lat, p.lng]));
    if (tracker.started) return;
    if (refs.mapEl.offsetParent !== null) {
      fitTerritory(true);
      follow = true;
      updateLocateFab();
    } else {
      pendingFit = true;
    }
  }

  // ------------------------------------------------------------------ маршрут

  // Отдельные панели: снаружи (пунктир) → свечение → цветная линия → маркер.
  const outsidePane = map.createPane('routeOutside');
  outsidePane.style.zIndex = '405';
  outsidePane.style.pointerEvents = 'none';
  const glowPane = map.createPane('routeGlow');
  glowPane.style.zIndex = '410';
  glowPane.style.pointerEvents = 'none';
  const corePane = map.createPane('routeCore');
  corePane.style.zIndex = '420';
  corePane.style.pointerEvents = 'none';

  const outsideStore = [];
  const insideSegState = [];

  function syncOutsideSegments(segments) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      let item = outsideStore[i];
      if (!item) {
        item = outsideStore[i] = { poly: L.polyline([], OUTSIDE_STYLE).addTo(map), count: 0 };
      }
      if (!seg || seg.length === 0) continue;
      if (item.count === 0 || seg.length < item.count) {
        item.poly.setLatLngs(seg.map((p) => [p[0], p[1]]));
      } else if (seg.length > item.count) {
        for (let k = item.count; k < seg.length; k++) item.poly.addLatLng([seg[k][0], seg[k][1]]);
      } else {
        continue;
      }
      item.count = seg.length;
    }
    while (outsideStore.length > segments.length) {
      const item = outsideStore.pop();
      map.removeLayer(item.poly);
    }
  }

  function removeInsideState(state) {
    for (const poly of state.layers) map.removeLayer(poly);
  }

  /**
   * Внутренние сегменты рисуются как в трекерах: широкое тёплое свечение +
   * цветная линия, разбитая на участки по скорости (жёлтый → оранжевый → красный).
   */
  function syncInsideSegments(segments) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      let state = insideSegState[i];
      if (!state) state = insideSegState[i] = { seg: null, count: -1, layers: [] };
      if (state.seg === seg && state.count === seg.length) continue;

      removeInsideState(state);
      state.layers = [];

      const runs = buildRouteRuns(seg);
      // Сначала все линии свечения, затем все цветные линии — свечение не перекрывает ядро.
      for (const run of runs) {
        state.layers.push(L.polyline(run.pts, ROUTE_GLOW_STYLE).addTo(map));
      }
      for (const run of runs) {
        state.layers.push(
          L.polyline(run.pts, { ...ROUTE_CORE_STYLE, color: ROUTE_CLASS_COLORS[run.cls] }).addTo(map),
        );
      }
      state.seg = seg;
      state.count = seg.length;
    }
    while (insideSegState.length > segments.length) {
      removeInsideState(insideSegState.pop());
    }
  }

  // Когда тренировка не идёт, на карте показываем маршрут последней тренировки (включая круги ручных записей).
  function routeView() {
    if (!tracker.started && preview) {
      const segs = Array.isArray(preview.route)
        ? preview.route.filter((s) => Array.isArray(s) && s.length > 0)
        : [];
      return { inside: segs, outside: [], hasInside: segs.some((s) => s.length >= 2) };
    }
    return {
      inside: tracker.routeSegments,
      outside: tracker.outsideSegments,
      hasInside: tracker.routeSegments.some((seg) => Array.isArray(seg) && seg.length >= 2),
    };
  }

  function syncRoute() {
    const view = routeView();
    syncInsideSegments(view.inside);
    syncOutsideSegments(view.outside);
    refs.routeLegend.hidden = !view.hasInside;
  }

  // ------------------------------------------------------------------ предпросмотр последней тренировки

  let preview = null; // { id, stamp, workout, route }
  let previewToken = 0;

  function workoutRecency(w) {
    if (w.source === 'manual' && w.manual_date) return Date.parse(`${w.manual_date}T12:00:00`) || 0;
    const t = Date.parse(w.started_at);
    return Number.isFinite(t) ? t : 0;
  }

  async function refreshPreview() {
    const token = ++previewToken;
    if (tracker.started) {
      if (preview) {
        preview = null;
        updateHud();
        syncRoute();
      }
      return;
    }
    const list = ctx.getWorkouts().slice().sort((a, b) => workoutRecency(b) - workoutRecency(a));
    const latest = list[0];
    if (!latest) {
      if (preview) {
        preview = null;
        updateHud();
        syncRoute();
      }
      return;
    }
    const stamp = [
      latest.updated_at || latest.created_at || '',
      latest.steps, latest.distance_m, latest.duration_s, latest.calories,
      latest.manual_date || '', latest.has_route ? 1 : 0,
    ].join(':');
    if (!preview || preview.id !== latest.id || preview.stamp !== stamp) {
      let workout = latest;
      let route = Array.isArray(latest.route) ? latest.route : null;
      if (!route && !latest.pending && (latest.has_route || latest.source === 'manual')) {
        try {
          const res = await apiRequest(`/workouts/${encodeURIComponent(latest.id)}`);
          if (token !== previewToken) return;
          workout = res.workout || latest;
          route = Array.isArray(workout.route) ? workout.route : [];
        } catch {
          route = null;
        }
      }
      if (token !== previewToken) return;
      preview = { id: latest.id, stamp, workout, route };
    }
    updateHud();
    syncRoute();
  }

  // ------------------------------------------------------------------ маркер позиции

  const posIcon = L.divIcon({
    className: 'pos-icon',
    html: '<div class="pos-dot"><span class="pos-pulse"></span></div>',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
  const posMarker = L.marker(initialCenter, { icon: posIcon, zIndexOffset: 1000, interactive: false, keyboard: false });
  let posMarkerAdded = false;
  const accuracyCircle = L.circle(initialCenter, {
    radius: 0,
    color: '#38bdf8',
    weight: 1,
    opacity: 0.6,
    fillColor: '#38bdf8',
    fillOpacity: 0.12,
    interactive: false,
  });
  let accuracyAdded = false;

  let follow = true;
  let satelliteOn = true;
  let lastGeoError = '';

  function onPosition({ lat, lng, accuracy, inside }) {
    const ll = [lat, lng];
    posMarker.setLatLng(ll);
    if (!posMarkerAdded) {
      posMarker.addTo(map);
      posMarkerAdded = true;
    }
    if (Number.isFinite(accuracy)) {
      accuracyCircle.setLatLng(ll).setRadius(Math.max(1, accuracy));
      if (!accuracyAdded) {
        accuracyCircle.addTo(map);
        accuracyAdded = true;
      }
    }
    posMarker.getElement()?.classList.toggle('pos-icon--outside', !inside);
    if (follow) map.panTo(ll, { animate: true, duration: 0.35 });
  }

  map.on('dragstart', () => {
    if (follow) {
      follow = false;
      updateLocateFab();
    }
  });

  function updateLocateFab() {
    refs.fabLocate.classList.toggle('is-active', follow);
  }

  refs.fabLocate.addEventListener('click', () => {
    follow = true;
    updateLocateFab();
    map.invalidateSize();
    const p = tracker.lastPoint;
    if (p) map.setView([p.lat, p.lng], Math.max(map.getZoom(), 18), { animate: true });
    else if (territoryPoints.length >= 3) fitTerritory(true);
    else map.setView(initialCenter, 17, { animate: true });
  });

  function applyLayer() {
    if (satelliteOn) {
      if (!map.hasLayer(satelliteLayer)) satelliteLayer.addTo(map);
      if (!map.hasLayer(labelsLayer)) labelsLayer.addTo(map);
      if (map.hasLayer(osmLayer)) map.removeLayer(osmLayer);
    } else {
      if (map.hasLayer(satelliteLayer)) map.removeLayer(satelliteLayer);
      if (map.hasLayer(labelsLayer)) map.removeLayer(labelsLayer);
      if (!map.hasLayer(osmLayer)) osmLayer.addTo(map);
    }
    refs.fabLayers.classList.toggle('is-active', !satelliteOn);
    refs.fabLayers.setAttribute('aria-pressed', String(!satelliteOn));
  }

  refs.fabLayers.addEventListener('click', () => {
    satelliteOn = !satelliteOn;
    applyLayer();
    toast(satelliteOn ? 'Слой: спутник' : 'Слой: схема', 'info', 1400);
  });

  // ------------------------------------------------------------------ HUD и кнопки

  function gpsBadgeText() {
    const t = tracker;
    if (!t.started) return 'GPS';
    if (t.gpsState === 'ok' && Number.isFinite(t.lastAccuracy)) return `±${Math.round(t.lastAccuracy)} м`;
    if (t.gpsState === 'weak') return 'Слабый GPS';
    if (t.gpsState === 'error') return 'Нет GPS';
    return 'Поиск GPS';
  }

  function updateControls() {
    const status = tracker.status;
    const idle = status === 'idle';
    refs.btnStart.hidden = !idle;
    refs.btnPause.hidden = idle;
    refs.btnStop.hidden = idle;
    if (!idle) {
      const paused = tracker.userPaused;
      refs.btnPause.textContent = paused ? '▶ Продолжить' : '❚❚ Пауза';
      refs.btnPause.classList.toggle('is-resume', paused);
    }
  }

  function updateHud() {
    const t = tracker;
    const idle = t.status === 'idle';
    const pv = idle && preview ? preview.workout : null;

    // До старта (или после остановки) HUD показывает последнюю тренировку, если она есть.
    let stepsValue;
    let timeMs;
    let distanceM;
    let speedKmhValue;
    let paceSec;
    let caloriesValue;
    if (pv) {
      const durS = Math.max(0, Number(pv.duration_s) || 0);
      stepsValue = Number(pv.steps) || 0;
      timeMs = durS * 1000;
      distanceM = Number(pv.distance_m) || 0;
      speedKmhValue = avgSpeedKmh(distanceM, durS);
      paceSec = avgPaceSecPerKm(distanceM, durS);
      caloriesValue = Number(pv.calories) || 0;
    } else {
      stepsValue = t.steps;
      timeMs = t.elapsedMs;
      distanceM = t.distanceM;
      speedKmhValue = t.isActive ? t.currentSpeedKmh : 0;
      paceSec = t.paceSecPerKm;
      caloriesValue = t.calories;
    }

    refs.steps.textContent = formatNumber(Math.round(stepsValue));
    refs.time.textContent = formatDuration(timeMs / 1000);
    refs.dist.textContent = formatDistance(distanceM);
    refs.speed.textContent = formatSpeed(speedKmhValue);
    refs.pace.textContent = formatPace(paceSec);
    refs.kcal.textContent = formatCalories(caloriesValue);

    const estimated = !pv && t.started && t.stepsEstimated;
    refs.estBadge.hidden = !estimated;

    const status = t.status;
    const runningWeak = status === 'running' && t.gpsState === 'weak';
    let statusLabel = STATUS_TEXT[status];
    if (pv) statusLabel = 'Последняя тренировка';
    refs.statusText.textContent = runningWeak ? 'Слабый сигнал GPS' : statusLabel;
    refs.statusChip.dataset.status = status;
    refs.zoneBanner.hidden = status !== 'outside';
    refs.gpsBadge.textContent = gpsBadgeText();

    let warn = '';
    if (t.started) {
      if (t.gpsState === 'error') warn = lastGeoError || 'Ошибка геолокации';
      else if (t.gpsState === 'weak' && Number.isFinite(t.lastAccuracy)) {
        warn = `Слабый сигнал GPS (точность ±${Math.round(t.lastAccuracy)} м) — точки не засчитываются`;
      }
    }
    refs.gpsWarning.hidden = !warn;
    refs.gpsWarning.textContent = warn;
    updateControls();
  }

  async function beginWorkout() {
    try { ctx.tg?.requestFullscreen?.(); } catch { /* старая версия клиента */ }
    try { ctx.tg?.disableVerticalSwipes?.(); } catch { /* ignore */ }
    // Первый await — запрос разрешения на датчики движения ещё в контексте жеста пользователя.
    await requestMotionPermission();
    follow = true;
    updateLocateFab();
    lastGeoError = '';
    map.invalidateSize();
    await tracker.start();
    try { ctx.tg?.enableClosingConfirmation?.(); } catch { /* ignore */ }
    haptic('success');
  }

  function summaryHtml(w, pending) {
    const pace = w.distance_m > 15 ? formatPace(w.duration_s / (w.distance_m / 1000)) : '—';
    return `
      <div class="summary-hero">
        <div class="summary-hero__value">${escapeHtml(formatNumber(w.steps))}</div>
        <div class="summary-hero__label">${w.steps_estimated ? 'шагов (примерно)' : pluralSteps(w.steps)}</div>
      </div>
      <div class="stat-grid">
        <div class="stat-tile"><div class="stat-tile__label">Дистанция</div><div class="stat-tile__value">${escapeHtml(formatDistance(w.distance_m))}</div></div>
        <div class="stat-tile"><div class="stat-tile__label">Время</div><div class="stat-tile__value">${escapeHtml(formatDurationWords(w.duration_s))}</div></div>
        <div class="stat-tile"><div class="stat-tile__label">Темп</div><div class="stat-tile__value">${escapeHtml(pace)}</div></div>
        <div class="stat-tile"><div class="stat-tile__label">Калории</div><div class="stat-tile__value">${escapeHtml(formatCalories(w.calories))}</div></div>
      </div>
      <div class="save-state ${pending ? 'is-pending' : 'is-ok'}">${
        pending
          ? 'Нет сети — тренировка сохранена на устройстве и отправится автоматически, когда появится интернет.'
          : '✓ Тренировка сохранена'
      }</div>`;
  }

  async function finishWorkout() {
    const workout = tracker.stop();
    try { ctx.tg?.disableClosingConfirmation?.(); } catch { /* ignore */ }
    follow = true;
    updateLocateFab();
    if (!workout) {
      toast('Тренировка слишком короткая — запись не сохранена', 'info');
      updateHud();
      return;
    }
    haptic('success');
    let pending = true;
    try {
      const res = await ctx.saveWorkout(workout);
      pending = !!res?.pending;
    } catch (err) {
      console.error('Save workout failed:', err);
      pending = true;
    }
    openSheet({
      title: 'Тренировка завершена',
      content: summaryHtml(workout, pending),
      dismissible: true,
      actions: [{ label: 'Готово', kind: 'primary', onClick: (close) => close() }],
    });
    updateHud();
  }

  // ------------------------------------------------------------------ обработчики кнопок

  refs.btnStart.addEventListener('click', () => {
    openSheet({
      title: 'Важно перед стартом',
      content: NOTICE_HTML,
      dismissible: true,
      actions: [
        { label: 'Отмена', kind: 'secondary', onClick: (close) => close() },
        {
          label: 'Понятно, старт',
          kind: 'primary',
          onClick: (close) => {
            close();
            beginWorkout();
          },
        },
      ],
    });
  });

  refs.btnPause.addEventListener('click', () => {
    if (tracker.userPaused) {
      tracker.resume();
      haptic('success');
    } else {
      tracker.pause();
      vibrate(20);
    }
    updateHud();
  });

  refs.btnStop.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Завершить тренировку?',
      message: 'Тренировка будет сохранена в истории. Если вы ещё не прошли ни одного метра, запись не создастся.',
      confirmLabel: 'Завершить',
      cancelLabel: 'Продолжить',
      danger: true,
    });
    if (ok) await finishWorkout();
  });

  // ------------------------------------------------------------------ события трекера

  tracker.on('tick', updateHud);
  tracker.on('state', () => {
    if (tracker.status === 'searching') lastGeoError = '';
    if (tracker.status === 'idle') refreshPreview();
    else if (preview) preview = null;
    updateHud();
    syncRoute();
  });
  tracker.on('update', () => {
    updateHud();
    syncRoute();
  });
  tracker.on('position', onPosition);
  tracker.on('sensor', () => updateHud());
  tracker.on('gps-error', ({ message }) => {
    lastGeoError = message || 'Ошибка геолокации';
    updateHud();
  });

  tracker.on('zone', ({ inside, initial, paused }) => {
    if (paused) return;
    if (initial) {
      if (!inside) {
        toast('Вы вне территории стадиона — отсчёт на паузе', 'warn', 3400);
        vibrate([80, 50, 80]);
        haptic('warning');
      }
      return;
    }
    if (inside) {
      toast('Вы вернулись на территорию — отсчёт продолжен', 'ok', 2600);
      vibrate([30, 40, 30]);
      haptic('success');
    } else {
      toast('Вы вышли за территорию — отсчёт на паузе', 'warn', 3400);
      vibrate([120, 60, 120]);
      haptic('warning');
    }
  });

  updateHud();
  syncRoute();
  fitTerritory(false);
  refreshPreview();

  return {
    setTerritory,
    refreshPreview,
    invalidate: () => {
      map.invalidateSize();
      if (pendingFit) {
        pendingFit = false;
        if (!tracker.started) fitTerritory(false);
      }
      refreshPreview();
    },
    refreshInsets: () => {
      if (!tracker.started) fitTerritory(true);
    },
    getMap: () => map,
  };
}

/** Мини-карта для истории: территория и маршрут в том же стиле (свечение + цвет по скорости). */
export function initStaticMap(el, { territory = [], route = [], center = null, zoom = 17, interactive = false, showTerritory = true } = {}) {
  const L = window.L;
  const map = L.map(el, {
    zoomControl: false,
    attributionControl: false,
    dragging: interactive,
    touchZoom: interactive,
    scrollWheelZoom: interactive,
    doubleClickZoom: interactive,
    boxZoom: false,
    keyboard: false,
    tap: interactive,
    // Мини-карта живёт внутри шторки, которую могут закрыть в любой момент — без анимаций,
    // чтобы отложенные кадры анимации не сработали после map.remove().
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  });
  let initialCenter = center;
  if (!initialCenter && territory.length >= 3) {
    const mean = polygonMean(territory);
    initialCenter = [mean.lat, mean.lng];
  }
  map.setView(initialCenter || DEFAULT_CENTER, zoom);

  L.tileLayer(TILE_SATELLITE, { maxZoom: 20, maxNativeZoom: 19 }).addTo(map);
  const labelsPane = map.createPane('labels');
  labelsPane.style.zIndex = '350';
  labelsPane.style.pointerEvents = 'none';
  labelsPane.style.opacity = '0.9';
  L.tileLayer(TILE_LABELS, { pane: 'labels', maxZoom: 20, maxNativeZoom: 19 }).addTo(map);

  const glowPane = map.createPane('routeGlow');
  glowPane.style.zIndex = '410';
  glowPane.style.pointerEvents = 'none';
  const corePane = map.createPane('routeCore');
  corePane.style.zIndex = '420';
  corePane.style.pointerEvents = 'none';

  if (showTerritory && territory.length >= 3) {
    L.polygon(territory.map((p) => [p.lat, p.lng]), {
      color: '#fbbf24',
      weight: 2,
      opacity: 0.9,
      fillColor: '#fbbf24',
      fillOpacity: 0.06,
      dashArray: '5 6',
      interactive: false,
    }).addTo(map);
  }

  const boundsPoints = [];
  for (const seg of route || []) {
    if (!Array.isArray(seg) || seg.length === 0) continue;
    for (const p of seg) boundsPoints.push([p[0], p[1]]);
    const runs = buildRouteRuns(seg);
    for (const run of runs) {
      L.polyline(run.pts, {
        pane: 'routeGlow',
        color: ROUTE_GLOW_COLOR,
        weight: 14,
        opacity: 0.32,
        lineJoin: 'round',
        lineCap: 'round',
        interactive: false,
        className: 'route-line route-line--inside route-line--glow',
      }).addTo(map);
    }
    for (const run of runs) {
      L.polyline(run.pts, {
        pane: 'routeCore',
        color: ROUTE_CLASS_COLORS[run.cls],
        weight: 5.5,
        opacity: 0.96,
        lineJoin: 'round',
        lineCap: 'round',
        interactive: false,
        className: 'route-line route-line--inside route-line--core',
      }).addTo(map);
    }
  }
  if (boundsPoints.length >= 2) {
    try {
      map.fitBounds(L.latLngBounds(boundsPoints), { padding: [26, 26], maxZoom: 19, animate: false });
    } catch { /* ignore */ }
  }
  // Если шторку закрыли раньше, чем сработал таймер, карта уже удалена — не трогаем её.
  const invalidateTimer = setTimeout(() => {
    try {
      if (map.getContainer()?.isConnected) map.invalidateSize();
    } catch { /* ignore */ }
  }, 60);
  map.once('unload', () => clearTimeout(invalidateTimer));
  return map;
}
