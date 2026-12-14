// Orchestration : demande → réflexion → écriture → compilation (→ réparation) → rendu.

import { Renderer } from './renderer.js';
import { streamForge, liveView, parseOutput, canonicalAnswer, evolveRequest, formatReminder, repairRequest, checkRequest } from './forge.js';
import { autoFix } from './autofix.js';
import { highlightGLSL } from './highlight.js';
import { errorLines } from './shaders.js';

const $ = (id) => document.getElementById(id);
const els = {
  body: document.body,
  canvas: $('gl'),
  modelChip: $('modelChip'),
  modelName: $('modelName'),
  mTtft: $('mTtft'),
  mRate: $('mRate'),
  mThink: $('mThink'),
  mCode: $('mCode'),
  mTime: $('mTime'),
  mFps: $('mFps'),
  thought: $('thought'),
  thoughtMeta: $('thoughtMeta'),
  code: $('code'),
  gutter: $('gutter'),
  codeWrap: $('codeWrap'),
  codeMeta: $('codeMeta'),
  compileLog: $('compileLog'),
  copyBtn: $('copyBtn'),
  saveBtn: $('saveBtn'),
  shotBtn: $('shotBtn'),
  titleCard: $('titleCard'),
  sceneTitle: $('sceneTitle'),
  sceneConcept: $('sceneConcept'),
  gallery: $('gallery'),
  galleryEmpty: $('galleryEmpty'),
  pipeline: $('pipeline'),
  status: $('status'),
  presets: $('presets'),
  composer: $('composer'),
  prompt: $('prompt'),
  effort: $('effort'),
  goBtn: $('goBtn'),
  setup: $('setup'),
  setupClose: $('setupClose'),
  toast: $('toast'),
};

const PRESETS = [
  { label: 'Trou noir', prompt: "Un trou noir qui dévore une nébuleuse : disque d'accrétion incandescent et lentille gravitationnelle qui tord les étoiles" },
  { label: 'Cité de verre', prompt: 'Une cité de verre qui flotte au-dessus d’une mer de nuages au coucher du soleil, lumière dorée rasante' },
  { label: 'Abysses', prompt: 'Des méduses bioluminescentes qui dérivent dans un abysse bleu nuit, particules en suspension et rais de lumière lointains' },
  { label: 'Mer de mercure', prompt: 'Un océan de mercure liquide sous un ciel d’orage, des éclairs qui se reflètent sur la houle métallique' },
  { label: 'Caverne de cristal', prompt: 'Une caverne de cristaux géants qui réfractent une lumière violette et turquoise, brume au sol' },
  { label: 'Mandelbulb', prompt: 'Une fractale Mandelbulb dorée qui respire lentement, éclairage de studio et occlusion ambiante' },
  { label: 'Planète à anneaux', prompt: 'Une géante gazeuse à anneaux vue depuis la surface glacée de sa lune, aurore au-dessus de l’horizon' },
];

const PHASE_TINT = {
  idle: [0.56, 0.85, 1.0],
  think: [1.0, 0.71, 0.28],
  write: [0.4, 0.9, 1.0],
  compile: [0.78, 0.66, 1.0],
  repair: [1.0, 0.36, 0.8],
  verify: [0.49, 1.0, 0.69],
  fix: [1.0, 0.36, 0.8],
  error: [1.0, 0.36, 0.8],
};
const DEFAULT_ACCENT = [0.56, 0.85, 1.0];
const MAX_REPAIRS = 3;
const PX_1080 = 1920 * 1080;
// Estimations à 1920x1080, mesurées en 384x216 : jusqu'à deux fois le coût réel pour les shaders lourds.
const SLOW_MS_1080 = 120; // au-delà, la scène ne reste fluide qu'à une résolution interne très basse
const DANGER_MS_1080 = 3000; // au-delà, même à 40 % de résolution une image prend près d'une demi-seconde
const STORE = 'ultraforge.gallery.v1';
const nf = new Intl.NumberFormat('fr-FR');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frames = (n = 2) => new Promise((r) => {
  const step = () => (--n <= 0 ? r() : requestAnimationFrame(step));
  requestAnimationFrame(step);
});

const state = {
  config: null,
  busy: false,
  abort: null,
  mode: 'new',
  effort: localStorage.getItem('ultraforge.effort') || 'deep',
  lineage: [],
  scene: null,
  gallery: loadGallery(),
  run: null,
  phase: 'idle',
};

// ---------- rendu ----------

let renderer;
try {
  renderer = new Renderer(els.canvas, {
    onContextLost() {
      toast("Le pilote graphique a réinitialisé le rendu : la scène était trop lourde pour ce GPU. Elle reste disponible dans ta galerie.");
      state.scene = null;
      setMode('new');
    },
    onContextRestored() {
      setAccent(DEFAULT_ACCENT);
    },
  });
} catch (err) {
  console.error(err);
  toast("WebGL2 n'est pas disponible dans ce navigateur. Ouvre Ultra Forge dans un Chrome, Edge ou Firefox récent.");
}

