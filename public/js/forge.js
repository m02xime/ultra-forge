// Dialogue avec le serveur : flux NDJSON, lecture de la réponse du modèle, messages de suivi.

import { errorLines } from './shaders.js';

export async function* streamForge({ messages, effort, signal }) {
  let res;
  try {
    res = await fetch('/api/forge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, effort }),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    yield { type: 'error', message: 'Le serveur local ne répond pas. Vérifie que « npm start » tourne toujours.' };
    return;
  }
  if (!res.ok || !res.body) {
    let message = `Le serveur local a répondu HTTP ${res.status}.`;
    try {
      message = (await res.json()).error || message;
    } catch {}
    yield { type: 'error', message };
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        yield JSON.parse(line);
      } catch {}
    }
  }
}

// Certains serveurs laissent la réflexion dans le contenu, terminée par </think>.
function visibleText(raw) {
  const i = raw.lastIndexOf('</think>');
  return i >= 0 ? raw.slice(i + 8) : raw;
}

const field = (text, name) => {
  const m = new RegExp(`^[\\s>*_#-]*${name}[*_]*\\s*[:：]\\s*(.+)$`, 'im').exec(text);
  return m ? m[1].replace(/[*_`]+/g, '').trim() : '';
};

// Vue partielle pendant le flux : titre et code déjà écrits.
export function liveView(raw) {
  const text = visibleText(raw);
  const title = field(text, 'TITLE');
  const fence = /```[\w+-]*[^\n]*\n/.exec(text);
  if (!fence) return { title, code: '' };
  let code = text.slice(fence.index + fence[0].length);
  const end = code.indexOf('```');
  if (end >= 0) code = code.slice(0, end);
  return { title, code };
}

export function parseOutput(raw) {
  const text = visibleText(raw);
  const title = field(text, 'TITLE');
  const concept = field(text, 'CONCEPT');
  const blocks = [...text.matchAll(/```[\w+-]*[^\n]*\n([\s\S]*?)(?:```|$)/g)].map((m) => m[1]);
  let code = blocks.find((b) => /\bmainImage\s*\(/.test(b)) ?? null;
  if (!code && /\bmainImage\s*\(/.test(text) && !blocks.length) code = text;
  return { title, concept, code: code ? code.replace(/\s+$/, '') + '\n' : null };
}

export function canonicalAnswer({ title, concept, code }) {
  return `TITLE: ${title || 'Sans titre'}\nCONCEPT: ${concept || ''}\n\`\`\`glsl\n${code.trimEnd()}\n\`\`\``;
}

export function evolveRequest(text) {
  return `Evolve the current scene. Keep what already works, apply the requested change, and return the complete updated shader in the required format.\nRequested change: ${text}`;
}

export function formatReminder() {
  return 'Your previous answer did not contain a ```glsl code block with a mainImage function. Reply again using exactly the required format: TITLE, CONCEPT, then the complete shader in a ```glsl block.';
}

const VISUAL_DIAGNOSIS = {
  dark: 'The frame is almost uniformly dark, so no geometry is visible.',
  flat: 'The frame is almost uniform: there is no visible shape or structure.',
  bright: 'The frame is almost entirely white: it is overexposed.',
  empty: 'The frame shows no shape at all: only a smooth gradient or uniform haze, with no edges anywhere, so no surface of the scene is visible.',
};

const VISUAL_CAUSES = {
  dark: 'Common causes: the camera sits inside a solid (the distance field is negative at the camera, for example a ceiling or wall plane with the wrong sign), so every ray stops at the first step; the march never reaches a surface; fog far too dense; lights far too weak; or a color grade that multiplies the whole image by a dark color.',
  flat: 'Common causes: every ray stops at the first step because the camera is inside a solid, every ray misses the scene, or fog completely hides the geometry.',
  bright: 'Common causes: missing tonemapping, light or glow accumulation far too strong, or fog that adds light without limit.',
  empty: 'Common causes: the distance field is positive everywhere, so rays never hit anything (for an enclosed space, combining floor, ceiling and walls with max() instead of min() deletes them all; the solids of a scene are combined with min()); the subject is behind the camera or far outside the view; or fog hides every surface.',
};

// Retour envoyé au modèle quand le shader compile mais que la vérification échoue.
export function checkRequest({ visual, perf, ms1080 }, m) {
  const parts = [];
  if (visual) {
    parts.push(
      `VISUAL CHECK FAILED. Your shader compiles, but Ultra Forge rendered it off-screen at ${m.sample} for iTime = 1.5, 4 and 8, and measured the image:`,
      `- average brightness: ${m.mean.toFixed(1)} / 255; 1 % of pixels are darker than ${m.p1} / 255 and 1 % are brighter than ${m.p99} / 255`,
      `- contrast (standard deviation of brightness): ${m.std.toFixed(1)} / 255`,
      `- pure black pixels: ${m.black.toFixed(0)} %, pure white pixels: ${m.white.toFixed(0)} %`,
      `- pixels on a visible edge: ${(m.detail ?? 0).toFixed(2)} % (a frame with visible shapes has at least several percent)`,
      VISUAL_DIAGNOSIS[visual],
      VISUAL_CAUSES[visual],
    );
  }
  if (perf) {
    parts.push(
      `PERFORMANCE CHECK FAILED. Measured on the user's GPU: ${m.sampleMs.toFixed(1)} ms per frame at ${m.sample}, which is about ${Math.round(ms1080)} ms per frame at 1920x1080 (${Math.max(1, Math.round(1000 / ms1080))} fps). The budget is about 10 ms per frame at 1920x1080.`,
      'Make it much cheaper while keeping the look: one primary march of at most 100 steps, at most one shadow ray of at most 32 steps, no extra full marches for reflection or refraction (fake them with the normal and an environment function), fewer objects in map() (use domain repetition instead of loops over many objects), and at most 3 noise octaves inside the march.',
    );
  }
  parts.push('Find the actual cause in your code, fix it, and return the complete shader in the required format.');
  return parts.join('\n');
}

export function repairRequest(log, code, truncated) {
  const src = code.split('\n');
  const lines = errorLines(log)
    .filter((n) => n >= 1 && n <= src.length)
    .slice(0, 12)
    .map((n) => `${n}: ${src[n - 1].trim()}`);
  return [
    'The shader failed to compile in WebGL2 (GLSL ES 3.00 through ANGLE).',
    truncated ? 'Your previous answer was cut off by the token limit: write a more compact shader this time.' : '',
    'Compiler log, where line numbers refer to the lines of your code block:',
    '```',
    log,
    '```',
    lines.length ? 'Offending lines:\n```\n' + lines.join('\n') + '\n```' : '',
    'Fix the root cause and any similar mistake elsewhere, then return the complete corrected shader in the required format.',
  ]
    .filter(Boolean)
    .join('\n');
}
