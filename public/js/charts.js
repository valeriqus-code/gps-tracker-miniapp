// Столбчатая диаграмма шагов по дням (одна серия + линия цели).
// Спецификация: столбцы ≤24px со скруглением 4px сверху и квадратным низом,
// зазор ≥2px, сетка-хайрлайн, пунктирная линия цели в цвете вторичного текста,
// подпись только у сегодняшнего столбца, hover/тап-подсказка и табличный вид (в stats.js).
import { escapeHtml, formatNumber, compactNumber } from './ui.js';

const SVG_W = 340;
const SVG_H = 200;
const PAD = { left: 36, right: 10, top: 22, bottom: 26 };

export function niceCeil(value) {
  if (!(value > 0)) return 1000;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const c of [1, 2, 2.5, 5, 10]) {
    const v = c * magnitude;
    if (v >= value) return v;
  }
  return 10 * magnitude;
}

function barPath(x, top, w, baseline, r) {
  const rr = Math.max(0, Math.min(r, w / 2, baseline - top));
  return [
    `M ${x} ${baseline}`,
    `L ${x} ${top + rr}`,
    `Q ${x} ${top} ${x + rr} ${top}`,
    `L ${x + w - rr} ${top}`,
    `Q ${x + w} ${top} ${x + w} ${top + rr}`,
    `L ${x + w} ${baseline}`,
    'Z',
  ].join(' ');
}

/**
 * @param {HTMLElement} container
 * @param {{ points: Array<{key:string,label:string|null,fullLabel:string,steps:number}>, goal?: number, todayKey?: string, ariaLabel?: string }} options
 */
export function renderStepChart(container, { points, goal = 0, todayKey = '', ariaLabel = 'Шаги по дням' }) {
  const n = points.length;
  if (n === 0) {
    container.innerHTML = '';
    return;
  }

  const maxSteps = Math.max(0, ...points.map((p) => Math.max(0, Number(p.steps) || 0)));
  const yMax = niceCeil(Math.max(maxSteps, goal || 0) * 1.08) || 1000;
  const plotW = SVG_W - PAD.left - PAD.right;
  const plotH = SVG_H - PAD.top - PAD.bottom;
  const baseline = PAD.top + plotH;
  const band = plotW / n;
  // Столбец ≤ 24px; при плотной шкале оставляем ≥ 2px зазора между соседями.
  const barW = Math.min(24, Math.max(3, band - 3));
  const yOf = (v) => baseline - (v / yMax) * plotH;

  const parts = [];

  // Сетка и подписи оси Y: 0 / середина / максимум
  for (const tick of [0, yMax / 2, yMax]) {
    const yy = yOf(tick);
    parts.push(
      `<line x1="${PAD.left}" x2="${SVG_W - PAD.right}" y1="${yy}" y2="${yy}" class="${tick === 0 ? 'chart-baseline' : 'chart-grid'}" />`,
    );
    parts.push(
      `<text x="${PAD.left - 6}" y="${yy}" class="chart-tick" text-anchor="end" dominant-baseline="middle">${escapeHtml(compactNumber(tick))}</text>`,
    );
  }

  let todayIndex = -1;
  points.forEach((p, i) => {
    const steps = Math.max(0, Math.round(Number(p.steps) || 0));
    const isToday = p.key === todayKey;
    if (isToday) todayIndex = i;

    const x = PAD.left + i * band + (band - barW) / 2;
    if (steps > 0) {
      const h = Math.max(2, (steps / yMax) * plotH);
      const top = baseline - h;
      parts.push(`<path d="${barPath(x, top, barW, baseline, 4)}" class="chart-bar" />`);
    }
    if (p.label) {
      parts.push(
        `<text x="${(PAD.left + i * band + band / 2).toFixed(1)}" y="${SVG_H - 8}" class="chart-xlabel${isToday ? ' is-today' : ''}" text-anchor="middle">${escapeHtml(p.label)}</text>`,
      );
    }
  });

  // Линия цели (пунктир, вторичный цвет текста) + подпись «Цель N»
  let goalLabelOnRight = false;
  let goalY = null;
  if (goal > 0 && goal <= yMax) {
    goalY = yOf(goal);
    if (todayIndex === 0 && (points[0].steps || 0) > 0) {
      const h = Math.max(2, (points[0].steps / yMax) * plotH);
      if (Math.abs(baseline - h - 5 - (goalY - 5)) < 12) goalLabelOnRight = true;
    }
  }

  // Прямая подпись значения только у сегодняшнего столбца
  if (todayIndex >= 0 && (Number(points[todayIndex].steps) || 0) > 0) {
    const steps = Number(points[todayIndex].steps);
    const h = Math.max(2, (steps / yMax) * plotH);
    const cx = PAD.left + todayIndex * band + band / 2;
    const ly = Math.max(12, baseline - h - 6);
    parts.push(
      `<text x="${cx.toFixed(1)}" y="${ly.toFixed(1)}" class="chart-value-label" text-anchor="middle">${escapeHtml(compactNumber(steps))}</text>`,
    );
  }

  if (goalY !== null) {
    parts.push(
      `<line x1="${PAD.left}" x2="${SVG_W - PAD.right}" y1="${goalY}" y2="${goalY}" class="chart-goal" />`,
    );
    const lx = goalLabelOnRight ? SVG_W - PAD.right - 2 : PAD.left + 4;
    parts.push(
      `<text x="${lx}" y="${(goalY - 5).toFixed(1)}" class="chart-goal-label" text-anchor="${goalLabelOnRight ? 'end' : 'start'}">Цель ${escapeHtml(formatNumber(goal))}</text>`,
    );
  }

  // Невидимые зоны наведения/нажатия (шире самого столбца)
  points.forEach((p, i) => {
    const steps = Math.max(0, Math.round(Number(p.steps) || 0));
    parts.push(
      `<rect class="bar-hit" data-i="${i}" tabindex="0" role="img" aria-label="${escapeHtml(`${p.fullLabel}: ${formatNumber(steps)} шагов`)}" x="${(PAD.left + i * band).toFixed(2)}" y="${PAD.top}" width="${band.toFixed(2)}" height="${plotH}" fill="transparent" />`,
    );
  });

  container.innerHTML =
    `<svg class="chart-svg" viewBox="0 0 ${SVG_W} ${SVG_H}" role="group" aria-label="${escapeHtml(ariaLabel)}" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>` +
    '<div class="chart-tip" hidden></div>';

  attachTooltip(container, points, { band, plotH, baseline, yMax });
}

