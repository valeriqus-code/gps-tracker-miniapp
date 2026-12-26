// Экран администратора: ручные записи (только себе) и редактор границы территории.
// Доступ проверяется на сервере (роль admin по Telegram ID из секрета ADMIN_IDS, иначе 403).
import { apiRequest } from '../api.js';
import {
  escapeHtml, formatNumber, formatDistance, formatDurationWords, formatDateLabel,
  formatSpeed, toast, confirmDialog, haptic, ICONS,
} from '../ui.js';
import { polygonAreaM2 } from '../geo.js';
import { localDateKey, avgSpeedKmh } from '../calc.js';
import { MetricsForm } from '../metrics-form.js';

const TILE_SATELLITE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const TILE_LABELS =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
const DEFAULT_CENTER = [53.67858225, 23.8481875];

// Актуальная граница территории (та, что выставлена в админ-панели).
const DEFAULT_TERRITORY = [
  { lat: 53.679383, lng: 23.847796 },
  { lat: 53.677932, lng: 23.847238 },
  { lat: 53.677775, lng: 23.848629 },
  { lat: 53.679239, lng: 23.849087 },
];

const round6 = (v) => Math.round(v * 1e6) / 1e6;

let cleanup = null;

function runCleanup() {
  if (!cleanup) return;
  try {
    cleanup();
  } catch { /* ignore */ }
  cleanup = null;
}

