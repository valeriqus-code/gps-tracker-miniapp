import test from 'node:test';
import assert from 'node:assert/strict';
import { StepDetector } from '../public/js/steps.js';

const G = 9.80665;

/** Симуляция колебаний телефона: вертикальная ось Z = g + amp*sin(2πft). */
function simulate(detector, { seconds, freqHz, amp, dtMs = 20, startT = 0, noiseAmp = 0 }) {
  let steps = 0;
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const total = Math.round((seconds * 1000) / dtMs);
  for (let i = 0; i < total; i++) {
    const t = startT + i * dtMs;
    const phase = (t / 1000) * 2 * Math.PI * freqHz;
    const z = G + amp * Math.sin(phase) + (noiseAmp ? (rand() - 0.5) * 2 * noiseAmp : 0);
    const x = 0.3 * Math.sin(phase * 0.7);
    const y = 1.1 * Math.sin((phase * 0.5) + Math.PI / 2);
    if (detector.push(x, y, z, t)) steps += 1;
  }
  return steps;
}

test('ходьба 1.8 Гц: число шагов ≈ частоте × времени', () => {
  const det = new StepDetector();
  const steps = simulate(det, { seconds: 12, freqHz: 1.8, amp: 2.6 });
  assert.ok(steps >= 20 && steps <= 23, `шагов: ${steps}, ожидалось ≈ 22`);
});

test('бег 2.8 Гц: шаги считаются, частота не режется', () => {
  const det = new StepDetector();
  const steps = simulate(det, { seconds: 12, freqHz: 2.8, amp: 3.8 });
  assert.ok(steps >= 31 && steps <= 35, `шагов: ${steps}, ожидалось ≈ 34`);
});

test('лёгкая ходьба с шумом датчика', () => {
  const det = new StepDetector();
  const steps = simulate(det, { seconds: 15, freqHz: 1.7, amp: 1.6, noiseAmp: 0.15 });
  assert.ok(steps >= 22 && steps <= 28, `шагов: ${steps}, ожидалось ≈ 25`);
});

test('телефон лежит неподвижно: ложных шагов нет', () => {
  const det = new StepDetector();
  const steps = simulate(det, { seconds: 10, freqHz: 2, amp: 0.1 });
  assert.equal(steps, 0);
});

test('тряска 6 Гц: фильтр подавляет почти все «шаги»', () => {
  const det = new StepDetector();
  const steps = simulate(det, { seconds: 8, freqHz: 6, amp: 4.5 });
  assert.ok(steps <= 1, `тряска насчитала ${steps} шагов`);
});

test('тряска 4.2 Гц тоже распознаётся как тряска', () => {
  const det = new StepDetector();
  const steps = simulate(det, { seconds: 8, freqHz: 4.2, amp: 3.5 });
  assert.ok(steps <= 2, `тряска насчитала ${steps} шагов`);
});

test('после тряски счёт восстанавливается на спокойной ходьбе', () => {
  const det = new StepDetector();
  const shaken = simulate(det, { seconds: 5, freqHz: 6, amp: 4.5 });
  const walked = simulate(det, { seconds: 8, freqHz: 1.8, amp: 2.6, startT: 5000 });
  assert.ok(shaken <= 1, `тряска: ${shaken}`);
  assert.ok(walked >= 13 && walked <= 16, `после тряски насчитано ${walked}, ожидалось ≈ 14`);
});

test('резкий одиночный скачок (удар) не считается шагом', () => {
  const det = new StepDetector();
  let steps = 0;
  for (let i = 0; i < 50; i++) {
    if (det.push(0, 0, G, i * 20)) steps++;
  }
  if (det.push(0, 0, G + 45, 1000)) steps++; // удар 45 м/с²
  for (let i = 51; i < 150; i++) {
    if (det.push(0, 0, G, i * 20)) steps++;
  }
  assert.equal(steps, 0);
});

test('короткие серии шагов после долгой паузы в данных', () => {
  const det = new StepDetector();
  const first = simulate(det, { seconds: 4, freqHz: 1.8, amp: 2.6, startT: 0 });
  // пауза 3 секунды без данных, затем снова ходьба
  const second = simulate(det, { seconds: 4, freqHz: 1.8, amp: 2.6, startT: 7000 });
  assert.ok(first >= 6 && first <= 8, `первая серия: ${first}`);
  assert.ok(second >= 6 && second <= 8, `вторая серия: ${second}`);
});

test('некорректные значения игнорируются', () => {
  const det = new StepDetector();
  assert.equal(det.push(NaN, 0, G, 0), false);
  assert.equal(det.push(0, 0, G, NaN), false);
  assert.equal(det.push(0, 0, G, 20), false); // инициализация baseline
  assert.equal(det.push(0, 0, G, 40), false);
  det.reset();
  assert.equal(det.baseline, null);
});
