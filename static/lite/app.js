/* WAIFU lite — lógica de la interfaz.
   Solo cuatro flujos: imagen, video, escalar y describir. Sin frameworks. */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const LS_STATE = 'waifu-lite.state';
  const LS_THEME = 'waifu-lite.theme';
  const LS_VIEW = 'waifu-lite.view';

  const S = {
    models: [], params: null, formats: [], loras: [], upmodels: null,
    presets: [], engines: null, ready: false,
  };
  const state = {
    image: { result: null, results: [], ref: null, activeJob: null, recentOffset: 0, recentItems: [] },
    video: { result: null, first: null, last: null, activeJob: null, recentOffset: 0, recentItems: [] },
    upscale: { source: null, result: null, videoMode: 'scale', activeJob: null, recentOffset: 0, recentItems: [] },
    describe: { source: null, result: null, activeJob: null, recentOffset: 0, recentItems: [] },
  };

  /* ------------------------------------------------------------------ */
  /* utilidades                                                          */
  /* ------------------------------------------------------------------ */

  class ApiError extends Error {
    constructor(message, status, payload) {
      super(message);
      this.status = status;
      this.payload = payload;
    }
  }

  async function api(path, options = {}) {
    const { json, timeoutMs = 60000, ...rest } = options;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    rest.signal = controller.signal;
    if (json !== undefined) {
      rest.method = rest.method || 'POST';
      rest.headers = { 'Content-Type': 'application/json', ...(rest.headers || {}) };
      rest.body = JSON.stringify(json);
    }
    try {
      const res = await fetch(path, rest);
      let data = null;
      try { data = await res.json(); } catch (_e) { /* sin cuerpo */ }
      if (!res.ok) {
        throw new ApiError(data?.error || data?.detail || `HTTP ${res.status}`, res.status, data);
      }
      return data;
    } catch (err) {
      if (err.name === 'AbortError') throw new ApiError('El servidor tardó demasiado en responder', 0, null);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function toast(message, type = 'info', ms = 4200) {
    const box = $('#toasts');
    if (!box) return;
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    node.textContent = message;
    box.append(node);
    while (box.children.length > 3) box.firstElementChild.remove();
    setTimeout(() => node.remove(), ms);
  }

  function readFileB64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
      reader.readAsDataURL(file);
    });
  }

  function imageDims(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function videoMeta(src) {
    return new Promise((resolve) => {
      const vid = document.createElement('video');
      vid.preload = 'metadata';
      vid.muted = true;
      vid.onloadedmetadata = () => resolve({ width: vid.videoWidth, height: vid.videoHeight, duration: vid.duration });
      vid.onerror = () => resolve(null);
      vid.src = src;
    });
  }

  function basename(url) {
    try { return decodeURIComponent(String(url).split('?')[0].split('/').pop() || 'archivo'); }
    catch (_e) { return 'archivo'; }
  }

  function randomSeed() { return Math.floor(Math.random() * 2147483647); }

  function fmtDims(w, h) { return w && h ? `${w}×${h}` : ''; }

  function segmentSetup(root, onChange) {
    const el = typeof root === 'string' ? $(root) : root;
    if (!el) return;
    el.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-value]');
      if (!btn || btn.disabled) return;
      $$('button[data-value]', el).forEach((b) => b.classList.toggle('active', b === btn));
      onChange?.(btn.dataset.value);
    });
  }

  function segmentValue(root) {
    const el = typeof root === 'string' ? $(root) : root;
    return el?.querySelector('button.active')?.dataset.value ?? '';
  }

  function segmentSet(root, value, silent = true) {
    const el = typeof root === 'string' ? $(root) : root;
    if (!el) return;
    $$('button[data-value]', el).forEach((b) => b.classList.toggle('active', b.dataset.value === String(value)));
    if (!silent) el.dispatchEvent(new Event('change'));
  }

  function setupDrop(dropSel, inputSel, onFile) {
    const drop = $(dropSel);
    const input = $(inputSel);
    if (!drop || !input) return;
    drop.addEventListener('click', (event) => {
      if (event.target.closest('.mini-x')) return;
      input.click();
    });
    drop.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); input.click(); }
    });
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (file) onFile(file);
      input.value = '';
    });
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('dragover'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('dragover'); }));
    drop.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) onFile(file);
    });
    drop.querySelector('.mini-x')?.addEventListener('click', (e) => { e.stopPropagation(); onFile(null); });
  }

  function setDropPreview(dropSel, src, kind = 'image') {
    const drop = $(dropSel);
    if (!drop) return;
    const empty = drop.querySelector('.drop-empty');
    const preview = drop.querySelector('.drop-preview');
    const img = preview?.querySelector('img');
    if (!empty || !preview) return;
    preview.querySelectorAll('video').forEach((v) => v.remove());
    if (!src) {
      empty.classList.remove('hidden');
      preview.classList.add('hidden');
      img?.removeAttribute('src');
      return;
    }
    empty.classList.add('hidden');
    preview.classList.remove('hidden');
    if (kind === 'video') {
      const vid = document.createElement('video');
      vid.src = src;
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'metadata';
      preview.prepend(vid);
      img?.classList.add('hidden');
    } else {
      img?.classList.remove('hidden');
      if (img) img.src = src;
    }
  }

  function showProgress(prefix, percent, label, indeterminate = false) {
    const wrap = $(`#${prefix}-progress`);
    if (!wrap) return;
    wrap.classList.remove('hidden');
    const bar = wrap.querySelector('.bar');
    bar.classList.toggle('indeterminate', indeterminate);
    const fill = wrap.querySelector('.bar i');
    fill.style.width = indeterminate ? '' : `${clamp(percent || 0, 0, 100)}%`;
    wrap.querySelector('.progress-text').textContent = label;
  }

  function hideProgress(prefix) {
    $(`#${prefix}-progress`)?.classList.add('hidden');
  }

  async function pollJob(jobId, onTick) {
    for (;;) {
      let job = null;
      try {
        job = await api(`/api/jobs/${encodeURIComponent(jobId)}`, { timeoutMs: 20000 });
      } catch (err) {
        if (err.status === 404) throw err;
        // fallo de red puntual: reintentar
      }
      if (job) {
        onTick?.(job);
        if (['done', 'error', 'cancelled'].includes(job.status)) return job;
      }
      await sleep(1000);
    }
  }

  async function cancelJob(prefix) {
    const id = state[prefix]?.activeJob;
    if (!id) return;
    try {
      await api(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      toast('Job cancelado', 'warn');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function setStatus(text, cls) {
    const dot = $('#status-dot');
    const label = $('#status-text');
    if (label) label.textContent = text;
    if (dot) dot.className = `dot ${cls || ''}`.trim();
  }

  /* ------------------------------------------------------------------ */
  /* tema y navegación                                                   */
  /* ------------------------------------------------------------------ */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(LS_THEME, theme); } catch (_e) {}
    const sel = $('#theme-select');
    if (sel) sel.value = theme;
  }

  function initTheme() {
    let theme = 'neon-dusk';
    try { theme = localStorage.getItem(LS_THEME) || theme; } catch (_e) {}
    if (!['neon-dusk', 'hud', 'washi', 'phosphor'].includes(theme)) theme = 'neon-dusk';
    applyTheme(theme);
    $('#theme-select')?.addEventListener('change', (e) => applyTheme(e.target.value));
  }

  const VIEW_LOADERS = {
    image: () => loadRecents('image', true),
    video: () => loadRecents('video', true),
    upscale: () => loadRecents('upscale', true),
    describe: () => loadRecents('describe', true),
  };

  function setView(name) {
    if (!['image', 'video', 'upscale', 'describe'].includes(name)) name = 'image';
    const changed = document.body.dataset.view !== name;
    document.body.dataset.view = name;
    $$('.tab[data-view]').forEach((btn) => {
      const on = btn.dataset.view === name;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('.workspace').forEach((section) => section.classList.toggle('hidden', section.dataset.view !== name));
    try { localStorage.setItem(LS_VIEW, name); } catch (_e) {}
    if (changed || !state[name].recentItems.length) VIEW_LOADERS[name]?.();
  }

  /* ------------------------------------------------------------------ */
  /* arranque de datos                                                   */
  /* ------------------------------------------------------------------ */

  async function bootstrap() {
    initTheme();
    $$('.tab[data-view]').forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.view)));

    const health = api('/api/health').catch(() => null);
    const results = await Promise.allSettled([
      api('/api/models'),
      api('/api/params'),
      api('/api/formats'),
      api('/api/loras?all=true'),
      api('/api/upscale/models'),
      api('/api/video/presets'),
      api('/api/video/engines'),
      api('/api/vision/status'),
      health,
    ]);
    const [models, params, formats, loras, upmodels, presets, engines, vision, healthRes] = results.map((r) => (r.status === 'fulfilled' ? r.value : null));

    S.models = Array.isArray(models) ? models : [];
    S.params = params;
    S.formats = Array.isArray(formats?.formats) ? formats.formats : [];
    S.loras = Array.isArray(loras?.items) ? loras.items : [];
    S.upmodels = upmodels;
    S.presets = Array.isArray(presets?.items) ? presets.items : [];
    S.engines = engines;
    S.vision = vision;
    S.ready = true;

    if (healthRes && healthRes.status === 'ok') {
      setStatus('listo', 'ok');
    } else {
      setStatus('sin conexión', 'bad');
    }

    buildImageForm();
    buildVideoForm();
    buildUpscaleForm();
    buildDescribeForm();
    restoreState();

    const savedView = (() => { try { return localStorage.getItem(LS_VIEW); } catch (_e) { return null; } })();
    setView(savedView || 'image');
    pollSystem();
    setInterval(pollSystem, 6000);
  }

  async function pollSystem() {
    try {
      const jobs = await api('/api/jobs', { timeoutMs: 12000 });
      const busy = (jobs.queued || 0) + (jobs.running || 0);
      if (busy > 0) {
        const parts = [];
        if (jobs.running) parts.push(`${jobs.running} generando`);
        if (jobs.queued) parts.push(`${jobs.queued} en cola`);
        setStatus(parts.join(' · '), 'busy');
      } else {
        setStatus('listo', 'ok');
      }
    } catch (_e) {
      setStatus('sin conexión', 'bad');
    }
  }

  /* ------------------------------------------------------------------ */
  /* ============================== IMAGEN ============================ */
  /* ------------------------------------------------------------------ */

  function buildImageForm() {
    const modelSel = $('#image-model');
    modelSel.innerHTML = '';
    S.models.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.display_name || m.id;
      modelSel.append(opt);
    });

    const samplerSel = $('#image-sampler');
    samplerSel.innerHTML = '';
    (S.params?.samplers || []).forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s; opt.textContent = s;
      samplerSel.append(opt);
    });
    const schedulerSel = $('#image-scheduler');
    schedulerSel.innerHTML = '';
    (S.params?.schedulers || []).forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s; opt.textContent = s;
      schedulerSel.append(opt);
    });

    const sizeSel = $('#image-size');
    sizeSel.innerHTML = '';
    S.formats.filter((f) => !String(f.id).startsWith('video')).forEach((f) => {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.label;
      sizeSel.append(opt);
    });
    const custom = document.createElement('option');
    custom.value = 'custom';
    custom.textContent = 'Personalizado';
    sizeSel.append(custom);

    modelSel.addEventListener('change', () => {
      const m = S.models.find((x) => x.id === modelSel.value);
      if (m) applyModelDefaults(m);
      saveState();
    });
    sizeSel.addEventListener('change', () => {
      const f = S.formats.find((x) => x.id === sizeSel.value);
      if (f) { $('#image-width').value = f.width; $('#image-height').value = f.height; }
      saveState();
    });
    ['#image-width', '#image-height'].forEach((sel) => {
      $(sel).addEventListener('input', () => { syncSizeSelect(); saveState(); });
    });
    $('#image-seed-random').addEventListener('click', () => {
      $('#image-seed').value = randomSeed();
      saveState();
    });
    $('#image-generate').addEventListener('click', imageGenerate);
    $('#image-cancel').addEventListener('click', () => cancelJob('image'));
    $('#image-strength').addEventListener('input', (e) => {
      $('#image-strength-val').textContent = Number(e.target.value).toFixed(2);
    });
    $('#image-recent-refresh').addEventListener('click', () => loadRecents('image', true));
    $('#image-recent-more').addEventListener('click', () => loadRecents('image', false));

    setupDrop('#image-ref-drop', '#image-ref-file', (file) => setImageRef(file));
    buildLoras();

    ['#image-stage'].forEach((sel) => {
      $(sel).addEventListener('click', (event) => {
        const btn = event.target.closest('[data-act]');
        if (!btn) return;
        const item = state.image.result;
        if (!item) return;
        if (btn.dataset.act === 'upscale') {
          setView('upscale');
          upscaleSetSource({ kind: 'image', genId: item.genId, url: item.url });
        } else if (btn.dataset.act === 'animate') {
          setView('video');
          videoSetFirst({ genId: item.genId, url: item.url });
          toast('Imagen cargada como primer fotograma', 'ok');
        } else if (btn.dataset.act === 'describe') {
          setView('describe');
          describeSetSource({ kind: 'image', genId: item.genId, url: item.url });
        } else if (btn.dataset.act === 'reuse') {
          reuseImage(item);
        }
      });
    });

    const first = S.models[0];
    if (first) applyModelDefaults(first, true);
  }

  function applyModelDefaults(model, initial = false) {
    const d = model.defaults || {};
    if (d.steps != null) $('#image-steps').value = d.steps;
    if (d.cfg != null) $('#image-cfg').value = d.cfg;
    if (d.sampler_name) $('#image-sampler').value = d.sampler_name;
    if (d.scheduler) $('#image-scheduler').value = d.scheduler;
    if (d.seed != null && (initial || !$('#image-seed').value)) $('#image-seed').value = d.seed;
    if (d.width) $('#image-width').value = d.width;
    if (d.height) $('#image-height').value = d.height;
    syncSizeSelect();
    $('#image-model-badge').textContent = String(model.family || '').toUpperCase() || 'modelo';
    loadPreprompts(model.family, model.preprompt);
  }

  function syncSizeSelect() {
    const w = Number($('#image-width').value);
    const h = Number($('#image-height').value);
    const match = S.formats.find((f) => f.width === w && f.height === h && !String(f.id).startsWith('video'));
    $('#image-size').value = match ? match.id : 'custom';
  }

  async function loadPreprompts(family, preferred) {
    const sel = $('#image-preprompt');
    sel.innerHTML = '';
    let names = [];
    let def = '';
    try {
      const data = await api(`/api/preprompts?family=${encodeURIComponent(family || 'sdxl')}`);
      names = data.names || [];
      def = data.default || '';
      (data.custom || []).forEach((name) => { if (!names.includes(name)) names.push(name); });
    } catch (_e) { /* sin preprompts */ }
    if (!names.length) {
      const opt = document.createElement('option');
      opt.value = 'ninguno'; opt.textContent = 'ninguno';
      sel.append(opt);
      return;
    }
    names.forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name; opt.textContent = name;
      sel.append(opt);
    });
    const want = preferred && names.includes(preferred) ? preferred : def;
    sel.value = want || names[0];
    const saved = loadSaved();
    if (saved?.image?.preprompt && names.includes(saved.image.preprompt)) sel.value = saved.image.preprompt;
  }

  function buildLoras() {
    const box = $('#image-loras');
    box.innerHTML = '';
    if (!S.loras.length) {
      box.innerHTML = '<span class="empty-mini">No hay LoRAs instalados.</span>';
      return;
    }
    S.loras.forEach((lora) => {
      const row = document.createElement('label');
      row.className = 'lora-chip';
      row.innerHTML = `
        <span class="lora-name">
          <input type="checkbox" data-lora="${lora.id}">
          ${escapeHtml(lora.display_name || lora.id)}
        </span>
        <span class="lora-weight">${Number(lora.default_weight ?? 1).toFixed(2)}</span>
        <input type="range" min="0" max="1.5" step="0.05" value="${Number(lora.default_weight ?? 1)}" data-lora-weight="${lora.id}" disabled>
      `;
      const check = row.querySelector('input[type="checkbox"]');
      const weight = row.querySelector('input[type="range"]');
      const label = row.querySelector('.lora-weight');
      check.addEventListener('change', () => {
        row.classList.toggle('on', check.checked);
        weight.disabled = !check.checked;
        saveState();
      });
      weight.addEventListener('input', () => {
        label.textContent = Number(weight.value).toFixed(2);
        saveState();
      });
      box.append(row);
    });
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function selectedLoras() {
    return $$('#image-loras input[type="checkbox"]:checked').map((check) => {
      const id = check.dataset.lora;
      const weightInput = $(`#image-loras input[data-lora-weight="${CSS.escape(id)}"]`);
      return { id, weight: Number(weightInput?.value ?? 1) };
    });
  }

  async function setImageRef(file) {
    if (!file) {
      state.image.ref = null;
      setDropPreview('#image-ref-drop', null);
      $('#image-strength-wrap').classList.add('hidden');
      return;
    }
    if (!file.type.startsWith('image/')) { toast('La referencia debe ser una imagen', 'warn'); return; }
    try {
      const dataUrl = await readFileB64(file);
      state.image.ref = { file, dataUrl };
      setDropPreview('#image-ref-drop', dataUrl, 'image');
      $('#image-strength-wrap').classList.remove('hidden');
    } catch (err) { toast(err.message, 'error'); }
  }

  async function imageGenerate() {
    if (!S.ready) { toast('Cargando modelos…', 'warn'); return; }
    const prompt = $('#image-prompt').value.trim();
    if (!prompt) { toast('Escribe un prompt', 'warn'); $('#image-prompt').focus(); return; }
    const modelId = $('#image-model').value;
    if (!modelId) { toast('Selecciona un modelo', 'warn'); return; }
    const width = clamp(Math.round(Number($('#image-width').value) / 8) * 8, 64, 4096);
    const height = clamp(Math.round(Number($('#image-height').value) / 8) * 8, 64, 4096);
    const payload = {
      model_id: modelId,
      prompt,
      negative: $('#image-negative').value.trim(),
      preprompt: $('#image-preprompt').value || 'ninguno',
      rating: 'sfw',
      loras: selectedLoras(),
      params: {
        seed: Number($('#image-seed').value) || 0,
        steps: Number($('#image-steps').value) || 28,
        cfg: Number($('#image-cfg').value) || 5,
        sampler_name: $('#image-sampler').value,
        scheduler: $('#image-scheduler').value,
      },
      width,
      height,
    };
    const batch = clamp(Number($('#image-batch').value) || 1, 1, 4);
    if (batch > 1) payload.batch_size = batch;
    if (state.image.ref) {
      payload.ref_image_b64 = state.image.ref.dataUrl;
      payload.strength = Number($('#image-strength').value) || 0.6;
    }
    saveState();

    const genBtn = $('#image-generate');
    genBtn.disabled = true;
    $('#image-cancel').classList.remove('hidden');
    showProgress('image', 0, 'Encolando…', true);
    try {
      const data = await api('/api/generate', { json: payload });
      const ids = Array.isArray(data.job_ids) && data.job_ids.length ? data.job_ids : [data.job_id];
      state.image.activeJob = ids[0];
      let done = 0;
      const results = await Promise.all(ids.map(async (id) => {
        const job = await pollJob(id, (j) => {
          const pct = j.progress?.percent;
          const partial = typeof pct === 'number' ? pct : 0;
          const total = ((done + partial / 100) / ids.length) * 100;
          const node = j.progress?.node ? ` · ${j.progress.node}` : '';
          showProgress('image', total, `Generando ${Math.min(done + 1, ids.length)}/${ids.length}${node}`, typeof pct !== 'number');
        });
        done += 1;
        if (job.status === 'error') throw new Error(job.error || 'Error de generación');
        return job;
      }));
      const ok = results.filter((j) => j.status === 'done');
      if (!ok.length) { toast('No se generó ninguna imagen', 'warn'); return; }
      showImageResults(ok);
      loadRecents('image', true);
      toast(`Imagen${ok.length > 1 ? 's' : ''} lista${ok.length > 1 ? 's' : ''}`, 'ok');
    } catch (err) {
      toast(err.message, 'error', 6500);
    } finally {
      hideProgress('image');
      genBtn.disabled = false;
      $('#image-cancel').classList.add('hidden');
      state.image.activeJob = null;
      pollSystem();
    }
  }

  function showImageResults(jobs) {
    state.image.results = jobs.map((job) => ({
      genId: job.gen_id,
      url: job.outputs?.[0]?.url,
      kind: 'image',
      params: job.params || {},
      prompt: job.prompt || '',
      negative: job.negative || '',
    })).filter((x) => x.url);
    if (!state.image.results.length) return;
    state.image.result = state.image.results[0];
    renderImageStage();
  }

  function renderImageStage() {
    const items = state.image.results;
    const stage = $('#image-media');
    const bar = $('#image-bar');
    const empty = $('#image-stage .stage-empty');
    if (!items.length) {
      stage.classList.add('hidden'); bar.classList.add('hidden'); empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    stage.classList.remove('hidden');
    bar.classList.remove('hidden');
    stage.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = items.length > 1 ? 'multi' : 'single';
    items.forEach((item) => {
      const img = new Image();
      img.src = item.url;
      img.alt = item.prompt || 'imagen generada';
      img.dataset.genId = item.genId;
      if (items.length > 1) {
        img.classList.toggle('sel', item === state.image.result);
        img.addEventListener('click', () => {
          state.image.result = item;
          $$('img', wrap).forEach((n) => n.classList.toggle('sel', n === img));
          updateImageBar();
        });
        img.addEventListener('dblclick', () => openLightbox(item.url, 'image'));
      } else {
        img.addEventListener('click', () => openLightbox(item.url, 'image'));
      }
      wrap.append(img);
    });
    stage.append(wrap);
    updateImageBar();
  }

  function updateImageBar() {
    const item = state.image.result;
    if (!item) return;
    const params = item.params || {};
    const bits = [];
    if (params.seed != null) bits.push(`seed ${params.seed}`);
    if (params.steps != null) bits.push(`${params.steps} pasos`);
    if (params.cfg != null) bits.push(`cfg ${params.cfg}`);
    if (params.width && params.height) bits.push(fmtDims(params.width, params.height));
    if (!bits.length && params.task) bits.push(params.task);
    if (!bits.length && item.prompt) bits.push(item.prompt.slice(0, 80));
    $('#image-meta').textContent = bits.join(' · ') || '—';
    const dl = $('#image-download');
    dl.href = item.url;
    dl.setAttribute('download', basename(item.url));
  }

  function reuseImage(item) {
    const p = item.params || {};
    if (item.prompt) $('#image-prompt').value = item.prompt;
    if (item.negative != null) $('#image-negative').value = item.negative;
    if (p.seed != null) $('#image-seed').value = p.seed;
    if (p.steps != null) $('#image-steps').value = p.steps;
    if (p.cfg != null) $('#image-cfg').value = p.cfg;
    if (p.sampler_name) $('#image-sampler').value = p.sampler_name;
    if (p.scheduler) $('#image-scheduler').value = p.scheduler;
    if (p.width) $('#image-width').value = p.width;
    if (p.height) $('#image-height').value = p.height;
    syncSizeSelect();
    saveState();
    toast('Ajustes cargados en el formulario', 'ok');
  }

  /* ------------------------------------------------------------------ */
  /* ============================== VIDEO ============================= */
  /* ------------------------------------------------------------------ */


  function updatePresetNote() {
    const value = segmentValue('#video-preset');
    const preset = S.presets.find((p) => p.id === value);
    const note = $('#video-preset-note');
    if (!note) return;
    note.textContent = value === 'manual'
      ? 'Ajusta sampler, pasos y resolución abajo.'
      : preset ? `${preset.steps} pasos · ${preset.note || ''}` : '';
  }

  function videoThumb(url) {
    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'metadata';
    vid.src = url;
    vid.addEventListener('loadedmetadata', () => {
      try { vid.currentTime = Math.min(0.2, (vid.duration || 1) * 0.1); } catch (_e) {}
    }, { once: true });
    return vid;
  }

  function buildVideoForm() {
    const presetBox = $('#video-preset');
    presetBox.innerHTML = '';
    const presets = [...S.presets];
    presets.forEach((preset) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.value = preset.id;
      btn.textContent = preset.label;
      btn.title = preset.note || '';
      presetBox.append(btn);
    });
    const manual = document.createElement('button');
    manual.type = 'button';
    manual.dataset.value = 'manual';
    manual.textContent = 'Manual';
    manual.title = 'Ajusta sampler y resolución';
    presetBox.append(manual);
    segmentSet('#video-preset', presets[0]?.id || 'rapido');
    segmentSetup('#video-preset', (value) => {
      $('#video-manual').classList.toggle('hidden', value !== 'manual');
      updatePresetNote();
      saveState();
    });
    updatePresetNote();

    const samplerSel = $('#video-sampler');
    samplerSel.innerHTML = '';
    (S.params?.samplers || []).forEach((s) => { const o = document.createElement('option'); o.value = s; o.textContent = s; samplerSel.append(o); });
    const schedulerSel = $('#video-scheduler');
    schedulerSel.innerHTML = '';
    (S.params?.schedulers || []).forEach((s) => { const o = document.createElement('option'); o.value = s; o.textContent = s; schedulerSel.append(o); });
    samplerSel.value = 'euler';
    schedulerSel.value = 'simple';

    segmentSetup('#video-mode', (value) => {
      $('#video-last-wrap').classList.toggle('hidden', value !== 'flf2v');
      saveState();
    });
    segmentSetup('#video-aspect', () => saveState());

    setupDrop('#video-first-drop', '#video-first-file', (file) => setVideoFrame('first', file));
    setupDrop('#video-last-drop', '#video-last-file', (file) => setVideoFrame('last', file));
    $('#video-first-pick').addEventListener('click', () => {
      openPicker('image', (item) => {
        const url = item.urls?.[0];
        if (url) videoSetFirst({ genId: item.id, url });
      });
    });
    $('#video-seed-random').addEventListener('click', () => { $('#video-seed').value = randomSeed(); saveState(); });
    $('#video-generate').addEventListener('click', videoGenerate);
    $('#video-cancel').addEventListener('click', () => cancelJob('video'));
    $('#video-recent-refresh').addEventListener('click', () => loadRecents('video', true));
    $('#video-recent-more').addEventListener('click', () => loadRecents('video', false));

    $('#video-stage').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-act]');
      if (!btn) return;
      const item = state.video.result;
      if (!item) return;
      if (btn.dataset.act === 'upscale') {
        state.upscale.videoMode = 'scale';
        setView('upscale');
        upscaleSetSource({ kind: 'video', genId: item.genId, url: item.url });
      } else if (btn.dataset.act === 'fps') {
        setView('upscale');
        state.upscale.videoMode = 'fps';
        upscaleSetSource({ kind: 'video', genId: item.genId, url: item.url });
      } else if (btn.dataset.act === 'reuse') {
        reuseVideo(item);
      }
    });
    $('#video-media').addEventListener('click', (event) => {
      const media = event.target.closest('video');
      if (media) openLightbox(media.getAttribute('src'), 'video');
    });
  }

  async function setVideoFrame(which, file) {
    if (!file) {
      state.video[which] = null;
      setDropPreview(which === 'first' ? '#video-first-drop' : '#video-last-drop', null);
      return;
    }
    if (!file.type.startsWith('image/')) { toast('Debe ser una imagen', 'warn'); return; }
    try {
      const dataUrl = await readFileB64(file);
      state.video[which] = { file, dataUrl };
      setDropPreview(which === 'first' ? '#video-first-drop' : '#video-last-drop', dataUrl, 'image');
    } catch (err) { toast(err.message, 'error'); }
  }

  function videoSetFirst(source) {
    state.video.first = source;
    setDropPreview('#video-first-drop', source.url, 'image');
  }

  async function videoGenerate() {
    if (!S.ready) { toast('Cargando modelos…', 'warn'); return; }
    const first = state.video.first;
    if (!first) { toast('Elige el primer fotograma', 'warn'); return; }
    const prompt = $('#video-prompt').value.trim();
    const mode = segmentValue('#video-mode') || 'i2v';
    if (mode === 'flf2v' && !state.video.last) {
      toast('El modo primer/último fotograma necesita la imagen final', 'warn');
      return;
    }
    const preset = segmentValue('#video-preset') || 'rapido';
    const payload = {
      engine: 'wan',
      wan_model: $('#video-wan-model').value || 'nsfw_aio',
      mode,
      aspect: segmentValue('#video-aspect') || 'vertical',
      preset,
      seconds: Number($('#video-seconds').value) || 5,
      seed: Number($('#video-seed').value) || 42,
      motion_positive: prompt,
    };
    if (first.genId) payload.gen_id = first.genId;
    else if (first.dataUrl) payload.image_b64 = first.dataUrl;
    else { toast('Fotograma inválido', 'warn'); return; }
    const negative = $('#video-negative').value.trim();
    if (negative) payload.motion_negative = negative;
    if (mode === 'flf2v') {
      const last = state.video.last;
      if (last.genId) payload.end_gen_id = last.genId;
      else if (last.dataUrl) payload.end_image_b64 = last.dataUrl;
    }
    if (preset === 'manual') {
      payload.width = Number($('#video-width').value) || 432;
      payload.height = Number($('#video-height').value) || 768;
      payload.sampler_name = $('#video-sampler').value || 'euler';
      payload.scheduler = $('#video-scheduler').value || 'simple';
      payload.steps = Number($('#video-steps').value) || 20;
      payload.shift = Number($('#video-shift').value) || 8;
    }
    saveState();

    const genBtn = $('#video-generate');
    genBtn.disabled = true;
    $('#video-cancel').classList.remove('hidden');
    showProgress('video', 0, 'Encolando…', true);
    try {
      const data = await api('/api/video/generate', { json: payload });
      state.video.activeJob = data.job_id;
      const job = await pollJob(data.job_id, (j) => {
        const pct = j.progress?.percent;
        const node = j.progress?.node;
        const label = typeof pct === 'number'
          ? `Generando · ${Math.round(pct)}%`
          : node ? `Generando · nodo ${node}` : 'Generando…';
        showProgress('video', typeof pct === 'number' ? pct : 0, label, typeof pct !== 'number');
      });
      if (job.status === 'error') throw new Error(job.error || 'Error de vídeo');
      if (job.status === 'cancelled') { toast('Generación cancelada', 'warn'); return; }
      const url = job.outputs?.[0]?.url;
      if (!url) throw new Error('El job no devolvió vídeo');
      const galleryItem = await api(`/api/gallery/${job.gen_id}`).catch(() => null);
      state.video.result = {
        genId: job.gen_id,
        url,
        kind: 'video',
        params: galleryItem?.params || job.params || {},
        prompt: galleryItem?.prompt || job.prompt || '',
      };
      renderVideoStage();
      loadRecents('video', true);
      toast('Video listo', 'ok');
    } catch (err) {
      toast(err.message, 'error', 7000);
    } finally {
      hideProgress('video');
      genBtn.disabled = false;
      $('#video-cancel').classList.add('hidden');
      state.video.activeJob = null;
      pollSystem();
    }
  }

  function renderVideoStage() {
    const item = state.video.result;
    const stage = $('#video-media');
    const empty = $('#video-stage .stage-empty');
    if (!item) {
      stage.classList.add('hidden'); $('#video-bar').classList.add('hidden'); empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    stage.classList.remove('hidden');
    $('#video-bar').classList.remove('hidden');
    stage.innerHTML = '';
    const vid = document.createElement('video');
    vid.src = item.url;
    vid.controls = true;
    vid.autoplay = true;
    vid.muted = true;
    vid.loop = true;
    vid.playsInline = true;
    stage.append(vid);
    const p = item.params || {};
    const bits = [];
    if (p.seconds) bits.push(`${p.seconds}s`);
    if (p.frames) bits.push(`${p.frames} frames`);
    if (p.preset) bits.push(p.preset);
    if (p.width && p.height) bits.push(fmtDims(p.width, p.height));
    if (p.seed != null) bits.push(`seed ${p.seed}`);
    $('#video-meta').textContent = bits.join(' · ') || '—';
    const dl = $('#video-download');
    dl.href = item.url;
    dl.setAttribute('download', basename(item.url));
  }

  function reuseVideo(item) {
    const p = item.params || {};
    if (item.prompt) $('#video-prompt').value = item.prompt;
    if (p.seconds) $('#video-seconds').value = p.seconds;
    if (p.seed != null) $('#video-seed').value = p.seed;
    if (p.preset && ['rapido', 'estandar', 'calidad', 'manual'].includes(p.preset)) {
      segmentSet('#video-preset', p.preset);
      $('#video-manual').classList.toggle('hidden', p.preset !== 'manual');
      updatePresetNote();
    }
    if (p.aspect) segmentSet('#video-aspect', p.aspect);
    if (p.mode) {
      segmentSet('#video-mode', p.mode);
      $('#video-last-wrap').classList.toggle('hidden', p.mode !== 'flf2v');
    }
    saveState();
    toast('Ajustes cargados en el formulario', 'ok');
  }

  /* ------------------------------------------------------------------ */
  /* ============================== ESCALAR =========================== */
  /* ------------------------------------------------------------------ */

  function buildUpscaleForm() {
    const sel = $('#upscale-model');
    sel.innerHTML = '';
    const items = S.upmodels?.items || [];
    items.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.label} (${m.note})${m.available ? '' : ' — no instalado'}`;
      opt.disabled = !m.available;
      if (!m.available) opt.title = m.unavailable_reason || 'Modelo no instalado';
      sel.append(opt);
    });
    const firstAvailable = items.find((m) => m.available);
    if (firstAvailable) sel.value = firstAvailable.id;
    sel.addEventListener('change', () => { updateUpscaleUI(); saveState(); });

    const ckptSel = $('#upscale-rife-ckpt');
    const fpsCkptSel = $('#upscale-fps-ckpt');
    const fi = S.upmodels?.frame_interpolation || {};
    [ckptSel, fpsCkptSel].forEach((sel) => {
      sel.innerHTML = '';
      (fi.ckpts || []).forEach((c) => { const o = document.createElement('option'); o.value = c; o.textContent = c; sel.append(o); });
      if (fi.default) sel.value = fi.default;
    });

    segmentSetup('#upscale-passes', () => { updateUpscaleUI(); saveState(); });
    segmentSetup('#upscale-video-mode', (value) => {
      state.upscale.videoMode = value;
      updateUpscaleUI();
      saveState();
    });
    $('#upscale-sharpen').addEventListener('change', () => { saveState(); preflight(); });
    $('#upscale-rife').addEventListener('change', () => {
      $('#upscale-rife-opts').classList.toggle('hidden', !$('#upscale-rife').checked);
      saveState();
    });
    $('#upscale-fps-mult').addEventListener('change', preflight);
    $('#upscale-rife-ckpt').addEventListener('change', preflight);
    $('#upscale-fps-ckpt').addEventListener('change', preflight);

    setupDrop('#upscale-drop', '#upscale-file', (file) => setUpscaleFile(file));
    $('#upscale-pick-image').addEventListener('click', () => {
      openPicker('image', (item) => {
        const url = item.urls?.[0];
        if (url) { upscaleSetSource({ kind: 'image', genId: item.id, url }); setView('upscale'); }
      });
    });
    $('#upscale-pick-video').addEventListener('click', () => {
      openPicker('video', (item) => {
        const url = item.urls?.[0];
        if (url) { upscaleSetSource({ kind: 'video', genId: item.id, url }); setView('upscale'); }
      });
    });
    $('#upscale-generate').addEventListener('click', upscaleRun);
    $('#upscale-cancel').addEventListener('click', () => cancelJob('upscale'));
    $('#upscale-recent-refresh').addEventListener('click', () => loadRecents('upscale', true));

    $('#upscale-stage').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-act]');
      if (!btn) return;
      const item = state.upscale.result;
      if (!item) return;
      if (btn.dataset.act === 'reuse') {
        upscaleSetSource({ kind: item.kind, genId: item.genId, url: item.url });
        toast('Resultado cargado como origen', 'ok');
      }
    });
    $('#upscale-media').addEventListener('click', (event) => {
      const media = event.target.closest('img, video');
      if (media) openLightbox(media.getAttribute('src'), media.tagName === 'VIDEO' ? 'video' : 'image');
    });

    updateUpscaleUI();
  }

  function currentUpscaleModel() {
    const id = $('#upscale-model').value;
    return (S.upmodels?.items || []).find((m) => m.id === id) || null;
  }

  function updateUpscaleUI() {
    const kind = state.upscale.source?.kind || null;
    const isVideo = kind === 'video';
    const fpsMode = isVideo && state.upscale.videoMode === 'fps';
    $('#upscale-kind-badge').textContent = kind ? (isVideo ? 'VIDEO' : 'IMAGEN') : '—';
    $('#upscale-image-opts').classList.toggle('hidden', isVideo);
    $('#upscale-video-opts').classList.toggle('hidden', kind !== 'video');
    $('#upscale-video-scale-opts').classList.toggle('hidden', fpsMode);
    $('#upscale-fps-opts').classList.toggle('hidden', !fpsMode);
    $('#upscale-model').closest('.field').classList.toggle('hidden', fpsMode);
    $('#upscale-sharpen').closest('.field').classList.toggle('hidden', fpsMode);
    segmentSet('#upscale-video-mode', state.upscale.videoMode);

    const model = currentUpscaleModel();
    if (kind === 'image' && model) {
      const passes = Number(segmentValue('#upscale-passes') || 1);
      const x4only = model.scale === 4;
      const b2 = $$('#upscale-passes button')[0];
      const b4 = $$('#upscale-passes button')[1];
      if (b2) b2.disabled = x4only;
      if (b4) b4.disabled = false;
      if (x4only && passes === 1) segmentSet('#upscale-passes', 2);
    }
    const genBtn = $('#upscale-generate');
    genBtn.querySelector('span').textContent = fpsMode ? 'Interpolar' : 'Escalar';
    preflight();
  }

  async function setUpscaleFile(file) {
    if (!file) {
      state.upscale.source = null;
      setDropPreview('#upscale-drop', null);
      updateUpscaleUI();
      return;
    }
    const isVideo = file.type.startsWith('video/') || /\.(mp4|webm)$/i.test(file.name);
    if (!isVideo && !file.type.startsWith('image/')) {
      toast('Formato no soportado: usa imagen, MP4 o WebM', 'warn');
      return;
    }
    if (isVideo) {
      const url = URL.createObjectURL(file);
      const meta = await videoMeta(url);
      state.upscale.source = { kind: 'video', file, url, localUrl: url, width: meta?.width, height: meta?.height };
      setDropPreview('#upscale-drop', url, 'video');
    } else {
      try {
        const dataUrl = await readFileB64(file);
        const dims = await imageDims(dataUrl);
        state.upscale.source = { kind: 'image', file, dataUrl, url: dataUrl, width: dims?.[0], height: dims?.[1] };
        setDropPreview('#upscale-drop', dataUrl, 'image');
      } catch (err) { toast(err.message, 'error'); return; }
    }
    updateUpscaleUI();
  }

  async function upscaleSetSource(source) {
    state.upscale.source = { ...source };
    state.upscale.videoMode = source.kind === 'video' ? (state.upscale.videoMode === 'fps' ? 'fps' : 'scale') : 'scale';
    setDropPreview('#upscale-drop', source.url, source.kind === 'video' ? 'video' : 'image');
    if (source.kind === 'image') {
      const dims = await imageDims(source.url);
      if (dims) { state.upscale.source.width = dims[0]; state.upscale.source.height = dims[1]; }
    } else {
      const meta = await videoMeta(source.url);
      if (meta) { state.upscale.source.width = meta.width; state.upscale.source.height = meta.height; }
    }
    updateUpscaleUI();
  }

  function upscaleRiskLabel(risk) {
    const box = $('#upscale-preflight');
    box.classList.remove('warn', 'bad');
    if (!risk) { box.textContent = 'Elige un origen para calcular el resultado.'; return; }
    const out = risk.output || {};
    const lines = [`Salida: ${fmtDims(out.width, out.height)} · ${out.megapixels} MP`];
    if (risk.risk === 'blocked') {
      box.classList.add('bad');
      lines.push(`Riesgo alto para ${risk.vram_gb ?? '?'} GB de VRAM. Se pedirá confirmación.`);
    } else if (risk.risk === 'warn') {
      box.classList.add('warn');
      lines.push(`Aviso: cerca del límite (${risk.vram_gb ?? '?'} GB VRAM).`);
    }
    box.textContent = lines.join('\n');
  }

  let preflightTimer = null;
  function preflight() {
    clearTimeout(preflightTimer);
    preflightTimer = setTimeout(runPreflight, 220);
  }

  async function runPreflight() {
    const src = state.upscale.source;
    const box = $('#upscale-preflight');
    box.classList.remove('warn', 'bad');
    if (!src) { box.textContent = 'Elige un origen para calcular el resultado.'; return; }
    if (src.kind === 'image') {
      const model = currentUpscaleModel();
      if (!model) { box.textContent = 'Selecciona un modelo disponible.'; return; }
      if (!src.width || !src.height) { box.textContent = 'Calculando dimensiones…'; return; }
      const passes = Number(segmentValue('#upscale-passes') || 1);
      try {
        const risk = await api('/api/upscale/preflight', {
          json: { width: src.width, height: src.height, scale: model.scale, passes, upscale_mode: 'fast' },
        });
        upscaleRiskLabel(risk);
      } catch (err) {
        box.textContent = err.message;
      }
      return;
    }
    if (src.genId && state.upscale.videoMode === 'scale') {
      const model = currentUpscaleModel();
      if (!model) { box.textContent = 'Selecciona un modelo disponible.'; return; }
      try {
        const plan = await api('/api/upscale/plan', { json: { kind: 'video', source_gen: src.genId, model: model.id } });
        const segs = plan.segments ?? plan.total_segments ?? null;
        const out = plan.output || {};
        box.textContent = `Video: ${fmtDims(out.width || src.width, out.height || src.height)}${segs ? ` · ${segs} tramos` : ''}`;
      } catch (err) {
        box.textContent = err.message;
        box.classList.add('warn');
      }
      return;
    }
    if (state.upscale.videoMode === 'fps') {
      const mult = Number($('#upscale-fps-mult').value) || 2;
      box.textContent = `Interpolación ×${mult}${src.width && src.height ? ` · ${fmtDims(src.width, src.height)}` : ''}`;
      return;
    }
    box.textContent = `${src.kind === 'video' ? 'Video' : 'Imagen'}${src.width && src.height ? ` · ${fmtDims(src.width, src.height)}` : ''}`;
  }

  async function upscaleRun() {
    const src = state.upscale.source;
    if (!src) { toast('Elige una imagen o un video', 'warn'); return; }
    const isVideo = src.kind === 'video';
    const fpsMode = isVideo && state.upscale.videoMode === 'fps';
    const model = currentUpscaleModel();
    if (!fpsMode && !model) { toast('Selecciona un modelo de escalado', 'warn'); return; }

    const body = {};
    if (isVideo) {
      body.kind = fpsMode ? 'fps' : 'video';
      if (src.genId) body.source_gen = src.genId;
      else if (src.file) {
        try { body.video_b64 = await readFileB64(src.file); } catch (err) { toast(err.message, 'error'); return; }
        body.filename = src.file.name;
      } else { toast('Origen de video inválido', 'warn'); return; }
      if (fpsMode) {
        body.multiplier = Number($('#upscale-fps-mult').value) || 2;
        body.rife_model = $('#upscale-fps-ckpt').value;
      } else {
        body.model = model.id;
        body.sharpen = Number($('#upscale-sharpen').value) || 0;
        if ($('#upscale-rife').checked) {
          body.rife_model = $('#upscale-rife-ckpt').value;
        }
      }
    } else {
      body.kind = 'image';
      body.model = model.id;
      body.passes = Number(segmentValue('#upscale-passes') || 1);
      body.sharpen = Number($('#upscale-sharpen').value) || 0;
      if (src.genId) body.source_gen = src.genId;
      else if (src.dataUrl) body.image_b64 = src.dataUrl;
      else { toast('Origen de imagen inválido', 'warn'); return; }
    }

    const genBtn = $('#upscale-generate');
    genBtn.disabled = true;
    $('#upscale-cancel').classList.remove('hidden');
    showProgress('upscale', 0, 'Encolando…', true);
    try {
      const data = await api('/api/upscale', { json: body });
      state.upscale.activeJob = data.job_id;
      const job = await pollJob(data.job_id, (j) => {
        const pct = j.progress?.percent;
        showProgress('upscale', typeof pct === 'number' ? pct : 0, typeof pct === 'number' ? `Escalando · ${Math.round(pct)}%` : 'Escalando…', typeof pct !== 'number');
      });
      if (job.status === 'error') throw new Error(job.error || 'Error al escalar');
      if (job.status === 'cancelled') { toast('Cancelado', 'warn'); return; }
      const url = job.outputs?.[0]?.url;
      if (!url) throw new Error('El job no devolvió resultados');
      state.upscale.result = { genId: job.gen_id, url, kind: job.params?.task === 'rife' ? 'video' : (isVideo ? 'video' : 'image'), params: job.params || {} };
      renderUpscaleStage();
      loadRecents('upscale', true);
      toast('Escalado listo', 'ok');
    } catch (err) {
      if (err.status === 409 && err.payload?.risk) {
        const risk = err.payload.risk;
        const out = risk.output || {};
        const ok = window.confirm(`Ampliación bloqueada por riesgo (${risk.vram_gb ?? '?'} GB VRAM, ${out.megapixels} MP de salida).\n\n¿Continuar de todos modos?`);
        if (ok) {
          body.confirm_risk = true;
          try {
            const data = await api('/api/upscale', { json: body });
            const job = await pollJob(data.job_id, (j) => {
              const pct = j.progress?.percent;
              showProgress('upscale', typeof pct === 'number' ? pct : 0, 'Escalando…', typeof pct !== 'number');
            });
            if (job.status === 'error') throw new Error(job.error || 'Error al escalar');
            const url = job.outputs?.[0]?.url;
            if (!url) throw new Error('Sin resultados');
            state.upscale.result = { genId: job.gen_id, url, kind: isVideo ? 'video' : 'image', params: job.params || {} };
            renderUpscaleStage();
            loadRecents('upscale', true);
            toast('Escalado listo', 'ok');
          } catch (err2) { toast(err2.message, 'error', 7000); }
        }
      } else {
        toast(err.message, 'error', 7000);
      }
    } finally {
      hideProgress('upscale');
      genBtn.disabled = false;
      $('#upscale-cancel').classList.add('hidden');
      state.upscale.activeJob = null;
      pollSystem();
    }
  }

  function renderUpscaleStage() {
    const item = state.upscale.result;
    const stage = $('#upscale-media');
    const empty = $('#upscale-stage .stage-empty');
    if (!item) {
      stage.classList.add('hidden'); $('#upscale-bar').classList.add('hidden'); empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    stage.classList.remove('hidden');
    $('#upscale-bar').classList.remove('hidden');
    stage.innerHTML = '';
    if (item.kind === 'video') {
      const vid = document.createElement('video');
      vid.src = item.url; vid.controls = true; vid.autoplay = true; vid.loop = true; vid.muted = true; vid.playsInline = true;
      stage.append(vid);
    } else {
      const img = new Image(); img.src = item.url; img.alt = 'resultado escalado';
      stage.append(img);
    }
    const p = item.params || {};
    const bits = [];
    if (p.task === 'rife') bits.push(`RIFE ×${p.multiplier || 2}`);
    else if (p.task === 'upscale_video') bits.push('video escalado');
    else bits.push('imagen escalada');
    if (p.model) bits.push(p.model);
    if (p.scale) bits.push(`×${Math.pow(p.scale, p.passes || 1)}`);
    $('#upscale-meta').textContent = bits.join(' · ');
    const dl = $('#upscale-download');
    dl.href = item.url;
    dl.setAttribute('download', basename(item.url));
  }

  /* ------------------------------------------------------------------ */
  /* ============================= DESCRIBIR ========================== */
  /* ------------------------------------------------------------------ */

  function buildDescribeForm() {
    segmentSetup('#describe-mode', () => saveState());
    setupDrop('#describe-drop', '#describe-file', (file) => setDescribeFile(file));
    $('#describe-pick').addEventListener('click', () => {
      openPicker('image', (item) => {
        const url = item.urls?.[0];
        if (url) describeSetSource({ kind: 'image', genId: item.id, url });
      });
    });
    $('#describe-run').addEventListener('click', describeRun);
    $('#describe-recent-refresh').addEventListener('click', () => loadRecents('describe', true));

    $$('#describe-out [data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.copy;
        let text = '';
        if (kind === 'caption') text = state.describe.result?.caption || '';
        else if (kind === 'tags') text = (state.describe.result?.tags || []).join(', ');
        else text = state.describe.result?.prompt || '';
        copyText(text);
      });
    });
    $('#describe-send-image').addEventListener('click', () => {
      const prompt = state.describe.result?.prompt;
      if (!prompt) return;
      $('#image-prompt').value = prompt;
      saveState();
      setView('image');
      toast('Prompt cargado en Imagen', 'ok');
    });
  }

  async function setDescribeFile(file) {
    if (!file) {
      state.describe.source = null;
      setDropPreview('#describe-drop', null);
      return;
    }
    if (!file.type.startsWith('image/')) { toast('Debe ser una imagen', 'warn'); return; }
    try {
      const dataUrl = await readFileB64(file);
      state.describe.source = { kind: 'image', file, dataUrl, url: dataUrl };
      setDropPreview('#describe-drop', dataUrl, 'image');
    } catch (err) { toast(err.message, 'error'); }
  }

  function describeSetSource(source) {
    state.describe.source = { ...source };
    setDropPreview('#describe-drop', source.url, 'image');
  }

  async function describeRun() {
    const src = state.describe.source;
    if (!src) { toast('Elige una imagen', 'warn'); return; }
    const mode = segmentValue('#describe-mode') || 'unified';
    const body = { mode };
    if (src.genId) body.gen_id = src.genId;
    else if (src.dataUrl) body.image_b64 = src.dataUrl;
    else { toast('Imagen inválida', 'warn'); return; }

    const btn = $('#describe-run');
    btn.disabled = true;
    const started = Date.now();
    const label = mode === 'tags' ? 'Leyendo tags' : 'Analizando imagen';
    showProgress('describe', 0, `${label}… 0 s`, true);
    const ticker = setInterval(() => {
      const secs = Math.round((Date.now() - started) / 1000);
      showProgress('describe', 0, `${label}… ${secs} s`, true);
    }, 1000);
    try {
      const res = await api('/api/vision/image_to_prompt', { json: body, timeoutMs: 300000 });
      const tags = Array.isArray(res.tags) ? res.tags : [];
      const caption = (res.caption || '').trim();
      const suggested = tags.length ? tags.join(', ') : caption;
      state.describe.result = { caption, tags, prompt: suggested, mode: res.mode || mode };
      renderDescribe();
      loadRecents('describe', true);
    } catch (err) {
      const timedOut = /timed out|timeout/i.test(err.message || '') || /timed out/i.test(err.payload?.error || '');
      toast(timedOut
        ? 'El modelo de descripción agotó el tiempo (120 s). Prueba el modo «Tags» o pide más tiempo (WAIFU_LLM_TIMEOUT).'
        : err.message, 'error', 9000);
    } finally {
      clearInterval(ticker);
      hideProgress('describe');
      btn.disabled = false;
    }
  }

  function renderDescribe() {
    const item = state.describe.result;
    if (!item) return;
    $('#describe-stage .stage-empty')?.classList.add('hidden');
    const media = $('#describe-media');
    if (state.describe.source?.url) {
      media.classList.remove('hidden');
      media.innerHTML = '';
      const img = new Image();
      img.src = state.describe.source.url;
      img.alt = 'imagen analizada';
      img.addEventListener('click', () => openLightbox(state.describe.source.url, 'image'));
      media.append(img);
    }
    $('#describe-out').classList.remove('hidden');
    $('#describe-caption-block').classList.toggle('hidden', !item.caption);
    $('#describe-caption').textContent = item.caption || '';
    const tagsBox = $('#describe-tags');
    tagsBox.innerHTML = '';
    if (item.tags.length) {
      item.tags.forEach((tag) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.textContent = tag;
        tagsBox.append(chip);
      });
    } else {
      tagsBox.innerHTML = '<span class="hint">Sin tags.</span>';
    }
    $('#describe-tags-block').classList.toggle('hidden', !item.tags.length);
    $('#describe-prompt').textContent = item.prompt || '';
    $('#describe-prompt-block').classList.toggle('hidden', !item.prompt || item.mode === 'tags');
  }

  function copyText(text) {
    if (!text) { toast('Nada que copiar', 'warn'); return; }
    const done = () => toast('Copiado', 'ok', 1600);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try { document.execCommand('copy'); done(); } catch (_e) { toast('No se pudo copiar', 'error'); }
    area.remove();
  }

  /* ------------------------------------------------------------------ */
  /* galería reciente                                                    */
  /* ------------------------------------------------------------------ */

  const RECENT_CONF = {
    image: { kind: 'image', list: '#image-recent', count: '#image-recent-count' },
    video: { kind: 'video', list: '#video-recent', count: '#video-recent-count' },
    upscale: { kind: null, list: '#upscale-recent', count: '#upscale-recent-count' },
    describe: { kind: 'image', list: '#describe-recent', count: '#describe-recent-count' },
  };

  async function loadRecents(viewName, reset = true) {
    const conf = RECENT_CONF[viewName];
    if (!conf) return;
    const box = $(conf.list);
    if (!box) return;
    if (reset) {
      state[viewName].recentOffset = 0;
      state[viewName].recentItems = [];
      box.innerHTML = '<div class="empty-mini">Cargando…</div>';
    }
    const offset = state[viewName].recentOffset || 0;
    try {
      const params = new URLSearchParams({ limit: '24', offset: String(offset) });
      if (conf.kind) params.set('kind', conf.kind);
      const data = await api(`/api/gallery?${params.toString()}`);
      let items = Array.isArray(data.items) ? data.items : [];
      if (viewName === 'upscale') items = items.filter((it) => it.model_id === 'upscale');
      state[viewName].recentItems = reset ? items : [...state[viewName].recentItems, ...items];
      state[viewName].recentOffset = offset + items.length;
      $(conf.count).textContent = viewName === 'upscale'
        ? `(${state[viewName].recentItems.length})`
        : `(${data.count ?? state[viewName].recentItems.length})`;
      renderRecents(viewName);
      const moreBtn = { image: '#image-recent-more', video: '#video-recent-more' }[viewName];
      if (moreBtn) $(moreBtn).disabled = items.length < 24;
    } catch (err) {
      box.innerHTML = `<div class="empty-mini">No se pudo cargar la galería: ${escapeHtml(err.message)}</div>`;
    }
  }

  function renderRecents(viewName) {
    const conf = RECENT_CONF[viewName];
    const box = $(conf.list);
    const items = state[viewName].recentItems || [];
    box.innerHTML = '';
    if (!items.length) {
      box.innerHTML = '<div class="empty-mini">Sin generaciones todavía.</div>';
      return;
    }
    items.forEach((item) => {
      const url = item.urls?.[0];
      if (!url) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb';
      btn.title = item.prompt || '';
      if (item.kind === 'video') {
        const play = document.createElement('span');
        play.className = 'play';
        play.textContent = '▶';
        btn.append(play, videoThumb(url));
      } else {
        const img = new Image();
        img.loading = 'lazy';
        img.src = url;
        img.alt = '';
        img.addEventListener('error', () => btn.classList.add('err'));
        btn.append(img);
      }
      const tag = document.createElement('span');
      tag.className = 't-kind';
      tag.textContent = item.kind === 'video' ? 'VID' : 'IMG';
      btn.append(tag);
      btn.addEventListener('click', () => recentsClick(viewName, item, url));
      box.append(btn);
    });
  }

  function recentsClick(viewName, item, url) {
    if (viewName === 'image') {
      state.image.results = [{ genId: item.id, url, kind: 'image', params: item.params || {}, prompt: item.prompt || '', negative: item.negative || '' }];
      state.image.result = state.image.results[0];
      renderImageStage();
      $('#image-stage .stage-media')?.scrollIntoView({ block: 'nearest' });
    } else if (viewName === 'video') {
      state.video.result = { genId: item.id, url, kind: 'video', params: item.params || {}, prompt: item.prompt || '' };
      renderVideoStage();
    } else if (viewName === 'upscale') {
      state.upscale.result = { genId: item.id, url, kind: item.kind, params: item.params || {} };
      renderUpscaleStage();
    } else if (viewName === 'describe') {
      describeSetSource({ kind: 'image', genId: item.id, url });
    }
  }

  /* ------------------------------------------------------------------ */
  /* selector de galería                                                 */
  /* ------------------------------------------------------------------ */

  const picker = { kind: 'image', offset: 0, items: [], onSelect: null, open: false };

  function openPicker(kind, onSelect) {
    picker.kind = kind || 'image';
    picker.offset = 0;
    picker.items = [];
    picker.onSelect = onSelect;
    picker.open = true;
    segmentSet('#picker-kind', picker.kind);
    $('#picker').classList.remove('hidden');
    loadPicker();
  }

  async function loadPicker(more = false) {
    if (!more) { picker.items = []; picker.offset = 0; }
    const grid = $('#picker-grid');
    if (!more) grid.innerHTML = '<div class="empty-mini">Cargando…</div>';
    const params = new URLSearchParams({ limit: '24', offset: String(picker.offset) });
    if (picker.kind !== 'all') params.set('kind', picker.kind);
    try {
      const data = await api(`/api/gallery?${params.toString()}`);
      const items = Array.isArray(data.items) ? data.items : [];
      picker.items = [...picker.items, ...items];
      picker.offset += items.length;
      $('#picker-count').textContent = `${picker.items.length} de ${data.count ?? picker.items.length}`;
      grid.innerHTML = '';
      if (!picker.items.length) {
        grid.innerHTML = '<div class="empty-mini">No hay elementos.</div>';
        return;
      }
      picker.items.forEach((item) => {
        const url = item.urls?.[0];
        if (!url) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'thumb';
        btn.title = item.prompt || '';
        if (item.kind === 'video') {
          const play = document.createElement('span');
          play.className = 'play';
          play.textContent = '▶';
          btn.append(play, videoThumb(url));
        } else {
          const img = new Image();
          img.loading = 'lazy'; img.src = url; img.alt = '';
          btn.append(img);
        }
        btn.addEventListener('click', () => {
          closePicker();
          picker.onSelect?.(item);
        });
        grid.append(btn);
      });
      $('#picker-more').classList.toggle('hidden', items.length < 24);
    } catch (err) {
      grid.innerHTML = `<div class="empty-mini">${escapeHtml(err.message)}</div>`;
    }
  }

  function closePicker() {
    picker.open = false;
    $('#picker').classList.add('hidden');
  }

  /* ------------------------------------------------------------------ */
  /* lightbox                                                            */
  /* ------------------------------------------------------------------ */

  function openLightbox(url, kind) {
    if (!url) return;
    const box = $('#lightbox-media');
    box.innerHTML = '';
    if (kind === 'video') {
      const vid = document.createElement('video');
      vid.src = url; vid.controls = true; vid.autoplay = true; vid.loop = true; vid.muted = true; vid.playsInline = true;
      box.append(vid);
    } else {
      const img = new Image();
      img.src = url; img.alt = '';
      box.append(img);
    }
    $('#lightbox').classList.remove('hidden');
  }

  function closeLightbox() {
    $('#lightbox').classList.add('hidden');
    $('#lightbox-media').innerHTML = '';
  }

  /* ------------------------------------------------------------------ */
  /* persistencia                                                        */
  /* ------------------------------------------------------------------ */

  function loadSaved() {
    try {
      const raw = localStorage.getItem(LS_STATE);
      return raw ? JSON.parse(raw) : null;
    } catch (_e) { return null; }
  }

  let saveTimer = null;
  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const data = {
        image: {
          model: $('#image-model').value,
          prompt: $('#image-prompt').value,
          negative: $('#image-negative').value,
          steps: $('#image-steps').value,
          cfg: $('#image-cfg').value,
          seed: $('#image-seed').value,
          batch: $('#image-batch').value,
          sampler: $('#image-sampler').value,
          scheduler: $('#image-scheduler').value,
          preprompt: $('#image-preprompt').value,
          width: $('#image-width').value,
          height: $('#image-height').value,
        },
        video: {
          preset: segmentValue('#video-preset'),
          aspect: segmentValue('#video-aspect'),
          seconds: $('#video-seconds').value,
          seed: $('#video-seed').value,
          prompt: $('#video-prompt').value,
          negative: $('#video-negative').value,
          wanModel: $('#video-wan-model').value,
        },
        upscale: {
          model: $('#upscale-model').value,
          sharpen: $('#upscale-sharpen').value,
          videoMode: state.upscale.videoMode,
        },
        describe: { mode: segmentValue('#describe-mode') },
      };
      try { localStorage.setItem(LS_STATE, JSON.stringify(data)); } catch (_e) {}
    }, 250);
  }

  function restoreState() {
    const saved = loadSaved();
    if (!saved) return;
    try {
      if (saved.image) {
        const s = saved.image;
        if (s.model) $('#image-model').value = s.model;
        const model = S.models.find((m) => m.id === $('#image-model').value) || S.models[0];
        if (model) applyModelDefaults(model, true);
        if (s.prompt != null) $('#image-prompt').value = s.prompt;
        if (s.negative != null) $('#image-negative').value = s.negative;
        if (s.steps) $('#image-steps').value = s.steps;
        if (s.cfg) $('#image-cfg').value = s.cfg;
        if (s.seed !== undefined && s.seed !== '') $('#image-seed').value = s.seed;
        if (s.batch) $('#image-batch').value = s.batch;
        if (s.sampler) $('#image-sampler').value = s.sampler;
        if (s.scheduler) $('#image-scheduler').value = s.scheduler;
        if (s.width) $('#image-width').value = s.width;
        if (s.height) $('#image-height').value = s.height;
        syncSizeSelect();
        if (model) loadPreprompts(model.family, s.preprompt || model.preprompt);
      }
      if (saved.video) {
        const s = saved.video;
        if (s.preset) { segmentSet('#video-preset', s.preset); $('#video-manual').classList.toggle('hidden', s.preset !== 'manual'); updatePresetNote(); }
        if (s.aspect) segmentSet('#video-aspect', s.aspect);
        if (s.seconds) $('#video-seconds').value = s.seconds;
        if (s.seed) $('#video-seed').value = s.seed;
        if (s.prompt != null) $('#video-prompt').value = s.prompt;
        if (s.negative != null) $('#video-negative').value = s.negative;
        if (s.wanModel) $('#video-wan-model').value = s.wanModel;
      }
      if (saved.upscale) {
        const s = saved.upscale;
        if (s.model) $('#upscale-model').value = s.model;
        if (s.sharpen != null) $('#upscale-sharpen').value = s.sharpen;
        if (s.videoMode) state.upscale.videoMode = s.videoMode;
        updateUpscaleUI();
      }
      if (saved.describe?.mode) segmentSet('#describe-mode', saved.describe.mode);
    } catch (_e) { /* estado corrupto: ignorar */ }
  }

  /* ------------------------------------------------------------------ */
  /* eventos globales                                                    */
  /* ------------------------------------------------------------------ */

  $('#picker-close').addEventListener('click', closePicker);
  $('#picker').addEventListener('click', (event) => { if (event.target === $('#picker')) closePicker(); });
  $('#picker-more').addEventListener('click', () => loadPicker(true));
  segmentSetup('#picker-kind', (value) => {
    picker.kind = value;
    loadPicker();
  });
  $('#lightbox-close').addEventListener('click', closeLightbox);
  $('#lightbox').addEventListener('click', (event) => { if (event.target === $('#lightbox')) closeLightbox(); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('#lightbox').classList.contains('hidden')) closeLightbox();
      else if (picker.open) closePicker();
    }
  });

  document.addEventListener('input', (event) => {
    if (event.target.closest('.control')) saveState();
  });
  document.addEventListener('change', (event) => {
    if (event.target.closest('.control')) saveState();
  });

  bootstrap().catch((err) => {
    console.error(err);
    setStatus('error', 'bad');
    toast(`No se pudo iniciar: ${err.message}`, 'error', 9000);
  });
})();
