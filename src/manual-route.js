// Синтетический маршрут для ручных записей: имитация ходьбы человека по кругам стадиона.
// 1 круг ≈ 440 м: число кругов = дистанция / 440 (если дистанция не указана — оцениваем по шагам).
//
// Маршрут не идеальный: дорожка «гуляет» по ширине (плавные волны + сдвиг от круга к кругу),
// есть локальные «помарки» (человек чуть отходит в сторону и возвращается), мелкое дрожание
// и неравномерный темп (скорость то растёт, то падает) — поэтому линия выглядит живой
// и переливается цветами скорости. Все точки остаются внутри территории.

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
 * Вписывает стадионную петлю в полигон территории (по главной оси полигона)
 * с запасом под «гуляние» пешехода по ширине дорожки.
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

  // Запас побольше, чем раньше: часть ширины нужна под «гуляние» пешехода.
  const margin = Math.min(4.5, Math.min(uHalf, vHalf) * 0.14);
  const clearance = Math.max(0.5, Math.min(2.0, margin * 0.45));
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

  // Насколько можно отходить наружу от расчётной петли, оставаясь внутри территории.
  const laneRoom = Math.min(3.0, Math.max(0.35, (Math.min(uHalf - a, vHalf - b) * 0.62)));

  return { a, b, laneRoom, originX, originY, ux, uy, vx, vy, lat0, lng0, mPerLat, mPerLng };
}

// ---------------------------------------------------------------------------
// Детерминированный генератор случайных чисел (чтобы один и тот же маршрут
// воспроизводился при повторной генерации)
// ---------------------------------------------------------------------------

function hashSeed(parts) {
  let h = 2166136261;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Строит маршрут для ручной записи: один сегмент из точек «как будто шёл человек».
 * Длина пути = дистанция (или шаги × длина шага); каждые 440 м — полный круг.
 * Точки идут примерно раз в секунду (не более 3000 точек), чтобы работала раскраска по скорости.
 *
 * @param {{ territory: Array<{lat:number,lng:number}>, distanceM?: number, durationS?: number,
 *           steps?: number, stepLengthM?: number, startMs?: number, seed?: number }} options
 * @returns {null | Array<Array<[number, number, number]>>}
 */
export function buildManualRoute({
  territory,
  distanceM = 0,
  durationS = 0,
  steps = 0,
  stepLengthM = 0.7,
  startMs = Date.now(),
  seed = null,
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

  const seedValue = seed !== null && seed !== undefined
    ? (Number(seed) >>> 0)
    : hashSeed([
      dist.toFixed(1), durSec, start, Number(steps) || 0,
      ...territory.flatMap((p) => [p.lat, p.lng]),
    ]);
  const rand = mulberry32(seedValue);

  const { a, b, originX, originY, ux, uy, vx, vy, lat0, lng0, mPerLat, mPerLng } = loop;
  const laneRoom = loop.laneRoom || 2.5;
  const inwardLimit = Math.min(2.5, Math.max(0.8, b * 0.12));

  // --- Поперечные «гуляния» по дорожке ---
  // Стартуем не с идеальной точки старта петли, а из случайного места на ней.
  const startShift = rand();
  const phases = [rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2];
  const ampScale = 0.75 + rand() * 0.5;

  // 1–3 локальные «помарки»: человек чуть отходит в сторону и возвращается.
  const bumps = [];
  const bumpCount = 1 + Math.floor(rand() * 3);
  for (let k = 0; k < bumpCount; k++) {
    bumps.push({
      center: (0.06 + rand() * 0.88) * dist,
      width: 3.5 + rand() * 6,
      amp: (rand() * 2 - 1) * (0.9 + rand() * 1.2),
    });
  }

  const lateralAt = (s) => {
    const wave =
      ampScale * 0.95 * Math.sin((2 * Math.PI * s) / 440 + phases[0]) + // сдвиг «дорожки» от круга к кругу
      ampScale * 0.55 * Math.sin((2 * Math.PI * s) / 137 + phases[1]) +
      ampScale * 0.30 * Math.sin((2 * Math.PI * s) / 41 + phases[2]) +
      ampScale * 0.12 * Math.sin((2 * Math.PI * s) / 11 + phases[3]);
    let bump = 0;
    for (const bp of bumps) {
      const z = (s - bp.center) / bp.width;
      bump += bp.amp * Math.exp(-z * z);
    }
    const jitter = (rand() * 2 - 1) * 0.12; // мелкое дрожание шага
    let d = wave + bump + jitter;
    if (d > laneRoom) d = laneRoom;
    if (d < -inwardLimit) d = -inwardLimit;
    return d;
  };

  // --- Неравномерный темп: скорость «плавает» (AR(1) + медленная волна) ---
  const dtSec = durSec / n;
  const speedPhase = rand() * Math.PI * 2;
  const cumulative = new Float64Array(n + 1);
  let w = (rand() * 2 - 1) * 0.12;
  for (let i = 0; i < n; i++) {
    w = 0.82 * w + (rand() * 2 - 1) * 0.115;
    if (w > 0.28) w = 0.28;
    else if (w < -0.28) w = -0.28;
    const wave = 0.055 * Math.sin((2 * Math.PI * i * dtSec) / 85 + speedPhase);
    let f = 1 + w + wave;
    if (f < 0.68) f = 0.68;
    else if (f > 1.34) f = 1.34;
    cumulative[i + 1] = cumulative[i] + f;
  }
  const totalFactor = cumulative[n];

  const pts = [];
  for (let i = 0; i <= n; i++) {
    const travelled = (dist * cumulative[i]) / totalFactor;
    const fraction = startShift + travelled / LAP_LENGTH_M;
    const d = lateralAt(travelled);
    // Параллельное смещение стадионной петли: тот же сдвиг d для полуосей (a+d, b+d).
    const [u, v] = stadiumPoint(a + d, b + d, fraction);
    const lx = originX + u * ux + v * vx;
    const ly = originY + u * uy + v * vy;
    const lat = Math.round((lat0 + ly / mPerLat) * 1e6) / 1e6;
    const lng = Math.round((lng0 + lx / mPerLng) * 1e6) / 1e6;
    const ts = Math.round(start + (i * durSec * 1000) / n);
    pts.push([lat, lng, ts]);
  }
  return [pts];
}
