// Simulation locale (npm run mock) : rejoue une réponse préenregistrée pour tester
// l'interface sans clé API. Aucun appel au modèle n'est fait dans ce mode, et
// l'interface l'affiche clairement. Pour exercer les deux boucles de correction, le
// premier shader utilise une variable jamais déclarée (refusé à la compilation, et
// hors de portée de la retouche locale d'Ultra Forge), puis la
// réparation compile mais noie la scène dans un brouillard trop dense (image
// presque noire, refusée par la vérification visuelle).

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('aborted', 'AbortError'));
    }, { once: true });
  });

function* pieces(text) {
  const re = /\s*[^\s]{1,5}|\s+/g;
  let m;
  while ((m = re.exec(text))) yield m[0];
}

const REASONING = `The user wants a glowing orb hovering above a night sea. Let me plan the scene before writing any code.

Composition: camera slightly above the water, looking at the orb on the horizon line, with the moon off-axis to give a second light source and a reflection path on the waves.

Geometry: a signed distance field with two primitives. The sea is a heightfield, y + 0.5 - waves(xz), where waves() is four octaves of value noise, each octave rotated by 0.8 rad and scaled by 2.1 so the pattern does not tile visibly. The orb is a sphere whose center bobs with sin(iTime * 0.7).

Lighting: the orb is the key light. I will use inverse-square falloff for the diffuse term on the water and a tight specular lobe so the wave crests catch highlights. Fresnel on the water mixes in the reflected sky. The volumetric halo can be cheap: accumulate 1 / (eps + d^2) along the march, using the distance to the orb only.

Performance: 100 march steps with a 0.75 relaxation factor, normals by central differences. Four noise octaves inside map() stays within budget.

Grading: ACES tonemap, gamma 1/2.2, vignette. Warm amber key against deep indigo sky.

GLSL ES 3.00 pitfalls to watch: float literals everywhere, functions declared before use, loop bounds constant.`;

const REPAIR_REASONING = `The compiler reports an undeclared identifier: glowStart is never defined. The glow accumulator only needs to start at zero, so "float glow = glowStart;" becomes "float glow = 0.0;". I will scan the rest of the shader for other names used before their definition: orbCenter, seaHeight and sky are all defined above mainImage, so they are fine. While I am here, a global exponential fog toward deep indigo will add mood. Returning the full corrected shader.`;

const CHECK_REASONING = `The measurements say the frame is almost uniformly dark: average brightness around 10 out of 255 and almost no bright pixels. The shader compiles, so this is a visual bug. The culprit is the global fog I added: exp(-1.6 * t) leaves only 1 % of the light at three units, and the orb sits at about three units from the camera, so everything disappears into the fog color. Rays that miss reach t = 25 and are fully fogged too. I will remove that line and keep only the gentle distance haze inside the hit branch, exp(-0.012 * t * t), which keeps 90 % of the light at the orb. Returning the full corrected shader.`;

const EVOLVE_REASONING = `The user wants the same scene in a colder mood. Keep the geometry and the camera, swap the warm amber key light for an icy cyan, cool the sky gradient and push the moon toward blue-white. Everything else already works, so the change is local to the color constants.`;

const SHADER = `mat2 rot(float a) { float c = cos(a); float s = sin(a); return mat2(c, -s, s, c); }

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float seaHeight(vec2 p) {
    float h = 0.0;
    float a = 0.35;
    for (int i = 0; i < 4; i++) {
        h += a * noise(p + iTime * 0.35 * float(i + 1));
        p = rot(0.8) * p * 2.1;
        a *= 0.45;
    }
    return h;
}

vec3 orbCenter() { return vec3(0.0, 0.55 + 0.12 * sin(iTime * 0.7), 0.0); }

float map(vec3 p) {
    float sea = p.y + 0.5 - seaHeight(p.xz * 0.7);
    float orb = length(p - orbCenter()) - 0.45;
    return min(sea, orb);
}

vec3 calcNormal(vec3 p) {
    vec2 e = vec2(0.002, 0.0);
    return normalize(vec3(map(p + e.xyy) - map(p - e.xyy),
                          map(p + e.yxy) - map(p - e.yxy),
                          map(p + e.yyx) - map(p - e.yyx)));
}

vec3 sky(vec3 rd) {
    vec3 col = mix(SKY_LOW, SKY_HIGH, smoothstep(-0.1, 0.6, rd.y));
    vec3 moonDir = normalize(vec3(-0.4, 0.35, -1.0));
    float m = max(dot(rd, moonDir), 0.0);
    col += MOON * (pow(m, 900.0) * 3.0 + pow(m, 12.0) * 0.12);
    return col;
}

vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
    float yaw = iTime * 0.07;
    if (iMouse.z > 0.0) yaw += (iMouse.x / iResolution.x - 0.5) * 3.0;
    vec3 ro = vec3(0.0, 0.6, 5.2);
    ro.xz = rot(yaw) * ro.xz;
    vec3 ta = vec3(0.0, 0.3, 0.0);
    vec3 ww = normalize(ta - ro);
    vec3 uu = normalize(cross(ww, vec3(0.0, 1.0, 0.0)));
    vec3 vv = cross(uu, ww);
    vec3 rd = normalize(uv.x * uu + uv.y * vv + 1.3 * ww);

    float t = 0.0;
    GLOW_DECL
    bool hit = false;
    for (int i = 0; i < 100; i++) {
        vec3 p = ro + rd * t;
        float d = map(p);
        float dOrb = length(p - orbCenter()) - 0.45;
        glow += 0.01 / (0.03 + dOrb * dOrb);
        if (d < 0.001) { hit = true; break; }
        t += d * 0.75;
        if (t > 25.0) break;
    }

    vec3 glowCol = KEY;
    vec3 col = sky(rd);
    if (hit) {
        vec3 p = ro + rd * t;
        vec3 n = calcNormal(p);
        float isOrb = step(length(p - orbCenter()) - 0.45, 0.002);
        vec3 lightPos = orbCenter();
        vec3 l = normalize(lightPos - p);
        float fres = pow(1.0 - max(dot(n, -rd), 0.0), 5.0);
        vec3 refl = sky(reflect(rd, n));
        vec3 seaCol = vec3(0.01, 0.03, 0.06) + refl * (0.25 + 0.75 * fres);
        float dl = length(lightPos - p);
        seaCol += glowCol * max(dot(n, l), 0.0) * 2.2 / (1.0 + dl * dl * 1.5);
        float spec = pow(max(dot(reflect(-l, n), -rd), 0.0), 60.0);
        seaCol += glowCol * spec * 1.5 / (1.0 + dl * dl);
        vec3 orbCol = mix(glowCol * 0.9, vec3(1.0, 0.97, 0.92), fres) * 0.9 + refl * 0.35;
        col = mix(seaCol, orbCol, isOrb);
        col = mix(col, sky(rd), 1.0 - exp(-0.012 * t * t));
    }
    col += glowCol * glow * 0.0035;
    FOG_LINE
    col = aces(col);
    col = pow(col, vec3(0.4545));
    vec2 q = fragCoord / iResolution.xy;
    col *= 0.5 + 0.5 * pow(16.0 * q.x * q.y * (1.0 - q.x) * (1.0 - q.y), 0.2);
    fragColor = vec4(col, 1.0);
}`;

