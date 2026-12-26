import test from 'node:test';
import assert from 'node:assert/strict';
import { buildManualRoute, fitStadiumLoop, stadiumPoint, LAP_LENGTH_M } from '../src/manual-route.js';
import { isInsideTerritory, haversine } from '../public/js/geo.js';
import { buildRouteRuns } from '../public/js/route-pace.js';

const AREA = [
  { lat: 53.679383, lng: 23.847796 },
  { lat: 53.677932, lng: 23.847238 },
  { lat: 53.677775, lng: 23.848629 },
  { lat: 53.679239, lng: 23.849087 },
];

function pathLength(seg) {
  let sum = 0;
  for (let i = 1; i < seg.length; i++) sum += haversine(seg[i - 1][0], seg[i - 1][1], seg[i][0], seg[i][1]);
  return sum;
}

function loopPerimeter(territory) {
  const loop = fitStadiumLoop(territory);
  assert.ok(loop, 'петля должна вписываться в территорию');
  return 4 * Math.max(loop.a - loop.b, 0) + 2 * Math.PI * loop.b;
}

test('1 круг = 440 м', () => {
  assert.equal(LAP_LENGTH_M, 440);
});

test('точка стадионной петли замыкается за полный оборот', () => {
  const a = 76;
  const b = 40;
  const p0 = stadiumPoint(a, b, 0);
  const p1 = stadiumPoint(a, b, 1);
  const pMid = stadiumPoint(a, b, 0.5);
  assert.ok(Math.hypot(p0[0] - p1[0], p0[1] - p1[1]) < 1e-9, 'конец оборота совпадает с началом');
  assert.ok(Math.hypot(p0[0] - pMid[0], p0[1] - pMid[1]) > 80, 'половина оборота — противоположная сторона');
});

test('петля вписывается в территорию и не выходит за границу', () => {
  const loop = fitStadiumLoop(AREA);
  assert.ok(loop);
  assert.ok(loop.a > 60 && loop.a < 85, `полудлина петли: ${loop.a}`);
  assert.ok(loop.b > 30 && loop.b < 46, `полуширина петли: ${loop.b}`);
  assert.ok(loopPerimeter(AREA) > 350 && loopPerimeter(AREA) < 440);
  assert.equal(fitStadiumLoop(AREA.slice(0, 2)), null);
  assert.equal(fitStadiumLoop([]), null);
});

test('440 м за 6 минут: ровно один замкнутый круг внутри территории', () => {
  const start = Date.UTC(2026, 11, 26);
  const route = buildManualRoute({ territory: AREA, distanceM: 440, durationS: 360, startMs: start });
  assert.ok(Array.isArray(route) && route.length === 1);
  const pts = route[0];
  assert.ok(pts.length >= 300 && pts.length <= 400, `точек: ${pts.length}`);
  const closing = haversine(pts[0][0], pts[0][1], pts[pts.length - 1][0], pts[pts.length - 1][1]);
  assert.ok(closing < 0.5, `зазор на стыке круга: ${closing} м`);
  for (const [lat, lng] of pts) {
    assert.equal(isInsideTerritory(lat, lng, AREA, 0), true, 'точка маршрута вне территории');
  }
  const mid = pts[Math.floor(pts.length / 2)];
  assert.ok(haversine(pts[0][0], pts[0][1], mid[0], mid[1]) > 60, 'середина круга должна быть на другой стороне');
  assert.equal(pts[0][2], start);
  assert.ok(Math.abs(pts[pts.length - 1][2] - (start + 360000)) <= 2);
});

test('880 м — два круга, длина пути ≈ 2 × периметр петли', () => {
  const route = buildManualRoute({ territory: AREA, distanceM: 880, durationS: 600, startMs: 1000 });
  const pts = route[0];
  const closing = haversine(pts[0][0], pts[0][1], pts[pts.length - 1][0], pts[pts.length - 1][1]);
  assert.ok(closing < 0.5, `зазор: ${closing} м`);
  const expected = 2 * loopPerimeter(AREA);
  const len = pathLength(pts);
  assert.ok(Math.abs(len - expected) < 4, `длина пути ${len.toFixed(1)} vs ${expected.toFixed(1)}`);
});

test('900 м = 2 полных круга + 20 м (незамкнутый «хвостик»)', () => {
  const route = buildManualRoute({ territory: AREA, distanceM: 900, durationS: 720, startMs: 0 });
  const pts = route[0];
  const per = loopPerimeter(AREA);
  const expected = (900 / 440) * per;
  const len = pathLength(pts);
  assert.ok(Math.abs(len - expected) < 4, `длина пути ${len.toFixed(1)} vs ${expected.toFixed(1)}`);
  const tail = routeClosingDistance(pts);
  assert.ok(tail > 5, `хвостик должен быть заметным: ${tail} м`);
});

function routeClosingDistance(pts) {
  return haversine(pts[0][0], pts[0][1], pts[pts.length - 1][0], pts[pts.length - 1][1]);
}

test('без дистанции круги оцениваются по шагам и длине шага', () => {
  // 630 шагов × 0.7 м = 441 м → практически один замкнутый круг
  const route = buildManualRoute({ territory: AREA, distanceM: 0, steps: 630, stepLengthM: 0.7, durationS: 400, startMs: 0 });
  assert.ok(route && route[0].length > 300);
  const closing = routeClosingDistance(route[0]);
  assert.ok(closing < 3, `зазор: ${closing} м`);
  // без дистанции и шагов маршрута нет
  assert.equal(buildManualRoute({ territory: AREA, distanceM: 0, steps: 0, durationS: 100 }), null);
  assert.equal(buildManualRoute({ territory: AREA, distanceM: 0, durationS: 100 }), null);
});

test('если время не задано — оно оценивается по 5 км/ч', () => {
  const route = buildManualRoute({ territory: AREA, distanceM: 440, durationS: 0, startMs: 0 });
  const pts = route[0];
  assert.ok(pts.length > 300);
  assert.ok(pts[pts.length - 1][2] > 0, 'метки времени должны быть заполнены');
});

test('длина маршрута ограничена 3000 точками даже при длинной записи', () => {
  const route = buildManualRoute({ territory: AREA, distanceM: 5000, durationS: 86400, startMs: 0 });
  assert.ok(route[0].length <= 3001, `точек: ${route[0].length}`);
});

test('раскраска по скорости: ходьба 4.4 км/ч — жёлтая, бег 9 км/ч — красная', () => {
  const walk = buildManualRoute({ territory: AREA, distanceM: 440, durationS: 360, startMs: 0 });
  const walkRuns = buildRouteRuns(walk[0]);
  assert.ok(walkRuns.length >= 1);
  assert.ok(walkRuns.every((r) => r.cls === 0), `ожидался жёлтый: ${walkRuns.map((r) => r.cls)}`);

  const run = buildManualRoute({ territory: AREA, distanceM: 880, durationS: 352, startMs: 0 });
  const runRuns = buildRouteRuns(run[0]);
  assert.ok(runRuns.length >= 1);
  assert.ok(runRuns.every((r) => r.cls === 2), `ожидался красный: ${runRuns.map((r) => r.cls)}`);
});