// ---------- télémétrie ----------

class Run {
  constructor() {
    this.t0 = performance.now();
    this.first = null;
    this.think = 0;
    this.code = 0;
    this.completion = 0;
    this.stamps = [];
    this.repairs = 0;
    this.localFixes = 0;
    this.end = null;
  }
  tick(kind) {
    const now = performance.now();
    if (this.first === null) this.first = now - this.t0;
    this[kind]++;
    this.stamps.push(now);
  }
  rate() {
    const now = performance.now();
    while (this.stamps.length && now - this.stamps[0] > 1000) this.stamps.shift();
    return this.stamps.length;
  }
  get elapsed() {
    return ((this.end ?? performance.now()) - this.t0) / 1000;
  }
  get tokens() {
    return this.completion || this.think + this.code;
  }
  averageRate() {
    if (this.first === null) return 0;
    const genSeconds = this.elapsed - this.first / 1000;
    return genSeconds > 0 ? Math.round((this.think + this.code) / genSeconds) : 0;
  }
}

function updateTelemetry() {
  const run = state.run;
  if (run) {
    els.thoughtMeta.textContent = run.think ? `${nf.format(run.think)} jetons` : '';
    els.mTtft.innerHTML = run.first === null ? '…' : `${(run.first / 1000).toFixed(2)}<small>s</small>`;
    const rate = state.busy ? run.rate() : run.averageRate();
    els.mRate.innerHTML = `${nf.format(rate)}<small>jetons/s</small>`;
    els.mThink.innerHTML = `${nf.format(run.think)}<small>jetons</small>`;
    els.mCode.innerHTML = `${nf.format(run.code)}<small>jetons</small>`;
    els.mTime.innerHTML = `${run.elapsed.toFixed(1)}<small>s</small>`;
    if (renderer) renderer.energyTarget = state.busy ? Math.min(1, rate / 90) : 0;
  }
  if (renderer) {
    els.mFps.innerHTML = `${renderer.fps}<small>i/s</small>`;
    els.mFps.parentElement.title = `Résolution interne : ${Math.round(renderer.scale * 100)} %`;
  }
}
setInterval(updateTelemetry, 150);

// ---------- phases ----------

const STEP_INDEX = { think: 0, write: 1, compile: 2, repair: 2, verify: 3, fix: 3, render: 4 };

function setPhase(phase, attempt = 0) {
  state.phase = phase;
  els.body.dataset.phase = phase;
  const steps = [...els.pipeline.children];
  if (phase !== 'error') {
    const idx = phase === 'live' ? steps.length : STEP_INDEX[phase] ?? -1;
    steps.forEach((li, i) => {
      li.classList.toggle('done', idx >= 0 && i < idx);
      li.classList.toggle('active', i === idx);
    });
  }
  steps[0].classList.toggle('skip', state.effort === 'off' && phase !== 'idle');
  steps[2].querySelector('.step-label').textContent = phase === 'repair' ? `Réparation ${attempt} sur ${MAX_REPAIRS}` : 'Compilation';
  steps[3].querySelector('.step-label').textContent = phase === 'fix' ? `Correction ${attempt} sur ${MAX_REPAIRS}` : 'Vérification';
  if (renderer) renderer.tintTarget = PHASE_TINT[phase] || PHASE_TINT.idle;
  setViewing(phase === 'live');
}

// Visionnage : la scène terminée occupe l'écran, les panneaux deviennent des onglets.
function setViewing(on) {
  if (!on) els.body.classList.remove('peek-thought', 'peek-code');
  els.body.classList.toggle('viewing', on);
  for (const tab of document.querySelectorAll('[data-peek]')) {
    tab.setAttribute('aria-expanded', String(els.body.classList.contains(`peek-${tab.dataset.peek}`)));
  }
}

function setStatus(html) {
  els.status.innerHTML = html;
}

function setBusy(busy) {
  state.busy = busy;
  els.body.classList.toggle('busy', busy);
  els.goBtn.textContent = busy ? 'Arrêter' : state.mode === 'evolve' ? 'Faire évoluer' : 'Créer la scène';
  for (const b of els.presets.querySelectorAll('button')) b.disabled = busy;
  for (const b of els.composer.querySelectorAll('.mode button')) b.disabled = busy || (b.dataset.mode === 'evolve' && !state.scene);
}

