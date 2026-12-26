// Геометрия: расстояния, попадание точки в полигон территории с запасом.
const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;

/** Расстояние по формуле гаверсинуса, метры. */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function polygonMean(points) {
  let lat = 0;
  let lng = 0;
  for (const p of points) {
    lat += p.lat;
    lng += p.lng;
  }
  return { lat: lat / points.length, lng: lng / points.length };
}

/** Локальная равнопромежуточная проекция вокруг центра полигона: градусы → метры. */
function makeProjection(points) {
  const c = polygonMean(points);
  const mPerDegLat =
    111132.92 - 559.82 * Math.cos(2 * c.lat * DEG) + 1.175 * Math.cos(4 * c.lat * DEG);
  const mPerDegLng =
    111412.84 * Math.cos(c.lat * DEG) - 93.5 * Math.cos(3 * c.lat * DEG);
  return (lat, lng) => [(lng - c.lng) * mPerDegLng, (lat - c.lat) * mPerDegLat];
}

/** Алгоритм «чёт-нечет» (ray casting) в плоских координатах. */
export function pointInRingXY(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function pointToSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

/** Минимальное расстояние от точки до замкнутого контура (метры). */
export function distanceToRingM(x, y, ring) {
  let min = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const d = pointToSegmentDistance(x, y, a[0], a[1], b[0], b[1]);
    if (d < min) min = d;
  }
  return min;
}

export function pointInPolygon(lat, lng, points) {
  if (!Array.isArray(points) || points.length < 3) return false;
  const project = makeProjection(points);
  const ring = points.map((p) => project(p.lat, p.lng));
  const [x, y] = project(lat, lng);
  return pointInRingXY(x, y, ring);
}

/**
 * Точка внутри территории с учётом запаса toleranceM метров:
 * либо строго внутри полигона, либо не дальше toleranceM от его границы.
 */
export function isInsideTerritory(lat, lng, points, toleranceM = 10) {
  if (!Array.isArray(points) || points.length < 3) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  const project = makeProjection(points);
  const ring = points.map((p) => project(p.lat, p.lng));
  const [x, y] = project(lat, lng);
  if (pointInRingXY(x, y, ring)) return true;
  return distanceToRingM(x, y, ring) <= toleranceM;
}

/** Площадь полигона в м² (для валидации границы). */
export function polygonAreaM2(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const project = makeProjection(points);
  const ring = points.map((p) => project(p.lat, p.lng));
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) / 2;
}
