// Связанная форма метрик тренировки для админ-редактора:
// шаги, дистанция (км), время (мин), скорость (км/ч), темп (мин + сек на км), калории (ккал).
//
// Дистанция, время, скорость и темп связаны:
//   • время или дистанция → пересчитываются скорость и темп;
//   • скорость → при заданном времени меняется дистанция (или при заданной дистанции — время), темп = 60 / скорость;
//   • темп → скорость = 60 / темп, дальше как при изменении скорости.
// Калории пересчитываются автоматически, пока администратор не введёт своё значение вручную.
import { metForSpeed, avgSpeedKmh, avgPaceSecPerKm } from './calc.js';

export function parseFormNumber(value) {
  if (value === null || value === undefined) return NaN;
  const s = String(value).trim().replace(/\s+/g, '').replace(',', '.');
  if (s === '') return NaN;
  return Number(s);
}

export function formatFormNumber(value, digits = 3) {
  if (!Number.isFinite(value)) return '';
  return String(Number(value.toFixed(digits)));
}

/** Оценка калорий для предпросмотра (та же логика, что на сервере). */
export function estimateCaloriesPreview(weightKg, speedKmh, durationMin) {
  if (!(durationMin > 0)) return 0;
  const weight = weightKg > 0 ? weightKg : 70;
  const met = speedKmh >= 1.5 ? metForSpeed(speedKmh) : 2.0;
  return Math.round(met * weight * (durationMin / 60));
}

const FIELDS = ['steps', 'distKm', 'timeMin', 'speed', 'paceMin', 'paceSec', 'kcal'];

export class MetricsForm {
  /**
   * @param {HTMLElement} root — контейнер, внутри которого есть элементы с [data-metric="..."]
   * @param {{ weightKg?: number }} [options]
   */
  constructor(root, { weightKg = 70 } = {}) {
    this.root = root;
    this.weightKg = weightKg > 0 ? weightKg : 70;
    // Для новой записи калории считаются автоматически, пока пользователь не введёт своё значение.
    this.kcalLocked = false;
    this.timeHint = root.querySelector('[data-metric-hint="time"]');
    this.f = {};
    for (const key of FIELDS) this.f[key] = root.querySelector(`[data-metric="${key}"]`);

    this.f.kcal?.addEventListener('input', () => {
      this.kcalLocked = this.f.kcal.value.trim() !== '';
    });
    this.f.timeMin?.addEventListener('input', () => this._onTime());
    this.f.distKm?.addEventListener('input', () => this._onDist());
    this.f.speed?.addEventListener('input', () => this._onSpeed());
    this.f.paceMin?.addEventListener('input', () => this._onPace());
    this.f.paceSec?.addEventListener('input', () => this._onPace());
    this._updateTimeHint();
  }

  _num(key) {
    return parseFormNumber(this.f[key]?.value);
  }

  _set(key, value, digits) {
    const el = this.f[key];
    if (!el || document.activeElement === el) return;
    el.value = formatFormNumber(value, digits);
  }