function setMode(mode) {
  state.mode = mode === 'evolve' && state.scene ? 'evolve' : 'new';
  for (const b of els.composer.querySelectorAll('.mode button')) {
    b.setAttribute('aria-checked', String(b.dataset.mode === state.mode));
    b.disabled = state.busy || (b.dataset.mode === 'evolve' && !state.scene);
  }
  els.prompt.placeholder =
    state.mode === 'evolve'
      ? 'Plus de brume, caméra au ras du sol, palette glacée…'
      : 'Un phare englouti, éclairé par des méduses…';
  if (!state.busy) els.goBtn.textContent = state.mode === 'evolve' ? 'Faire évoluer' : 'Créer la scène';
  els.body.classList.toggle('mode-new', state.mode === 'new');
}

// ---------- panneau de réflexion ----------

// Les jetons arrivent plus vite que les images : on les regroupe et on écrit le DOM une fois par image.
const thought = { settled: null, tail: null, chars: 0, pending: '', queued: false };

function thoughtReset() {
  thought.pending = '';
  els.thought.textContent = '';
  thought.chars = 0;
  els.thoughtMeta.textContent = '';
  if (state.effort === 'off') {
    const p = document.createElement('p');
    p.className = 'off';
    p.textContent = 'Réflexion désactivée : Nemotron écrit le code directement.';
    els.thought.append(p);
  }
  thoughtSection(null);
}

function thoughtSection(label) {
  renderThought();
  if (thought.tail?.textContent) thought.settled.appendData(thought.tail.textContent);
  if (label) {
    const h = document.createElement('span');
    h.className = 'attempt';
    h.textContent = label;
    els.thought.append(h);
  }
  thought.settled = document.createTextNode('');
  thought.tail = document.createElement('span');
  thought.tail.className = 'tail';
  els.thought.append(thought.settled, thought.tail);
}

function thoughtAppend(text) {
  thought.pending += text;
  thought.chars += text.length;
  if (!thought.queued) {
    thought.queued = true;
    requestAnimationFrame(renderThought);
  }
}

function renderThought() {
  thought.queued = false;
  const text = thought.pending;
  if (!text || !thought.tail) return;
  thought.pending = '';
  const el = els.thought;
  const stick = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  const full = thought.tail.textContent + text;
  const keep = 70;
  if (full.length > keep) {
    thought.settled.appendData(full.slice(0, full.length - keep));
    thought.tail.textContent = full.slice(-keep);
  } else {
    thought.tail.textContent = full;
  }
  if (stick) el.scrollTop = el.scrollHeight;
}

function thoughtFlush() {
  renderThought();
  if (!thought.tail) return;
  thought.settled.appendData(thought.tail.textContent);
  thought.tail.textContent = '';
}

// ---------- panneau de code ----------

const codeView = { text: '', streaming: false, errors: new Set(), queued: false };

function setCode(text, { streaming = false, errors = [] } = {}) {
  codeView.text = text;
  codeView.streaming = streaming;
  codeView.errors = new Set(errors);
  if (!codeView.queued) {
    codeView.queued = true;
    requestAnimationFrame(renderCode);
  }
}

function renderCode() {
  codeView.queued = false;
  const el = els.codeWrap;
  const stick = codeView.streaming && el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  els.code.innerHTML = highlightGLSL(codeView.text) + (codeView.streaming ? '<span class="caret"></span>' : '');
  const n = codeView.text ? codeView.text.replace(/\n$/, '').split('\n').length : 0;
  let g = '';
  for (let i = 1; i <= n; i++) g += codeView.errors.has(i) ? `<span class="err">${i}</span>\n` : `${i}\n`;
  els.gutter.innerHTML = g;
  els.codeMeta.textContent = n ? `${nf.format(n)} lignes` : '';
  if (stick) el.scrollTop = el.scrollHeight;
  const has = !!codeView.text && !codeView.streaming;
  els.copyBtn.disabled = !has;
  els.saveBtn.disabled = !has;
}

function showCompileLog(log) {
  els.compileLog.hidden = false;
  els.compileLog.textContent = log;
}

function hideCompileLog() {
  els.compileLog.hidden = true;
  els.compileLog.textContent = '';
}

// ---------- carte de titre ----------

let titleTimer = 0;

function showTitle(title, concept) {
  const h = els.sceneTitle;
  h.textContent = '';
  let i = 0;
  for (const [w, word] of title.split(/\s+/).entries()) {
    if (w) h.append(' ');
    const span = document.createElement('span');
    span.style.whiteSpace = 'nowrap';
    for (const ch of word) {
      const c = document.createElement('span');
      c.className = 'ch';
      c.textContent = ch;
      c.style.animationDelay = `${300 + i++ * 38}ms`;
      span.append(c);
    }
    h.append(span);
  }
  els.sceneConcept.textContent = concept || '';
  els.titleCard.hidden = false;
  els.titleCard.classList.remove('fade');
  clearTimeout(titleTimer);
  titleTimer = setTimeout(() => els.titleCard.classList.add('fade'), 9000);
}

