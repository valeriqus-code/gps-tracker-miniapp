import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFormNumber, formatFormNumber, estimateCaloriesPreview,
} from '../public/js/metrics-form.js';
import { avgSpeedKmh, avgPaceSecPerKm } from '../public/js/calc.js';

test('parseFormNumber: точка, запятая, пробелы, пустые и некорректные значения', () => {
  assert.equal(parseFormNumber('12.5'), 12.5);
  assert.equal(parseFormNumber('12,5'), 12.5);
  assert.equal(parseFormNumber(' 0.9 '), 0.9);
  assert.equal(parseFormNumber('1 000'), 1000);
  assert.equal(parseFormNumber(''), NaN);
  assert.equal(parseFormNumber('   '), NaN);
  assert.equal(parseFormNumber('abc'), NaN);
  assert.equal(parseFormNumber(null), NaN);
  assert.equal(parseFormNumber(undefined), NaN);
});

test('formatFormNumber: округление и пустая строка для невалидных чисел', () => {
  assert.equal(formatFormNumber(1.23456, 3), '1.235');
  assert.equal(formatFormNumber(2, 2), '2');
  assert.equal(formatFormNumber(2.18181818, 3), '2.182');
  assert.equal(formatFormNumber(10.90909, 2), '10.91');
  assert.equal(formatFormNumber(0, 2), '0');
  assert.equal(formatFormNumber(NaN, 2), '');
  assert.equal(formatFormNumber(Infinity, 2), '');
});

test('оценка калорий в форме совпадает с серверной логикой', () => {
  // 12 минут при 4.5 км/ч (MET 3.5), вес 70 кг → 49 ккал (как в smoke-тесте)
  assert.equal(estimateCaloriesPreview(70, 4.5, 12), 49);
  // 30 минут при 9.5 км/ч (MET 9), вес 80 кг → 360 ккал
  assert.equal(estimateCaloriesPreview(80, 9.5, 30), 360);
  // при 10 км/ч MET уже 11 → 440 ккал
  assert.equal(estimateCaloriesPreview(80, 10, 30), 440);
  // стояние/очень медленно — MET 2.0
  assert.equal(estimateCaloriesPreview(70, 0, 10), 23);
  // нет времени — 0
  assert.equal(estimateCaloriesPreview(70, 6, 0), 0);
  // некорректный вес → 70 кг
  assert.equal(estimateCaloriesPreview(0, 4.5, 12), 49);
});

test('связка дистанция / время / скорость / темп', () => {
  // 1 км за 10 минут = 6 км/ч, темп 10:00
  assert.equal(avgSpeedKmh(1000, 600), 6);
  assert.equal(avgPaceSecPerKm(1000, 600), 600);

  // темп 5:30 /км → скорость 10.91 км/ч; за 12 мин дистанция ≈ 2.182 км (округление поля до 3 знаков)
  const speed = 60 / 5.5;
  const distKmInput = Number(formatFormNumber(speed * (12 / 60), 3));
  assert.equal(distKmInput, 2.182);
  const distM = Math.round(distKmInput * 1000 * 10) / 10;
  assert.equal(distM, 2182);
  assert.equal(formatFormNumber(speed, 2), '10.91');
  // обратный пересчёт из сохранённых значений (как при открытии формы на редактирование)
  assert.equal(formatFormNumber(avgSpeedKmh(2182, 720), 2), '10.91');
  assert.equal(Math.round(avgPaceSecPerKm(2182, 720)), 330);

  // нулевые/пустые данные не дают деления на ноль
  assert.equal(avgSpeedKmh(0, 600), 0);
  assert.equal(avgSpeedKmh(1000, 0), 0);
  assert.equal(avgPaceSecPerKm(1000, 0), Infinity);
  assert.equal(avgPaceSecPerKm(0, 600), Infinity);
});
