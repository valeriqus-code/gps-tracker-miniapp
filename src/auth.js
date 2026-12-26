// Проверка подписи Telegram WebApp initData.
// Алгоритм из документации Telegram:
//   secret_key = HMAC_SHA256(key = "WebAppData", msg = bot_token)
//   hash       = HMAC_SHA256(key = secret_key,  msg = data_check_string)
// где data_check_string — все поля initData кроме hash, отсортированные по имени
// и склеенные через "\n" в виде key=value.

const encoder = new TextEncoder();

export function toHex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i++) out += view[i].toString(16).padStart(2, '0');
  return out;
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSha256(keyBytes, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const data = typeof message === 'string' ? encoder.encode(message) : message;
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
}

export async function signInitData(dataCheckString, botToken) {
  const secret = await hmacSha256(encoder.encode('WebAppData'), botToken);
  return toHex(await hmacSha256(secret, dataCheckString));
}

/**
 * @param {string} initData — строка Telegram.WebApp.initData
 * @param {string} botToken — токен бота
 * @param {{ maxAgeSeconds?: number, nowSeconds?: number }} [options]
 * @returns {Promise<{ ok: true, user: object, authDate: number, params: URLSearchParams }
 *                 | { ok: false, error: string }>}
 */
export async function verifyInitData(initData, botToken, options = {}) {
  const {
    maxAgeSeconds = 24 * 60 * 60,
    nowSeconds = Math.floor(Date.now() / 1000),
  } = options;

  if (typeof botToken !== 'string' || botToken.length === 0) return { ok: false, error: 'bot token missing' };
  if (typeof initData !== 'string' || initData.length === 0 || initData.length > 16384) {
    return { ok: false, error: 'initData missing' };
  }

  let params;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return { ok: false, error: 'initData malformed' };
  }

  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, error: 'hash missing' };

  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const computed = await signInitData(dataCheckString, botToken);
  if (!timingSafeEqual(computed, hash.toLowerCase())) return { ok: false, error: 'bad signature' };

  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || authDate <= 0) return { ok: false, error: 'auth_date missing' };
  if (nowSeconds - authDate > maxAgeSeconds) return { ok: false, error: 'initData expired' };
  if (authDate - nowSeconds > 300) return { ok: false, error: 'auth_date in the future' };

  let user;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch {
    return { ok: false, error: 'user malformed' };
  }
  if (!user || typeof user !== 'object' || !Number.isSafeInteger(user.id) || user.id <= 0) {
    return { ok: false, error: 'user malformed' };
  }

  return { ok: true, user, authDate, params };
}

/** Список Telegram ID администраторов из секрета ADMIN_IDS (через запятую/пробел). */
export function parseAdminIds(raw) {
  const ids = new Set();
  for (const part of String(raw || '').split(/[\s,;]+/)) {
    if (/^\d+$/.test(part)) ids.add(Number(part));
  }
  return ids;
}
