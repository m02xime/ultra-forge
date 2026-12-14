// Correction locale de l'erreur de compilation la plus fréquente des shaders générés :
// un nombre entier écrit là où GLSL ES 3.00 attend un décimal (« float x = 0; »,
// « pow(x, 2) », « t * 2 »). Corriger ici prend quelques millisecondes, contre plusieurs
// minutes pour un aller-retour avec le modèle. La correction n'est gardée que si le
// shader compile ensuite entièrement ; sinon, c'est le modèle qui répare.

import { errorLines } from './shaders.js';

// Messages du compilateur (ANGLE) qui signalent un mélange entier / décimal.
const INT_FLOAT = [
  /cannot convert from '(?:const )?(?:(?:high|medium|low)p )?int' to/i,
  /wrong operand types.*\bint\b/i,
  /no matching overloaded function found/i,
  /function return is not matching type/i,
];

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

// compile(code) -> { ok, log, ... }. Renvoie { code, result, count } si la correction
// aboutit à un shader qui compile, sinon null.
export function autoFixIntLiterals(code, log, compile) {
  let current = code;
  let currentLog = log;
  let total = 0;
  for (let round = 0; round < 3; round++) {
    const lines = current.split('\n');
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
    if (result.ok) return { code: current, result, count: total };
    currentLog = result.log;
  }
  return null;
}