export function renderAdmin(container, ctx) {
  runCleanup();

  const state = { tab: 'manual', editing: null, entries: [] };
  const note = ctx.netNote();

  container.innerHTML = `
    <header class="page-header">
      <h1>Админ-панель</h1>
      ${note ? `<span class="header-note">${escapeHtml(note)}</span>` : ''}
    </header>
    <div class="page-body">
      <div class="segmented" id="admin-tabs" role="tablist" aria-label="Раздел админ-панели">
        <button type="button" role="tab" class="segmented__btn is-active" data-admin-tab="manual" aria-selected="true">Ручные записи</button>
        <button type="button" role="tab" class="segmented__btn" data-admin-tab="territory" aria-selected="false">Территория</button>
      </div>
      <div id="admin-body"></div>
    </div>`;

  const tabsEl = container.querySelector('#admin-tabs');
  const bodyEl = container.querySelector('#admin-body');

  tabsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-admin-tab]');
    if (!btn || btn.dataset.adminTab === state.tab) return;
    state.tab = btn.dataset.adminTab;
    for (const b of tabsEl.querySelectorAll('.segmented__btn')) {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    }
    runCleanup();
    if (state.tab === 'manual') renderManual();
    else renderTerritory();
  });

  // ------------------------------------------------------------------ ручные записи

  function renderManual() {
    runCleanup();
    const todayKey = localDateKey(new Date());
    bodyEl.innerHTML = `
      <section class="card admin-section">
        <h2 class="card-title">Добавить / изменить запись</h2>
        <p class="hint-text">Ручные записи добавляются только для вашего аккаунта, входят в общую статистику и помечаются «вручную».</p>
        <form id="manual-form" class="form" novalidate>
          <div class="field">
            <label for="mf-date">Дата</label>
            <div class="input-wrap"><input id="mf-date" type="date" required value="${todayKey}"></div>
          </div>
          <div class="metrics-editor">
            <div class="field-row field-row--2">
              <div class="field">
                <label for="mf-steps">Шаги</label>
                <div class="input-wrap"><input id="mf-steps" data-metric="steps" type="text" inputmode="numeric" autocomplete="off" placeholder="0"></div>
              </div>
              <div class="field">
                <label for="mf-dist">Дистанция</label>
                <div class="input-wrap"><input id="mf-dist" data-metric="distKm" type="text" inputmode="decimal" autocomplete="off" placeholder="0"><span class="unit">км</span></div>
              </div>
            </div>
            <div class="field-row field-row--2">
              <div class="field">
                <label for="mf-time">Время</label>
                <div class="input-wrap"><input id="mf-time" data-metric="timeMin" type="text" inputmode="decimal" autocomplete="off" placeholder="0"><span class="unit">мин</span></div>
                <div class="field__hint" data-metric-hint="time"></div>
              </div>
              <div class="field">
                <label for="mf-speed">Скорость</label>
                <div class="input-wrap"><input id="mf-speed" data-metric="speed" type="text" inputmode="decimal" autocomplete="off" placeholder="0"><span class="unit">км/ч</span></div>
              </div>
            </div>
            <div class="field-row field-row--2">
              <div class="field">
                <label for="mf-pace-min">Темп</label>
                <div class="input-wrap input-wrap--split">
                  <input id="mf-pace-min" data-metric="paceMin" type="text" inputmode="numeric" autocomplete="off" placeholder="0" aria-label="Минуты на километр">
                  <span class="pace-sep">:</span>
                  <input id="mf-pace-sec" data-metric="paceSec" type="text" inputmode="numeric" autocomplete="off" placeholder="00" aria-label="Секунды на километр">
                  <span class="unit">/км</span>
                </div>
              </div>
              <div class="field">
                <label for="mf-kcal">Калории</label>
                <div class="input-wrap"><input id="mf-kcal" data-metric="kcal" type="text" inputmode="numeric" autocomplete="off" placeholder="авто"><span class="unit">ккал</span></div>
              </div>
            </div>
          </div>
          <p class="editor-hint">Дистанция, время, скорость и темп связаны и пересчитываются автоматически. Калории считаются сами, пока вы не введёте своё значение.</p>
          <div class="field">
            <label for="mf-note">Заметка <span class="field__optional">(необязательно)</span></label>
            <div class="input-wrap"><input id="mf-note" type="text" maxlength="200" placeholder="Например, разминка"></div>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn--primary" id="mf-submit">Добавить запись</button>
            <button type="button" class="btn btn--secondary" id="mf-cancel" hidden>Отмена</button>
          </div>
        </form>
      </section>
      <section class="section">
        <h2 class="section-title">Мои ручные записи</h2>
        <div id="manual-list"><div class="loading-inline">Загрузка…</div></div>
      </section>`;

    const form = bodyEl.querySelector('#manual-form');
    const dateInput = bodyEl.querySelector('#mf-date');
    const noteInput = bodyEl.querySelector('#mf-note');
    const submitBtn = bodyEl.querySelector('#mf-submit');
    const cancelBtn = bodyEl.querySelector('#mf-cancel');
    const listEl = bodyEl.querySelector('#manual-list');
    const metrics = new MetricsForm(form, { weightKg: Number(ctx.getUser()?.weight_kg) || 70 });

    const resetForm = () => {
      state.editing = null;
      form.reset();
      dateInput.value = localDateKey(new Date());
      metrics.setValues({ steps: 0, distance_m: 0, duration_s: 0, calories: null, caloriesLocked: false });
      submitBtn.textContent = 'Добавить запись';
      cancelBtn.hidden = true;
    };

    const fillForm = (entry) => {
      state.editing = entry;
      dateInput.value = entry.manual_date;
      metrics.setValues({
        steps: entry.steps,
        distance_m: entry.distance_m,
        duration_s: entry.duration_s,
        calories: entry.calories,
        caloriesLocked: true,
      });
      noteInput.value = entry.note || '';
      submitBtn.textContent = 'Сохранить изменения';
      cancelBtn.hidden = false;
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    cancelBtn.addEventListener('click', () => resetForm());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const date = dateInput.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        toast('Укажите корректную дату', 'warn');
        return;
      }
      const values = metrics.getValues();

      if (!Number.isInteger(values.steps) || values.steps < 0 || values.steps > 500000) {
        toast('Шаги: целое число от 0 до 500 000', 'warn');
        form.querySelector('[data-metric="steps"]')?.focus();
        return;
      }
      if (!(values.distance_m >= 0 && values.distance_m <= 1000000)) {
        toast('Дистанция: от 0 до 1000 км', 'warn');
        form.querySelector('[data-metric="distKm"]')?.focus();
        return;
      }
      if (!(values.duration_s >= 0 && values.duration_s <= 172800)) {
        toast('Время: от 0 до 48 часов', 'warn');
        form.querySelector('[data-metric="timeMin"]')?.focus();
        return;
      }
      if (values.steps === 0 && values.distance_m === 0 && values.duration_s === 0) {
        toast('Заполните хотя бы одно поле: шаги, дистанцию или время', 'warn');
        return;
      }
      if (values.calories !== null && !(values.calories >= 0 && values.calories <= 100000)) {
        toast('Калории: число от 0 до 100 000', 'warn');
        form.querySelector('[data-metric="kcal"]')?.focus();
        return;
      }

      const payload = {
        date,
        steps: values.steps,
        distance_m: values.distance_m,
        duration_s: values.duration_s,
        calories: values.calories,
        note: noteInput.value.trim() || null,
      };

      submitBtn.disabled = true;
      try {
        if (state.editing) {
          await apiRequest(`/admin/manual/${encodeURIComponent(state.editing.id)}`, { method: 'PUT', body: payload });
          toast('Запись обновлена', 'ok');
        } else {
          await apiRequest('/admin/manual', { method: 'POST', body: payload });
          toast('Запись добавлена', 'ok');
        }
        haptic('success');
        resetForm();
        ctx.refreshWorkouts().catch(() => {});
        loadManualList();
      } catch (err) {
        toast(err?.status === 0 ? 'Нет сети — не удалось сохранить' : (err?.message || 'Ошибка сохранения'), 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });

    const entryHtml = (entry) => {
      const speed = avgSpeedKmh(entry.distance_m, entry.duration_s);
      const meta = [
        `${formatNumber(entry.steps)} шагов`,
        formatDistance(entry.distance_m),
        formatDurationWords(entry.duration_s),
        speed > 0 ? formatSpeed(speed) : null,
        `${formatNumber(entry.calories)} ккал`,
      ].filter(Boolean).join(' · ');
      return `
      <div class="admin-entry" data-id="${escapeHtml(entry.id)}">
        <div class="admin-entry__main">
          <div class="admin-entry__title">${escapeHtml(formatDateLabel(entry.manual_date))} <span class="badge badge-manual">вручную</span></div>
          <div class="admin-entry__meta">${escapeHtml(meta)}</div>
          ${entry.note ? `<div class="admin-entry__note">${escapeHtml(entry.note)}</div>` : ''}
        </div>
        <div class="admin-entry__actions">
          <button type="button" class="icon-btn" data-action="edit" aria-label="Изменить запись" title="Изменить">${ICONS.edit}</button>
          <button type="button" class="icon-btn icon-btn--danger" data-action="delete" aria-label="Удалить запись" title="Удалить">${ICONS.trash}</button>
        </div>
      </div>`;
    };

    const loadManualList = async () => {
      if (!listEl.isConnected) return;
      listEl.innerHTML = '<div class="loading-inline">Загрузка…</div>';
      try {
        const res = await apiRequest('/admin/manual');
        state.entries = Array.isArray(res.entries) ? res.entries : [];
        if (!listEl.isConnected) return;
        if (state.entries.length === 0) {
          listEl.innerHTML = '<div class="empty-inline">Ручных записей пока нет</div>';
          return;
        }
        listEl.innerHTML = state.entries.map(entryHtml).join('');
      } catch (err) {
        if (!listEl.isConnected) return;
        if (err?.status === 403) {
          listEl.innerHTML = '<div class="empty-inline">Доступ запрещён</div>';
        } else {
          listEl.innerHTML = `<div class="empty-inline">${escapeHtml(err?.status === 0 ? 'Нет сети — список недоступен' : (err?.message || 'Не удалось загрузить список'))}</div>`;
        }
      }
    };

    listEl.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      const row = e.target.closest('.admin-entry');
      if (!btn || !row) return;
      const entry = state.entries.find((x) => x.id === row.dataset.id);
      if (!entry) return;

      if (btn.dataset.action === 'edit') {
        fillForm(entry);
        return;
      }
      if (btn.dataset.action === 'delete') {
        const ok = await confirmDialog({
          title: 'Удалить ручную запись?',
          message: `Запись за ${formatDateLabel(entry.manual_date)} (${formatNumber(entry.steps)} шагов) будет удалена безвозвратно.`,
          confirmLabel: 'Удалить',
          cancelLabel: 'Отмена',
          danger: true,
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          await apiRequest(`/admin/manual/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
          toast('Запись удалена', 'ok');
          if (state.editing?.id === entry.id) resetForm();
          ctx.refreshWorkouts().catch(() => {});
          loadManualList();
        } catch (err) {
          btn.disabled = false;
          toast(err?.status === 0 ? 'Нет сети — не удалось удалить' : (err?.message || 'Не удалось удалить'), 'error');
        }
      }
    });

    loadManualList();
  }

  // ------------------------------------------------------------------ территория

  function renderTerritory() {
    runCleanup();
    const L = window.L;
    bodyEl.innerHTML = `
      <section class="card admin-section">
        <h2 class="card-title">Граница территории</h2>
        <p class="hint-text">Нажмите на карту, чтобы добавить точку (в конец списка). Перетаскивайте маркеры, чтобы изменить форму. Нужно минимум 3 точки.</p>
        <div class="admin-map-wrap"><div id="admin-map" class="admin-map"></div></div>
        <div class="territory-toolbar">
          <button type="button" class="btn btn--primary" id="terr-save">Сохранить границу</button>
          <button type="button" class="btn btn--secondary" id="terr-reset">Сбросить</button>
          <button type="button" class="btn btn--ghost" id="terr-default">По умолчанию</button>
        </div>
        <div class="territory-list-head"><span>Точки границы</span><span id="terr-count"></span></div>
        <div id="terr-list" class="territory-list"></div>
      </section>`;

    const mapEl = bodyEl.querySelector('#admin-map');
    const listEl = bodyEl.querySelector('#terr-list');
    const countEl = bodyEl.querySelector('#terr-count');
    const saveBtn = bodyEl.querySelector('#terr-save');
    const resetBtn = bodyEl.querySelector('#terr-reset');
    const defaultBtn = bodyEl.querySelector('#terr-default');

    const savedCopy = () => ctx.getTerritory().map((p) => ({ lat: p.lat, lng: p.lng }));
    let points = savedCopy();

    const map = L.map(mapEl, { zoomControl: false, attributionControl: true, minZoom: 14, maxZoom: 20 });
    map.setView(DEFAULT_CENTER, 17);
    L.control.zoom({ position: 'topright' }).addTo(map);

    const labelsPane = map.createPane('labels');
    labelsPane.style.zIndex = '350';
    labelsPane.style.pointerEvents = 'none';
    labelsPane.style.opacity = '0.9';
    L.tileLayer(TILE_SATELLITE, {
      maxZoom: 20,
      maxNativeZoom: 19,
      attribution: 'Спутник: Esri, Maxar, Earthstar Geographics',
    }).addTo(map);
    L.tileLayer(TILE_LABELS, { pane: 'labels', maxZoom: 20, maxNativeZoom: 19, attribution: '© Esri, HERE, Garmin, OSM' }).addTo(map);

    const polygon = L.polygon(points.map((p) => [p.lat, p.lng]), {
      color: '#fbbf24',
      weight: 2.5,
      opacity: 0.95,
      fillColor: '#fbbf24',
      fillOpacity: 0.08,
      dashArray: '6 7',
      interactive: false,
    }).addTo(map);

    let markers = [];
    let dragGuard = false;

    const fitBounds = () => {
      if (points.length === 0) {
        map.setView(DEFAULT_CENTER, 17);
        return;
      }
      const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng]));
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 18, animate: false });
    };

    const renderList = () => {
      countEl.textContent = `Точек: ${points.length}`;
      listEl.innerHTML = points.map((p, i) => `
        <div class="territory-row" data-i="${i}">
          <span class="territory-row__num">${i + 1}</span>
          <span class="territory-row__coords">${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}</span>
          <button type="button" class="icon-btn icon-btn--danger" data-action="remove" data-i="${i}" aria-label="Удалить точку ${i + 1}" title="Удалить точку">${ICONS.trash}</button>
        </div>`).join('');
    };

    const rebuildMarkers = () => {
      for (const m of markers) map.removeLayer(m);
      markers = points.map((p, i) => {
        const icon = L.divIcon({
          className: 'vtx-icon',
          html: `<div class="vtx">${i + 1}</div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });
        const marker = L.marker([p.lat, p.lng], { icon, draggable: true, keyboard: false, zIndexOffset: 500 });
        marker.on('dragstart', () => {
          dragGuard = true;
        });
        marker.on('dragend', () => {
          const ll = marker.getLatLng();
          points[i] = { lat: round6(ll.lat), lng: round6(ll.lng) };
          polygon.setLatLngs(points.map((q) => [q.lat, q.lng]));
          renderList();
          setTimeout(() => {
            dragGuard = false;
          }, 250);
        });
        marker.addTo(map);
        return marker;
      });
    };

    const redraw = () => {
      polygon.setLatLngs(points.map((p) => [p.lat, p.lng]));
      rebuildMarkers();
      renderList();
    };

    map.on('click', (e) => {
      if (dragGuard) return;
      points.push({ lat: round6(e.latlng.lat), lng: round6(e.latlng.lng) });
      redraw();
      toast(`Точка ${points.length} добавлена`, 'info', 1400);
    });

    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="remove"]');
      if (btn) {
        const i = Number(btn.dataset.i);
        if (Number.isInteger(i) && i >= 0 && i < points.length) {
          points.splice(i, 1);
          redraw();
        }
        return;
      }
      const row = e.target.closest('.territory-row');
      if (row) {
        const p = points[Number(row.dataset.i)];
        if (p) map.panTo([p.lat, p.lng]);
      }
    });

    resetBtn.addEventListener('click', () => {
      points = savedCopy();
      fitBounds();
      redraw();
      toast('Изменения сброшены', 'info', 1600);
    });

    defaultBtn.addEventListener('click', () => {
      points = DEFAULT_TERRITORY.map((p) => ({ ...p }));
      fitBounds();
      redraw();
      toast('Загружена граница по умолчанию — нажмите «Сохранить границу»', 'info', 2400);
    });

    saveBtn.addEventListener('click', async () => {
      if (points.length < 3) {
        toast('Нужно минимум 3 точки', 'warn');
        return;
      }
      if (polygonAreaM2(points) < 50) {
        toast('Граница слишком маленькая — проверьте точки', 'warn');
        return;
      }
      saveBtn.disabled = true;
      try {
        const res = await apiRequest('/admin/territory', { method: 'PUT', body: { points } });
        const saved = Array.isArray(res.points) ? res.points : points;
        ctx.applyTerritory(saved);
        points = savedCopy();
        fitBounds();
        redraw();
        toast('Граница территории обновлена', 'ok');
        haptic('success');
      } catch (err) {
        toast(err?.status === 0 ? 'Нет сети — не удалось сохранить' : (err?.message || 'Не удалось сохранить границу'), 'error');
      } finally {
        saveBtn.disabled = false;
      }
    });

    fitBounds();
    redraw();
    setTimeout(() => {
      try {
        map.invalidateSize();
      } catch { /* ignore */ }
    }, 80);

    cleanup = () => {
      try {
        map.remove();
      } catch { /* ignore */ }
    };
  }

  renderManual();
}