function hideTitle() {
  clearTimeout(titleTimer);
  els.titleCard.classList.add('fade');
}

// ---------- couleur d'accent prise dans la scène ----------

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function pickAccent(colors) {
  let best = null;
  let bestScore = 0;
  for (const [r, g, b] of colors) {
    const [h, s, l] = rgbToHsl(r, g, b);
    const score = s * Math.min(1, l * 3) * (1 - Math.max(0, l - 0.8) * 3);
    if (score > bestScore) {
      bestScore = score;
      best = [h, s, l];
    }
  }
  if (!best || best[1] < 0.14 || bestScore < 0.04) return null;
  return hslToRgb(best[0], Math.min(0.95, Math.max(0.6, best[1])), 0.72);
}

function setAccent(rgb) {
  if (renderer) renderer.accent = rgb;
  const [r, g, b] = rgb.map((v) => Math.round(v * 255));
  document.documentElement.style.setProperty('--accent', `rgb(${r} ${g} ${b})`);
}

setInterval(async () => {
  if (!renderer || renderer.lost || renderer.transition) return;
  if (renderer.showingScene) {
    const accent = pickAccent(await renderer.sampleColors());
    if (accent) setAccent(accent);
  } else if (!state.busy) {
    setAccent(DEFAULT_ACCENT);
  }
}, 1500);

// ---------- galerie ----------

function loadGallery() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE) || '[]');
    return Array.isArray(data) ? data.filter((d) => d && d.code && d.id) : [];
  } catch {
    return [];
  }
}

function saveGallery() {
  for (;;) {
    try {
      localStorage.setItem(STORE, JSON.stringify(state.gallery));
      return;
    } catch {
      if (state.gallery.length <= 1) return;
      state.gallery.pop();
    }
  }
}

function renderGallery() {
  els.gallery.textContent = '';
  els.galleryEmpty.hidden = state.gallery.length > 0;
  for (const item of state.gallery) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thumb' + (state.scene?.id === item.id ? ' current' : '');
    btn.title = item.title;
    btn.setAttribute('aria-label', `Afficher « ${item.title} »`);
    if (item.thumb) {
      const img = document.createElement('img');
      img.src = item.thumb;
      img.alt = '';
      btn.append(img);
    }
    btn.addEventListener('click', () => openFromGallery(item));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'thumb-remove';
    del.textContent = '×';
    del.setAttribute('aria-label', `Retirer « ${item.title} » de la galerie`);
    del.addEventListener('click', () => {
      state.gallery = state.gallery.filter((g) => g.id !== item.id);
      saveGallery();
      renderGallery();
    });
    li.append(btn, del);
    els.gallery.append(li);
  }
}

let galleryToken = 0;

async function openFromGallery(item) {
  if (state.busy || !renderer) return;
  const token = ++galleryToken;
  const result = renderer.compileScene(item.code);
  if (!result.ok) {
    toast(`« ${item.title} » ne compile pas sur ce navigateur.`);
    return;
  }
  const metrics = await measure(result.scene);
  if (token !== galleryToken || state.busy) {
    // Un autre choix ou une création a démarré pendant la mesure.
    renderer.release(result.scene);
    return;
  }
  if (assess(metrics).perf === 'danger') {
    renderer.release(result.scene);
    toast(`« ${item.title} » est trop lourd pour ce GPU : il n'est pas affiché pour éviter une réinitialisation du pilote graphique.`);
    return;
  }
  renderer.setScale(fitScale(metrics));
  state.scene = item;
  state.lineage = [
    { role: 'user', content: item.prompt },
    { role: 'assistant', content: canonicalAnswer(item) },
  ];
  renderer.dimTarget = 0;
  renderer.show(result.scene, 2400);
  hideCompileLog();
  setCode(item.code);
  els.shotBtn.disabled = false;
  showTitle(item.title, item.concept);
  setPhase('live');
  setMode('evolve');
  setStatus(`<strong>${esc(item.title)}</strong> est de retour. Demande une modification pour la faire évoluer.`);
  renderGallery();
}

// ---------- vérification de l'image et de la fluidité ----------

function assess(m) {
  if (!m) return { visual: null, perf: null, ms1080: null };
  const ms1080 = m.msPerPx * PX_1080;
  let visual = null;
  // Sombre : moins d'1 % des pixels dépasse 40 sur 255 (un trou noir avec son disque passe).
  if (m.mean < 14 && m.p99 < 40) visual = 'dark';
  else if (m.std < 4 && m.p99 - m.p1 < 16) visual = 'flat';
  else if (m.mean > 235) visual = 'bright';
  // Vide : aucun bord net nulle part (dégradé ou brume uniforme), aucune surface visible.
  else if (m.detail != null && m.detail < 0.3) visual = 'empty';
  const perf = ms1080 > DANGER_MS_1080 ? 'danger' : ms1080 > SLOW_MS_1080 ? 'slow' : null;
  return { visual, perf, ms1080 };
}

