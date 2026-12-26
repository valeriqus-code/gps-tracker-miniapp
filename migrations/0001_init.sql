-- Схема базы данных GPS-трекера (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS users (
  telegram_id     INTEGER PRIMARY KEY,
  username        TEXT,
  first_name      TEXT,
  last_name       TEXT,
  height_cm       REAL    NOT NULL DEFAULT 170,
  weight_kg       REAL    NOT NULL DEFAULT 70,
  step_length_cm  REAL    NOT NULL DEFAULT 70,
  daily_goal      INTEGER NOT NULL DEFAULT 9000,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Тренировки: обычные (source = 'track') и ручные записи администратора (source = 'manual').
-- id уникален в пределах пользователя.
CREATE TABLE IF NOT EXISTS workouts (
  id               TEXT    NOT NULL,
  user_id          INTEGER NOT NULL,
  source           TEXT    NOT NULL CHECK (source IN ('track', 'manual')),
  started_at       TEXT    NOT NULL,             -- ISO UTC
  ended_at         TEXT,
  manual_date      TEXT,                         -- YYYY-MM-DD (локальная дата) для ручных записей
  duration_s       INTEGER NOT NULL DEFAULT 0,   -- активное время (без пауз и времени вне территории)
  steps            INTEGER NOT NULL DEFAULT 0,
  distance_m       REAL    NOT NULL DEFAULT 0,
  calories         REAL    NOT NULL DEFAULT 0,
  steps_estimated  INTEGER NOT NULL DEFAULT 0,   -- 1 = шаги оценены по дистанции
  route            TEXT,                         -- JSON: массив сегментов [[lat,lng,ts], ...]
  note             TEXT,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id) REFERENCES users(telegram_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workouts_user_started ON workouts (user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Граница территории по умолчанию — стадион в Гродно (факультет физической культуры ГрГУ).
INSERT OR IGNORE INTO settings (key, value) VALUES (
  'territory',
  '[{"lat":53.679728,"lng":23.834515},{"lat":53.679615,"lng":23.836005},{"lat":53.678234,"lng":23.835623},{"lat":53.678370,"lng":23.834132}]'
);
