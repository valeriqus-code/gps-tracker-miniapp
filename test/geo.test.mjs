import test from 'node:test';
import assert from 'node:assert/strict';
import {
  haversine, isInsideTerritory, pointInPolygon, polygonAreaM2, pointToSegmentDistance, polygonMean,
} from '../public/js/geo.js';
import { DEFAULT_TERRITORY } from '../src/territory.js';

// Актуальная территория (полигон из админ-панели).
const AREA = [
  { lat: 53.679383, lng: 23.847796 },
  { lat: 53.677932, lng: 23.847238 },
  { lat: 53.677775, lng: 23.848629 },
  { lat: 53.679239, lng: 23.849087 },
];
const CENTER = { lat: 53.67858225, lng: 23.8481875 };
const M_PER_LAT = 111320;
const mPerLng = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

function toXY(p) {
  return [(p.lng - CENTER.lng) * mPerLng(CENTER.lat), (p.lat - CENTER.lat) * M_PER_LAT];
}
function fromXY(x, y) {
  return { lat: CENTER.lat + y / M_PER_LAT, lng: CENTER.lng + x / mPerLng(CENTER.lat) };
}

// Середина ребра P0–P1 и внешняя нормаль (от центра полигона наружу).
function edgeMidpointAndNormal() {
  const xy = AREA.map(toXY);
  const cx = xy.reduce((s, p) => s + p[0], 0) / xy.length;
  const cy = xy.reduce((s, p) => s + p[1], 0) / xy.length;
  const mx = (xy[0][0] + xy[1][0]) / 2;
  const my = (xy[0][1] + xy[1][1]) / 2;
  const dx = mx - cx;
  const dy = my - cy;
  const len = Math.hypot(dx, dy);
  return { mx, my, nx: dx / len, ny: dy / len };
}

/** Точка на расстоянии offsetM от середины ребра вдоль внешней нормали (+ снаружи, − внутри). */
function pointFromEdge(offsetM) {
  const { mx, my, nx, ny } = edgeMidpointAndNormal();
  return fromXY(mx + nx * offsetM, my + ny * offsetM);
}

test('полигон по умолчанию в коде и миграции соответствует актуальной территории', () => {
  assert.equal(DEFAULT_TERRITORY.length, 4);
  for (let i = 0; i < 4; i++) {
    assert.equal(DEFAULT_TERRITORY[i].lat, AREA[i].lat);
    assert.equal(DEFAULT_TERRITORY[i].lng, AREA[i].lng);
  }
});

test('haversine: 1 градус широты ≈ 111.2 км, нулевое расстояние = 0', () => {
  assert.equal(haversine(CENTER.lat, CENTER.lng, CENTER.lat, CENTER.lng), 0);
  const d = haversine(0, 0, 1, 0);
  assert.ok(Math.abs(d - 111195) < 30, `получилось ${d}`);
});

test('haversine: 100 м на восток от центра', () => {
  const ml = mPerLng(CENTER.lat);
  const p = { lat: CENTER.lat, lng: CENTER.lng + 100 / ml };
  const d = haversine(CENTER.lat, CENTER.lng, p.lat, p.lng);
  assert.ok(Math.abs(d - 100) < 0.5, `получилось ${d}`);
});

test('центр полигона (среднее вершин) строго внутри', () => {
  const mean = polygonMean(AREA);
  assert.ok(Math.abs(mean.lat - CENTER.lat) < 1e-9 && Math.abs(mean.lng - CENTER.lng) < 1e-9);
  assert.equal(pointInPolygon(CENTER.lat, CENTER.lng, AREA), true);
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, AREA, 10), true);
});

test('порядок обхода вершин (по/против часовой) не важен', () => {
  const reversed = [...AREA].reverse();
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, reversed, 10), true);
  assert.equal(isInsideTerritory(53.69, 23.848, reversed, 10), false);
});

test('запас GPS 10 м: 4 и 6 м снаружи границы засчитываются, 16 м — нет', () => {
  const out4 = pointFromEdge(4);
  const out6 = pointFromEdge(6);
  const out16 = pointFromEdge(16);
  const in6 = pointFromEdge(-6);

  assert.equal(pointInPolygon(out4.lat, out4.lng, AREA), false);
  assert.equal(isInsideTerritory(out4.lat, out4.lng, AREA, 10), true);
  assert.equal(pointInPolygon(out6.lat, out6.lng, AREA), false);
  assert.equal(isInsideTerritory(out6.lat, out6.lng, AREA, 10), true);
  assert.equal(pointInPolygon(out16.lat, out16.lng, AREA), false);
  assert.equal(isInsideTerritory(out16.lat, out16.lng, AREA, 10), false);

  assert.equal(pointInPolygon(in6.lat, in6.lng, AREA), true);
  assert.equal(isInsideTerritory(in6.lat, in6.lng, AREA, 10), true);
});

test('старая (неверная) точка 53.67883, 23.83505 теперь вне территории', () => {
  assert.equal(isInsideTerritory(53.67883, 23.83505, AREA, 10), false);
  assert.equal(isInsideTerritory(53.69, 23.848, AREA, 10), false);
  assert.equal(isInsideTerritory(52.4345, 30.9844, AREA, 10), false); // Гомель
});

test('вершины полигона считаются внутри', () => {
  for (const p of AREA) {
    assert.equal(isInsideTerritory(p.lat, p.lng, AREA, 0), true);
  }
});

test('площадь территории ≈ 1.4–1.6 га', () => {
  const area = polygonAreaM2(AREA);
  assert.ok(area > 13000 && area < 17000, `площадь ${area} м²`);
  assert.ok(polygonAreaM2(DEFAULT_TERRITORY) > 13000, 'площадь DEFAULT_TERRITORY');
});

test('некорректные данные не роняют проверку', () => {
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, [], 10), false);
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, AREA.slice(0, 2), 10), false);
  assert.equal(isInsideTerritory(NaN, CENTER.lng, AREA, 10), false);
  assert.equal(pointToSegmentDistance(0, 0, 0, 0, 0, 0), 0);
});