// Mesure une scène ; si elle paraît lente, refait la mesure et garde la plus rapide,
// pour ne pas renvoyer au modèle un shader ralenti par un aléa passager du GPU.
async function measure(scene) {
  const first = await renderer.inspect(scene);
  if (!first || !assess(first).perf) return first;
  const again = await renderer.inspect(scene);
  return again && again.msPerPx < first.msPerPx ? again : first;
}

function fmtMs(ms) {
  return ms < 1 ? 'moins d’1 ms' : `${nf.format(Math.round(ms))} ms`;
}

function describeIssue(check, m) {
  const parts = [];
  if (check.visual === 'dark') parts.push(`image presque noire (luminosité ${Math.round(m.mean)} sur 255)`);
  if (check.visual === 'flat') parts.push(`image uniforme, aucune forme visible (contraste ${m.std.toFixed(1)})`);
  if (check.visual === 'bright') parts.push(`image surexposée (luminosité ${Math.round(m.mean)} sur 255)`);
  if (check.visual === 'empty') parts.push('image vide, aucune forme visible (dégradé sans aucun contour)');
  if (check.perf === 'slow') parts.push(`rendu trop lent (${fmtMs(check.ms1080)} par image en 1080p)`);
  if (check.perf === 'danger') parts.push(`rendu beaucoup trop lourd (${fmtMs(check.ms1080)} par image en 1080p)`);
  return parts.join(' et ');
}

// Résolution de départ qui vise environ 14 ms par image ; l'ajustement automatique prend ensuite le relais.
function fitScale(m) {
  if (!m) return renderer.scale;
  const est = m.msPerPx * innerWidth * innerHeight;
  return Math.max(0.4, Math.min(renderer.maxScale, Math.sqrt(14 / Math.max(est, 0.01))));
}

// ---------- création ----------

class ForgeError extends Error {}

async function streamOnce(convo, signal, run, attempt, fixPhase = 'repair') {
  let content = '';
  let error = null;
  let finish = null;
  let titleShown = '';
  setPhase(attempt ? fixPhase : state.effort === 'off' ? 'write' : 'think', attempt);
  if (!attempt) {
    setStatus(state.effort === 'off' ? 'Nemotron écrit le shader sans réflexion préalable…' : 'Nemotron réfléchit à la composition, à la lumière et au budget GPU…');
  }

  for await (const evt of streamForge({ messages: convo, effort: state.effort, signal })) {
    if (evt.type === 'reasoning') {
      run.tick('think');
      if (renderer) renderer.pulse = Math.min(1, renderer.pulse + 0.035);
      thoughtAppend(evt.text);
    } else if (evt.type === 'content') {
      run.tick('code');
      if (renderer) renderer.pulse = Math.min(1, renderer.pulse + 0.02);
      content += evt.text;
      if (state.phase === 'think') setPhase('write', attempt);
      const view = liveView(content);
      if (view.code) setCode(view.code, { streaming: true });
      if (!attempt && view.title && view.title !== titleShown) {
        titleShown = view.title;
        setStatus(`Nemotron écrit <strong>${esc(view.title)}</strong>…`);
      } else if (!attempt && !titleShown) {
        titleShown = ' ';
        setStatus('Nemotron écrit le shader…');
      }
    } else if (evt.type === 'usage') {
      run.completion += evt.usage?.completion_tokens || 0;
    } else if (evt.type === 'finish') {
      finish = evt.reason;
    } else if (evt.type === 'error') {
      error = evt.message;
    }
  }
  thoughtFlush();
  return { content, error, finish };
}

