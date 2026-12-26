// Экран 2: история тренировок (трековые и ручные записи) + карточка с маршрутом.
import { apiRequest } from '../api.js';
import {
  escapeHtml, formatNumber, formatDurationWords, formatDistance, formatCalories, formatClock,
  formatDateLabel, formatPace, formatSpeed, openSheet, toast, plural,
} from '../ui.js';
import { workoutDateKey, avgSpeedKmh, avgPaceSecPerKm } from '../calc.js';
import { initStaticMap } from './map.js';
import { openWorkoutEditor } from './workout-editor.js';

function sortTime(w) {
  if (w.source === 'manual' && w.manual_date) return Date.parse(`${w.manual_date}T12:00:00`) || 0;
  const t = Date.parse(w.started_at);
  return Number.isFinite(t) ? t : 0;
}

function tile(label, valueHtml) {
  return `<div class="stat-tile"><div class="stat-tile__label">${label}</div><div class="stat-tile__value">${valueHtml}</div></div>`;
}

function detailHtml(w, isManual, dateKey) {
  const route = Array.isArray(w.route) ? w.route : [];
  const hasRoute = !isManual && route.some((seg) => Array.isArray(seg) && seg.length > 1);
  const when = isManual
    ? formatDateLabel(dateKey || w.manual_date)
    : `${formatDateLabel(dateKey)}, ${formatClock(w.started_at)} – ${formatClock(w.ended_at || w.started_at)}`;
  const speed = avgSpeedKmh(w.distance_m, w.duration_s);
  const pace = formatPace(avgPaceSecPerKm(w.distance_m, w.duration_s));
  const stepsValue = w.steps_estimated
    ? `${formatNumber(w.steps)} <small class="stat-tile__approx">≈ примерно</small>`
    : formatNumber(w.steps);

  return `
    <div class="detail-meta">
      <span>${escapeHtml(when)}</span>
      ${isManual ? '<span class="badge badge-manual">вручную</span>' : '<span class="badge badge-track">GPS-трек</span>'}
      ${w.pending ? '<span class="badge badge-pending">ожидает отправки</span>' : ''}
    </div>
    ${hasRoute ? '<div class="detail-map"></div>' : ''}
    ${!isManual && !hasRoute ? '<div class="detail-nomap">Маршрут не записан</div>' : ''}
    <div class="stat-grid">
      ${tile('Шаги', stepsValue)}
      ${tile('Дистанция', escapeHtml(formatDistance(w.distance_m)))}
      ${tile('Время', escapeHtml(formatDurationWords(w.duration_s || 0)))}
      ${tile('Скорость', escapeHtml(speed > 0 ? formatSpeed(speed) : '—'))}
      ${tile('Темп', escapeHtml(pace))}
      ${tile('Калории', escapeHtml(formatCalories(w.calories)))}
    </div>
    ${isManual && w.note ? `<div class="detail-note"><span>Заметка:</span> ${escapeHtml(w.note)}</div>` : ''}
    ${isManual ? '<p class="hint-text">Запись добавлена администратором вручную и учитывается в общей статистике.</p>' : ''}`;
}

async function openDetail(workout, ctx, container) {
  let item = workout;
  if (!workout.pending && workout.source !== 'manual' && workout.has_route) {
    try {
      const res = await apiRequest(`/workouts/${encodeURIComponent(workout.id)}`);
      item = res.workout;
    } catch (err) {
      toast(err?.status === 0 ? 'Нет сети — маршрут сейчас недоступен' : 'Не удалось загрузить тренировку', 'error');
    }
  }

  const isManual = item.source === 'manual';
  const dateKey = workoutDateKey(item);
  let miniMap = null;

  const actions = [];
  if (ctx.isAdmin() && !item.pending) {
    actions.push({
      label: 'Редактировать',
      kind: 'secondary',
      onClick: (close) => {
        close();
        openWorkoutEditor(item, ctx, {
          onSaved: () => {
            if (container?.isConnected) renderHistory(container, ctx);
          },
        });
      },
    });
  }
  actions.push({ label: 'Закрыть', kind: 'primary', onClick: (close) => close() });

  openSheet({
    title: isManual ? `Ручная запись · ${formatDateLabel(dateKey)}` : 'Тренировка',
    content: detailHtml(item, isManual, dateKey),
    dismissible: true,
    onMount: (sheet) => {
      const mapEl = sheet.querySelector('.detail-map');
      if (mapEl) {
        miniMap = initStaticMap(mapEl, {
          territory: ctx.getTerritory(),
          route: item.route || [],
          interactive: false,
        });
      }
    },
    onDismiss: () => {
      try {
        miniMap?.remove();
      } catch { /* ignore */ }
    },
    actions,
  });
}

