import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRouteRuns, classifySpeed, ROUTE_CLASS_COLORS, ROUTE_SPEED_THRESHOLDS_KMH,
} from '../public/js/route-pace.js';
import { haversine } from '../public/js/geo.js';

const LAT0 = 53.6785;
const LNG0 = 23.8482;

/** Строит прямолинейный сегмент, движущийся на восток с заданной скоростью (км/ч). */
function straightSegment(speedKmh, { seconds = 10, dtMs = 1000, startT = 1_760_000_000_000, lngPerMeter } = {}) {
  const mPerLng = lngPerMeter || 111320 * Math.cos((LAT0 * Math.PI) / 180);
  const pts = [];
  let distM = 0;
  const steps = Math.round((seconds * 1000) / dtMs);
  for (let i = 0; i <= steps; i++) {
    pts.push([LAT0, LNG0 + distM / mPerLng, startT + i * dtMs]);
    distM += (speedKmh / 3.6) * (dtMs / 1000);
  }
  return pts;
}

function concatSegments(...segments) {
  // Склеиваем с сохранением непрерывного времени и небольшим сдвигом по широте
  const out = [];
  let lastT = -Infinity;
  let offsetLat = 0;
  for (const seg of segments) {
    const shift = lastT === -Infinity ? 0 : lastT + 1000 - seg[0][2];
    for (const p of seg) {
      out.push([p[0] + offsetLat, p[1], p[2] + shift]);
    }
    lastT = out[out.length - 1][2];
    offsetLat += 0.0002;
  }
  return out;
}

test('пороги скорости и классы', () => {
  assert.deepEqual(ROUTE_SPEED_THRESHOLDS_KMH, [5, 8]);
  assert.equal(classifySpeed(0), 0);
  assert.equal(classifySpeed(4.9), 0);
  assert.equal(classifySpeed(5.0), 1);
  assert.equal(classifySpeed(7.9), 1);
  assert.equal(classifySpeed(8.0), 2);
  assert.equal(classifySpeed(15), 2);
});

test('меньше двух точек — участков нет', () => {
  assert.deepEqual(buildRouteRuns([]), []);
  assert.deepEqual(buildRouteRuns([[LAT0, LNG0, 1]]), []);
  assert.deepEqual(buildRouteRuns(null), []);
});

test('медленная ходьба 3.5 км/ч → вся линия жёлтая (класс 0)', () => {
  const seg = straightSegment(3.5, { seconds: 12 });
  const runs = buildRouteRuns(seg);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].cls, 0);
  assert.equal(runs[0].pts.length, seg.length);
});

test('бег 10 км/ч → вся линия красная (класс 2)', () => {
  const seg = straightSegment(10, { seconds: 12 });
  const runs = buildRouteRuns(seg);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].cls, 2);
});

test('ходьба 5.5 км/ч → оранжевая (класс 1)', () => {
  const seg = straightSegment(5.5, { seconds: 12 });
  const runs = buildRouteRuns(seg);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].cls, 1);
});

test('разгон с 3 до 11 км/ч даёт жёлтый → оранжевый → красный участки', () => {
  const slow = straightSegment(3.2, { seconds: 10 });
  const mid = straightSegment(6.2, { seconds: 10 });
  const fast = straightSegment(11, { seconds: 10 });
  // сдвигаем по широте, чтобы склейка не прыгала по расстоянию
  const seg = concatSegments(slow, mid, fast);
  const runs = buildRouteRuns(seg);
  const classes = runs.map((r) => r.cls);
  assert.ok(classes.includes(0), `нет жёлтого участка: ${classes}`);
  assert.ok(classes.includes(1), `нет оранжевого участка: ${classes}`);
  assert.ok(classes.includes(2), `нет красного участка: ${classes}`);
  // классы не обязаны идти строго монотонно из-за сглаживания, но первый и последний предсказуемы
  assert.equal(classes[0], 0, `первый участок должен быть жёлтым: ${classes}`);
  assert.equal(classes[classes.length - 1], 2, `последний участок должен быть красным: ${classes}`);
});

test('участки стыкуются без разрывов: конец одного = начало следующего', () => {
  const seg = concatSegments(straightSegment(3.2, { seconds: 8 }), straightSegment(11, { seconds: 8 }));
  const runs = buildRouteRuns(seg);
  assert.ok(runs.length >= 2, `ожидалось ≥2 участка, получено ${runs.length}`);
  for (let i = 0; i < runs.length - 1; i++) {
    const end = runs[i].pts[runs[i].pts.length - 1];
    const start = runs[i + 1].pts[0];
    assert.deepEqual(end, start, `разрыв между участками ${i} и ${i + 1}`);
  }
  // суммарное число точек с учётом общих стыковых = n + (runs - 1)
  const totalPts = runs.reduce((s, r) => s + r.pts.length, 0);
  assert.equal(totalPts, seg.length + (runs.length - 1));
});

test('стояние на месте (дрожание GPS ±0.3 м) не даёт красных/оранжевых участков', () => {
  const pts = [];
  const base = 1_760_100_000_000;
  for (let i = 0; i <= 20; i++) {
    const jitter = (i % 2 === 0 ? 1 : -1) * 0.3; // ±0.3 м
    pts.push([LAT0, LNG0 + jitter / 65800, base + i * 1000]);
  }
  const runs = buildRouteRuns(pts);
  assert.ok(runs.length >= 1);
  for (const run of runs) assert.equal(run.cls, 0, `неожиданный класс ${run.cls} при стоянии`);
});

test('цвета классов соответствуют тёплой гамме (жёлтый → оранжевый → красный)', () => {
  assert.equal(ROUTE_CLASS_COLORS.length, 3);
  assert.equal(ROUTE_CLASS_COLORS[0], '#ffd60a');
  assert.equal(ROUTE_CLASS_COLORS[1], '#ff9f0a');
  assert.equal(ROUTE_CLASS_COLORS[2], '#ff453a');
});

test('скорость оценивается по реальному расстоянию (haversine)', () => {
  // 3 точки за 4 секунды: проверяем, что участок классифицируется как медленный
  const d = (3.0 / 3.6) * 4; // 3.33 м за 4 с
  const ml = 111320 * Math.cos((LAT0 * Math.PI) / 180);
  const seg = [
    [LAT0, LNG0, 1000],
    [LAT0, LNG0 + (d / 2) / ml, 3000],
    [LAT0, LNG0 + d / ml, 5000],
  ];
  const real = haversine(seg[0][0], seg[0][1], seg[2][0], seg[2][1]);
  assert.ok(Math.abs(real - d) < 0.05);
  const runs = buildRouteRuns(seg);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].cls, 0);
});
