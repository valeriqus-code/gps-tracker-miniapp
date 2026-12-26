// Оформление линии маршрута: цвет зависит от скорости (темпа) движения.
// Медленно — жёлтый, средне — оранжевый, быстро — красный; поверх — тёплое свечение.
import { haversine } from './geo.js';

export const ROUTE_CLASS_COLORS = ['#ffd60a', '#ff9f0a', '#ff453a'];
export const ROUTE_GLOW_COLOR = '#ffb703';
export const ROUTE_SPEED_THRESHOLDS_KMH = [5.0, 8.0];
export const ROUTE_CLASS_LABELS = ['до 5', '5–8', '8+'];

export function classifySpeed(kmh, thresholds = ROUTE_SPEED_THRESHOLDS_KMH) {
  if (kmh >= thresholds[1]) return 2;
  if (kmh >= thresholds[0]) return 1;
  return 0;
}

/**
 * Разбивает сегмент маршрута [[lat, lng, ts], ...] на участки одинаковой скорости.
 *
 * Скорость точки — средняя за окно ±windowMs/2 вокруг неё (устойчиво к шуму GPS),
 * затем экспоненциальное сглаживание. Класс скорости меняется с гистерезисом,
 * чтобы цвет линии не «мигал» на границе порогов.
 *
 * @param {Array<[number, number, number]>} segment
 * @param {{ thresholds?: number[], windowMs?: number, smooth?: number, hysteresis?: number }} [options]
 * @returns {Array<{ cls: 0|1|2, pts: Array<[number, number]> }>}
 */
export function buildRouteRuns(segment, options = {}) {
  const thresholds = options.thresholds || ROUTE_SPEED_THRESHOLDS_KMH;
  const windowMs = options.windowMs ?? 4000;
  const smooth = options.smooth ?? 0.35;
  const hysteresis = options.hysteresis ?? 0.4;

  const n = Array.isArray(segment) ? segment.length : 0;
  if (n < 2) return [];

  const half = windowMs / 2;
  const speeds = new Array(n).fill(0);
  let a = 0;
  let b = 0;

  for (let i = 0; i < n; i++) {
    const ti = segment[i][2];
    while (a < i && ti - segment[a][2] > half) a += 1;
    if (b < i) b = i;
    while (b + 1 < n && segment[b + 1][2] - ti <= half) b += 1;
    const dtSec = (segment[b][2] - segment[a][2]) / 1000;
    if (dtSec > 0.2) {
      const dist = haversine(segment[a][0], segment[a][1], segment[b][0], segment[b][1]);
      speeds[i] = (dist / dtSec) * 3.6;
    } else {
      speeds[i] = 0;
    }
  }

  const smoothed = new Array(n);
  let s = speeds[0];
  for (let i = 0; i < n; i++) {
    s = i === 0 ? speeds[0] : s + smooth * (speeds[i] - s);
    smoothed[i] = s;
  }

  let cls = classifySpeed(smoothed[0], thresholds);
  const classes = [cls];
  for (let i = 1; i < n; i++) {
    const v = smoothed[i];
    if (cls === 0) {
      if (v >= thresholds[1] + hysteresis) cls = 2;
      else if (v >= thresholds[0] + hysteresis) cls = 1;
    } else if (cls === 1) {
      if (v >= thresholds[1] + hysteresis) cls = 2;
      else if (v <= thresholds[0] - hysteresis) cls = 0;
    } else if (v <= thresholds[0] - hysteresis) {
      cls = 0;
    } else if (v <= thresholds[1] - hysteresis) {
      cls = 1;
    }
    classes.push(cls);
  }

  const runs = [];
  let current = { cls: classes[0], pts: [[segment[0][0], segment[0][1]]] };
  for (let i = 1; i < n; i++) {
    const pt = [segment[i][0], segment[i][1]];
    if (classes[i] === current.cls) {
      current.pts.push(pt);
    } else {
      // Точка i-1 — общая на стыке участков, чтобы линия была непрерывной.
      runs.push(current);
      current = {
        cls: classes[i],
        pts: [[segment[i - 1][0], segment[i - 1][1]], pt],
      };
    }
  }
  runs.push(current);
  return runs.filter((run) => run.pts.length >= 2);
}
