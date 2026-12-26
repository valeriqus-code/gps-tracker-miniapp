// UI-хелперы: форматирование, тосты, нижние шторки, подтверждения, вибрация.
import { localDateKey, addDaysKey, dateFromKey } from './calc.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

// ---------------------------------------------------------------------------
// Форматирование
// ---------------------------------------------------------------------------

const numberFormatter = new Intl.NumberFormat('ru-RU');

export function formatNumber(n) {
  return numberFormatter.format(Math.round(Number(n) || 0));
}

export function compactNumber(n) {
  const v = Math.round(Number(n) || 0);
  if (Math.abs(v) >= 10000) {
    const k = v / 1000;
    return `${Number.isInteger(k) ? k : k.toFixed(1).replace('.', ',')}K`;
  }
  return numberFormatter.format(v);
}

/** Секунды → «MM:SS» или «H:MM:SS». */
export function formatDuration(totalSeconds) {
  let s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Секунды → «1 ч 05 мин» (для итогов). */
export function formatDurationWords(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} ч ${String(m).padStart(2, '0')} мин`;
  if (m > 0) return `${m} мин`;
  return `${s} с`;
}

export function formatDistance(meters) {
  const m = Math.max(0, Number(meters) || 0);
  if (m < 1000) return `${Math.round(m)} м`;
  return `${(m / 1000).toFixed(2).replace('.', ',')} км`;
}

export function formatDistanceKm(meters) {
  return `${((Number(meters) || 0) / 1000).toFixed(2).replace('.', ',')} км`;
}

export function formatSpeed(kmh) {
  return `${Math.max(0, Number(kmh) || 0).toFixed(1).replace('.', ',')} км/ч`;
}

export function formatPace(secPerKm) {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 3599) return '—';
  let total = Math.round(secPerKm);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')} /км`;
}

export function formatCalories(kcal) {
  return `${formatNumber(Math.max(0, Number(kcal) || 0))} ккал`;
}

export function formatClock(iso) {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(iso) {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

/** «Сегодня», «Вчера» или «26 декабря» / «26 декабря 2025 г.». */
export function formatDateLabel(key) {
  const today = localDateKey(new Date());
  if (key === today) return 'Сегодня';
  if (key === addDaysKey(today, -1)) return 'Вчера';
  const dt = dateFromKey(key);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  return dt.toLocaleDateString('ru-RU', sameYear
    ? { day: 'numeric', month: 'long' }
    : { day: 'numeric', month: 'long', year: 'numeric' });
}

export function formatDateShort(key) {
  return dateFromKey(key).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function weekdayShort(key) {
  const names = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  return names[dateFromKey(key).getDay()];
}

export function plural(n, one, few, many) {
  const abs = Math.abs(Math.round(Number(n) || 0)) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

// ---------------------------------------------------------------------------
// Тосты
// ---------------------------------------------------------------------------

export function toast(message, kind = 'info', duration = 2800) {
  const container = document.getElementById('toasts');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.setAttribute('role', 'status');
  el.textContent = message;
  container.appendChild(el);
  while (container.children.length > 3) container.firstElementChild?.remove();
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, duration);
}

export function vibrate(pattern) {
  try {
    navigator.vibrate?.(pattern);
  } catch { /* ignore */ }
}

export function haptic(type = 'success') {
  try {
    window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.(type);
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Нижняя шторка / модальные окна
// ---------------------------------------------------------------------------

/**
 * @param {{
 *   title?: string, content?: string|Node, dismissible?: boolean,
 *   actions?: Array<{label:string, kind?:string, onClick?:(close:Function, sheet:HTMLElement)=>void}>,
 *   onDismiss?: (reason:string)=>void, onMount?: (sheet:HTMLElement, close:Function)=>void,
 *   className?: string
 * }} options
 */
export function openSheet({
  title = '',
  content = '',
  dismissible = true,
  actions = [],
  onDismiss,
  onMount,
  className = '',
}) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';

  const sheet = document.createElement('div');
  sheet.className = `sheet ${className}`.trim();
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');

  const grip = document.createElement('div');
  grip.className = 'sheet__grip';
  sheet.appendChild(grip);

  if (title) {
    const heading = document.createElement('h2');
    heading.className = 'sheet__title';
    heading.textContent = title;
    sheet.appendChild(heading);
  }

  const contentEl = document.createElement('div');
  contentEl.className = 'sheet__content';
  if (content instanceof Node) contentEl.appendChild(content);
  else contentEl.innerHTML = content;
  sheet.appendChild(contentEl);

  let closed = false;
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissible) close('escape');
  };
  const close = (reason = 'close') => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    overlay.classList.remove('show');
    setTimeout(() => overlay.remove(), 220);
    onDismiss?.(reason);
  };

  if (actions.length > 0) {
    const actionsEl = document.createElement('div');
    actionsEl.className = 'sheet__actions';
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn btn--${action.kind || 'secondary'}`;
      btn.textContent = action.label;
      if (action.disabled) btn.disabled = true;
      btn.addEventListener('click', () => action.onClick?.(close, sheet));
      actionsEl.appendChild(btn);
    }
    sheet.appendChild(actionsEl);
  }

  overlay.appendChild(sheet);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && dismissible) close('backdrop');
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('show'));

  try {
    onMount?.(sheet, close);
  } catch (err) {
    console.error('openSheet onMount error:', err);
  }
  return { overlay, sheet, contentEl, close };
}

export function confirmDialog({
  title,
  message,
  confirmLabel = 'Подтвердить',
  cancelLabel = 'Отмена',
  danger = false,
}) {
  return new Promise((resolve) => {
    let result = false;
    openSheet({
      title,
      content: `<p class="sheet-text">${escapeHtml(message)}</p>`,
      dismissible: true,
      onDismiss: () => resolve(result),
      actions: [
        { label: cancelLabel, kind: 'secondary', onClick: (close) => close() },
        {
          label: confirmLabel,
          kind: danger ? 'danger-solid' : 'primary',
          onClick: (close) => {
            result = true;
            close();
          },
        },
      ],
    });
  });
}

// ---------------------------------------------------------------------------
// Иконки (inline SVG, stroke = currentColor)
// ---------------------------------------------------------------------------

export const ICONS = {
  map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  stats: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16"/><path d="M7 20v-6"/><path d="M12 20V5"/><path d="M17 20v-9"/></svg>',
  profile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg>',
  admin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v5c0 4.4 3 8.2 7 9.5 4-1.3 7-5.1 7-9.5V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.2 10"/></svg>',
  locate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.5V6M12 18v3.5M2.5 12H6M18 12h3.5"/><circle cx="12" cy="12" r="7.2"/></svg>',
  layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 9 4.8-9 4.8L3 7.8 12 3Z"/><path d="m3 12.2 9 4.8 9-4.8"/><path d="m3 16.4 9 4.8 9-4.8"/></svg>',
  route: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H14a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h5.8"/></svg>',
  manual: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7 7.5 20h9l1-13"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/></svg>',
};
