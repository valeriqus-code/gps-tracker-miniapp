// Расчёты: калории, даты, агрегация статистики.

/** MET (условный метаболический эквивалент) по скорости, км/ч. 0 — стоим на месте. */
export function metForSpeed(kmh) {
  if (!(kmh >= 1.5)) return 0;
  if (kmh < 4.5) return 2.8;
  if (kmh < 5.5) return 3.5;
  if (kmh < 6.5) return 5.0;
  if (kmh < 8) return 7.0;
  if (kmh < 10) return 9.0;
  if (kmh < 12) return 11.0;
  return 12.5;
}

/** Калории за отрезок времени: MET * вес(кг) * часы. */
export function caloriesFor(durationMs, kmh, weightKg) {
  const weight = Number.isFinite(weightKg) && weightKg > 0 ? weightKg : 70;
  return metForSpeed(kmh) * weight * (durationMs / 3600000);
}

/** Средняя скорость по дистанции и времени, км/ч. */
export function avgSpeedKmh(distanceM, durationS) {
  return durationS > 0 && distanceM > 0 ? (distanceM / durationS) * 3.6 : 0;
}

/** Средний темп, секунд на километр (Infinity, если данных нет). */
export function avgPaceSecPerKm(distanceM, durationS) {
  return durationS > 0 && distanceM > 0 ? durationS / (distanceM / 1000) : Infinity;
}

// ---------------------------------------------------------------------------
// Даты (локальный часовой пояс устройства)
// ---------------------------------------------------------------------------

export function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function dateFromKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function addDaysKey(key, delta) {
  const dt = dateFromKey(key);
  dt.setDate(dt.getDate() + delta);
  return localDateKey(dt);
}

/** Понедельник недели, в которую входит дата. */
export function startOfWeekKey(key) {
  const dt = dateFromKey(key);
  const dow = (dt.getDay() + 6) % 7; // Пн = 0
  dt.setDate(dt.getDate() - dow);
  return localDateKey(dt);
}

export function weekKeys(key) {
  const start = startOfWeekKey(key);
  return Array.from({ length: 7 }, (_, i) => addDaysKey(start, i));
}

export function monthKeys(key) {
  const dt = dateFromKey(key);
  const days = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate();
  const first = localDateKey(new Date(dt.getFullYear(), dt.getMonth(), 1));
  return Array.from({ length: days }, (_, i) => addDaysKey(first, i));
}

export function lastNDaysKeys(key, n) {
  return Array.from({ length: n }, (_, i) => addDaysKey(key, i - (n - 1)));
}

// ---------------------------------------------------------------------------
// Статистика
// ---------------------------------------------------------------------------

export function workoutDateKey(w) {
  if (w.source === 'manual' && w.manual_date) return w.manual_date;
  const t = Date.parse(w.started_at);
  return Number.isFinite(t) ? localDateKey(new Date(t)) : null;
}

/** Суммирует тренировки по локальным дням: Map<YYYY-MM-DD, {steps, distance_m, duration_s, calories, count, manual}>. */
export function buildDaily(workouts) {
  const map = new Map();
  for (const w of workouts || []) {
    const key = workoutDateKey(w);
    if (!key) continue;
    let day = map.get(key);
    if (!day) {
      day = { steps: 0, distance_m: 0, duration_s: 0, calories: 0, count: 0, manual: 0 };
      map.set(key, day);
    }
    day.steps += Number(w.steps) || 0;
    day.distance_m += Number(w.distance_m) || 0;
    day.duration_s += Number(w.duration_s) || 0;
    day.calories += Number(w.calories) || 0;
    day.count += 1;
    if (w.source === 'manual') day.manual += 1;
  }
  return map;
}

/** Сумма за диапазон дат [fromKey, toKey] включительно. */
export function sumRange(dailyMap, fromKey, toKey) {
  const total = { steps: 0, distance_m: 0, duration_s: 0, calories: 0, count: 0, manual: 0 };
  for (const [key, day] of dailyMap) {
    if (key >= fromKey && key <= toKey) {
      total.steps += day.steps;
      total.distance_m += day.distance_m;
      total.duration_s += day.duration_s;
      total.calories += day.calories;
      total.count += day.count;
      total.manual += day.manual;
    }
  }
  return total;
}
