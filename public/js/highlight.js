// Coloration syntaxique GLSL minimale, assez rapide pour être relancée à chaque image du flux.

const KEYWORDS = new Set(
  'const uniform in out inout void bool int uint float vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 mat2 mat3 mat4 mat2x2 mat3x3 mat4x4 struct return if else for while do break continue discard true false highp mediump lowp precision'.split(' '),
);
const BUILTINS = new Set(
  'sin cos tan asin acos atan sinh cosh tanh pow exp log exp2 log2 sqrt inversesqrt abs sign floor ceil round trunc fract mod modf min max clamp mix step smoothstep length distance dot cross normalize reflect refract faceforward transpose inverse determinant radians degrees isnan isinf texture dFdx dFdy fwidth'.split(' '),
);
const INPUTS = /^i(Resolution|Time|TimeDelta|Frame|Mouse|Date)$/;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(^[ \t]*#[^\n]*)|(\b\d+\.\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|\b\d+(?:[eE][-+]?\d+)?[uU]?\b)|([A-Za-z_]\w*)(?=\s*\()|([A-Za-z_]\w*)|([^\w\s])/gm;

export function highlightGLSL(code) {
  return code.replace(TOKEN, (m, comment, pre, num, call, ident, punct) => {
    if (comment) return `<span class="t-com">${esc(comment)}</span>`;
    if (pre) return `<span class="t-pre">${esc(pre)}</span>`;
    if (num) return `<span class="t-num">${num}</span>`;
    if (call) {
      if (KEYWORDS.has(call)) return `<span class="t-kw">${call}</span>`;
      if (BUILTINS.has(call)) return `<span class="t-fn">${call}</span>`;
      return `<span class="t-call">${call}</span>`;
    }
    if (ident) {
      if (KEYWORDS.has(ident)) return `<span class="t-kw">${ident}</span>`;
      if (INPUTS.test(ident)) return `<span class="t-in">${ident}</span>`;
      return ident;
    }
    return esc(punct);
  });
}