const WARM = {
  SKY_LOW: 'vec3(0.02, 0.02, 0.06)',
  SKY_HIGH: 'vec3(0.10, 0.06, 0.22)',
  MOON: 'vec3(1.0, 0.85, 0.65)',
  KEY: 'vec3(1.0, 0.55, 0.2)',
};
const ICE = {
  SKY_LOW: 'vec3(0.01, 0.03, 0.06)',
  SKY_HIGH: 'vec3(0.04, 0.12, 0.22)',
  MOON: 'vec3(0.75, 0.9, 1.0)',
  KEY: 'vec3(0.3, 0.75, 1.0)',
};

function shader(palette, { broken = false, foggy = false } = {}) {
  let s = SHADER.replace('GLOW_DECL', broken ? 'float glow = glowStart;' : 'float glow = 0.0;').replace(
    'FOG_LINE',
    foggy ? 'col = mix(col, vec3(0.004, 0.004, 0.012), 1.0 - exp(-1.6 * t));' : '',
  );
  s = s.replace(/^[ \t]*\n(?=[ \t]*col = aces)/m, '');
  for (const [k, v] of Object.entries(palette)) s = s.replaceAll(k, v);
  return s;
}

function answer(title, concept, code) {
  return `TITLE: ${title}\nCONCEPT: ${concept}\n\`\`\`glsl\n${code}\n\`\`\``;
}

export async function* mockStream(messages, effort, signal) {
  const last = messages.at(-1)?.content ?? '';
  const repairing = /failed to compile/i.test(last);
  const checking = /check failed/i.test(last);
  const evolving = /evolve the current scene/i.test(last);
  const wasIce = messages.some((m) => m.role === 'assistant' && m.content.includes(ICE.KEY));
  const CONCEPT = 'Une sphère incandescente flotte au-dessus d\'une mer en champ de distance, éclairée en atténuation quadratique avec halo volumétrique.';

  let reasoning = REASONING;
  let content;
  if (repairing) {
    reasoning = REPAIR_REASONING;
    content = answer(wasIce ? 'Orbe de glace' : 'Orbe sur la mer nocturne', CONCEPT, shader(wasIce ? ICE : WARM, { foggy: true }));
  } else if (checking) {
    reasoning = CHECK_REASONING;
    content = answer(wasIce ? 'Orbe de glace' : 'Orbe sur la mer nocturne', CONCEPT, shader(wasIce ? ICE : WARM));
  } else if (evolving) {
    reasoning = EVOLVE_REASONING;
    content = answer(
      'Orbe de glace',
      'La même mer nocturne passée en lumière glaciale : clé cyan, ciel refroidi et lune bleutée.',
      shader(ICE),
    );
  } else {
    content = answer('Orbe sur la mer nocturne', CONCEPT, shader(WARM, { broken: true }));
  }

  yield { type: 'meta', model: 'simulation', provider: 'Simulation locale' };
  await sleep(450, signal);

  let n = 0;
  if (effort !== 'off') {
    for (const p of pieces(reasoning)) {
      yield { type: 'reasoning', text: p };
      n++;
      await sleep(effort === 'medium' ? 6 : 11, signal);
    }
  }
  for (const p of pieces(content)) {
    yield { type: 'content', text: p };
    n++;
    await sleep(7, signal);
  }
  yield { type: 'finish', reason: 'stop' };
  yield { type: 'usage', usage: { prompt_tokens: 1180, completion_tokens: n, total_tokens: 1180 + n } };
}
