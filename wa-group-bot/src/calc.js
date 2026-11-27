// Arithmetic answered by code, not by the AI model: a tokenizer and a recursive-descent parser over
// numbers, + - * / % ^ and brackets. Nothing is ever eval'd; anything else in the message means "not a calculation".

export const CALC_MAX_CHARS = 200;
const MAX_DEPTH = 20;
const MAX_ABS = 1e15;

// Words around a calculation that carry no meaning for it ("jirayut berapa 7x8 dong?").
const FILLER = new Set(`jirayut yut berapa berapakah brp hitung hitungin hitungkan itung itungin tolong coba dong ya yah sih deh nih
hasil hasilnya jadinya jadi itu kalau kalo bang bro cuy kak min sama dengan adalah`.split(/\s+/));
const WORD_OPS = {
  x: '*', kali: '*', dikali: '*', bagi: '/', dibagi: '/', tambah: '+', ditambah: '+', plus: '+',
  kurang: '-', dikurang: '-', dikurangi: '-', minus: '-', pangkat: '^', persen: '%', dari: 'of',
};
const SCALES = { rb: 1e3, ribu: 1e3, k: 1e3, jt: 1e6, juta: 1e6, miliar: 1e9, milyar: 1e9 };
const SYMBOL_OPS = { '×': '*', '÷': '/', ':': '/', '−': '-', '–': '-' };

