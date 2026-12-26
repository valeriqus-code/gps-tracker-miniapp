// Подсчёт шагов по акселерометру.
// StepDetector — чистый алгоритм (тестируется без браузера):
//   • модуль ускорения сглаживается нижними частотами (baseline ≈ гравитация);
//   • шаг = превышение динамической составляющей порога с последующим «взводом»;
//   • минимальный интервал между шагами отсекает быструю тряску;
//   • серия слишком частых колебаний (< fastEdgeMs) включает режим «тряска»,
//     счёт шагов подавляется до 0.9 с покоя; экстремальные пики игнорируются.
// StepCounter — адаптер: Telegram.WebApp.Accelerometer (Bot API 8.0+) и/или DeviceMotion.

export class StepDetector {
  constructor(options = {}) {
    this.threshold = options.threshold ?? 1.0; // м/с² над baseline
    this.rearmThreshold = options.rearmThreshold ?? 0.25;
    this.minIntervalMs = options.minIntervalMs ?? 270; // ≤ ~3.7 шага/с
    this.fastEdgeMs = options.fastEdgeMs ?? 260; // колебания чаще — признак тряски
    this.maxSpike = options.maxSpike ?? 28; // м/с² — резкие встряхивания
    this.baselineTauMs = options.baselineTauMs ?? 900;
    this.shakeCooldownMs = options.shakeCooldownMs ?? 900;
    this.reset();
  }

  reset() {
    this.baseline = null;
    this.armed = true;
    this.lastSampleAt = null;
    this.lastEdgeAt = null;
    this.lastStepAt = -Infinity;
    this.fastStreak = 0;
    this.shakeUntil = -Infinity;
  }

  /**
   * @param {number} x @param {number} y @param {number} z ускорение (с гравитацией), м/с²
   * @param {number} tMs монотонная метка времени, мс
   * @returns {boolean} true, если это шаг
   */
  push(x, y, z, tMs) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(tMs)) return false;

    if (this.lastSampleAt !== null && tMs - this.lastSampleAt > 1000) {
      // Долгая пауза в данных: сбрасываем оценку гравитации.
      this.baseline = null;
      this.armed = true;
      this.fastStreak = 0;
    }

    const mag = Math.hypot(x, y, z);
    if (this.baseline === null) {
      this.baseline = mag;
      this.lastSampleAt = tMs;
      return false;
    }

    const dt = tMs - this.lastSampleAt;
    this.lastSampleAt = tMs;
    if (!(dt > 0)) return false;
    if (dt > 500) {
      this.baseline = mag;
      this.armed = true;
      return false;
    }

    const alpha = 1 - Math.exp(-dt / this.baselineTauMs);
    this.baseline += alpha * (mag - this.baseline);
    const dynamic = mag - this.baseline;

    if (dynamic < this.rearmThreshold) this.armed = true;
    if (!this.armed || dynamic < this.threshold) return false;

    // Восходящий фронт выше порога — кандидат на шаг.
    this.armed = false;
    const edgeInterval = this.lastEdgeAt === null ? Infinity : tMs - this.lastEdgeAt;
    this.lastEdgeAt = tMs;

    if (edgeInterval < this.fastEdgeMs) {
      this.fastStreak += 1;
      if (this.fastStreak >= 2) this.shakeUntil = tMs + this.shakeCooldownMs;
    } else {
      this.fastStreak = 0;
    }

    if (dynamic > this.maxSpike) {
      this.shakeUntil = Math.max(this.shakeUntil, tMs + this.shakeCooldownMs);
      return false;
    }
    if (tMs < this.shakeUntil) return false;
    if (tMs - this.lastStepAt < this.minIntervalMs) return false;

    this.lastStepAt = tMs;
    return true;
  }
}

/** Запрос разрешения на датчики движения (iOS 13+). Вызывать из обработчика клика. */
export async function requestMotionPermission() {
  try {
    if (
      typeof DeviceMotionEvent !== 'undefined' &&
      typeof DeviceMotionEvent.requestPermission === 'function'
    ) {
      const result = await DeviceMotionEvent.requestPermission();
      return result === 'granted';
    }
  } catch {
    /* нет разрешения или API недоступен — попробуем другие источники */
  }
  return true;
}

const nowMs = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

export class StepCounter {
  /**
   * @param {{ onStep?: () => void, onSensorActive?: (source: string) => void }} handlers
   */
  constructor({ onStep, onSensorActive } = {}) {
    this.onStep = onStep || (() => {});
    this.onSensorActive = onSensorActive || (() => {});
    this.detector = new StepDetector();
    this.activeSource = null;
    this.running = false;
    this._tg = null;
    this._tgHandler = null;
    this._dmHandler = null;
  }

  /** Запускает оба доступных источника; используется тот, что первым пришлёт данные. */
  async start() {
    if (this.running) return;
    this.running = true;
    this.activeSource = null;
    this.detector.reset();

    // 1. Telegram.WebApp.Accelerometer (Bot API 8.0+)
    try {
      const tg = typeof window !== 'undefined' ? window.Telegram?.WebApp : null;
      const acc = tg?.Accelerometer;
      if (acc && typeof acc.start === 'function' && tg.isVersionAtLeast?.('8.0')) {
        this._tg = tg;
        this._tgHandler = () => {
          const a = tg.Accelerometer;
          if (!a || a.x == null || a.y == null || a.z == null) return;
          this._reading('telegram', a.x, a.y, a.z);
        };
        tg.onEvent('accelerometerChanged', this._tgHandler);
        // refresh_rate в миллисекундах; 40 мс ≈ 25 Гц — компромисс точность/батарея
        acc.start({ refresh_rate: 40 });
      }
    } catch {
      /* игнорируем — останется DeviceMotion или оценка по дистанции */
    }

    // 2. DeviceMotion (запасной вариант, работает и вне Telegram)
    try {
      if (
        typeof window !== 'undefined' &&
        typeof window.addEventListener === 'function' &&
        typeof DeviceMotionEvent !== 'undefined'
      ) {
        this._dmHandler = (event) => {
          const a = event.accelerationIncludingGravity;
          if (!a || a.x == null || a.y == null || a.z == null) return;
          this._reading('devicemotion', a.x, a.y, a.z);
        };
        window.addEventListener('devicemotion', this._dmHandler);
      }
    } catch {
      /* нет доступа к DeviceMotion */
    }
  }

  _reading(source, x, y, z) {
    if (!this.running) return;
    if (this.activeSource === null) {
      this.activeSource = source;
      this.detector.reset();
      this.onSensorActive(source);
    }
    if (source !== this.activeSource) return;
    if (this.detector.push(x, y, z, nowMs())) this.onStep();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    try {
      if (this._tg && this._tgHandler) {
        this._tg.offEvent?.('accelerometerChanged', this._tgHandler);
        this._tg.Accelerometer?.stop?.();
      }
    } catch { /* ignore */ }
    try {
      if (this._dmHandler && typeof window !== 'undefined') {
        window.removeEventListener('devicemotion', this._dmHandler);
      }
    } catch { /* ignore */ }
    this._tg = null;
    this._tgHandler = null;
    this._dmHandler = null;
  }
}
