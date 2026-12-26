import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyInitData, parseAdminIds, signInitData } from '../src/auth.js';

const BOT_TOKEN = '123456789:AAH_test_token_for_unit_tests_only';

/** Независимая реализация подписи initData через node:crypto (как в документации Telegram). */
function buildInitData(token, user, authDate, extra = {}) {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
    user: JSON.stringify(user),
    ...extra,
  });
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

const NOW = 1_800_000_000; // фиксированное «сейчас» для тестов
const USER = { id: 42, first_name: 'Иван', last_name: 'Петров', username: 'ivan', language_code: 'ru' };

test('валидный initData с кириллицей принимается', async () => {
  const initData = buildInitData(BOT_TOKEN, USER, NOW - 100, { chat_type: 'private' });
  const res = await verifyInitData(initData, BOT_TOKEN, { nowSeconds: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.user.id, 42);
  assert.equal(res.user.first_name, 'Иван');
});

test('signInitData совпадает с реализацией на node:crypto', async () => {
  const dcs = 'auth_date=1\nuser={"id":1}';
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const expected = createHmac('sha256', secret).update(dcs).digest('hex');
  assert.equal(await signInitData(dcs, BOT_TOKEN), expected);
});

test('подделанные данные пользователя отклоняются', async () => {
  const initData = buildInitData(BOT_TOKEN, USER, NOW - 100);
  const forged = initData.replace(encodeURIComponent('Иван'), encodeURIComponent('Админ'));
  const res = await verifyInitData(forged, BOT_TOKEN, { nowSeconds: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'bad signature');
});

test('чужой токен бота отклоняется', async () => {
  const initData = buildInitData('999:OTHER_BOT_TOKEN', USER, NOW - 100);
  const res = await verifyInitData(initData, BOT_TOKEN, { nowSeconds: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'bad signature');
});

test('просроченный initData отклоняется (старше 24 ч)', async () => {
  const initData = buildInitData(BOT_TOKEN, USER, NOW - 86400 - 10);
  const res = await verifyInitData(initData, BOT_TOKEN, { nowSeconds: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'initData expired');
});

test('initData из будущего отклоняется', async () => {
  const initData = buildInitData(BOT_TOKEN, USER, NOW + 3600);
  const res = await verifyInitData(initData, BOT_TOKEN, { nowSeconds: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'auth_date in the future');
});

test('отсутствие hash / мусор / пустая строка', async () => {
  assert.equal((await verifyInitData('', BOT_TOKEN, { nowSeconds: NOW })).ok, false);
  assert.equal((await verifyInitData('user=%7B%7D&auth_date=1', BOT_TOKEN, { nowSeconds: NOW })).error, 'hash missing');
  assert.equal((await verifyInitData('hash=zzz', BOT_TOKEN, { nowSeconds: NOW })).error, 'hash missing');
  assert.equal((await verifyInitData(null, BOT_TOKEN, { nowSeconds: NOW })).ok, false);
});

test('без токена бота проверка не проходит', async () => {
  const initData = buildInitData(BOT_TOKEN, USER, NOW - 100);
  const res = await verifyInitData(initData, '', { nowSeconds: NOW });
  assert.equal(res.ok, false);
});

test('ADMIN_IDS: разбор списка и отсев мусора', () => {
  const ids = parseAdminIds('111, 222 333;abc -5 444');
  assert.equal(ids.has(111), true);
  assert.equal(ids.has(222), true);
  assert.equal(ids.has(333), true);
  assert.equal(ids.has(444), true);
  assert.equal(ids.size, 4);
  assert.equal(parseAdminIds('').size, 0);
  assert.equal(parseAdminIds(undefined).size, 0);
});
