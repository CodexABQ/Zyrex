'use strict';
/** A safe calculator: its own parser, no eval. 2+2*3 · (4+5)^2 · sqrt(144) · 15% of 200 · 200+10% · 5! · sin(pi/2) · 17 mod 5 */
const FN = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, ln: Math.log, log: Math.log10, log10: Math.log10, log2: Math.log2, exp: Math.exp,
  floor: Math.floor, ceil: Math.ceil, round: Math.round, trunc: Math.trunc, sign: Math.sign,
  sind: (x) => Math.sin((x * Math.PI) / 180), cosd: (x) => Math.cos((x * Math.PI) / 180), tand: (x) => Math.tan((x * Math.PI) / 180),
  deg: (x) => (x * 180) / Math.PI, rad: (x) => (x * Math.PI) / 180,
  min: Math.min, max: Math.max, pow: Math.pow, hypot: Math.hypot, mod: (a, b) => a % b,
  sum: (...a) => a.reduce((x, y) => x + y, 0), avg: (...a) => a.reduce((x, y) => x + y, 0) / a.length,
  fact: (n) => fact(n),
};
const CONST = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI, phi: (1 + Math.sqrt(5)) / 2 };
function fact(n) { if (!Number.isInteger(n) || n < 0 || n > 170) throw new Error('Factorials work for whole numbers 0 to 170.'); let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }

function tokenize(src) {
  const out = [];
  const re = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)|([a-z_][a-z_0-9]*)|(\*\*|[-+*/^%!(),]))/iy;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) { if (!src.slice(pos).trim()) break; throw new Error(`I did not understand "${src.slice(pos).trim()[0]}".`); }
    pos = re.lastIndex;
    if (m[1] !== undefined) out.push({ t: 'num', v: parseFloat(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'id', v: m[2].toLowerCase() });
    else out.push({ t: 'op', v: m[3] === '**' ? '^' : m[3] });
    if (out.length > 300) throw new Error('That expression is too long.');
  }
  return out;
}

function parse(tokens) {
  let i = 0, depth = 0;
  const peek = () => tokens[i];
  const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
  const isId = (v) => peek() && peek().t === 'id' && peek().v === v;
  const guard = () => { if (++depth > 60) throw new Error('That is nested too deeply.'); };

  function expr() { guard(); let l = term(); while (isOp('+') || isOp('-')) { const op = tokens[i++].v; l = { t: 'bin', op, l, r: term() }; } depth--; return l; }
  function term() {
    let l = unary();
    for (;;) {
      if (isOp('*') || isOp('/')) { const op = tokens[i++].v; l = { t: 'bin', op, l, r: unary() }; }
      else if (isId('mod')) { i++; l = { t: 'bin', op: 'mod', l, r: unary() }; }
      else if (peek() && (isOp('(') || (peek().t === 'id' && peek().v !== 'mod' && peek().v !== 'of'))) l = { t: 'bin', op: '*', l, r: unary() };      // 2(3+4), 2pi
      else return l;
    }
  }
  function unary() { if (isOp('-')) { i++; return { t: 'neg', e: unary() }; } if (isOp('+')) { i++; return unary(); } return power(); }
  function power() { const b = postfix(); if (isOp('^')) { i++; return { t: 'bin', op: '^', l: b, r: unary() }; } return b; }
  function postfix() {
    let e = primary();
    for (;;) { if (isOp('!')) { i++; e = { t: 'fn', name: 'fact', args: [e] }; } else if (isOp('%')) { i++; e = { t: 'pct', e }; } else return e; }
  }
  function primary() {
    const k = tokens[i++];
    if (!k) throw new Error('The expression ends too early.');
    if (k.t === 'num') return { t: 'num', v: k.v };
    if (k.t === 'id') {
      if (isOp('(')) {
        if (!(k.v in FN)) throw new Error(`I do not know the function "${k.v}".`);
        i++;
        const args = [];
        if (!isOp(')')) { args.push(expr()); while (isOp(',')) { i++; args.push(expr()); } }
        if (!isOp(')')) throw new Error('A bracket is not closed.');
        i++;
        return { t: 'fn', name: k.v, args };
      }
      if (k.v in CONST) return { t: 'num', v: CONST[k.v] };
      throw new Error(`I do not know "${k.v}".`);
    }
    if (k.v === '(') { const e = expr(); if (!isOp(')')) throw new Error('A bracket is not closed.'); i++; return e; }
    throw new Error(`Unexpected "${k.v}".`);
  }
  const tree = expr();
  if (i < tokens.length) throw new Error(`Unexpected "${tokens[i].v}".`);
  return tree;
}

function ev(n) {
  switch (n.t) {
    case 'num': return n.v;
    case 'neg': return -ev(n.e);
    case 'pct': return ev(n.e) / 100;
    case 'fn': return FN[n.name](...n.args.map(ev));
    case 'bin': {
      const a = ev(n.l);
      if ((n.op === '+' || n.op === '-') && n.r.t === 'pct') { const p = ev(n.r.e) / 100; return n.op === '+' ? a * (1 + p) : a * (1 - p); }   // 200 + 10% = 220
      const b = ev(n.r);
      switch (n.op) { case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return a / b; case 'mod': return a % b; case '^': return a ** b; default: throw new Error('bad operator'); }
    }
    default: throw new Error('bad expression');
  }
}

function format(x) {
  if (Object.is(x, -0)) x = 0;
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return x.toLocaleString('en-US');
  if (Math.abs(x) >= 1e15 || Math.abs(x) < 1e-6) return Number(x.toPrecision(10)).toExponential().replace('e+', 'e');
  return Number(x.toPrecision(12)).toLocaleString('en-US', { maximumFractionDigits: 10 });
}

function calc(input) {
  let src = String(input || '').trim().replace(/×/g, '*').replace(/÷/g, '/').replace(/,(?=\d{3}(\D|$))/g, '');
  if (!src) return { ok: false, error: 'Type an expression, like 12*(3+4).' };
  if (src.length > 200) return { ok: false, error: 'That expression is too long.' };
  src = src.replace(/(\d+(?:\.\d+)?)\s*%\s*of\s+/gi, '($1/100)*');
  try {
    const v = ev(parse(tokenize(src)));
    if (typeof v !== 'number' || Number.isNaN(v)) return { ok: false, error: 'That does not give a number.' };
    if (!Number.isFinite(v)) return { ok: false, error: /\/\s*0(?!\d)/.test(src) ? 'Cannot divide by zero.' : 'That number is too large.' };
    return { ok: true, value: v, text: format(v) };
  } catch (e) { return { ok: false, error: e.message }; }
}

module.exports = { calc, format };
