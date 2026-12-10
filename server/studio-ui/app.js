(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function setStatus(text, isError) {
    const el = $('globalStatus');
    el.textContent = text;
    el.style.color = isError ? '#fca5a5' : '#4ade80';
  }

  function renderPreview() {
    const ch = $('channelUsername').value.trim() || '@aerochess_pro';
    $('previewChannelName').textContent = ch.startsWith('@') ? ch : '@' + ch;
    $('previewCta').textContent = $('ctaLabel').value.trim() || 'Перейти в бота';

    const img = $('imageUrl').value.trim();
    const imgEl = $('previewImg');
    if (img) {
      imgEl.src = img;
      imgEl.style.display = 'block';
    } else {
      imgEl.style.display = 'none';
    }

    const html = $('postText').value || 'Текст поста появится здесь…';
    $('previewBody').innerHTML = html.replace(/\n/g, '<br>');
  }

  function renderQueue(queue, history) {
    const wrap = $('queueList');
    const items = [];
    for (const q of (queue || [])) {
      items.push({ ...q, kind: 'queue' });
    }
    for (const h of (history || []).slice(0, 6)) {
      items.push({ ...h, kind: 'history', status: 'sent', scheduledAt: h.sentAt });
    }
    if (items.length === 0) {
      wrap.textContent = 'Очередь пуста';
      return;
    }

    wrap.innerHTML = '';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'q-item';
      const dt = new Date(item.scheduledAt || item.sentAt || Date.now()).toLocaleString('ru-RU');
      const statusLabel = item.status === 'sent' ? 'Отправлен' : item.status === 'failed' ? `Ошибка: ${item.error}` : 'Запланирован';
      const left = document.createElement('div');
      left.innerHTML =
        `<div class="q-meta">${dt} · <strong>${statusLabel}</strong></div>` +
        `<div class="q-text">${item.text.replace(/<[^>]+>/g, ' ').slice(0, 100)}</div>`;
      row.appendChild(left);

      if (item.kind === 'queue') {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'q-del';
        del.textContent = 'Удалить';
        del.addEventListener('click', async () => {
          const res = await fetch(`/api/queue/${item.id}`, { method: 'DELETE' }).then((r) => r.json());
          if (res.ok) renderQueue(res.state.queue, res.state.history);
        });
        row.appendChild(del);
      }
      wrap.appendChild(row);
    }
  }

  function applyState(state) {
    $('channelUsername').value = state.channelUsername || '';
    $('botUsername').value = state.botUsername || 'chess_aibot';
    $('ctaLabel').value = state.ctaLabel || '';
    $('ctaUrl').value = state.ctaUrl || '';
    $('openaiBaseUrl').value = state.openaiBaseUrl || 'https://api.openai.com/v1';
    $('openaiModel').value = state.openaiModel || 'gpt-4o-mini';
    $('openaiApiKey').placeholder = state.hasOpenaiKey ? `Сохранён (${state.openaiKeyMasked})` : 'sk-...';

    const rubrics = state.rubrics || [];
    for (const selId of ['rubric', 'apRubric']) {
      const sel = $(selId);
      if (sel.options.length === 0) {
        for (const r of rubrics) {
          const opt = document.createElement('option');
          opt.value = r.id;
          opt.textContent = r.label;
          sel.appendChild(opt);
        }
      }
    }

    if (state.autoPilot) {
      $('apEnabled').checked = Boolean(state.autoPilot.enabled);
      $('apInterval').value = state.autoPilot.intervalHours || 12;
      $('apRubric').value = state.autoPilot.rubric || 'feature_showcase';
      $('apTopics').value = Array.isArray(state.autoPilot.topics) ? state.autoPilot.topics.join('\n') : '';
    }

    renderQueue(state.queue, state.history);
    renderPreview();
  }

  async function loadState() {
    const res = await fetch('/api/state').then((r) => r.json());
    if (res.ok) applyState(res.state);
  }

  async function saveConfig(extra) {
    const body = {
      channelUsername: $('channelUsername').value,
      botUsername: $('botUsername').value,
      ctaLabel: $('ctaLabel').value,
      ctaUrl: $('ctaUrl').value,
      openaiBaseUrl: $('openaiBaseUrl').value,
      openaiModel: $('openaiModel').value,
      ...extra
    };
    const keyVal = $('openaiApiKey').value.trim();
    if (keyVal) body.openaiApiKey = keyVal;

    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then((r) => r.json());

    if (res.ok) {
      $('openaiApiKey').value = '';
      applyState(res.state);
      setStatus('Настройки сохранены', false);
    } else {
      setStatus(res.error || 'Ошибка сохранения', true);
    }
  }

  $('btnSaveConfig').addEventListener('click', () => saveConfig({}));

  $('btnSaveAutopilot').addEventListener('click', () => {
    const topics = $('apTopics').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    saveConfig({
      autoPilot: {
        enabled: $('apEnabled').checked,
        intervalHours: Number($('apInterval').value) || 12,
        rubric: $('apRubric').value,
        tone: $('tone').value,
        topics
      }
    });
  });

  $('btnCheckChannel').addEventListener('click', async () => {
    await saveConfig({});
    const box = $('channelCheckResult');
    box.className = 'note';
    box.textContent = 'Проверка канала…';
    const res = await fetch('/api/channel/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelUsername: $('channelUsername').value })
    }).then((r) => r.json());
    if (res.ok) {
      box.className = 'note ok';
      box.textContent = `Готово: канал «${res.title}» (${res.username}), статус бота: ${res.botStatus}`;
    } else {
      box.className = 'note err';
      box.textContent = `Ошибка: ${res.error}`;
    }
  });

  async function doGenerate(useAi) {
    if (useAi && $('openaiApiKey').value.trim()) {
      await saveConfig({});
    }
    setStatus(useAi ? 'Генерация через OpenAI…' : 'Подстановка шаблона…', false);
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rubric: $('rubric').value,
        tone: $('tone').value,
        topic: $('topic').value,
        useAi
      })
    }).then((r) => r.json());
    if (res.ok) {
      $('postText').value = res.text;
      renderPreview();
      setStatus(res.source === 'openai' ? 'Сгенерировано через OpenAI' : 'Готовый шаблон загружен', false);
    } else {
      setStatus(res.error || 'Ошибка генерации', true);
    }
  }

  $('btnGenAi').addEventListener('click', () => doGenerate(true));
  $('btnGenTemplate').addEventListener('click', () => doGenerate(false));

  async function doPublish(target) {
    setStatus('Отправка в Telegram…', false);
    const res = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target,
        text: $('postText').value,
        imageUrl: $('imageUrl').value,
        ctaLabel: $('ctaLabel').value,
        ctaUrl: $('ctaUrl').value
      })
    }).then((r) => r.json());
    if (res.ok) {
      renderQueue(res.state.queue, res.state.history);
      setStatus(target === 'admin' ? 'Тест отправлен тебе в личку' : 'Опубликовано в канал', false);
    } else {
      setStatus(res.error || 'Ошибка отправки', true);
    }
  }

  $('btnPublishAdmin').addEventListener('click', () => doPublish('admin'));
  $('btnPublishChannel').addEventListener('click', () => doPublish('channel'));

  $('btnAddQueue').addEventListener('click', async () => {
    const dtVal = $('scheduleAt').value;
    const ts = dtVal ? new Date(dtVal).getTime() : (Date.now() + 3600000);
    const res = await fetch('/api/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: $('postText').value,
        imageUrl: $('imageUrl').value,
        ctaLabel: $('ctaLabel').value,
        ctaUrl: $('ctaUrl').value,
        scheduledAt: ts
      })
    }).then((r) => r.json());
    if (res.ok) {
      renderQueue(res.state.queue, res.state.history);
      setStatus('Пост добавлен в очередь', false);
    } else {
      setStatus(res.error || 'Ошибка очереди', true);
    }
  });

  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.wrap;
      const ta = $('postText');
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const sel = ta.value.slice(start, end) || 'текст';
      ta.value = ta.value.slice(0, start) + `<${tag}>${sel}</${tag}>` + ta.value.slice(end);
      renderPreview();
    });
  });

  ['postText', 'channelUsername', 'ctaLabel', 'imageUrl'].forEach((id) => {
    $(id).addEventListener('input', renderPreview);
  });

  const defaultTime = new Date(Date.now() + 3600000);
  defaultTime.setMinutes(defaultTime.getMinutes() - defaultTime.getTimezoneOffset());
  $('scheduleAt').value = defaultTime.toISOString().slice(0, 16);

  loadState();
})();
