// Экран 3: статистика за день / неделю / месяц + цель по шагам.
import {
  buildDaily, sumRange, localDateKey, weekKeys, monthKeys, lastNDaysKeys, dateFromKey,
} from '../calc.js';
import {
  escapeHtml, formatNumber, formatDurationWords, formatDistance, formatCalories,
  weekdayShort, plural,
} from '../ui.js';
import { renderStepChart } from '../charts.js';

const PERIODS = [
  { id: 'day', label: 'День' },
  { id: 'week', label: 'Неделя' },
  { id: 'month', label: 'Месяц' },
];

const WEEKDAY_NAMES = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];

function fullDayLabel(key) {
  return dateFromKey(key).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' });
}

function monthTitle(key) {
  const s = dateFromKey(key).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function goalCardHtml(todaySteps, goal) {
  const steps = Math.max(0, Math.round(todaySteps));
  const ratio = Math.min(1, steps / goal);
  const percent = Math.round((steps / goal) * 100);
  const R = 48;
  const C = 2 * Math.PI * R;
  const dash = C * ratio;
  const done = steps >= goal;
  const left = Math.max(0, goal - steps);

  return `
    <section class="card goal-card">
      <div class="goal-ring" role="img" aria-label="Выполнение дневной цели: ${percent}%">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="${R}" class="goal-ring__track" />
          <circle cx="60" cy="60" r="${R}" class="goal-ring__fill" stroke-dasharray="${dash.toFixed(2)} ${C.toFixed(2)}" transform="rotate(-90 60 60)" />
        </svg>
        <div class="goal-ring__center"><span>${percent}%</span></div>
      </div>
      <div class="goal-info">
        <div class="goal-info__label">Сегодня</div>
        <div class="goal-info__hero">${escapeHtml(formatNumber(steps))}</div>
        <div class="goal-info__sub">из ${escapeHtml(formatNumber(goal))} ${plural(goal, 'шага', 'шагов', 'шагов')} · цель на день</div>
        <div class="goal-info__status${done ? ' is-done' : ''}">${
          done
            ? '✓ Цель выполнена'
            : `Осталось ${escapeHtml(formatNumber(left))} ${plural(left, 'шаг', 'шага', 'шагов')}`
        }</div>
      </div>
    </section>`;
}

function tile(label, valueHtml, subHtml = '') {
  return `
    <div class="stat-tile">
      <div class="stat-tile__label">${label}</div>
      <div class="stat-tile__value">${valueHtml}</div>
      ${subHtml ? `<div class="stat-tile__sub">${subHtml}</div>` : ''}
    </div>`;
}

function labelsForPeriod(period, keys, todayKey) {
  if (period === 'month') {
    const todayIdx = keys.indexOf(todayKey);
    const shown = new Set();
    for (let i = 0; i < keys.length; i += 7) shown.add(i);
    if (todayIdx >= 0) {
      for (const i of [...shown]) {
        if (i !== todayIdx && Math.abs(i - todayIdx) <= 1) shown.delete(i);
      }
      shown.add(todayIdx);
    }
    return keys.map((key, i) => (shown.has(i) ? String(dateFromKey(key).getDate()) : null));
  }
  return keys.map((key) => weekdayShort(key));
}

function periodRange(period, todayKey) {
  if (period === 'day') {
    const keys = lastNDaysKeys(todayKey, 7);
    return { keys, from: todayKey, to: todayKey, chartTitle: 'Последние 7 дней', elapsedDays: 1 };
  }
  if (period === 'week') {
    const keys = weekKeys(todayKey);
    return {
      keys,
      from: keys[0],
      to: keys[6],
      chartTitle: 'Текущая неделя (Пн–Вс)',
      elapsedDays: Math.max(1, keys.indexOf(todayKey) + 1),
    };
  }
  const keys = monthKeys(todayKey);
  return {
    keys,
    from: keys[0],
    to: keys[keys.length - 1],
    chartTitle: monthTitle(todayKey),
    elapsedDays: Math.max(1, dateFromKey(todayKey).getDate()),
  };
}

export function renderStats(container, ctx) {
  const user = ctx.getUser();
  const workouts = ctx.getWorkouts();
  const daily = buildDaily(workouts);
  const todayKey = localDateKey(new Date());
  const goal = Math.max(1, Math.round(Number(user?.daily_goal) || 9000));
  const today = daily.get(todayKey) || { steps: 0, distance_m: 0, duration_s: 0, calories: 0, count: 0, manual: 0 };
  const note = ctx.netNote();
  const state = { period: 'week' };

  container.innerHTML = `
    <header class="page-header">
      <h1>Статистика</h1>
      ${note ? `<span class="header-note">${escapeHtml(note)}</span>` : ''}
    </header>
    <div class="page-body">
      ${goalCardHtml(today.steps, goal)}
      <div class="segmented" id="stats-periods" role="tablist" aria-label="Период">
        ${PERIODS.map((p) => `<button type="button" role="tab" class="segmented__btn${p.id === state.period ? ' is-active' : ''}" data-period="${p.id}" aria-selected="${p.id === state.period}">${p.label}</button>`).join('')}
      </div>
      <div id="stats-period-body"></div>
    </div>`;

  const bodyEl = container.querySelector('#stats-period-body');
  const periodsEl = container.querySelector('#stats-periods');

  function renderPeriod() {
    const period = state.period;
    const range = periodRange(period, todayKey);
    const total = sumRange(daily, range.from, range.to);
    const avgPerDay = period === 'day' ? '' : `≈ ${formatNumber(total.steps / range.elapsedDays)} в день`;
    const labels = labelsForPeriod(period, range.keys, todayKey);
    const points = range.keys.map((key, i) => {
      const d = daily.get(key);
      return {
        key,
        label: labels[i],
        fullLabel: fullDayLabel(key),
        steps: d?.steps || 0,
        distance_m: d?.distance_m || 0,
        duration_s: d?.duration_s || 0,
      };
    });
    const hasData = points.some((p) => p.steps > 0 || p.distance_m > 0 || p.duration_s > 0);

    const rows = points.map((p) => `
      <tr${p.key === todayKey ? ' class="is-today"' : ''}>
        <td>${escapeHtml(p.fullLabel)}</td>
        <td class="num">${escapeHtml(formatNumber(p.steps))}</td>
        <td class="num">${escapeHtml(formatDistance(p.distance_m))}</td>
      </tr>`).join('');

    bodyEl.innerHTML = `
      <section class="section" aria-label="Итоги за период">
        <div class="stat-grid">
          ${tile('Шаги', escapeHtml(formatNumber(total.steps)), avgPerDay)}
          ${tile('Дистанция', escapeHtml(formatDistance(total.distance_m)))}
          ${tile('Активное время', escapeHtml(formatDurationWords(total.duration_s)))}
          ${tile('Калории', escapeHtml(formatCalories(total.calories)))}
        </div>
        <p class="hint-text">${
          total.count > 0
            ? `Тренировок: ${total.count}${total.manual ? ` (вручную: ${total.manual})` : ''}`
            : 'За этот период записей нет'
        }</p>
      </section>

      <section class="card chart-card" aria-label="Шаги по дням">
        <div class="chart-card__head">
          <div>
            <h2 class="card-title">Шаги по дням</h2>
            <div class="card-subtitle">${escapeHtml(range.chartTitle)}</div>
          </div>
        </div>
        ${hasData
          ? `<div class="chart-wrap" id="steps-chart"></div>
             <details class="chart-table">
               <summary>Показать таблицей</summary>
               <table>
                 <thead><tr><th>День</th><th class="num">Шаги</th><th class="num">Дистанция</th></tr></thead>
                 <tbody>${rows}</tbody>
               </table>
             </details>`
          : '<div class="chart-empty">Пока нет данных за этот период</div>'}
      </section>`;

    if (hasData) {
      const chartEl = bodyEl.querySelector('#steps-chart');
      renderStepChart(chartEl, {
        points,
        goal,
        todayKey,
        ariaLabel: `Шаги по дням, ${range.chartTitle}. Цель ${formatNumber(goal)} шагов в день.`,
      });
    }
  }

  periodsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-period]');
    if (!btn || btn.dataset.period === state.period) return;
    state.period = btn.dataset.period;
    for (const b of periodsEl.querySelectorAll('.segmented__btn')) {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    }
    renderPeriod();
  });

  renderPeriod();
}

export { WEEKDAY_NAMES };