function attachTooltip(container, points, { band, plotH, baseline, yMax }) {
  const svg = container.querySelector('.chart-svg');
  const tip = container.querySelector('.chart-tip');
  if (!svg || !tip) return;
  let hideTimer = null;

  const show = (i) => {
    const p = points[i];
    if (!p) return;
    const steps = Math.max(0, Math.round(Number(p.steps) || 0));
    tip.innerHTML = `<span class="chart-tip__date">${escapeHtml(p.fullLabel)}</span><span class="chart-tip__val"><b>${escapeHtml(formatNumber(steps))}</b> ${escapeHtml(pluralSteps(steps))}</span>`;
    tip.hidden = false;

    const rect = svg.getBoundingClientRect();
    const scale = rect.width / SVG_W || 1;
    const h = steps > 0 ? Math.max(2, (steps / yMax) * plotH) : 0;
    const cx = (PAD.left + i * band + band / 2) * scale;
    const top = Math.max(0, (baseline - h) * scale - 46);
    const half = tip.offsetWidth / 2 || 60;
    const clampedX = Math.min(Math.max(cx, half + 2), rect.width - half - 2);
    tip.style.left = `${clampedX}px`;
    tip.style.top = `${top}px`;
  };

  const hide = () => {
    tip.hidden = true;
  };
  const scheduleHide = (ms = 2600) => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, ms);
  };

  const indexFromEvent = (e) => {
    const hit = e.target.closest?.('.bar-hit');
    return hit ? Number(hit.dataset.i) : -1;
  };

  svg.addEventListener('pointermove', (e) => {
    const i = indexFromEvent(e);
    if (i >= 0) {
      clearTimeout(hideTimer);
      show(i);
    } else {
      hide();
    }
  });
  svg.addEventListener('pointerdown', (e) => {
    const i = indexFromEvent(e);
    if (i >= 0) {
      show(i);
      scheduleHide();
    } else {
      hide();
    }
  });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('focusin', (e) => {
    const i = indexFromEvent(e);
    if (i >= 0) show(i);
  });
  svg.addEventListener('focusout', hide);
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
}

function pluralSteps(n) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return 'шагов';
  if (last === 1) return 'шаг';
  if (last >= 2 && last <= 4) return 'шага';
  return 'шагов';
}
