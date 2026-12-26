import test from 'node:test';
import assert from 'node:assert/strict';
import {
  haversine, isInsideTerritory, pointInPolygon, polygonAreaM2, pointToSegmentDistance,
} from '../public/js/geo.js';

const STADIUM = [
  { lat: 53.679728, lng: 23.834515 },
  { lat: 53.679615, lng: 23.836005 },
  { lat: 53.678234, lng: 23.835623 },
  { lat: 53.678370, lng: 23.834132 },
];
const CENTER = { lat: 53.67883, lng: 23.83505 };

// Точка на восточной границе полигона на широте центра:
// ребро (53.679615, 23.836005) → (53.678234, 23.835623).
function eastEdgeLngAtCenterLat() {
  const a = STADIUM[1];
  const b = STADIUM[2];
  const t = (a.lat - CENTER.lat) / (a.lat - b.lat);
  return a.lng + (b.lng - a.lng) * t;
}

test('haversine: 1 градус широты ≈ 111.2 км, нулевое расстояние = 0', () => {
  assert.equal(haversine(CENTER.lat, CENTER.lng, CENTER.lat, CENTER.lng), 0);
  const d = haversine(0, 0, 1, 0);
  assert.ok(Math.abs(d - 111195) < 30, `получилось ${d}`);
});

test('haversine: 100 м на восток от центра', () => {
  const mPerLng = haversine(CENTER.lat, CENTER.lng, CENTER.lat, CENTER.lng + 0.001) / 0.001;
  const lng = CENTER.lng + 100 / mPerLng;
  const d = haversine(CENTER.lat, CENTER.lng, CENTER.lat, lng);
  assert.ok(Math.abs(d - 100) < 0.5, `получилось ${d}`);
});

test('центр стадиона строго внутри полигона', () => {
  assert.equal(pointInPolygon(CENTER.lat, CENTER.lng, STADIUM), true);
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, STADIUM, 10), true);
});

test('порядок обхода вершин (по/против часовой) не важен', () => {
  const reversed = [...STADIUM].reverse();
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, reversed, 10), true);
  assert.equal(isInsideTerritory(53.69, 23.835, reversed, 10), false);
});

test('запас GPS 10 м: точка в 4 м снаружи границы засчитывается, в 16 м — нет', () => {
  const edgeLng = eastEdgeLngAtCenterLat();
  const mPerLng = haversine(CENTER.lat, edgeLng, CENTER.lat, edgeLng + 0.001) / 0.001;
  const outside4m = { lat: CENTER.lat, lng: edgeLng + 4 / mPerLng };
  const outside6m = { lat: CENTER.lat, lng: edgeLng + 6 / mPerLng };
  const outside16m = { lat: CENTER.lat, lng: edgeLng + 16 / mPerLng };
  const inside6m = { lat: CENTER.lat, lng: edgeLng - 6 / mPerLng };

  assert.equal(pointInPolygon(outside4m.lat, outside4m.lng, STADIUM), false);
  assert.equal(isInsideTerritory(outside4m.lat, outside4m.lng, STADIUM, 10), true);
  assert.equal(isInsideTerritory(outside6m.lat, outside6m.lng, STADIUM, 10), true);
  assert.equal(isInsideTerritory(outside16m.lat, outside16m.lng, STADIUM, 10), false);
  assert.equal(pointInPolygon(inside6m.lat, inside6m.lng, STADIUM), true);
  assert.equal(isInsideTerritory(inside6m.lat, inside6m.lng, STADIUM, 10), true);
});

test('точка далеко за пределами стадиона не засчитывается', () => {
  assert.equal(isInsideTerritory(53.69, 23.835, STADIUM, 10), false);
  assert.equal(isInsideTerritory(53.67883, 23.84, STADIUM, 10), false);
  assert.equal(isInsideTerritory(52.4345, 30.9844, STADIUM, 10), false); // Гомель
});

test('вершина полигона считается внутри', () => {
  for (const p of STADIUM) {
    assert.equal(isInsideTerritory(p.lat, p.lng, STADIUM, 0), true);
  }
});

test('площадь стадиона ≈ 1.5–2.5 га', () => {
  const area = polygonAreaM2(STADIUM);
  assert.ok(area > 12000 && area < 25000, `площадь ${area} м²`);
});

test('некорректные данные не роняют проверку', () => {
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, [], 10), false);
  assert.equal(isInsideTerritory(CENTER.lat, CENTER.lng, STADIUM.slice(0, 2), 10), false);
  assert.equal(isInsideTerritory(NaN, CENTER.lng, STADIUM, 10), false);
  assert.equal(pointToSegmentDistance(0, 0, 0, 0, 0, 0), 0);
});
