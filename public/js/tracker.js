// Трекер тренировки: геолокация, фильтрация GPS, территория, шаги, таймер,
// расчёт метрик, автосохранение сессии и восстановление после закрытия.
import { haversine, isInsideTerritory } from './geo.js';
import { caloriesFor } from './calc.js';
import { StepCounter } from './steps.js';

export const SESSION_KEY = 'gps_tracker_session_v1';

export const LIMITS = {
  ACCURACY_M: 25, // точки с точностью хуже — отбрасываем
  MAX_SPEED_KMH: 25, // скачки быстрее — отбрасываем
  TOLERANCE_M: 10, // запас GPS у границы территории
  SAVE_EVERY_MS: 3000,
  MAX_ROUTE_POINTS: 29000,
};

const round6 = (v) => Math.round(v * 1e6) / 1e6;

export function generateId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fallback ниже */ }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const GEO_ERRORS = {
  1: 'Нет доступа к геолокации. Разрешите доступ в настройках Telegram.',
  2: 'Не удалось определить местоположение. Проверьте, что GPS включён.',
  3: 'GPS не отвечает. Попробуйте выйти на открытое место.',
};

export class Tracker {
  /**
   * @param {{ profile: object, territory: Array<{lat:number,lng:number}> }} options
   */
  constructor({ profile, territory } = {}) {
    this.profile = profile || { weight_kg: 70, step_length_cm: 70 };
    this.territory = territory || [];
    this.listeners = new Map();

    // Ссылки на DOM/API-объекты (создаются при старте)
    this.watchId = null;
    this.tickTimer = null;
    this.saveTimer = null;
    this.sensorTimeout = null;
    this.wakeLock = null;
    this.stepCounter = null;

    this._onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && this.started) {
        this._acquireWakeLock();
        this._lastTick = performance.now();
      }
    };
    this._onPageHide = () => this._saveNow();

    this._resetFields();
    this._bindListeners();
  }

  _bindListeners() {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this._onVisibility);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this._onPageHide);
  }

  // ------------------------------------------------------------------ events

  on(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
    return () => this.off(type, handler);
  }

  off(type, handler) {
    this.listeners.get(type)?.delete(handler);
  }

  _emit(type, detail) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        handler(detail);
      } catch (err) {
        console.error(`Tracker listener error (${type}):`, err);
      }
    }
  }

  // ------------------------------------------------------------------ getters

  get isActive() {
    return this.started && !this.userPaused && this.hasZoneFix && this.zoneOk;
  }

  /** idle | searching | running | paused | outside */
  get status() {
    if (!this.started) return 'idle';
    if (this.userPaused) return 'paused';
    if (!this.hasZoneFix) return 'searching';
    if (!this.zoneOk) return 'outside';
    return 'running';
  }

  get stepLengthM() {
    const cm = Number(this.profile?.step_length_cm);
    return Math.max(0.3, (Number.isFinite(cm) && cm > 0 ? cm : 70) / 100);
  }

  get steps() {
    if (this.sensorActive) return this.sensorSteps;
    return Math.round(this.distanceM / this.stepLengthM);
  }

  get stepsEstimated() {
    return !this.sensorActive;
  }

  /** Темп, секунд на километр (по активному времени и засчитанной дистанции). */
  get paceSecPerKm() {
    const km = this.distanceM / 1000;
    if (km < 0.015) return Infinity;
    return (this.elapsedMs / 1000) / km;
  }

  // ------------------------------------------------------------------ настройки

  setProfile(profile) {
    this.profile = { ...this.profile, ...(profile || {}) };
  }

  setTerritory(points) {
    this.territory = Array.isArray(points) ? points : [];
  }

  // ------------------------------------------------------------------ reset

  _resetFields() {
    this.started = false;
    this.id = null;
    this.startedAt = null;
    this.elapsedMs = 0;
    this.distanceM = 0;
    this.calories = 0;
    this.sensorSteps = 0;
    this.sensorActive = false;
    this.stepSource = null;
    this.routeSegments = [];
    this.outsideSegments = [];
    this.currentSeg = null;
    this.currentOutside = null;
    this._routePointCount = 0;
    this.userPaused = false;
    this.zoneOk = false;
    this.hasZoneFix = false;
    this.lastAccepted = null;
    this.lastPoint = null;
    this.lastAccuracy = null;
    this.currentSpeedKmh = 0;
    this.lastMovePerf = 0;
    this.gpsState = 'idle';
    this._lastTick = 0;
    this._sensorGotReading = false;
  }

  // ------------------------------------------------------------------ start / restore

  async start() {
    if (this.started) return;
    this._resetFields();
    this.started = true;
    this.id = generateId();
    this.startedAt = new Date().toISOString();
    this.gpsState = typeof navigator !== 'undefined' && navigator.geolocation ? 'searching' : 'error';
    this._lastTick = performance.now();

    this._startWatchers();
    this._startSensors(false);
    this._acquireWakeLock(); // без await: не блокируем старт GPS

    this._saveNow();
    this._emit('state', { status: this.status });
    this._emit('update');
  }

  /**
   * Восстановление незавершённой тренировки из localStorage.
   * @param {object} saved — результат Tracker.peekSession()
   */
  restore(saved) {
    if (this.started || !saved || !saved.id || !saved.startedAt) return false;
    this._resetFields();
    this.started = true;
    this.id = String(saved.id);
    this.startedAt = String(saved.startedAt);
    this.elapsedMs = Math.max(0, Number(saved.elapsedMs) || 0);
    this.distanceM = Math.max(0, Number(saved.distanceM) || 0);
    this.calories = Math.max(0, Number(saved.calories) || 0);
    this.sensorSteps = Math.max(0, Math.round(Number(saved.sensorSteps) || 0));
    this.sensorActive = !!saved.sensorActive;
    this.stepSource = saved.stepSource || null;
    this.routeSegments = Array.isArray(saved.routeSegments)
      ? saved.routeSegments.filter((s) => Array.isArray(s) && s.length > 0)
      : [];
    this.outsideSegments = Array.isArray(saved.outsideSegments)
      ? saved.outsideSegments.filter((s) => Array.isArray(s) && s.length > 0)
      : [];
    this._routePointCount = this.routeSegments.reduce((sum, s) => sum + s.length, 0);
    this.currentSeg = null;
    this.currentOutside = null;
    this.userPaused = !!saved.userPaused;
    this.zoneOk = !!saved.zoneOk;
    this.hasZoneFix = !!saved.hasZoneFix;
    this.lastAccepted = saved.lastAccepted && Number.isFinite(saved.lastAccepted.lat)
      ? { lat: saved.lastAccepted.lat, lng: saved.lastAccepted.lng, ts: saved.lastAccepted.ts }
      : null;
    this.currentSpeedKmh = 0;
    this.gpsState = typeof navigator !== 'undefined' && navigator.geolocation ? 'searching' : 'error';
    this._lastTick = performance.now();

    this._startWatchers();
    this._startSensors(true);
    this._acquireWakeLock();

    this._emit('state', { status: this.status });
    this._emit('update');
    return true;
  }

  // ------------------------------------------------------------------ watchers / timers / wake lock

  _startWatchers() {
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        this.watchId = navigator.geolocation.watchPosition(
          (pos) => this._onPosition(pos),
          (err) => this._onGeoError(err),
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
        );
      } catch (err) {
        this._onGeoError({ code: 2, message: err?.message });
      }
    } else {
      this._onGeoError({ code: 2, message: 'Geolocation API is not available' });
    }

    clearInterval(this.tickTimer);
    clearInterval(this.saveTimer);
    this.tickTimer = setInterval(() => this._tick(), 250);
    this.saveTimer = setInterval(() => this._saveNow(), LIMITS.SAVE_EVERY_MS);
  }

  _startSensors(preserveCounters) {
    clearTimeout(this.sensorTimeout);
    this._sensorGotReading = false;
    if (!preserveCounters) {
      this.sensorSteps = 0;
      this.sensorActive = false;
      this.stepSource = null;
    }
    try {
      this.stepCounter?.stop();
    } catch { /* ignore */ }

    const counter = new StepCounter({
      onSensorActive: (source) => this._onSensorActive(source),
      onStep: () => {
        if (this.isActive) {
          this.sensorSteps += 1;
          this._emit('update');
        }
      },
    });
    this.stepCounter = counter;
    counter.start().catch(() => {});

    // Если за 6 секунд датчик так и не прислал данных — переходим на оценку по дистанции.
    this.sensorTimeout = setTimeout(() => {
      if (!this.started || this._sensorGotReading) return;
      if (this.sensorActive) {
        this.sensorActive = false;
        this._emit('sensor', { active: false });
        this._emit('update');
      }
    }, 6000);
  }

  _onSensorActive(source) {
    this._sensorGotReading = true;
    this.stepSource = source;
    if (!this.sensorActive) {
      // Продолжаем с текущей оценки, чтобы число шагов не «прыгнуло» вниз.
      const estimated = Math.round(this.distanceM / this.stepLengthM);
      this.sensorSteps = Math.max(this.sensorSteps, estimated);
      this.sensorActive = true;
      this._emit('sensor', { active: true, source });
    }
    this._emit('update');
  }

  async _acquireWakeLock() {
    try {
      if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
      if (this.wakeLock) return;
      const lock = await navigator.wakeLock.request('screen');
      if (!this.started) {
        lock.release?.().catch(() => {});
        return;
      }
      this.wakeLock = lock;
      lock.addEventListener?.('release', () => {
        if (this.wakeLock === lock) this.wakeLock = null;
      });
    } catch {
      /* Wake Lock недоступен (например, iOS WebView) — просто продолжаем */
    }
  }

  _releaseWakeLock() {
    const lock = this.wakeLock;
    this.wakeLock = null;
    try {
      lock?.release?.();
    } catch { /* ignore */ }
  }

  // ------------------------------------------------------------------ GPS

  _onGeoError(err) {
    const code = err?.code ?? 0;
    this.gpsState = 'error';
    this._emit('gps-error', { code, message: GEO_ERRORS[code] || 'Ошибка геолокации' });
    this._emit('state', { status: this.status });
  }

  _onPosition(pos) {
    if (!this.started) return;
    const coords = pos.coords || {};
    const lat = Number(coords.latitude);
    const lng = Number(coords.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const accuracy = Number.isFinite(coords.accuracy) ? coords.accuracy : Infinity;
    const ts = Date.now();
    const inside = isInsideTerritory(lat, lng, this.territory, LIMITS.TOLERANCE_M);

    this.lastPoint = { lat, lng, accuracy, ts };
    this.lastAccuracy = accuracy;
    this._emit('position', { lat, lng, accuracy, inside });

    if (accuracy > LIMITS.ACCURACY_M) {
      if (this.gpsState !== 'weak') {
        this.gpsState = 'weak';
        this._emit('state', { status: this.status });
      }
      this._emit('gps-weak', { accuracy });
      return;
    }

    if (this.gpsState !== 'ok') {
      const wasSearching = this.gpsState === 'searching' || this.gpsState === 'weak' || this.gpsState === 'error';
      this.gpsState = 'ok';
      if (wasSearching) this._emit('state', { status: this.status });
    }

    // Фильтр скачков: сравниваем с последней принятой точкой (в т.ч. вне территории).
    const prev = this.lastAccepted;
    if (prev) {
      const dt = (ts - prev.ts) / 1000;
      if (dt <= 0) return;
      const dist = haversine(prev.lat, prev.lng, lat, lng);
      const speedKmh = (dist / dt) * 3.6;
      if (speedKmh > LIMITS.MAX_SPEED_KMH) {
        this._emit('gps-reject', { speedKmh, dist });
        return;
      }
    }

    this.lastAccepted = { lat, lng, ts };
    this._onAccepted(lat, lng, ts, inside);
  }

  _onAccepted(lat, lng, ts, inside) {
    const hadZoneFix = this.hasZoneFix;
    const prevZone = this.zoneOk;
    this.hasZoneFix = true;
    this.zoneOk = inside;

    if (!hadZoneFix || inside !== prevZone) {
      this._closeInsideSegment();
      this._closeOutsideSegment();
      this.currentSpeedKmh = 0;
      this._emit('zone', { inside, initial: !hadZoneFix, paused: this.userPaused });
      this._emit('state', { status: this.status });
    }

    const canRecord = this._routePointCount < LIMITS.MAX_ROUTE_POINTS;
    const now = performance.now();

    if (!this.userPaused && inside) {
      if (!this.currentSeg) {
        this.currentSeg = [];
        this.routeSegments.push(this.currentSeg);
        if (canRecord) {
          this.currentSeg.push([round6(lat), round6(lng), ts]);
          this._routePointCount += 1;
        }
      } else if (this.currentSeg.length > 0) {
        const prev = this.currentSeg[this.currentSeg.length - 1];
        const dt = (ts - prev[2]) / 1000;
        const dist = haversine(prev[0], prev[1], lat, lng);
        if (dt > 0) {
          this.distanceM += dist;
          const inst = (dist / dt) * 3.6;
          if (inst < 0.4) {
            this.currentSpeedKmh *= 0.7; // почти стоим — гасим шум GPS
          } else {
            this.currentSpeedKmh = this.currentSpeedKmh * 0.55 + Math.min(inst, LIMITS.MAX_SPEED_KMH) * 0.45;
          }
          this.lastMovePerf = now;
        }
        if (canRecord) {
          this.currentSeg.push([round6(lat), round6(lng), ts]);
          this._routePointCount += 1;
        }
      } else if (canRecord) {
        this.currentSeg.push([round6(lat), round6(lng), ts]);
        this._routePointCount += 1;
      }
    } else if (!this.userPaused && !inside) {
      // Вне территории: только рисуем серый пунктир, в зачёт ничего не идёт.
      if (!this.currentOutside) {
        this.currentOutside = [];
        this.outsideSegments.push(this.currentOutside);
      }
      if (canRecord) {
        this.currentOutside.push([round6(lat), round6(lng), ts]);
        this._routePointCount += 1;
      }
    }

    this._emit('update');
  }

  // ------------------------------------------------------------------ timer

  _tick() {
    if (!this.started) return;
    const now = performance.now();
    const dt = now - this._lastTick;
    this._lastTick = now;

    // Если вкладка/экран были выключены — большие разрывы не засчитываем.
    if (dt <= 0 || dt > 2000) return;

    if (this.isActive) {
      this.elapsedMs += dt;
      if (this.currentSpeedKmh > 0 && now - this.lastMovePerf > 3500) {
        this.currentSpeedKmh *= Math.exp(-dt / 2000);
        if (this.currentSpeedKmh < 0.3) this.currentSpeedKmh = 0;
      }
      this.calories += caloriesFor(dt, this.currentSpeedKmh, this.profile?.weight_kg);
    }
    this._emit('tick');
  }

  // ------------------------------------------------------------------ pause / resume / stop

  pause() {
    if (!this.started || this.userPaused) return;
    this.userPaused = true;
    this._closeInsideSegment();
    this._closeOutsideSegment();
    this.currentSpeedKmh = 0;
    this._saveNow();
    this._emit('state', { status: this.status });
  }

  resume() {
    if (!this.started || !this.userPaused) return;
    this.userPaused = false;
    this._lastTick = performance.now();
    this._saveNow();
    this._emit('state', { status: this.status });
  }

  _closeInsideSegment() {
    this.currentSeg = null;
  }

  _closeOutsideSegment() {
    this.currentOutside = null;
  }

  /** Останавливает тренировку и возвращает объект для сохранения (или null, если она пустая). */
  stop() {
    if (!this.started) return null;
    this._closeInsideSegment();
    this._closeOutsideSegment();

    const workout = {
      id: this.id,
      started_at: this.startedAt,
      ended_at: new Date().toISOString(),
      duration_s: Math.round(this.elapsedMs / 1000),
      steps: this.steps,
      distance_m: Math.round(this.distanceM * 10) / 10,
      calories: Math.round(this.calories),
      steps_estimated: this.stepsEstimated ? 1 : 0,
      route: this.routeSegments.filter((s) => Array.isArray(s) && s.length > 0),
    };
    const empty = workout.duration_s < 1 && workout.distance_m < 1 && workout.steps < 1;

    this._teardown();
    this._resetFields();
    Tracker.discardSession();
    this._emit('state', { status: 'idle' });
    this._emit('update');
    return empty ? null : workout;
  }

  _teardown() {
    clearInterval(this.tickTimer);
    clearInterval(this.saveTimer);
    clearTimeout(this.sensorTimeout);
    this.tickTimer = null;
    this.saveTimer = null;
    this.sensorTimeout = null;

    if (this.watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(this.watchId);
      } catch { /* ignore */ }
    }
    this.watchId = null;

    try {
      this.stepCounter?.stop();
    } catch { /* ignore */ }
    this.stepCounter = null;

    this._releaseWakeLock();
  }

  // ------------------------------------------------------------------ persistence

  serialize() {
    return {
      v: 1,
      id: this.id,
      startedAt: this.startedAt,
      elapsedMs: this.elapsedMs,
      distanceM: this.distanceM,
      calories: this.calories,
      sensorSteps: this.sensorSteps,
      sensorActive: this.sensorActive,
      stepSource: this.stepSource,
      routeSegments: this.routeSegments,
      outsideSegments: this.outsideSegments,
      userPaused: this.userPaused,
      zoneOk: this.zoneOk,
      hasZoneFix: this.hasZoneFix,
      lastAccepted: this.lastAccepted,
      savedAt: Date.now(),
    };
  }

  _saveNow() {
    if (!this.started) return;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(this.serialize()));
    } catch { /* переполнено хранилище или приватный режим — не критично */ }
  }

  static peekSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || data.v !== 1 || typeof data.id !== 'string' || typeof data.startedAt !== 'string') return null;
      return data;
    } catch {
      return null;
    }
  }

  static discardSession() {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch { /* ignore */ }
  }
}
