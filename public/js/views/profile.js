// Экран 4: профиль (рост, вес, длина шага, цель по шагам).
import { escapeHtml, toast, formatNumber, haptic } from '../ui.js';

function parseNum(value) {
  return Number(String(value ?? '').replace(',', '.').trim());
}

export function renderProfile(container, ctx) {
  const user = ctx.getUser();
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Пользователь Telegram';
  const username = user.username ? `@${user.username}` : '';
  const initials = ((user.first_name?.[0] || 'T') + (user.last_name?.[0] || '')).toUpperCase();
  const note = ctx.netNote();

  container.innerHTML = `
    <header class="page-header">
      <h1>Профиль</h1>
      ${note ? `<span class="header-note">${escapeHtml(note)}</span>` : ''}
    </header>
    <div class="page-body">
      <section class="card profile-card">
        <div class="avatar" aria-hidden="true">${escapeHtml(initials)}</div>
        <div class="profile-card__info">
          <div class="profile-card__name">${escapeHtml(name)}</div>
          <div class="profile-card__sub">${username ? `${escapeHtml(username)} · ` : ''}ID ${escapeHtml(String(user.id))}</div>
        </div>
      </section>

      <form id="profile-form" class="form" novalidate>
        <div class="field">
          <label for="pf-height">Рост</label>
          <div class="input-wrap">
            <input id="pf-height" type="number" inputmode="decimal" step="0.1" min="100" max="250" value="${escapeHtml(user.height_cm)}" required>
            <span class="unit">см</span>
          </div>
        </div>

        <div class="field">
          <label for="pf-weight">Вес</label>
          <div class="input-wrap">
            <input id="pf-weight" type="number" inputmode="decimal" step="0.1" min="30" max="250" value="${escapeHtml(user.weight_kg)}" required>
            <span class="unit">кг</span>
          </div>
          <div class="field__hint">Нужен для расчёта калорий.</div>
        </div>

        <div class="field">
          <div class="field__head">
            <label for="pf-step">Длина шага</label>
            <button type="button" class="link-btn" id="pf-calc-step">Рассчитать по росту</button>
          </div>
          <div class="input-wrap">
            <input id="pf-step" type="number" inputmode="decimal" step="0.5" min="30" max="120" value="${escapeHtml(user.step_length_cm)}" required>
            <span class="unit">см</span>
          </div>
          <div class="field__hint">Для оценки шагов, когда акселерометр недоступен. Обычно ≈ 41% роста.</div>
        </div>

        <div class="field">
          <label for="pf-goal">Цель по шагам в день</label>
          <div class="input-wrap">
            <input id="pf-goal" type="number" inputmode="numeric" step="100" min="1000" max="100000" value="${escapeHtml(user.daily_goal)}" required>
            <span class="unit">шагов</span>
          </div>
        </div>

        <button type="submit" class="btn btn--primary btn--block" id="pf-save">Сохранить</button>
      </form>

      <section class="card info-card">
        <h2 class="card-title">Как это используется</h2>
        <ul class="info-list">
          <li><b>Вес</b> — расчёт калорий: MET × вес × время.</li>
          <li><b>Длина шага</b> — оценка шагов по дистанции, если датчик недоступен (сейчас <span id="pf-step-info">${escapeHtml(formatNumber(user.step_length_cm))}</span> см).</li>
          <li><b>Цель по шагам</b> — кольцо прогресса на экране «Статистика».</li>
        </ul>
      </section>
    </div>`;

  const form = container.querySelector('#profile-form');
  const heightInput = container.querySelector('#pf-height');
  const weightInput = container.querySelector('#pf-weight');
  const stepInput = container.querySelector('#pf-step');
  const goalInput = container.querySelector('#pf-goal');
  const saveBtn = container.querySelector('#pf-save');

  container.querySelector('#pf-calc-step').addEventListener('click', () => {
    const height = parseNum(heightInput.value);
    if (!Number.isFinite(height) || height < 100 || height > 250) {
      toast('Сначала укажите корректный рост (100–250 см)', 'warn');
      heightInput.focus();
      return;
    }
    stepInput.value = String(Math.round(height * 0.413 * 10) / 10);
    toast('Длина шага рассчитана по росту', 'info', 1600);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const height = parseNum(heightInput.value);
    const weight = parseNum(weightInput.value);
    const step = parseNum(stepInput.value);
    const goal = parseNum(goalInput.value);

    if (!Number.isFinite(height) || height < 100 || height > 250) {
      toast('Рост должен быть от 100 до 250 см', 'warn');
      heightInput.focus();
      return;
    }
    if (!Number.isFinite(weight) || weight < 30 || weight > 250) {
      toast('Вес должен быть от 30 до 250 кг', 'warn');
      weightInput.focus();
      return;
    }
    if (!Number.isFinite(step) || step < 30 || step > 120) {
      toast('Длина шага должна быть от 30 до 120 см', 'warn');
      stepInput.focus();
      return;
    }
    if (!Number.isFinite(goal) || !Number.isInteger(goal) || goal < 1000 || goal > 100000) {
      toast('Цель: целое число от 1 000 до 100 000 шагов', 'warn');
      goalInput.focus();
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Сохранение…';
    try {
      const updated = await ctx.updateProfile({
        height_cm: height,
        weight_kg: weight,
        step_length_cm: step,
        daily_goal: goal,
      });
      heightInput.value = updated.height_cm;
      weightInput.value = updated.weight_kg;
      stepInput.value = updated.step_length_cm;
      goalInput.value = updated.daily_goal;
      const stepInfo = container.querySelector('#pf-step-info');
      if (stepInfo) stepInfo.textContent = formatNumber(updated.step_length_cm);
      toast('Профиль сохранён', 'ok');
      haptic('success');
    } catch (err) {
      toast(err?.status === 0 ? 'Нет сети — не удалось сохранить профиль' : (err?.message || 'Не удалось сохранить'), 'error');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Сохранить';
    }
  });
}
