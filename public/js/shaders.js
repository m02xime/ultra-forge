// Shaders de l'interface (écrits à la main) et enveloppe des shaders générés par le modèle.

export const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const NOISE = `
float hash21(vec2 p) { p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}`;

// Le « noyau » : la lumière qui représente le modèle pendant qu'il réfléchit.
// uEnergy suit le débit de jetons (lissé), uFlow est la rotation des filaments, intégrée
// côté JavaScript : la multiplier ici par le temps ferait sauter tout le motif dès que
// le débit varie. Aucune valeur ne réagit à une rafale isolée : pas de flash.
export const CORE_FS = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uEnergy;
uniform float uFlow;
uniform vec3 uTint;
uniform vec2 uMouse;
out vec4 outColor;
${NOISE}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) { s += a * noise(p); p = m * p; a *= 0.5; }
  return s;
}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  uv += (uMouse - 0.5) * vec2(-0.06, -0.04);
  uv.y -= 0.08;
  uv *= 1.12;
  float t = uTime;
  float r = length(uv);
  float a = atan(uv.y, uv.x);

  vec2 p = uv * 1.7;
  vec2 q = vec2(fbm(p + vec2(0.0, t * 0.03)), fbm(p + vec2(5.2, 1.3) - t * 0.025));
  vec2 w = vec2(fbm(p + 3.0 * q + vec2(1.7, 9.2) + t * 0.04), fbm(p + 3.0 * q + vec2(8.3, 2.8) - t * 0.035));
  float n = fbm(p + 2.6 * w);

  vec3 col = vec3(0.010, 0.008, 0.040);
  col += mix(vec3(0.26, 0.10, 0.75), vec3(0.03, 0.42, 0.70), smoothstep(0.2, 0.8, w.y)) * pow(n, 3.6) * 0.42;

  float lr = log(r + 0.02);
  float fil = pow(0.5 + 0.5 * sin(a * 2.0 + lr * 5.0 - uFlow + n * 3.5), 14.0);
  fil *= (1.0 - smoothstep(0.08, 1.3, r)) * smoothstep(0.02, 0.2, r);
  float fil2 = pow(0.5 + 0.5 * sin(a * 3.0 - lr * 7.0 + uFlow * 0.7 + n * 5.0), 22.0);
  fil2 *= 1.0 - smoothstep(0.05, 0.95, r);

  float ringR = 0.30 + 0.012 * sin(t * 0.6);
  float dr = abs(r - ringR + 0.006 * sin(a * 6.0 + t * 0.8) * (0.3 + uEnergy));
  float ring = exp(-pow(dr * (60.0 - 24.0 * uEnergy), 2.0));
  float ringGlow = exp(-dr * 10.0);
  float halo = exp(-r * 5.0);
  float core = exp(-r * r * 150.0);

  float e = 0.3 + 0.7 * uEnergy;
  col += uTint * fil * (0.09 + 0.36 * uEnergy);
  col += mix(uTint, vec3(1.0), 0.35) * fil2 * 0.12 * e;
  col += mix(uTint, vec3(1.0), 0.45) * ring * (0.8 + 0.7 * uEnergy);
  col += uTint * ringGlow * (0.05 + 0.12 * uEnergy);
  col += uTint * halo * 0.05 * e;
  col += vec3(1.0, 0.96, 0.9) * core * 0.6;

  vec2 sp = uv * 110.0;
  float h = hash21(floor(sp));
  float star = step(0.986, h) * (1.0 - smoothstep(0.0, 0.35, length(fract(sp) - 0.5)));
  col += star * (0.35 + 0.25 * sin(t * 0.9 + h * 60.0)) * mix(vec3(1.0), uTint, 0.4);

  col = aces(col * 1.25);
  outColor = vec4(pow(col, vec3(0.4545)), 1.0);
}`;

// Composition finale : fondu organique entre deux sources (le front s'étend depuis le
// centre avec un bord large et doux), assombrissement quand le modèle travaille sur une
// scène. Rien n'y change plus vite que le mouvement du front : ni bandes, ni scintillement.
export const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uFrom;
uniform sampler2D uTo;
uniform vec2 uRes;
uniform float uReveal;
uniform float uPlain;
uniform float uTime;
uniform float uDim;
uniform vec3 uAccent;
out vec4 outColor;
${NOISE}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float aspect = uRes.x / uRes.y;
  vec2 c = (uv - 0.5) * vec2(aspect, 1.0);
  vec3 col = texture(uFrom, uv).rgb;
  if (uReveal > 0.0) {
    vec3 b = texture(uTo, uv).rgb;
    float m;
    float rim = 0.0;
    if (uPlain > 0.5) {
      m = uReveal; // mouvement réduit : simple fondu enchaîné
    } else {
      float n = noise(c * 3.0 + 7.0) * 0.30 + noise(c * 11.0) * 0.08;
      float d = length(c) + n;
      float front = uReveal * 1.9;
      m = 1.0 - smoothstep(front - 0.45, front, d);
      rim = exp(-pow((d - front + 0.12) * 7.0, 2.0)) * (1.0 - smoothstep(0.7, 1.0, uReveal));
    }
    col = mix(col, b, m) + uAccent * rim * 0.14;
  }
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(col, vec3(l) * 0.5, uDim);
  float v = 1.0 - smoothstep(0.55, 1.3, length(c * vec2(0.85, 1.0)));
  col *= mix(0.7, 1.0, v);
  col += (hash21(gl_FragCoord.xy + fract(uTime) * 91.0) - 0.5) * 0.010;
  outColor = vec4(col, 1.0);
}`;

