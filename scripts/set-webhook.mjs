#!/usr/bin/env node
// Устанавливает вебхук Telegram-бота и кнопку меню (Web App) для чата с ботом.
//
// Использование (PowerShell):
//   $env:BOT_TOKEN="123456:ABC..."; $env:WEBHOOK_URL="https://gps-tracker.<account>.workers.dev/telegram/webhook"; $env:WEBHOOK_SECRET="длинная-случайная-строка"; node scripts/set-webhook.mjs
//
// Необязательно: WEBAPP_URL — публичный адрес Mini App (по умолчанию берётся origin из WEBHOOK_URL).
// Секрет вебхука должен совпадать с секретом TELEGRAM_WEBHOOK_SECRET воркера.

const token = process.env.BOT_TOKEN;
const webhookUrl = process.env.WEBHOOK_URL;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET;
let webappUrl = process.env.WEBAPP_URL || '';

if (!token || !webhookUrl || !secret) {
  console.error('Нужны переменные окружения: BOT_TOKEN, WEBHOOK_URL, WEBHOOK_SECRET (или TELEGRAM_WEBHOOK_SECRET).');
  process.exit(1);
}
if (!/^https:\/\//i.test(webhookUrl)) {
  console.error('WEBHOOK_URL должен начинаться с https:// (Telegram не принимает другие схемы).');
  process.exit(1);
}
if (!webappUrl) {
  try {
    webappUrl = new URL(webhookUrl).origin;
  } catch {
    webappUrl = '';
  }
}

async function call(method, payload = {}) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let data = null;
  try {
    data = await res.json();
  } catch { /* ignore */ }
  if (!data || !data.ok) {
    throw new Error(`${method}: ${data?.description || `HTTP ${res.status}`}`);
  }
  return data.result;
}

try {
  await call('setWebhook', {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ['message'],
    drop_pending_updates: true,
  });
  console.log('✓ Вебхук установлен:', webhookUrl);

  if (/^https:\/\//i.test(webappUrl)) {
    await call('setChatMenuButton', {
      menu_button: {
        type: 'web_app',
        text: 'Трекер',
        web_app: { url: webappUrl },
      },
    });
    console.log('✓ Кнопка меню «Трекер» установлена:', webappUrl);
  } else {
    console.warn('! WEBAPP_URL не https — кнопка меню не установлена.');
  }

  const info = await call('getWebhookInfo');
  console.log('  URL вебхука:', info.url || '—');
  console.log('  Ожидает обновлений:', info.pending_update_count ?? 0);
  if (info.last_error_message) console.log('  Последняя ошибка доставки:', info.last_error_message);
} catch (err) {
  console.error('Ошибка:', err?.message || err);
  process.exit(1);
}
