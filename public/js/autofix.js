// Correction locale des deux erreurs de compilation les plus fréquentes des shaders générés :
// - un nombre entier écrit là où GLSL ES 3.00 attend un décimal (« float x = 0; »,
//   « pow(x, 2) », « t * 2 ») ;
// - une variable qui porte le nom d'une fonction de base (« float floor = p.y + 1.0; »
//   puis « floor(x) » plus loin), piège fréquent dans les cavernes et les salles.
// Corriger ici prend quelques millisecondes, contre plusieurs minutes pour un aller-retour
// avec le modèle. La correction n'est gardée que si le shader compile ensuite entièrement ;
// sinon, c'est le modèle qui répare.

import { errorLines } from './shaders.js';

// Messages du compilateur (ANGLE) qui signalent un mélange entier / décimal.
const INT_FLOAT = [
  /cannot convert from '(?:const )?(?:(?:high|medium|low)p )?int' to/i,
  /wrong operand types.*\bint\b/i,
  /no matching overloaded function found/i,
  /function return is not matching type/i,
];

// Messages qui signalent un entier signé mêlé à un entier non signé (hachages en uint).
const INT_UINT = [
  /cannot convert from '(?:const )?(?:(?:high|medium|low)p )?int' to '(?:in )?(?:(?:high|medium|low)p )?uint'/i,
  /wrong operand types.*\buint\b.*\bint\b|wrong operand types.*\bint\b.*\buint\b/i,
];

// Sur une ligne de calcul en uint : 0x7feb352d -> 0x7feb352du, 1024 -> 1024u (hors crochets).
// Ligne sans le mot uint (« float(h & 0xFF) / 255.0 ») : seulement les constantes hexadécimales et
// celles qui touchent un opérateur binaire (& | ^ << >>), les autres entiers restent tels quels.
function uintLiterals(line, all = true) {
  let depth = 0;
  let out = '';
  let count = 0;
  const re = /(\[)|(\])|(?<![\w.])(0[xX][0-9a-fA-F]+|\d+)(?![\w.])/g;
  let last = 0;
  let m;
  while ((m = re.exec(line))) {
    out += line.slice(last, m.index);
    last = re.lastIndex;
    if (m[1]) depth++;
    else if (m[2]) depth = Math.max(0, depth - 1);
    const before = line.slice(0, m.index).trimEnd();
    const after = line.slice(re.lastIndex).trimStart();
    const bitwise = /[&|^]$|<<$|>>$/.test(before) || /^[&|^]|^<<|^>>/.test(after) || /^0[xX]/.test(m[3] || '');
    if (m[3] && depth === 0 && (all || bitwise)) {
      out += `${m[3]}u`;
      count++;
    } else {
      out += m[0];
    }
  }
  return { text: out + line.slice(last), count };
}

// Lignes trop risquées à modifier : entiers voulus (boucles, index, opérations binaires).
const RISKY = /\bint\b|\buint\b|ivec|uvec|iFrame|%|<<|>>|[^&]&[^&]|[^|]\|[^|]|^\s*#/;

function floatLiterals(line) {
  // Hors crochets [ ] (index de tableau) : 12 -> 12.0, sans toucher 1.5, 1e3, 0x1F, x2, 2u.
  let depth = 0;
  let out = '';
  let count = 0;
  const re = /(\[)|(\])|(?<![\w.])(\d+)(?![\w.])/g;
  let last = 0;
  let m;
  while ((m = re.exec(line))) {
    out += line.slice(last, m.index);
    last = re.lastIndex;
    if (m[1]) depth++;
    else if (m[2]) depth = Math.max(0, depth - 1);
    if (m[3] && depth === 0) {
      out += `${m[3]}.0`;
      count++;
    } else {
      out += m[0];
    }
  }
  return { text: out + line.slice(last), count };
}

// Fonctions de base que le modèle prend parfois comme nom de variable.
const BUILTINS = new Set(('floor ceil step mix length distance fract mod sign min max clamp dot cross ' +
  'normalize reflect refract smoothstep exp exp2 log log2 pow sqrt abs round trunc sin cos tan ' +
  'asin acos atan radians degrees inverse transpose determinant outerProduct').split(' '));

