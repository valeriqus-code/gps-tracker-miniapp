import test from 'node:test';
import assert from 'node:assert/strict';
import {
  metForSpeed, caloriesFor, localDateKey, dateFromKey, addDaysKey, startOfWeekKey,
  weekKeys, monthKeys, lastNDaysKeys, workoutDateKey, buildDaily, sumRange,
} from '../public/js/calc.js';

test('MET: стояние = 0, ходьба/бег растут со скоростью', () => {
  assert.equal(metForSpeed(0), 0);
  assert.equal(metForSpeed(1.2), 0);
  assert.equal(metForSpeed(4), 2.8);
  assert.equal(metForSpeed(5), 3.5);
  assert.equal(metForSpeed(6), 5.0);
  assert.equal(metForSpeed(7.5), 7.0);
  assert.equal(metForSpeed(9), 9.0);
  assert.equal(metForSpeed(11), 11.0);
  assert.equal(metForSpeed(15), 12.5);
});

test('калории: MET × вес × время', () => {
  // 1 час ходьбы 5 км/ч (MET 3.5) при весе 80 кг = 280 ккал
  assert.ok(Math.abs(caloriesFor(3600_000, 5, 80) - 280) < 1e-9);
  // стояние не добавляет активных калорий
  assert.equal(caloriesFor(60_000, 0, 80), 0);
  // вес по умолчанию 70 кг при некорректном значении
  assert.ok(Math.abs(caloriesFor(3600_000, 5, 0) - 245) < 1e-9);
});

test('даты: локальные ключи и арифметика дней', () => {
  assert.equal(localDateKey(new Date(2026, 11, 26, 15, 30)), '2026-12-26');
  assert.equal(localDateKey(new Date(2026, 0, 5, 0, 0)), '2026-01-05');
  assert.equal(addDaysKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysKey('2026-03-01', -1), '2026-02-28');
  assert.equal(addDaysKey('2024-03-01', -1), '2024-02-29');
  assert.equal(dateFromKey('2026-12-26').getDate(), 26);
});

test('неделя начинается с понедельника (26.12.2026 — суббота)', () => {
  assert.equal(startOfWeekKey('2026-12-26'), '2026-12-21');
  assert.deepEqual(weekKeys('2026-12-26'), [
    '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27',
  ]);
  // воскресенье относится к той же неделе
  assert.equal(startOfWeekKey('2026-12-27'), '2026-12-21');
  // понедельник — начало своей недели
  assert.equal(startOfWeekKey('2026-12-21'), '2026-12-21');
});

test('месяц и последние N дней', () => {
  assert.equal(monthKeys('2026-12-26').length, 31);
  assert.equal(monthKeys('2026-12-26')[0], '2026-12-01');
  assert.equal(monthKeys('2026-12-26')[30], '2026-12-31');
  assert.equal(monthKeys('2026-02-10').length, 28);
  assert.equal(monthKeys('2024-02-10').length, 29);
  assert.deepEqual(lastNDaysKeys('2026-12-26', 3), ['2026-12-24', '2026-12-25', '2026-12-26']);
});

test('группировка по дням: трековые и ручные записи', () => {
  const trackDec26 = {
    id: 't1', source: 'track', started_at: new Date(2026, 11, 26, 10, 0, 0).toISOString(),
    steps: 5000, distance_m: 4000, duration_s: 2400, calories: 200,
  };
  const trackDec25 = {
    id: 't2', source: 'track', started_at: new Date(2026, 11, 25, 23, 30, 0).toISOString(),
    steps: 1000, distance_m: 800, duration_s: 600, calories: 40,
  };
  const manualDec26 = {
    id: 'm1', source: 'manual', manual_date: '2026-12-26',
    started_at: '2026-12-26T00:00:00.000Z', steps: 2000, distance_m: 1500, duration_s: 900, calories: 70,
  };
  const manualDec20 = {
    id: 'm2', source: 'manual', manual_date: '2026-12-20',
    started_at: '2026-12-20T00:00:00.000Z', steps: 3000, distance_m: 2200, duration_s: 1200, calories: 90,
  };

  assert.equal(workoutDateKey(trackDec26), '2026-12-26');
  assert.equal(workoutDateKey(manualDec20), '2026-12-20');

  const daily = buildDaily([trackDec26, trackDec25, manualDec26, manualDec20]);
  assert.equal(daily.get('2026-12-26').steps, 7000);
  assert.equal(daily.get('2026-12-26').count, 2);
  assert.equal(daily.get('2026-12-26').manual, 1);
  assert.equal(daily.get('2026-12-25').steps, 1000);
  assert.equal(daily.get('2026-12-20').distance_m, 2200);

  // текущая неделя 21–27 декабря
  const week = sumRange(daily, '2026-12-21', '2026-12-27');
  assert.equal(week.steps, 8000);
  assert.equal(week.count, 3);
  assert.equal(week.manual, 1);

  // день
  const day = sumRange(daily, '2026-12-26', '2026-12-26');
  assert.equal(day.steps, 7000);
  assert.equal(day.distance_m, 5500);
});