async function forge(rawText) {
  const text = rawText.trim();
  if (state.busy || !renderer) return;
  if (!text) {
    els.prompt.focus();
    return;
  }
  if (state.config && !state.config.ready) {
    els.setup.hidden = false;
    return;
  }

  const evolving = state.mode === 'evolve' && !!state.scene;
  const parent = evolving ? state.scene : null;
  const base = evolving ? state.lineage.slice() : [];
  const userMsg = { role: 'user', content: evolving ? evolveRequest(text) : text };
  let convo = [...base, userMsg];

  const ctrl = new AbortController();
  const run = new Run();
  state.abort = ctrl;
  state.run = run;
  setBusy(true);
  hideTitle();
  hideCompileLog();
  thoughtReset();
  setCode('');
  els.shotBtn.disabled = true;

  if (evolving) {
    renderer.dimTarget = 0.55;
  } else {
    renderer.showCore();
    renderer.dimTarget = 0;
    state.scene = null;
    renderGallery();
  }

  let formatRetried = false;
  let attempt = 0;
  let fixPhase = 'repair'; // dernière correction demandée : compilation (repair) ou vérification (fix)
  try {
    for (;;) {
      const res = await streamOnce(convo, ctrl.signal, run, attempt, fixPhase);
      if (res.error) throw new ForgeError(res.error);
      let parsed = parseOutput(res.content);

      if (!parsed.code) {
        if (formatRetried) throw new ForgeError("Le modèle n'a pas renvoyé de shader exploitable. Relance ou reformule la demande.");
        formatRetried = true;
        convo = [...convo, { role: 'assistant', content: res.content || '(réponse vide)' }, { role: 'user', content: formatReminder() }];
        thoughtSection('Rappel du format');
        setStatus('Réponse sans shader : Nemotron reçoit un rappel du format attendu…');
        continue;
      }

      setPhase('compile', attempt);
      setStatus(`Ton GPU compile <strong>${esc(parsed.title || 'la scène')}</strong>…`);
      setCode(parsed.code);
      await frames(2);
      let result = renderer.compileScene(parsed.code);
      if (!result.ok) {
        // Erreurs les plus fréquentes (entier au lieu d'un décimal, variable nommée comme une
        // fonction de base) : corrigées sur place si possible.
        const fix = autoFix(parsed.code, result.log, (code) => renderer.compileScene(code));
        if (fix) {
          parsed = { ...parsed, code: fix.code };
          result = fix.result;
          run.localFixes += fix.count + fix.uints + fix.arrays + fix.renamed.length;
          setCode(parsed.code);
          const what = [];
          if (fix.count) what.push(`${fix.count} nombre${fix.count > 1 ? 's' : ''} entier${fix.count > 1 ? 's' : ''} écrit${fix.count > 1 ? 's' : ''} sans décimale`);
          if (fix.uints) what.push(`${fix.uints} entier${fix.uints > 1 ? 's' : ''} non signé${fix.uints > 1 ? 's' : ''} sans suffixe u`);
          if (fix.arrays) what.push(`${fix.arrays} tableau${fix.arrays > 1 ? 'x' : ''} initialisé${fix.arrays > 1 ? 's' : ''} avec des accolades`);
          if (fix.renamed.length) what.push(`variable${fix.renamed.length > 1 ? 's' : ''} ${fix.renamed.map((n) => `« ${n} »`).join(', ')} renommée${fix.renamed.length > 1 ? 's' : ''} (nom réservé à une fonction de GLSL)`);
          const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} et ${what.at(-1)}` : what[0];
          thoughtSection(`Retouche locale : ${list}, sans repasser par le modèle`);
        }
      }

      if (result.ok) {
        setPhase('verify', attempt);
        setStatus(`Ultra Forge mesure l'image et la fluidité de <strong>${esc(parsed.title || 'la scène')}</strong> sur ton GPU…`);
        await frames(2);
        const metrics = await measure(result.scene);
        if (ctrl.signal.aborted) {
          renderer.release(result.scene);
          throw new DOMException('Création arrêtée', 'AbortError');
        }
        const check = assess(metrics);
        if (!check.visual && !check.perf) {
          succeed({ parsed, result, base, userMsg, text, parent, run, metrics, check });
          return;
        }
        const issue = describeIssue(check, metrics);
        if (attempt >= MAX_REPAIRS) {
          if (check.perf === 'danger') {
            renderer.release(result.scene);
            throw new ForgeError(`Le shader reste trop lourd pour ce GPU après ${MAX_REPAIRS} corrections (${issue}). Il n'est pas affiché, pour éviter une réinitialisation du pilote graphique.`);
          }
          succeed({ parsed, result, base, userMsg, text, parent, run, metrics, check, warning: issue });
          return;
        }
        renderer.release(result.scene);
        attempt++;
        run.repairs = attempt;
        fixPhase = 'fix';
        setPhase('fix', attempt);
        setStatus(`Vérification : ${esc(issue)}. Nemotron reçoit les mesures et corrige son shader (tentative ${attempt} sur ${MAX_REPAIRS})…`);
        thoughtSection(`Correction ${attempt} : ${issue}`);
        convo = [
          ...convo,
          { role: 'assistant', content: canonicalAnswer(parsed) }, // avec les retouches locales éventuelles
          { role: 'user', content: checkRequest(check, metrics) },
        ];
        await sleep(900);
        continue;
      }

      attempt++;
      run.repairs = attempt;
      showCompileLog(result.log);
      setCode(parsed.code, { errors: errorLines(result.log) });
      if (attempt > MAX_REPAIRS) {
        throw new ForgeError(`Le shader ne compile toujours pas après ${MAX_REPAIRS} réparations. Relance la demande, ou choisis la réflexion profonde.`);
      }
      fixPhase = 'repair';
      setPhase('repair', attempt);
      setStatus(`Erreur de compilation. Nemotron reçoit le journal du compilateur et corrige son propre code (tentative ${attempt} sur ${MAX_REPAIRS})…`);
      thoughtSection(`Réparation ${attempt} : le compilateur a refusé le shader`);
      convo = [
        ...convo,
        { role: 'assistant', content: res.content },
        { role: 'user', content: repairRequest(result.log, parsed.code, res.finish === 'length') },
      ];
      await sleep(700);
    }
  } catch (err) {
    renderer.dimTarget = 0;
    if (err.name === 'AbortError') {
      setPhase(renderer.showingScene && state.scene ? 'live' : 'idle');
      setStatus('Création arrêtée.');
      if (codeView.streaming) setCode(codeView.text);
    } else {
      console.error(err);
      setPhase('error');
      const msg = err instanceof ForgeError ? err.message : `Erreur inattendue : ${err.message}`;
      setStatus(esc(msg));
      toast(msg);
    }
  } finally {
    run.end = performance.now();
    state.abort = null;
    setBusy(false);
    setMode(state.mode);
    updateTelemetry();
  }
}