  _positive(key) {
    const v = this._num(key);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  _updateTimeHint() {
    if (!this.timeHint) return;
    const t = this._positive('timeMin');
    if (t > 0) {
      const total = Math.round(t * 60);
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      const tail = `${String(s).padStart(2, '0')} с`;
      this.timeHint.textContent = h > 0
        ? `= ${h} ч ${String(m).padStart(2, '0')} мин ${tail}`
        : `= ${m} мин ${tail}`;
    } else {
      this.timeHint.textContent = '';
    }
  }

  _updateCalories(speedKmh) {
    if (this.kcalLocked || !this.f.kcal) return;
    const timeMin = this._positive('timeMin');
    if (timeMin > 0) this.f.kcal.value = String(estimateCaloriesPreview(this.weightKg, speedKmh, timeMin));
  }

  /** Записывает скорость, темп и (при необходимости) калории по известной скорости. */
  _applyDerived(speedKmh, { writeSpeed = true } = {}) {
    if (writeSpeed) this._set('speed', speedKmh, 2);
    if (speedKmh > 0.01) {
      const paceTotal = Math.round(3600 / speedKmh);
      this._set('paceMin', Math.floor(paceTotal / 60), 0);
      this._set('paceSec', paceTotal % 60, 0);
    } else {
      this._set('paceMin', NaN, 0);
      this._set('paceSec', NaN, 0);
    }
    this._updateCalories(speedKmh);
    this._updateTimeHint();
  }

  _onTime() {
    const timeMin = this._positive('timeMin');
    let distKm = this._positive('distKm');
    const speed = this._positive('speed');
    if (timeMin > 0) {
      if (distKm <= 0 && speed > 0.01) {
        distKm = speed * (timeMin / 60);
        this._set('distKm', distKm, 3);
      }
      if (distKm > 0) {
        this._applyDerived(distKm / (timeMin / 60));
        return;
      }
    }
    this._updateTimeHint();
  }

  _onDist() {
    const distKm = this._positive('distKm');
    const timeMin = this._positive('timeMin');
    if (distKm > 0 && timeMin > 0) {
      this._applyDerived(distKm / (timeMin / 60));
    } else if (distKm > 0) {
      const speed = this._positive('speed');
      if (speed > 0.01) {
        this._set('timeMin', (distKm / speed) * 60, 2);
        this._applyDerived(speed, { writeSpeed: false });
      }
    }
  }

  _onSpeed() {
    const speed = this._positive('speed');
    if (speed <= 0) return;
    const timeMin = this._positive('timeMin');
    const distKm = this._positive('distKm');
    if (timeMin > 0) {
      this._set('distKm', speed * (timeMin / 60), 3);
    } else if (distKm > 0) {
      this._set('timeMin', (distKm / speed) * 60, 2);
    }
    this._applyDerived(speed, { writeSpeed: false });
  }

  _onPace() {
    let pm = this._num('paceMin');
    let ps = this._num('paceSec');
    if (!Number.isFinite(pm) || pm < 0) pm = 0;
    if (!Number.isFinite(ps) || ps < 0) ps = 0;
    if (ps >= 60) {
      pm += Math.floor(ps / 60);
      ps = Math.round(ps % 60);
      this._set('paceSec', ps, 0);
      this._set('paceMin', pm, 0);
    }
    const pace = pm + ps / 60;
    if (!(pace > 0)) return;
    const speed = 60 / pace;
    this._set('speed', speed, 2);
    const timeMin = this._positive('timeMin');
    const distKm = this._positive('distKm');
    if (timeMin > 0) {
      this._set('distKm', speed * (timeMin / 60), 3);
    } else if (distKm > 0) {
      this._set('timeMin', (distKm / speed) * 60, 2);
    }
    this._updateCalories(speed);
    this._updateTimeHint();
  }

  /**
   * @param {{ steps?: number, distance_m?: number, duration_s?: number, calories?: number|null, caloriesLocked?: boolean }} values
   */
  setValues({ steps = 0, distance_m = 0, duration_s = 0, calories = null, caloriesLocked = true } = {}) {
    const distM = Number(distance_m) > 0 ? Number(distance_m) : 0;
    const durS = Number(duration_s) > 0 ? Number(duration_s) : 0;
    const distKm = distM / 1000;
    const timeMin = durS / 60;
    const speed = avgSpeedKmh(distM, durS);
    const paceSec = avgPaceSecPerKm(distM, durS);

    this.f.steps.value = steps > 0 ? String(Math.round(steps)) : '';
    this.f.distKm.value = distKm > 0 ? formatFormNumber(distKm, 3) : '';
    this.f.timeMin.value = timeMin > 0 ? formatFormNumber(timeMin, 2) : '';
    this.f.speed.value = speed > 0.01 ? formatFormNumber(speed, 2) : '';
    if (Number.isFinite(paceSec)) {
      const total = Math.round(paceSec);
      this.f.paceMin.value = String(Math.floor(total / 60));
      this.f.paceSec.value = String(total % 60);
    } else {
      this.f.paceMin.value = '';
      this.f.paceSec.value = '';
    }
    this.kcalLocked = !!caloriesLocked;
    this.f.kcal.value = calories !== null && calories !== undefined && Number.isFinite(Number(calories))
      ? String(Math.round(Number(calories)))
      : '';
    this._updateTimeHint();
  }

  /** Сырые значения для отправки на сервер (без валидации диапазонов — её делает вызывающий код). */
  getValues() {
    const stepsRaw = this.f.steps.value.trim();
    const steps = stepsRaw === '' ? 0 : Number(stepsRaw);
    const distKm = this._positive('distKm');
    const timeMin = this._positive('timeMin');
    const kcalRaw = this.f.kcal.value.trim();
    const kcal = kcalRaw === '' ? null : parseFormNumber(kcalRaw);
    return {
      steps,
      distance_m: Math.round(distKm * 1000 * 10) / 10,
      duration_s: Math.round(timeMin * 60),
      calories: kcal === null || !Number.isFinite(kcal) ? null : Math.round(kcal),
    };
  }
}