export function renderHistory(container, ctx) {
  const workouts = ctx.getWorkouts().slice().sort((a, b) => sortTime(b) - sortTime(a));
  const note = ctx.netNote();

  container.innerHTML = `
    <header class="page-header">
      <h1>История</h1>
      ${note ? `<span class="header-note">${escapeHtml(note)}</span>` : ''}
    </header>
    <div class="page-body" id="history-body"></div>`;

  const body = container.querySelector('#history-body');

  if (workouts.length === 0) {
    body.innerHTML = `
      <div class="empty-state">
        <div class="empty-state__icon">${ctx.icons.route}</div>
        <h2>Пока нет тренировок</h2>
        <p>Нажмите «Старт» на вкладке «Карта», чтобы начать первую тренировку на стадионе.</p>
        <button type="button" class="btn btn--primary" id="history-go-map">Перейти к карте</button>
      </div>`;
    body.querySelector('#history-go-map')?.addEventListener('click', () => ctx.setTab('map'));
    return;
  }

  const groups = new Map();
  for (const w of workouts) {
    const key = workoutDateKey(w) || 'unknown';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(w);
  }
  const keys = [...groups.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

  const html = keys.map((key) => {
    const items = groups.get(key);
    const daySteps = items.reduce((s, w) => s + (Number(w.steps) || 0), 0);
    const dayDist = items.reduce((s, w) => s + (Number(w.distance_m) || 0), 0);
    const cards = items.map((w) => {
      const isManual = w.source === 'manual';
      const title = isManual
        ? 'Ручная запись'
        : `${formatClock(w.started_at)} – ${formatClock(w.ended_at || w.started_at)}`;
      return `
        <button type="button" class="workout-card" data-id="${escapeHtml(w.id)}">
          <span class="workout-card__icon ${isManual ? 'is-manual' : 'is-track'}">${isManual ? ctx.icons.manual : ctx.icons.route}</span>
          <span class="workout-card__main">
            <span class="workout-card__title">${escapeHtml(title)}${
              isManual ? ' <em class="badge badge-manual">вручную</em>' : ''
            }${w.pending ? ' <em class="badge badge-pending">ожидает отправки</em>' : ''}</span>
            <span class="workout-card__meta">${escapeHtml(formatNumber(w.steps))} ${plural(w.steps, 'шаг', 'шага', 'шагов')} · ${escapeHtml(formatDistance(w.distance_m))} · ${escapeHtml(formatDurationWords(w.duration_s || 0))}</span>
          </span>
          <span class="workout-card__chev" aria-hidden="true">›</span>
        </button>`;
    }).join('');

    return `
      <section class="day-group">
        <h2 class="day-group__title">
          <span>${escapeHtml(formatDateLabel(key))}</span>
          <span class="day-group__sum">${escapeHtml(formatNumber(daySteps))} ${plural(daySteps, 'шаг', 'шага', 'шагов')} · ${escapeHtml(formatDistance(dayDist))}</span>
        </h2>
        <div class="day-group__list">${cards}</div>
      </section>`;
  }).join('');

  body.innerHTML = `<p class="page-hint">Шаги, дистанция и время учитываются только внутри территории стадиона. Записи с пометкой «вручную» добавлены администратором.</p>${html}`;

  const byId = new Map(workouts.map((w) => [w.id, w]));
  body.addEventListener('click', (e) => {
    const card = e.target.closest('.workout-card');
    if (!card) return;
    const w = byId.get(card.dataset.id);
    if (w) openDetail(w, ctx, container);
  });
}