function succeed({ parsed, result, base, userMsg, text, parent, run, metrics, check, warning }) {
  const title = parsed.title || 'Scène sans titre';
  const scene = {
    id: crypto.randomUUID(),
    title,
    concept: parsed.concept,
    code: parsed.code,
    prompt: parent ? `${parent.prompt}\nPuis : ${text}` : text,
    model: state.config?.model,
    createdAt: Date.now(),
    stats: {
      seconds: Math.round(run.elapsed),
      tokens: run.tokens,
      repairs: run.repairs,
      ms1080: check?.ms1080 ?? null,
      brightness: metrics ? Math.round(metrics.mean) : null,
    },
    thumb: null,
  };
  state.lineage = [...base, userMsg, { role: 'assistant', content: canonicalAnswer(parsed) }].slice(-8);
  state.scene = scene;

  renderer.dimTarget = 0;
  renderer.setScale(fitScale(metrics));
  renderer.show(result.scene, 3400);
  setPhase('render');
  els.body.classList.add('revealing');
  setTimeout(() => els.body.classList.remove('revealing'), 3400);
  setTimeout(() => {
    if (state.scene?.id === scene.id && !state.busy) setPhase('live');
  }, 2700);

  hideCompileLog();
  setCode(parsed.code);
  els.shotBtn.disabled = false;
  showTitle(title, parsed.concept);

  const local = run.localFixes ? ` (et ${run.localFixes} retouche${run.localFixes > 1 ? 's' : ''} locale${run.localFixes > 1 ? 's' : ''})` : '';
  const how = run.repairs
    ? `prêt après ${run.repairs} correction${run.repairs > 1 ? 's' : ''} par le modèle${local}`
    : run.localFixes
      ? `prêt du premier coup${local}`
      : 'réussi du premier coup';
  const perf = check?.ms1080 != null ? `, environ ${fmtMs(check.ms1080)} par image en 1080p` : '';
  if (warning) {
    setStatus(
      `<strong>${esc(title)}</strong> est affiché malgré la vérification : ${esc(warning)}. ${nf.format(run.tokens)} jetons générés en ${Math.round(run.elapsed)} s. Demande une modification pour l'améliorer.`,
    );
  } else {
    setStatus(
      `<strong>${esc(title)}</strong> tourne sur ton GPU : ${how}${perf}, ${nf.format(run.tokens)} jetons générés en ${Math.round(run.elapsed)} s. Demande une modification pour la faire évoluer.`,
    );
  }

  state.gallery.unshift(scene);
  state.gallery = state.gallery.slice(0, 30);
  saveGallery();
  renderGallery();
  els.prompt.value = '';
  autosize();
  state.mode = 'evolve';

  setTimeout(async () => {
    if (state.scene?.id !== scene.id || renderer.transition || renderer.lost) return;
    scene.thumb = await renderer.thumbnail(320);
    saveGallery();
    renderGallery();
  }, 4200);
}

function stop() {
  state.abort?.abort();
}

// ---------- exports ----------

function slug(s) {
  return (
    String(s || 'scene')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'scene'
  );
}

function exportText() {
  const s = state.scene;
  const model = s?.model || state.config?.model || 'nvidia/nemotron-3-ultra-550b-a55b';
  const header = [
    `// ${s?.title || 'Scène'}`,
    s?.concept ? `// ${s.concept}` : '',
    `// Écrit par ${model} via Ultra Forge.`,
    s?.prompt ? `// Demande : ${s.prompt.replace(/\n/g, ' / ')}` : '',
    '// Format Shadertoy : ce code peut être collé tel quel sur shadertoy.com.',
  ]
    .filter(Boolean)
    .join('\n');
  return header + '\n\n' + codeView.text;
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

els.copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(exportText());
    toast('Code copié dans le presse-papiers.', 'info');
  } catch {
    toast("Le navigateur a refusé l'accès au presse-papiers.");
  }
});
els.saveBtn.addEventListener('click', () => {
  download(new Blob([exportText()], { type: 'text/plain' }), `${slug(state.scene?.title)}.glsl`);
});
els.shotBtn.addEventListener('click', async () => {
  if (!renderer) return;
  const blob = await renderer.screenshot();
  if (blob) download(blob, `${slug(state.scene?.title)}.png`);
});