// Garde-fou contre les flashs des scènes générées : limite la vitesse à laquelle la
// luminosité moyenne de l'image (et de chaque moitié d'écran) peut changer d'une image à
// l'autre. Un objet qui se déplace ne change presque pas ces moyennes et passe sans retard ;
// un éclair, un stroboscope ou un brouillard qui scintille les fait sauter : l'image
// affichée ne s'en rapproche alors que d'un petit pas par image.
export const STABILIZE_FS = `#version 300 es
precision highp float;
uniform sampler2D uCur;
uniform sampler2D uPrev;
uniform vec2 uRes;
uniform float uLodZone;
uniform float uLodAll;
uniform float uValid;
uniform float uMaxAll;
uniform float uMaxZone;
out vec4 outColor;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 cur = textureLod(uCur, uv, 0.0).rgb;
  if (uValid < 0.5) { outColor = vec4(cur, 1.0); return; }
  vec3 prev = textureLod(uPrev, uv, 0.0).rgb;
  float dAll = abs(luma(textureLod(uCur, vec2(0.5), uLodAll).rgb) - luma(textureLod(uPrev, vec2(0.5), uLodAll).rgb));
  float dZone = abs(luma(textureLod(uCur, uv, uLodZone).rgb) - luma(textureLod(uPrev, uv, uLodZone).rgb));
  float a = min(min(1.0, uMaxAll / max(dAll, 1e-5)), min(1.0, uMaxZone / max(dZone, 1e-5)));
  outColor = vec4(mix(prev, cur, max(a, 0.02)), 1.0);
}`;

// Réduit une texture en une petite grille de couleurs moyennes (couleur d'accent de l'interface).
export const PROBE_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uOut;
out vec4 outColor;
void main() {
  vec2 cell = 1.0 / uOut;
  vec2 base = floor(gl_FragCoord.xy) * cell;
  vec3 s = vec3(0.0);
  for (int y = 0; y < 6; y++) {
    for (int x = 0; x < 6; x++) {
      s += texture(uTex, base + (vec2(float(x), float(y)) + 0.5) / 6.0 * cell).rgb;
    }
  }
  outColor = vec4(s / 36.0, 1.0);
}`;

const SCENE_HEADER = `#version 300 es
precision highp float;
precision highp int;
uniform vec3 iResolution;
uniform float iTime;
uniform float iTimeDelta;
uniform int iFrame;
uniform vec4 iMouse;
uniform vec4 iDate;
out vec4 uf_FragColor;
#define HW_PERFORMANCE 1
#line 1
`;

const SCENE_FOOTER = `
void main() {
  vec4 uf_c = vec4(0.0, 0.0, 0.0, 1.0);
  mainImage(uf_c, gl_FragCoord.xy);
  if (any(isnan(uf_c.rgb)) || any(isinf(uf_c.rgb))) uf_c.rgb = vec3(0.0);
  uf_FragColor = vec4(clamp(uf_c.rgb, 0.0, 1.0), 1.0);
}`;

// Retire ce que l'enveloppe fournit déjà (version, précision, uniforms Shadertoy).
// Les lignes retirées sont remplacées par des lignes vides pour garder les numéros d'erreur alignés.
export function sanitizeSceneCode(code) {
  const blank = (m) => m.replace(/[^\n]/g, '');
  return code
    .replace(/\r\n?/g, '\n')
    .replace(/^[ \t]*#version[^\n]*$/gm, blank)
    .replace(/^[ \t]*precision\s+\w+\s+\w+\s*;[^\n]*$/gm, blank)
    .replace(/^[ \t]*uniform\s+\w+\s+(?:iResolution|iTime|iTimeDelta|iFrame|iMouse|iDate|iFrameRate|iSampleRate)\b[^;]*;[^\n]*$/gm, blank);
}

export function wrapSceneShader(code) {
  return SCENE_HEADER + sanitizeSceneCode(code) + SCENE_FOOTER;
}

// Garde uniquement les lignes utiles du journal du compilateur.
export function cleanCompileLog(log) {
  return String(log || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\0/.test(l))
    .slice(0, 30)
    .join('\n');
}

export function errorLines(log) {
  const lines = new Set();
  for (const m of String(log).matchAll(/(?:ERROR|WARNING):\s*\d+:(\d+):/g)) lines.add(Number(m[1]));
  return [...lines].sort((a, b) => a - b);
}
