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

function routeClosingDistance(pts) {
  return haversine(pts[0][0], pts[0][1], pts[pts.length - 1][0], pts[pts.length - 1][1]);
}

function colorShares(pts) {
  const runs = buildRouteRuns(pts);
  const counts = [0, 0, 0];
  let total = 0;
  for (const r of runs) {
    counts[r.cls] += r.pts.length;
    total += r.pts.length;
  }
  return {
    runs: runs.length,
    shares: counts.map((c) => (total > 0 ? c / total : 0)),
  };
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

test('петля вписывается в территорию с запасом под «гуляние» пешехода', () => {
  const loop = fitStadiumLoop(AREA);
  assert.ok(loop);
  assert.ok(loop.a > 60 && loop.a < 85, `полудлина петли: ${loop.a}`);
  assert.ok(loop.b > 30 && loop.b < 46, `полуширина петли: ${loop.b}`);
  assert.ok(loop.laneRoom > 1.5 && loop.laneRoom <= 3, `запас для сдвигов: ${loop.laneRoom}`);
  assert.ok(loopPerimeter(AREA) > 350 && loopPerimeter(AREA) < 440);
  assert.equal(fitStadiumLoop(AREA.slice(0, 2)), null);
  assert.equal(fitStadiumLoop([]), null);
});

test('440 м за 6 минут: один почти замкнутый круг внутри территории', () => {
  const start = Date.UTC(2026, 11, 26);
  const route = buildManualRoute({ territory: AREA, distanceM: 440, durationS: 360, startMs: start });
  assert.ok(Array.isArray(route) && route.length === 1);
  const pts = route[0];
  assert.ok(pts.length >= 350 && pts.length <= 370, `точек: ${pts.length}`);
  const closing = routeClosingDistance(pts);
  // Человек не приходит точно в точку старта: допустим небольшой сдвиг, но не разрыв круга.
  assert.ok(closing < 4, `зазор на стыке круга слишком большой: ${closing} м`);
  for (const [lat, lng] of pts) {
    assert.equal(isInsideTerritory(lat, lng, AREA, 0), true, 'точка маршрута вне территории');
  }
  const mid = pts[Math.floor(pts.length / 2)];
  assert.ok(haversine(pts[0][0], pts[0][1], mid[0], mid[1]) > 50, 'середина круга должна быть на другой стороне');
  assert.equal(pts[0][2], start);
  assert.ok(Math.abs(pts[pts.length - 1][2] - (start + 360000)) <= 2);
});

test('880 м — два круга; длина пути близка к 2 × периметр петли', () => {
  const route = buildManualRoute({ territory: AREA, distanceM: 880, durationS: 600, startMs: 1000 });
  const pts = route[0];
  const closing = routeClosingDistance(pts);
  assert.ok(closing < 4.5, `зазор: ${closing} м`);
  const expected = 2 * loopPerimeter(AREA);
  const len = pathLength(pts);
  assert.ok(Math.abs(len - expected) / expected < 0.08, `длина пути ${len.toFixed(1)} vs ${expected.toFixed(1)}`);
  for (const [lat, lng] of pts) assert.equal(isInsideTerritory(lat, lng, AREA, 0), true);
});

test('900 м = 2 полных круга + 20 м (незамкнутый «хвостик»)', () => {
  const route = buildManualRoute({ territory: AREA, distanceM: 900, durationS: 720, startMs: 0 });
  const pts = route[0];
  const per = loopPerimeter(AREA);
  const expected = (900 / 440) * per;
  const len = pathLength(pts);
  assert.ok(Math.abs(len - expected) / expected < 0.08, `длина пути ${len.toFixed(1)} vs ${expected.toFixed(1)}`);
  const tail = routeClosingDistance(pts);
  assert.ok(tail > 5, `хвостик должен быть заметным: ${tail} м`);
});

test('без дистанции круги оцениваются по шагам и длине шага', () => {
  // 630 шагов × 0.7 м = 441 м → практически один круг
  const route = buildManualRoute({ territory: AREA, distanceM: 0, steps: 630, stepLengthM: 0.7, durationS: 400, startMs: 0 });
  assert.ok(route && route[0].length > 300);
  assert.ok(routeClosingDistance(route[0]) < 5, 'круг по шагам должен почти замыкаться');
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

test('ходьба не идеально ровная: сдвиги от петли, «помарки», разные маршруты при разных seed', () => {
  const loop = fitStadiumLoop(AREA);
  const route = buildManualRoute({ territory: AREA, distanceM: 880, durationS: 600, startMs: 111 });
  const pts = route[0];

  // Базовая (идеальная) петля в локальных координатах
  const base = [];
  for (let k = 0; k < 720; k++) {
    const [u, v] = stadiumPoint(loop.a, loop.b, k / 720);
    base.push([loop.originX + u * loop.ux + v * loop.vx, loop.originY + u * loop.uy + v * loop.vy]);
  }
  let maxDev = 0;
  let shifted = 0;
  for (const [lat, lng] of pts) {
    const x = (lng - loop.lng0) * loop.mPerLng;
    const y = (lat - loop.lat0) * loop.mPerLat;
    let min = Infinity;
    for (const [bx, by] of base) {
      const d = Math.hypot(x - bx, y - by);
      if (d < min) min = d;
    }
    if (min > maxDev) maxDev = min;
    if (min > 0.5) shifted += 1;
  }
  assert.ok(maxDev > 1.2 && maxDev < 5, `максимальное отклонение от ровной петли: ${maxDev.toFixed(2)} м`);
  assert.ok(shifted / pts.length > 0.2, `доля точек со сдвигом: ${(shifted / pts.length).toFixed(2)}`);

  // Детерминированность: тот же вход — тот же маршрут
  const again = buildManualRoute({ territory: AREA, distanceM: 880, durationS: 600, startMs: 111 });
  assert.deepEqual(again, route);

  // Другой seed — другая «помарка»
  const other = buildManualRoute({ territory: AREA, distanceM: 880, durationS: 600, startMs: 111, seed: 12345 });
  assert.notDeepEqual(other, route);
  for (const [lat, lng] of other[0]) assert.equal(isInsideTerritory(lat, lng, AREA, 0), true);
});

test('все точки остаются внутри территории для разных записей и seed', () => {
  const cases = [
    { distanceM: 440, durationS: 300 },
    { distanceM: 1200, durationS: 720 },
    { distanceM: 2400, durationS: 1800 },
    { distanceM: 0, steps: 5000, durationS: 2400 },
    { distanceM: 5000, durationS: 1200 },
    { distanceM: 300, durationS: 600, seeds: [1, 2, 3, 4, 5] },
  ];
  for (const c of cases) {
    for (const s of c.seeds || [42]) {
      const route = buildManualRoute({ territory: AREA, distanceM: c.distanceM || 0, durationS: c.durationS, steps: c.steps || 0, startMs: 0, seed: s });
      assert.ok(route, 'маршрут должен генерироваться');
      for (const [lat, lng] of route[0]) {
        assert.equal(isInsideTerritory(lat, lng, AREA, 0), true, `точка вне территории (${c.distanceM} м, seed ${s})`);
      }
    }
  }
});

test('темп плавает: ходьба 4.4 км/ч — в основном жёлтая без красного, бег 9 км/ч — оранжево-красный без жёлтого', () => {
  const walk = buildManualRoute({ territory: AREA, distanceM: 440, durationS: 360, startMs: 0 });
  const walkColors = colorShares(walk[0]);
  assert.equal(walkColors.shares[2], 0, 'при ходьбе не должно быть красных участков');
  assert.ok(walkColors.shares[0] >= 0.6, `доля жёлтого при ходьбе: ${walkColors.shares[0].toFixed(2)}`);

  const brisk = buildManualRoute({ territory: AREA, distanceM: 1200, durationS: 720, startMs: 0 });
  const briskColors = colorShares(brisk[0]);
  assert.ok(briskColors.shares[1] > 0.3, `при 6 км/ч должен быть оранжевый: ${JSON.stringify(briskColors.shares)}`);
  assert.equal(briskColors.shares[2], 0, 'при 6 км/ч не должно быть красного');

  const run = buildManualRoute({ territory: AREA, distanceM: 880, durationS: 352, startMs: 0 });
  const runColors = colorShares(run[0]);
  assert.equal(runColors.shares[0], 0, 'при беге не должно быть жёлтых участков');
  assert.ok(runColors.shares[2] >= 0.15, `доля красного при беге: ${runColors.shares[2].toFixed(2)}`);
  assert.ok(runColors.runs >= 2, 'из-за плавающего темпа цвет должен меняться вдоль линии');
});