// ---------- interface ----------

let toastTimer = 0;
function toast(message, kind = 'error') {
  els.toast.textContent = message;
  els.toast.className = 'toast' + (kind === 'info' ? ' info' : '');
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), kind === 'info' ? 2500 : 7000);
}

function autosize() {
  els.prompt.style.height = 'auto';
  const h = els.prompt.value ? els.prompt.scrollHeight : 40;
  els.prompt.style.height = Math.min(120, h) + 'px';
  els.prompt.style.overflowY = h > 120 ? 'auto' : 'hidden';
}

for (const p of PRESETS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip';
  b.textContent = p.label;
  b.title = p.prompt;
  b.addEventListener('click', () => {
    els.prompt.value = p.prompt;
    autosize();
    setMode('new');
    forge(p.prompt);
  });
  els.presets.append(b);
}

for (const b of els.composer.querySelectorAll('.mode button')) {
  b.addEventListener('click', () => setMode(b.dataset.mode));
}

els.effort.value = state.effort;
els.effort.addEventListener('change', () => {
  state.effort = els.effort.value;
  localStorage.setItem('ultraforge.effort', state.effort);
});

els.composer.addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.busy) stop();
  else forge(els.prompt.value);
});

els.prompt.addEventListener('input', autosize);
els.prompt.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    els.composer.requestSubmit();
  }
});

document.addEventListener('keydown', (e) => {
  const typing = /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName);
  if (e.key === 'Escape') {
    if (state.busy) stop();
    else if (els.body.classList.contains('cinema')) els.body.classList.remove('cinema');
    else if (!els.setup.hidden) els.setup.hidden = true;
    else if (els.body.matches('.peek-thought, .peek-code')) {
      els.body.classList.remove('peek-thought', 'peek-code');
      setViewing(els.body.classList.contains('viewing'));
    }
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'h' || e.key === 'H') els.body.classList.toggle('cinema');
  if (e.key === 'f' || e.key === 'F') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }
});

for (const tab of document.querySelectorAll('[data-peek]')) {
  tab.addEventListener('click', () => {
    els.body.classList.add(`peek-${tab.dataset.peek}`);
    setViewing(els.body.classList.contains('viewing'));
    document.getElementById(tab.getAttribute('aria-controls'))?.querySelector('.panel-body')?.focus({ preventScroll: true });
  });
}

for (const btn of document.querySelectorAll('[data-unpeek]')) {
  btn.addEventListener('click', () => {
    els.body.classList.remove(`peek-${btn.dataset.unpeek}`);
    setViewing(els.body.classList.contains('viewing'));
    document.querySelector(`[data-peek="${btn.dataset.unpeek}"]`)?.focus({ preventScroll: true });
  });
}

for (const b of document.querySelectorAll('[data-toggle]')) {
  b.addEventListener('click', () => {
    const cls = `show-${b.dataset.toggle}`;
    const on = !els.body.classList.contains(cls);
    els.body.classList.remove('show-thought', 'show-code');
    els.body.classList.toggle(cls, on);
  });
}

els.setupClose.addEventListener('click', () => {
  els.setup.hidden = true;
});

// ---------- démarrage ----------

async function boot() {
  setPhase('idle');
  setMode('new');
  renderGallery();
  autosize();
  try {
    const res = await fetch('/api/config');
    if (!res.ok) throw new Error(String(res.status));
    const cfg = await res.json();
    state.config = cfg;
    els.modelChip.classList.remove('ready', 'mock', 'missing');
    if (cfg.mock) {
      els.modelChip.classList.add('mock');
      els.modelName.textContent = 'Simulation locale : réponses préenregistrées, aucun appel au modèle';
      setStatus('Mode simulation : les réponses sont préenregistrées pour tester l’interface. Lance « npm start » avec une clé pour parler à Nemotron.');
    } else if (cfg.ready) {
      els.modelChip.classList.add('ready');
      els.modelName.textContent = `${cfg.model} via ${cfg.providerLabel}`;
    } else {
      els.modelChip.classList.add('missing');
      els.modelName.textContent = 'Clé API manquante';
      els.setup.hidden = false;
    }
  } catch {
    els.modelName.textContent = 'Serveur local introuvable';
    toast('Le serveur local ne répond pas. Lance « npm start » puis ouvre http://127.0.0.1:5177.');
  }
}

boot();
