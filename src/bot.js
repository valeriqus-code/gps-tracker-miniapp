// Обработчик вебхука Telegram-бота: /start и /help присылают кнопку запуска Mini App.
import { timingSafeEqual } from './auth.js';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

async function tgApi(env, method, payload) {
  if (!env.BOT_TOKEN) return { ok: false, description: 'BOT_TOKEN is not configured' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return await res.json();
  } catch (err) {
    console.error('Telegram API request failed:', err?.message || err);
    return { ok: false, description: 'network error' };
  }
}

export async function sendStartMessage(env, chatId, firstName) {
  const name = firstName ? `, ${escapeHtml(firstName)}` : '';
  const text =
    `Привет${name}! 👋\n\n` +
    'Это <b>GPS-трекер тренировок</b> для стадиона в Гродно.\n\n' +
    '• Засчитывает шаги, дистанцию и время только внутри территории стадиона (запас GPS — 10 м).\n' +
    '• Вышел за границу — таймер встаёт на паузу, вернулся — продолжает.\n' +
    '• Мини-приложение работает, пока открыто и экран включён.\n\n' +
    'Нажмите кнопку ниже, чтобы открыть трекер.';

  const payload = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };

  if (env.WEBAPP_URL && /^https:\/\//i.test(env.WEBAPP_URL)) {
    payload.reply_markup = {
      inline_keyboard: [[{ text: '🏃 Открыть GPS-трекер', web_app: { url: env.WEBAPP_URL } }]],
    };
  } else {
    payload.text += '\n\n<i>⚠ Адрес Mini App (WEBAPP_URL) ещё не настроен.</i>';
  }

  return tgApi(env, 'sendMessage', payload);
}

export async function handleWebhook(request, env) {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

  const secret = env.TELEGRAM_WEBHOOK_SECRET;
  const header = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  if (!secret || !timingSafeEqual(header, secret)) {
    return new Response('Forbidden', { status: 403 });
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return new Response('ok'); // Telegram повторит доставку при ошибке; на битый JSON отвечаем 200
  }

  const message = update?.message;
  if (message && message.chat?.type === 'private' && typeof message.text === 'string') {
    const command = message.text.trim().split(/\s+/)[0].replace(/@[\w_]+$/, '').toLowerCase();
    if (command === '/start' || command === '/help') {
      await sendStartMessage(env, message.chat.id, message.from?.first_name);
    }
  }

  return new Response('ok');
}