/** "150.000" -> 150000, "2,5" -> 2.5, "1,000,000" -> 1000000, "1.5" -> 1.5; null when malformed. */
export function parseNumber(raw) {
  let s = raw;
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(s)) s = s.replace(',', '.');
  else if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  // "0812": a phone number or a code, not a quantity.
  if (/^0\d/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function tokenize(text) {
  const tokens = [];
  let asked = false;
  const re = /\s+|(\d[\d.,]*\d|\d)|(\*\*|[-+*/%^()×÷:−–])|(\p{L}+)|([=?!.,]+)|(@\d+)|(.)/gu;
  for (const m of text.matchAll(re)) {
    const [, num, sym, word, punct, mention, other] = m;
    if (num) {
      const value = parseNumber(num);
      if (value == null) return null;
      tokens.push({ type: 'num', value });
    } else if (sym) {
      const op = sym === '**' ? '^' : SYMBOL_OPS[sym] ?? sym;
      tokens.push({ type: op === '(' || op === ')' ? op : 'op', op });
    } else if (word) {
      const w = word.toLowerCase();
      const prev = tokens[tokens.length - 1];
      if (SCALES[w] && prev?.type === 'num' && !prev.scaled) {
        prev.value *= SCALES[w];
        prev.scaled = true;
      } else if (WORD_OPS[w]) tokens.push({ type: 'op', op: WORD_OPS[w] });
      else if (FILLER.has(w)) asked = true;
      else return null;
    } else if (punct) {
      if (punct.includes('=') || punct.includes('?')) asked = true;
    } else if (other) return null;
    else if (mention) asked = true;
  }
  return { tokens, asked };
}

/** 56 -> "56", 1234567.5 -> "1.234.567,5" (Indonesian separators). */
export function formatNumber(n) {
  const v = Number(n.toPrecision(12));
  if (v !== 0 && (Math.abs(v) >= MAX_ABS || Math.abs(v) < 1e-9)) return v.toExponential(6).replace('.', ',');
  const [int, frac = ''] = Math.abs(v).toFixed(10).split('.');
  const decimals = frac.replace(/0+$/, '');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0 ? '-' : ''}${grouped}${decimals ? `,${decimals}` : ''}`;
}

const SIGN = { '*': '×', '/': '÷', '+': '+', '-': '−', '^': '^', '%': 'mod', of: 'dari' };
const show = (x) => (x.pct ? `${formatNumber(x.v * 100)}%` : formatNumber(x.v));

class CalcError extends Error {}

function evaluate(tokens) {
  let i = 0;
  let depth = 0;
  const steps = [];
  const peek = () => tokens[i];
  const isOp = (...ops) => peek()?.type === 'op' && ops.includes(peek().op);
  const startsOperand = (t) => t && (t.type === 'num' || t.type === '(');

  function apply(op, a, b) {
    let v;
    let right = b;
    if (op === '+' || op === '-') {
      // "150000 + 10%": the percentage is taken of the left side, like on a pocket calculator.
      if (b.pct && !a.pct) right = { v: a.v * b.v };
      v = op === '+' ? a.v + right.v : a.v - right.v;
    } else if (op === '*' || op === 'of') v = a.v * b.v;
    else if (op === '/' || op === '%') {
      if (b.v === 0) throw new CalcError('zero');
      v = op === '/' ? a.v / b.v : a.v % b.v;
    } else v = a.v ** b.v;
    if (!Number.isFinite(v) || Math.abs(v) >= MAX_ABS) throw new CalcError('big');
    const out = { v };
    steps.push(`${show(a)} ${SIGN[op]} ${show(b)} = ${show(out)}`);
    return out;
  }

  function primary() {
    const t = peek();
    if (t?.type === 'num') {
      i += 1;
      return { v: t.value };
    }
    if (t?.type === '(') {
      if ((depth += 1) > MAX_DEPTH) throw new CalcError('syntax');
      i += 1;
      const inner = expr();
      if (peek()?.type !== ')') throw new CalcError('syntax');
      i += 1;
      depth -= 1;
      return { v: inner.v };
    }
    throw new CalcError('syntax');
  }
  function postfix() {
    let x = primary();
    // "20%" is a percentage; "10 % 3" (an operand follows) is the remainder of a division.
    while (isOp('%') && !startsOperand(tokens[i + 1])) {
      i += 1;
      x = { v: x.v / 100, pct: true };
    }
    return x;
  }
  function power() {
    const base = postfix();
    if (!isOp('^')) return base;
    i += 1;
    return apply('^', base, unary());
  }
  function unary() {
    if (isOp('-')) {
      i += 1;
      const x = unary();
      return { ...x, v: -x.v };
    }
    if (isOp('+')) {
      i += 1;
      return unary();
    }
    return power();
  }
  function term() {
    let left = unary();
    while (isOp('*', '/', '%', 'of')) {
      const { op } = tokens[i];
      if (op === 'of' && !left.pct) throw new CalcError('syntax');
      i += 1;
      left = apply(op, left, unary());
    }
    return left;
  }
  function expr() {
    let left = term();
    while (isOp('+', '-')) {
      const { op } = tokens[i];
      i += 1;
      left = apply(op, left, term());
    }
    return left;
  }

  const result = expr();
  if (i !== tokens.length) throw new CalcError('syntax');
  return { result, steps };
}

function pretty(tokens) {
  let out = '';
  tokens.forEach((t, idx) => {
    const prev = tokens[idx - 1];
    if (t.type === 'num') out += formatNumber(t.value);
    else if (t.type === '(' || t.type === ')') out += t.type;
    else if (t.op === '%' && !(tokens[idx + 1]?.type === 'num' || tokens[idx + 1]?.type === '(')) out += '%';
    else if (t.op === '^') out += '^';
    else if (t.op === '-' && (!prev || prev.type === 'op' || prev.type === '(')) out += '−';
    else out += ` ${SIGN[t.op]} `;
  });
  return out.replace(/\s+/g, ' ').trim();
}

export const CALC_ZERO_REPLY = 'Nggak bisa dibagi nol, cuy 😅';
export const CALC_BIG_REPLY = 'Angkanya kegedean buat gue hitung, cuy 😅';

/**
 * A message that is a calculation and nothing else ("berapa 25000*3", "20% dari 150000", "(2+3) x 4 = ?")
 * -> { expression, value, reply }; `value` is null when it cannot be computed (division by zero, too large).
 * Anything that is not purely arithmetic returns null.
 */
export function parseCalc(text) {
  if (typeof text !== 'string' || text.length > CALC_MAX_CHARS) return null;
  const parsed = tokenize(text);
  if (!parsed) return null;
  const { tokens, asked } = parsed;
  const numbers = tokens.filter((t) => t.type === 'num').length;
  const binaryOps = tokens.filter((t) => t.type === 'op').length;
  if (!numbers || !binaryOps) return null;
  if (!asked) {
    const bare = text.trim();
    // Not sums without being asked: "12:30", "24/7", "10/10", "24/11/2026", "17-8-1945", "0-0".
    if (/^\d{1,2}:\d{2}$/.test(bare) || /^\d+\s*[/-]\s*\d+(?:\s*[/-]\s*\d+)?$/.test(bare)) return null;
  }
  const expression = pretty(tokens);
  try {
    const { result, steps } = evaluate(tokens);
    if (!steps.length) return null;
    const answer = `${expression} = *${show(result)}*`;
    const reply = steps.length > 1 ? `${answer}\nCaranya:\n${steps.map((s) => `• ${s}`).join('\n')}` : answer;
    return { expression, value: Number(result.v.toPrecision(12)), reply };
  } catch (err) {
    if (!(err instanceof CalcError) || err.message === 'syntax') return null;
    return { expression, value: null, reply: err.message === 'zero' ? CALC_ZERO_REPLY : CALC_BIG_REPLY };
  }
}
