// Синтетический маршрут для ручных записей: круги по стадиону внутри территории.
// 1 круг ≈ 440 м: число кругов = дистанция / 440 (если дистанция не указана — оцениваем по шагам).

export const LAP_LENGTH_M = 440;

const DEG = Math.PI / 180;

function insideRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointToSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distanceToRing(x, y, ring) {
  let min = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const d = pointToSegmentDistance(x, y, a[0], a[1], b[0], b[1]);
    if (d < min) min = d;
  }
  return min;
}

/**
 * Точка на стадионной петле (две прямые + два полукруга) в локальных координатах (u — вдоль, v — поперёк).
 * a — полурасстояние между центрами полукругов + радиус, b — радиус полукругов (a >= b).
 * fraction ∈ [0, 1) — доля периметра петли.
 */
export function stadiumPoint(a, b, fraction) {
  const straight = Math.max(a - b, 0);
  const per = 4 * straight + 2 * Math.PI * b;
  let s = (((fraction % 1) + 1) % 1) * per;

  // нижняя прямая: u от -straight до +straight при v = -b
  if (s <= 2 * straight) return [-straight + s, -b];
  s -= 2 * straight;
  // правая дуга: центр (straight, 0), угол от -π/2 до +π/2
  const arc = Math.PI * b;
  if (s <= arc) {
    const ang = -Math.PI / 2 + s / b;
    return [straight + Math.cos(ang) * b, Math.sin(ang) * b];
  }
  s -= arc;
  // верхняя прямая: u от +straight до -straight при v = +b
  if (s <= 2 * straight) return [straight - s, b];
  s -= 2 * straight;
  // левая дуга: центр (-straight, 0), угол от +π/2 до 3π/2
  const ang = Math.PI / 2 + s / b;
  return [-straight + Math.cos(ang) * b, Math.sin(ang) * b];
}

/**
 * Вписывает стадионную петлю в полигон территории (по главной оси полигона).
 * @returns {null | { a:number, b:number, originX:number, originY:number, ux:number, uy:number, vx:number, vy:number, lat0:number, lng0:number, mPerLat:number, mPerLng:number }}
 */
export function fitStadiumLoop(territory) {
  if (!Array.isArray(territory) || territory.length < 3) return null;
  const lat0 = territory.reduce((s, p) => s + p.lat, 0) / territory.length;
  const lng0 = territory.reduce((s, p) => s + p.lng, 0) / territory.length;
  const mPerLat = 111132.92 - 559.82 * Math.cos(2 * lat0 * DEG) + 1.175 * Math.cos(4 * lat0 * DEG);
  const mPerLng = 111412.84 * Math.cos(lat0 * DEG) - 93.5 * Math.cos(3 * lat0 * DEG);
  if (!(mPerLat > 0) || !(Math.abs(mPerLng) > 1)) return null;

  const xy = territory.map((p) => [(p.lng - lng0) * mPerLng, (p.lat - lat0) * mPerLat]);
  let cx = 0;
  let cy = 0;
  for (const [x, y] of xy) {
    cx += x;
    cy += y;
  }
  cx /= xy.length;
  cy /= xy.length;

  // Главная ось полигона (PCA по вершинам)
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of xy) {
    const dx = x - cx;
    const dy = y - cy;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ux = Math.cos(theta);
  const uy = Math.sin(theta);
  const vx = -uy;
  const vy = ux;

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const [x, y] of xy) {
    const dx = x - cx;
    const dy = y - cy;
    const u = dx * ux + dy * uy;
    const v = dx * vx + dy * vy;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const uC = (uMin + uMax) / 2;
  const vC = (vMin + vMax) / 2;
  const uHalf = (uMax - uMin) / 2;
  const vHalf = (vMax - vMin) / 2;
  const originX = cx + uC * ux + vC * vx;
  const originY = cy + uC * uy + vC * vy;

  const margin = Math.min(3, Math.min(uHalf, vHalf) * 0.15);
  const clearance = Math.max(0.4, Math.min(1.0, margin * 0.4));
  let a = Math.max(uHalf - margin, 0.5);
  let b = Math.max(Math.min(vHalf - margin, a * 0.85), 0.5);

  const loopInside = (aa, bb) => {
    const straight = Math.max(aa - bb, 0);
    const per = 4 * straight + 2 * Math.PI * bb;
    if (!(per > 1)) return false;
    const samples = 64;
    for (let k = 0; k < samples; k++) {
      const [u, v] = stadiumPoint(aa, bb, k / samples);
      const lx = originX + u * ux + v * vx;
      const ly = originY + u * uy + v * vy;
      if (!insideRing(lx, ly, xy)) return false;
      if (distanceToRing(lx, ly, xy) < clearance) return false;
    }
    return true;
  };

  let fitted = false;
  for (let attempt = 0; attempt < 45; attempt++) {
    if (a >= b && loopInside(a, b)) {
      fitted = true;
      break;
    }
    a *= 0.94;
    b *= 0.94;
    if (Math.min(a, b) < 1.5) break;
  }
  if (!fitted) return null;

  return { a, b, originX, originY, ux, uy, vx, vy, lat0, lng0, mPerLat, mPerLng };
}

/**
 * Строит маршрут для ручной записи: один сегмент из точек по стадионной петле.
 * Длина пути = дистанция (или шаги × длина шага); каждые 440 м — полный круг.
 * Точки идут примерно раз в секунду (не более 3000 точек), чтобы работала раскраска по скорости.
 *
 * @param {{ territory: Array<{lat:number,lng:number}>, distanceM?: number, durationS?: number,
 *           steps?: number, stepLengthM?: number, startMs?: number }} options
 * @returns {null | Array<Array<[number, number, number]>>}
 */
export function buildManualRoute({
  territory,
  distanceM = 0,
  durationS = 0,
  steps = 0,
  stepLengthM = 0.7,
  startMs = Date.now(),
} = {}) {
  const stepM = Number(stepLengthM) > 0 ? Number(stepLengthM) : 0.7;
  const dist = Number(distanceM) > 0
    ? Number(distanceM)
    : (Number(steps) > 0 ? Number(steps) * stepM : 0);
  if (!(dist > 0)) return null;

  const loop = fitStadiumLoop(territory);
  if (!loop) return null;

  const durSec = Number(durationS) > 0
    ? Number(durationS)
    : Math.max(30, Math.round(dist / (5 / 3.6))); // если время не задано — считаем по 5 км/ч
  const n = Math.max(8, Math.min(3000, Math.round(durSec)));
  const start = Number.isFinite(Number(startMs)) ? Number(startMs) : Date.now();
  const { a, b, originX, originY, ux, uy, vx, vy, lat0, lng0, mPerLat, mPerLng } = loop;

  const pts = [];
  for (let i = 0; i <= n; i++) {
    const travelled = (dist * i) / n;
    const laps = travelled / LAP_LENGTH_M;
    const [u, v] = stadiumPoint(a, b, laps);
    const lx = originX + u * ux + v * vx;
    const ly = originY + u * uy + v * vy;
    const lat = Math.round((lat0 + ly / mPerLat) * 1e6) / 1e6;
    const lng = Math.round((lng0 + lx / mPerLng) * 1e6) / 1e6;
    const ts = Math.round(start + (i * durSec * 1000) / n);
    pts.push([lat, lng, ts]);
  }
  return [pts];
}
