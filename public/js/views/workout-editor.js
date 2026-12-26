// Визуальный редактор метрик тренировки для администратора (открывается из истории).
// Позволяет менять шаги, дистанцию, время, скорость, темп и калории как у ручных, так и у GPS-тренировок.
import { apiRequest } from '../api.js';
import { escapeHtml, formatClock, formatDateLabel, openSheet, toast, haptic } from '../ui.js';
import { workoutDateKey } from '../calc.js';
import { MetricsForm } from '../metrics-form.js';

function metricsFieldsHtml() {
  return `
    <div class="metrics-editor">
      <div class="field-row field-row--2">
        <div class="field">
          <label for="we-steps">Шаги</label>
          <div class="input-wrap">
            <input id="we-steps" data-metric="steps" type="text" inputmode="numeric" autocomplete="off" placeholder="0">
          </div>
        </div>
        <div class="field">
          <label for="we-dist">Дистанция</label>
          <div class="input-wrap">
            <input id="we-dist" data-metric="distKm" type="text" inputmode="decimal" autocomplete="off" placeholder="0">
            <span class="unit">км</span>
          </div>
        </div>
      </div>
      <div class="field-row field-row--2">
        <div class="field">
          <label for="we-time">Время</label>
          <div class="input-wrap">
            <input id="we-time" data-metric="timeMin" type="text" inputmode="decimal" autocomplete="off" placeholder="0">
            <span class="unit">мин</span>
          </div>
          <div class="field__hint" data-metric-hint="time"></div>
        </div>
        <div class="field">
          <label for="we-speed">Скорость</label>
          <div class="input-wrap">
            <input id="we-speed" data-metric="speed" type="text" inputmode="decimal" autocomplete="off" placeholder="0">
            <span class="unit">км/ч</span>
          </div>
        </div>
      </div>
      <div class="field-row field-row--2">
        <div class="field">
          <label for="we-pace-min">Темп</label>
          <div class="input-wrap input-wrap--split">
            <input id="we-pace-min" data-metric="paceMin" type="text" inputmode="numeric" autocomplete="off" placeholder="0" aria-label="Минуты на километр">
            <span class="pace-sep">:</span>
            <input id="we-pace-sec" data-metric="paceSec" type="text" inputmode="numeric" autocomplete="off" placeholder="00" aria-label="Секунды на километр">
            <span class="unit">/км</span>
          </div>
        </div>
        <div class="field">
          <label for="we-kcal">Калории</label>
          <div class="input-wrap">
            <input id="we-kcal" data-metric="kcal" type="text" inputmode="numeric" autocomplete="off" placeholder="авто">
            <span class="unit">ккал</span>
          </div>
        </div>
      </div>
    </div>`;
}

/**
 * @param {object} workout — запись тренировки (трековая или ручная)
 * @param {object} ctx
 * @param {{ onSaved?: () => void }} [options]
 */
export function openWorkoutEditor(workout, ctx, { onSaved } = {}) {
  const isManual = workout.source === 'manual';
  const dateKey = workout.manual_date || workoutDateKey(workout) || '';
  const when = isManual
    ? formatDateLabel(dateKey)
    : `${formatDateLabel(dateKey)}, ${formatClock(workout.started_at)} – ${formatClock(workout.ended_at || workout.started_at)}`;
  const weightKg = Number(ctx.getUser()?.weight_kg) || 70;

  let metricsForm = null;
  let dateInput = null;
  let noteInput = null;
  let saving = false;

  const content = document.createElement('div');
  content.innerHTML = `
    <div class="editor-meta">
      <span>${escapeHtml(when)}</span>
      ${isManual ? '<span class="badge badge-manual">вручную</span>' : '<span class="badge badge-track">GPS-трек</span>'}
      ${workout.pending ? '<span class="badge badge-pending">ожидает отправки</span>' : ''}
    </div>
    <form id="workout-editor-form" class="form" novalidate>
      ${isManual ? `
      <div class="field">
        <label for="we-date">Дата</label>
        <div class="input-wrap"><input id="we-date" type="date" value="${escapeHtml(dateKey)}" required></div>
      </div>` : ''}
      ${metricsFieldsHtml()}
      ${isManual ? `
      <div class="field">
        <label for="we-note">Заметка <span class="field__optional">(необязательно)</span></label>
        <div class="input-wrap"><input id="we-note" type="text" maxlength="200" placeholder="Например, разминка" value="${escapeHtml(workout.note || '')}"></div>
      </div>` : ''}
      <p class="editor-hint">Поля связаны: измените время, дистанцию, скорость или темп — остальные пересчитаются. Калории можно ввести вручную, иначе они считаются автоматически.</p>
    </form>`;

  async function submit(close, sheet) {
    if (saving || !metricsForm) return;
    const values = metricsForm.getValues();

    if (!Number.isInteger(values.steps) || values.steps < 0 || values.steps > 500000) {
      toast('Шаги: целое число от 0 до 500 000', 'warn');
      return;
    }
    if (!(values.distance_m >= 0 && values.distance_m <= 1000000)) {
      toast('Дистанция: от 0 до 1000 км', 'warn');
      return;
    }
    if (!(values.duration_s >= 0 && values.duration_s <= 172800)) {
      toast('Время: от 0 до 48 часов', 'warn');
      return;
    }
    if (values.steps === 0 && values.distance_m === 0 && values.duration_s === 0) {
      toast('Заполните хотя бы одно поле: шаги, дистанцию или время', 'warn');
      return;
    }
    if (values.calories !== null && !(values.calories >= 0 && values.calories <= 100000)) {
      toast('Калории: число от 0 до 100 000', 'warn');
      return;
    }

    const payload = { ...values };
    if (isManual) {
      const date = dateInput?.value || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        toast('Укажите корректную дату', 'warn');
        return;
      }
      payload.date = date;
      payload.note = noteInput?.value.trim() || null;
    }

    const saveBtn = sheet.querySelector('.sheet__actions .btn:last-child');
    saving = true;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Сохранение…';
    }
    try {
      await apiRequest(`/admin/workouts/${encodeURIComponent(workout.id)}`, { method: 'PUT', body: payload });
      toast('Тренировка обновлена', 'ok');
      haptic('success');
      close();
      try {
        await ctx.refreshWorkouts();
      } catch { /* список обновится при следующей синхронизации */ }
      onSaved?.();
    } catch (err) {
      saving = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Сохранить';
      }
      if (err?.status === 403) toast('Недостаточно прав: нужен администратор', 'error');
      else if (err?.status === 0) toast('Нет сети — не удалось сохранить', 'error');
      else toast(err?.message || 'Не удалось сохранить', 'error');
    }
  }

  openSheet({
    title: 'Редактировать тренировку',
    content,
    dismissible: true,
    onMount: (sheet) => {
      const formEl = sheet.querySelector('#workout-editor-form');
      metricsForm = new MetricsForm(formEl, { weightKg });
      metricsForm.setValues({
        steps: workout.steps,
        distance_m: workout.distance_m,
        duration_s: workout.duration_s,
        calories: workout.calories,
        caloriesLocked: true,
      });
      dateInput = sheet.querySelector('#we-date');
      noteInput = sheet.querySelector('#we-note');
      formEl.addEventListener('submit', (e) => {
        e.preventDefault();
        submit(() => {}, sheet);
      });
    },
    actions: [
      { label: 'Отмена', kind: 'secondary', onClick: (close) => close() },
      { label: 'Сохранить', kind: 'primary', onClick: (close, sheet) => submit(close, sheet) },
    ],
  });
}
