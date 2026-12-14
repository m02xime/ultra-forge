// Moteur WebGL2 : noyau lumineux, scènes générées, transitions et captures.

import { VERT, CORE_FS, COMPOSITE_FS, PROBE_FS, STABILIZE_FS, wrapSceneShader, cleanCompileLog } from './shaders.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class Renderer {
  constructor(canvas, hooks = {}) {
    this.canvas = canvas;
    this.hooks = hooks;
    this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.scale = 0.8;
    this.maxScale = 1;
    this.t0 = performance.now();
    this.current = { kind: 'core' };
    this.transition = null;
    this.tasks = [];
    this.lost = false;

    this.energy = 0;
    this.energyTarget = 0;
    this.flow = 0; // rotation des filaments du noyau, intégrée image par image
    this.pulse = 0; // n'est plus affiché : gardé pour compatibilité
    this.tint = [0.55, 0.85, 1.0];
    this.tintTarget = [0.55, 0.85, 1.0];
    this.accent = [0.55, 0.85, 1.0];
    this.dim = 0;
    this.dimTarget = 0;

    this.pointer = { x: 0.5, y: 0.5, down: false, cx: 0.5, cy: 0.5 };
    this.frameEma = 16.7;
    this.fps = 60;
    this.lastFrame = performance.now();
    this.lastAdapt = performance.now();
    this.goodSince = 0;
    this.fpsAcc = { n: 0, t: performance.now() };

    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('webgl2');
    this.gl = gl;

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      this.transition = null;
      this.current = { kind: 'core' };
      this.hooks.onContextLost?.();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.init();
      this.lost = false;
      this.hooks.onContextRestored?.();
    });

    this.init();
    this.bindPointer();
    this.frame = this.frame.bind(this);
    requestAnimationFrame(this.frame);
  }

  init() {
    const gl = this.gl;
    this.vao = gl.createVertexArray();
    this.core = this.mustLink(CORE_FS);
    this.comp = this.mustLink(COMPOSITE_FS);
    this.probe = this.mustLink(PROBE_FS);
    this.stab = this.mustLink(STABILIZE_FS);
    this.fboA = this.makeTarget(4, 4);
    this.fboB = this.makeTarget(4, 4);
    this.probeTarget = this.makeTarget(4, 4, gl.NEAREST);
    this.thumbTarget = this.makeTarget(320, 180);
    this.rawTarget = this.makeTarget(4, 4, gl.LINEAR, true); // rendu brut d'une scène, avant le garde-fou
    this.testTarget = null;
    this.timerExt = undefined;
    this.resize(true);
  }

  // ---------- programmes ----------

  compile(fsSource) {
    const gl = this.gl;
    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, VERT);
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, fsSource);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(fs);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return { ok: false, log: cleanCompileLog(log) || 'Échec de compilation sans message du pilote.' };
    }
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      return { ok: false, log: cleanCompileLog(log) || "Échec de l'édition de liens." };
    }
    return { ok: true, program: this.withUniforms(program) };
  }

  mustLink(fs) {
    const r = this.compile(fs);
    if (!r.ok) throw new Error('Shader interne invalide :\n' + r.log);
    return r.program;
  }

  withUniforms(program) {
    const gl = this.gl;
    const cache = new Map();
    return {
      program,
      u(name) {
        if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, name));
        return cache.get(name);
      },
    };
  }

  // Compile un shader généré. Ne change pas ce qui est affiché.
  compileScene(code) {
    if (this.lost) return { ok: false, log: 'Le contexte WebGL est perdu.' };
    const t = performance.now();
    const r = this.compile(wrapSceneShader(code));
    r.ms = performance.now() - t;
    if (r.ok) r.scene = { kind: 'scene', prog: r.program, t0: 0, frame: 0, last: 0 };
    return r;
  }

  // Rend une scène compilée hors écran pour mesurer son image et son coût GPU.
  // À appeler juste après compileScene et avant show(). Renvoie null si le contexte est perdu.
  async inspect(scene) {
    if (this.lost) return null;
    const gl = this.gl;
    if (!this.testTarget) this.testTarget = this.makeTarget(384, 216, gl.NEAREST);
    const p = scene.prog;
    const one = new Uint8Array(4);
    // La boucle d'affichage peut tourner entre deux attentes : chaque passe rétablit son état.
    const bind = () => {
      gl.bindVertexArray(this.vao);
      gl.useProgram(p.program);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.testTarget.fb);
    };
    const unbind = () => gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const draws = (w, h, time, count = 1) => {
      gl.viewport(0, 0, w, h);
      gl.uniform3f(p.u('iResolution'), w, h, 1);
      gl.uniform1f(p.u('iTime'), time);
      gl.uniform1f(p.u('iTimeDelta'), 1 / 60);
      gl.uniform1i(p.u('iFrame'), Math.round(time * 60));
      gl.uniform4f(p.u('iMouse'), w / 2, h / 2, -w / 2, -h / 2);
      gl.uniform4f(p.u('iDate'), 2026, 0, 1, 0);
      for (let i = 0; i < count; i++) gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    // Durée vue du processeur : rendus puis lecture qui attend la fin du GPU.
    const cpuTimed = (w, h, time, count = 1) => {
      const t0 = performance.now();
      draws(w, h, time, count);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
      return performance.now() - t0;
    };

    bind();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); // attend la fin des images en cours
    const warmMs = cpuTimed(8, 8, 1); // le pilote finit de compiler au premier rendu
    unbind();

    // Coût par rendu en 96x54, puis choix de la taille de mesure.
    const probe = await this.gpuTime(bind, unbind, () => draws(96, 54, 2));
    let timing = probe == null ? 'cpu' : 'gpu';
    let probeMs = probe;
    let overhead = 0;
    const net = (t) => Math.max(t - overhead, t * 0.5);
    if (probeMs == null) {
      // Sans chronomètre GPU : les aléas ne font qu'ajouter du temps, on garde le minimum.
      bind();
      overhead = Math.min(cpuTimed(8, 8, 1), cpuTimed(8, 8, 1), cpuTimed(8, 8, 1));
      probeMs = net(Math.min(cpuTimed(96, 54, 2), cpuTimed(96, 54, 3), cpuTimed(96, 54, 5)));
      unbind();
    }
    if (this.lost) return null;

    const heavy = probeMs > 60; // déjà très lourd en minuscule : on reste à cette taille
    const [w, h] = heavy ? [96, 54] : [384, 216];
    let msPerPx = probeMs / (96 * 54);
    if (!heavy) {
      // Assez de rendus pour environ 20 ms de travail GPU.
      const count = Math.max(1, Math.min(64, Math.round(20 / Math.max(probeMs * 16, 0.05))));
      const runs = [];
      for (const time of [4, 8]) {
        const t = timing === 'gpu' ? await this.gpuTime(bind, unbind, () => draws(w, h, time, count)) : null;
        if (t != null) {
          runs.push(t / count);
        } else {
          if (timing === 'gpu') {
            timing = 'cpu';
            bind();
            overhead = Math.min(cpuTimed(8, 8, 1), cpuTimed(8, 8, 1), cpuTimed(8, 8, 1));
            unbind();
          }
          bind();
          runs.push(Math.min(net(cpuTimed(w, h, time, count)), net(cpuTimed(w, h, time, count))) / count);
          unbind();
        }
        if (this.lost) return null;
      }
      msPerPx = Math.min(...runs) / (w * h);
    }

    // Image : trois instants, lus directement (la durée n'a pas d'importance ici).
    bind();
    const frames = [];
    for (const time of [1.5, 4, 8]) {
      draws(w, h, time);
      frames.push(this.lumaStats(w, h));
    }
    unbind();
    const avg = (k) => frames.reduce((acc, f) => acc + f[k], 0) / frames.length;
    return {
      warmMs,
      timing,
      sample: `${w}x${h}`,
      sampleMs: msPerPx * w * h,
      msPerPx,
      mean: avg('mean'),
      std: Math.max(...frames.map((f) => f.std)),
      p1: Math.min(...frames.map((f) => f.p1)),
      p99: Math.max(...frames.map((f) => f.p99)),
      black: avg('black'),
      white: avg('white'),
      detail: Math.max(...frames.map((f) => f.detail)),
    };
  }

  // Durée GPU (ms) des rendus faits par `work`, mesurée par chronomètre GPU,
  // insensible aux attentes du processeur. null si indisponible ou mesure invalide.
  async gpuTime(bind, unbind, work) {
    const gl = this.gl;
    if (this.timerExt === undefined) this.timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const ext = this.timerExt;
    if (!ext || this.lost) return null;
    const q = gl.createQuery();
    bind();
    gl.getParameter(ext.GPU_DISJOINT_EXT); // remet l'indicateur à zéro
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    work();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    unbind();
    gl.flush();
    const t0 = performance.now();
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, 4));
        if (this.lost) return null;
        if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
        if (performance.now() - t0 > 4000) return null;
      }
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) return null;
      return gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
    } finally {
      if (!this.lost) gl.deleteQuery(q);
    }
  }

  // Luminance (0 à 255) de la cible de test : moyenne, écart type, 1er et 99e centiles, part de noir et de blanc.
  lumaStats(w, h) {
    const gl = this.gl;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const hist = new Uint32Array(256);
    const luma = new Uint8Array(w * h);
    let sum = 0;
    let sum2 = 0;
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const l = Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
      luma[j] = l;
      hist[l]++;
      sum += l;
      sum2 += l * l;
    }
    const n = w * h;
    // Détail : part des pixels sur un bord net (écart de luminosité avec le voisin de droite ou du
    // dessous). Une image sans aucune forme (dégradé, brouillard uniforme) en a presque zéro.
    let edges = 0;
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const k = y * w + x;
        if (Math.abs(luma[k] - luma[k + 1]) + Math.abs(luma[k] - luma[k + w]) > 6) edges++;
      }
    }
    const mean = sum / n;
    const pct = (q) => {
      let acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= n * q) return v;
      }
      return 255;
    };
    let black = 0;
    for (let v = 0; v < 6; v++) black += hist[v];
    let white = 0;
    for (let v = 251; v < 256; v++) white += hist[v];
    return {
      mean,
      std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)),
      p1: pct(0.01),
      p99: pct(0.99),
      black: (100 * black) / n,
      white: (100 * white) / n,
      detail: (100 * edges) / ((w - 1) * (h - 1)),
    };
  }

  // Fixe la résolution interne et laisse l'ajustement automatique repartir de là.
  setScale(scale) {
    this.scale = Math.max(0.4, Math.min(this.maxScale, scale));
    this.frameEma = 16;
    this.goodSince = 0;
    this.lastAdapt = performance.now();
  }

  release(src) {
    if (src?.kind !== 'scene' || this.lost) return;
    if (src.prog) this.gl.deleteProgram(src.prog.program);
    this.freeTarget(src.hist);
    src.hist = null;
  }

  // ---------- affichage ----------

  show(src, duration = 2400) {
    if (src.kind === 'scene') {
      src.t0 = performance.now();
      src.frame = 0;
    }
    if (this.transition) {
      this.release(this.transition.from);
      this.current = this.transition.to;
      this.transition = null;
    }
    if (duration <= 0) {
      this.release(this.current);
      this.current = src;
      return;
    }
    // Mouvement réduit : fondu enchaîné court plutôt qu'une coupure, qui ferait un saut de luminosité.
    const dur = this.reduceMotion ? Math.min(duration, 900) : duration;
    this.transition = { from: this.current, to: src, start: performance.now(), dur };
  }

  showCore(duration = 1400) {
    if (this.current.kind === 'core' && !this.transition) return;
    this.show({ kind: 'core' }, duration);
  }

  get showingScene() {
    const target = this.transition ? this.transition.to : this.current;
    return target.kind === 'scene';
  }

  // ---------- cibles de rendu ----------

  makeTarget(w, h, filter, mipmaps = false) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : filter ?? gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter ?? gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, w, h };
  }

  freeTarget(t) {
    if (!t || this.lost) return;
    this.gl.deleteFramebuffer(t.fb);
    this.gl.deleteTexture(t.tex);
  }

  sizeTarget(t, w, h) {
    if (t.w === w && t.h === h) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    t.w = w;
    t.h = h;
  }

  resize(force) {
    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(cssW * dpr);
    const ch = Math.round(cssH * dpr);
    if (force || this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const w = Math.max(2, Math.round(cssW * this.scale));
    const h = Math.max(2, Math.round(cssH * this.scale));
    this.sizeTarget(this.fboA, w, h);
    this.sizeTarget(this.fboB, w, h);
  }

  // Ajuste la résolution interne pour rester fluide quel que soit le shader.
  adapt(now, dt) {
    if (dt > 250) return;
    this.frameEma = lerp(this.frameEma, dt, 0.08);
    this.fpsAcc.n++;
    if (now - this.fpsAcc.t > 500) {
      this.fps = Math.round((this.fpsAcc.n * 1000) / (now - this.fpsAcc.t));
      this.fpsAcc = { n: 0, t: now };
    }
    if (now - this.lastAdapt < 1200) return;
    this.lastAdapt = now;
    if (this.frameEma > 21 && this.scale > 0.4) {
      this.scale = Math.max(0.4, this.scale * 0.85);
      this.goodSince = 0;
    } else if (this.frameEma < 17.8 && this.scale < this.maxScale) {
      if (!this.goodSince) this.goodSince = now;
      else if (now - this.goodSince > 3000) {
        this.scale = Math.min(this.maxScale, this.scale * 1.1);
        this.goodSince = now;
      }
    } else {
      this.goodSince = 0;
    }
  }

  // ---------- boucle ----------

  frame(now) {
    requestAnimationFrame(this.frame);
    const dt = now - this.lastFrame;
    this.lastFrame = now;
    if (this.lost) return;
    this.adapt(now, dt);
    this.resize(false);

    const step = Math.min(Math.max(dt, 0), 100); // pas d'à-coup après un onglet mis en pause
    this.energy = lerp(this.energy, this.energyTarget, 1 - Math.exp(-step / 1500));
    this.flow += (step / 1000) * (0.10 + this.energy * 0.6);
    this.pulse *= Math.exp(-step / 260);
    this.dim = lerp(this.dim, this.dimTarget, 1 - Math.exp(-step / 500));
    for (let i = 0; i < 3; i++) this.tint[i] = lerp(this.tint[i], this.tintTarget[i], 1 - Math.exp(-step / 900));
    this.step = step;

    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);

    if (this.transition) {
      const tr = this.transition;
      const p = clamp((now - tr.start) / tr.dur, 0, 1);
      this.draw(tr.from, this.fboA, now);
      this.draw(tr.to, this.fboB, now);
      this.composite(this.fboB.tex, Math.max(0.0001, easeInOut(p)), now);
      if (p >= 1) {
        this.release(tr.from);
        this.current = tr.to;
        this.transition = null;
        // fboB contient maintenant la source courante : on l'échange avec fboA.
        [this.fboA, this.fboB] = [this.fboB, this.fboA];
        this.hooks.onTransitionEnd?.(this.current);
      }
    } else {
      this.draw(this.current, this.fboA, now);
      this.composite(this.fboA.tex, 0, now);
    }

    if (this.tasks.length) {
      const tasks = this.tasks;
      this.tasks = [];
      for (const task of tasks) {
        try {
          task();
        } catch (err) {
          console.error(err);
        }
      }
    }
  }

  draw(src, target, now) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.viewport(0, 0, target.w, target.h);
    const ptr = this.pointer;
    if (src.kind === 'core') {
      const p = this.core;
      gl.useProgram(p.program);
      gl.uniform2f(p.u('uRes'), target.w, target.h);
      gl.uniform1f(p.u('uTime'), (now - this.t0) / 1000);
      gl.uniform1f(p.u('uEnergy'), this.energy);
      gl.uniform1f(p.u('uFlow'), this.flow);
      gl.uniform3fv(p.u('uTint'), this.tint);
      gl.uniform2f(p.u('uMouse'), ptr.x, ptr.y);
    } else {
      this.sizeTarget(this.rawTarget, target.w, target.h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.rawTarget.fb);
      const p = src.prog;
      gl.useProgram(p.program);
      const time = (now - src.t0) / 1000;
      gl.uniform3f(p.u('iResolution'), target.w, target.h, 1);
      gl.uniform1f(p.u('iTime'), time);
      gl.uniform1f(p.u('iTimeDelta'), src.last ? time - src.last : 1 / 60);
      gl.uniform1i(p.u('iFrame'), src.frame++);
      const mx = (ptr.down ? ptr.x : ptr.lx ?? ptr.x) * target.w;
      const my = (ptr.down ? ptr.y : ptr.ly ?? ptr.y) * target.h;
      const sign = ptr.down ? 1 : -1;
      gl.uniform4f(p.u('iMouse'), mx, my, sign * ptr.cx * target.w, sign * ptr.cy * target.h);
      const d = new Date();
      gl.uniform4f(p.u('iDate'), d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds());
      src.last = time;
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.stabilize(src, target);
      return;
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Applique le garde-fou anti-flash : rawTarget (image brute) + historique de la scène -> target.
  stabilize(src, target) {
    const gl = this.gl;
    const { w, h } = target;
    if (!src.hist) {
      src.hist = this.makeTarget(w, h, gl.LINEAR, true);
      src.histValid = false;
    } else if (src.hist.w !== w || src.hist.h !== h) {
      this.sizeTarget(src.hist, w, h);
      src.histValid = false;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.rawTarget.tex);
    gl.generateMipmap(gl.TEXTURE_2D);

    const p = this.stab;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.rawTarget.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, src.hist.tex);
    gl.uniform1i(p.u('uCur'), 0);
    gl.uniform1i(p.u('uPrev'), 1);
    gl.uniform2f(p.u('uRes'), w, h);
    gl.uniform1f(p.u('uLodZone'), Math.max(0, Math.log2(h / 2))); // zones d'environ une demi-hauteur
    gl.uniform1f(p.u('uLodAll'), Math.ceil(Math.log2(Math.max(w, h)))); // moyenne de tout l'écran
    gl.uniform1f(p.u('uValid'), src.histValid ? 1 : 0);
    const stepS = (this.step || 16.7) / 1000;
    // Vitesse maximale de la luminosité (échelle 0 à 1) : 0.9 par seconde pour tout l'écran,
    // 2.5 par seconde pour une demi-hauteur. Un passage du noir au blanc prend donc au moins une seconde.
    gl.uniform1f(p.u('uMaxAll'), 0.9 * stepS);
    gl.uniform1f(p.u('uMaxZone'), 2.5 * stepS);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // L'image affichée devient l'historique de la prochaine.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, src.hist.fb);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, src.hist.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
    src.histValid = true;
  }

  composite(toTex, reveal, now) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const p = this.comp;
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboA.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, toTex);
    gl.uniform1i(p.u('uFrom'), 0);
    gl.uniform1i(p.u('uTo'), 1);
    gl.uniform2f(p.u('uRes'), this.canvas.width, this.canvas.height);
    gl.uniform1f(p.u('uReveal'), reveal);
    gl.uniform1f(p.u('uPlain'), this.reduceMotion ? 1 : 0);
    gl.uniform1f(p.u('uTime'), (now - this.t0) / 1000);
    gl.uniform1f(p.u('uDim'), this.dim);
    gl.uniform3fv(p.u('uAccent'), this.accent);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---------- captures (exécutées juste après le rendu d'une image) ----------

  // Couleurs moyennes de la scène affichée, en grille 4x4.
  sampleColors() {
    return new Promise((resolve) => {
      this.tasks.push(() => {
        const gl = this.gl;
        const t = this.probeTarget;
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
        gl.viewport(0, 0, t.w, t.h);
        gl.useProgram(this.probe.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.fboA.tex);
        gl.uniform1i(this.probe.u('uTex'), 0);
        gl.uniform2f(this.probe.u('uOut'), t.w, t.h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const px = new Uint8Array(t.w * t.h * 4);
        gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const colors = [];
        for (let i = 0; i < px.length; i += 4) colors.push([px[i] / 255, px[i + 1] / 255, px[i + 2] / 255]);
        resolve(colors);
      });
    });
  }

  // Vignette JPEG de la source courante (sans l'habillage de composition).
  thumbnail(width = 320) {
    return new Promise((resolve) => {
      this.tasks.push(() => {
        const gl = this.gl;
        const src = this.fboA;
        const w = width;
        const h = Math.max(1, Math.round((width * src.h) / src.w));
        this.sizeTarget(this.thumbTarget, w, h);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fb);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.thumbTarget.fb);
        gl.blitFramebuffer(0, 0, src.w, src.h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.thumbTarget.fb);
        const px = new Uint8ClampedArray(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        const flipped = new Uint8ClampedArray(px.length);
        const row = w * 4;
        for (let y = 0; y < h; y++) flipped.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        c.getContext('2d').putImageData(new ImageData(flipped, w, h), 0, 0);
        resolve(c.toDataURL('image/jpeg', 0.82));
      });
    });
  }

  // Image finale affichée, en PNG.
  screenshot() {
    return new Promise((resolve) => {
      this.tasks.push(() => this.canvas.toBlob((b) => resolve(b), 'image/png'));
    });
  }

  // ---------- pointeur ----------

  bindPointer() {
    const c = this.canvas;
    const pos = (e) => {
      const r = c.getBoundingClientRect();
      return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)];
    };
    c.addEventListener('pointerdown', (e) => {
      const [x, y] = pos(e);
      Object.assign(this.pointer, { x, y, cx: x, cy: y, down: true });
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      this.pointer.x = x;
      this.pointer.y = y;
      if (this.pointer.down) {
        this.pointer.lx = x;
        this.pointer.ly = y;
      }
    });
    const up = () => {
      if (!this.pointer.down) return;
      this.pointer.down = false;
      this.pointer.lx = this.pointer.x;
      this.pointer.ly = this.pointer.y;
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
  }
}