// « 'floor' : function name expected » : renomme la variable (toutes ses occurrences qui ne
// sont pas des appels), les appels à la fonction de base restent intacts.
function renameShadowedBuiltins(code, log) {
  const renamed = [];
  let out = code;
  for (const m of String(log).matchAll(/'(\w+)'\s*:\s*function name expected/gi)) {
    const name = m[1];
    if (!BUILTINS.has(name) || renamed.includes(name)) continue;
    const use = new RegExp(`(?<![\\w.])${name}\\b(?!\\s*\\()`, 'g');
    if (!use.test(out)) continue;
    let fresh = `${name}V`;
    while (new RegExp(`\\b${fresh}\\b`).test(out)) fresh += 'V';
    out = out.replace(use, fresh);
    renamed.push(name);
  }
  return { code: out, renamed };
}

// « float a[3] = {1.0, 2.0, 3.0}; » (syntaxe C, refusée par GLSL ES 3.00)
// -> « float a[3] = float[3](1.0, 2.0, 3.0); ». Seulement sur une ligne, et seulement si le
// compilateur signale une erreur de syntaxe sur « { » à cette ligne.
function arrayInitializers(code, log) {
  const lines = code.split('\n');
  let count = 0;
  for (const raw of String(log).split('\n')) {
    if (!/'\{'\s*:\s*syntax error/i.test(raw)) continue;
    for (const n of errorLines(raw)) {
      if (n < 1 || n > lines.length) continue;
      const m = lines[n - 1].match(/^(\s*(?:const\s+)?)(\w+)\s+(\w+)\s*\[\s*(\d*)\s*\]\s*=\s*\{([^{}]*)\}\s*;(.*)$/);
      if (!m) continue;
      const [, lead, type, name, size, items, rest] = m;
      const len = size || String(items.split(',').filter((x) => x.trim()).length);
      lines[n - 1] = `${lead}${type} ${name}[${len}] = ${type}[${len}](${items.trim()});${rest}`;
      count++;
    }
  }
  return { code: lines.join('\n'), count };
}

// compile(code) -> { ok, log, ... }. Renvoie { code, result, count, uints, arrays, renamed } si la
// correction aboutit à un shader qui compile, sinon null. count : entiers passés en décimaux ;
// uints : entiers passés en non signés ; arrays : tableaux réécrits ; renamed : variables renommées.
export function autoFix(code, log, compile) {
  let current = code;
  let currentLog = log;
  let total = 0;
  let uints = 0;
  let arrays = 0;
  const renamed = [];
  const done = (result) => ({ code: current, result, count: total, uints, arrays, renamed });
  for (let round = 0; round < 5; round++) {
    const arrayFix = arrayInitializers(current, currentLog);
    if (arrayFix.count) {
      arrays += arrayFix.count;
      current = arrayFix.code;
      const result = compile(current);
      if (result.ok) return done(result);
      currentLog = result.log;
      continue;
    }
    const shadow = renameShadowedBuiltins(current, currentLog);
    if (shadow.renamed.length) {
      renamed.push(...shadow.renamed);
      current = shadow.code;
      const result = compile(current);
      if (result.ok) return done(result);
      currentLog = result.log;
      continue;
    }
    const lines = current.split('\n');
    // Entiers non signés : suffixe u sur les lignes signalées qui manipulent des uint.
    const uintTargets = new Set();
    for (const raw of String(currentLog).split('\n')) {
      if (!INT_UINT.some((re) => re.test(raw))) continue;
      for (const n of errorLines(raw)) if (n >= 1 && n <= lines.length) uintTargets.add(n);
    }
    if (uintTargets.size) {
      let changedU = 0;
      for (const n of uintTargets) {
        const { text, count } = uintLiterals(lines[n - 1], /\buint\b|\buvec/.test(lines[n - 1]));
        if (count) {
          lines[n - 1] = text;
          changedU += count;
        }
      }
      if (changedU) {
        uints += changedU;
        current = lines.join('\n');
        const result = compile(current);
        if (result.ok) return done(result);
        currentLog = result.log;
        continue;
      }
    }
    const targets = new Set();
    for (const raw of String(currentLog).split('\n')) {
      if (!INT_FLOAT.some((re) => re.test(raw))) continue;
      for (const n of errorLines(raw)) if (n >= 1 && n <= lines.length) targets.add(n);
    }
    if (!targets.size) return null;
    let changed = 0;
    for (const n of targets) {
      if (RISKY.test(lines[n - 1])) continue;
      const { text, count } = floatLiterals(lines[n - 1]);
      if (count) {
        lines[n - 1] = text;
        changed += count;
      }
    }
    if (!changed) return null;
    total += changed;
    current = lines.join('\n');
    const result = compile(current);
    if (result.ok) return done(result);
    currentLog = result.log;
  }
  return null;
}
