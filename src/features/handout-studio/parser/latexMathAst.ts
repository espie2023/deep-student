/**
 * 共享 LaTeX / mhchem 数理化公式 AST 解析器
 * 同时驱动：
 * - Word (.docx) 原生 OMML 公式生成
 * - EduEditor (.wsd) 原生公式对象（esTmplFrac/Root/Script/Brace/Matrix/Vector/Giant/Arrow）生成
 */

export type BraceDelim =
  | ''
  | '('
  | ')'
  | '['
  | ']'
  | '{'
  | '}'
  | '|'
  | '||'
  | '<'
  | '>'
  | 'ceil'
  | 'floor';

export type AccentKind =
  | 'vec'
  | 'leftvec'
  | 'bothvec'
  | 'overline'
  | 'underline'
  | 'hat'
  | 'tilde'
  | 'arc';

export type GiantOpKind =
  | 'sum'
  | 'prod'
  | 'cup'
  | 'cap'
  | 'int'
  | 'iint'
  | 'iiint'
  | 'oint'
  | 'oiint';

export type ChemArrowKind =
  | 'eq'
  | '->'
  | '<-'
  | '<=>'
  | '<->'
  | '=>'
  | '<==>';

export type MathAstNode =
  | { kind: 'text'; value: string; upright?: boolean }
  | { kind: 'frac'; num: MathAstNode[]; den: MathAstNode[] }
  | { kind: 'root'; index?: MathAstNode[]; radicand: MathAstNode[] }
  | {
      kind: 'script';
      base?: MathAstNode[];
      sup?: MathAstNode[];
      sub?: MathAstNode[];
      left?: boolean;
    }
  | { kind: 'brace'; left: BraceDelim; right: BraceDelim; body: MathAstNode[] }
  | { kind: 'matrix'; delim: '(' | '[' | '|' | '{' | ''; rows: MathAstNode[][][] }
  | { kind: 'accent'; accent: AccentKind; body: MathAstNode[] }
  | { kind: 'giant'; op: GiantOpKind; lower?: MathAstNode[]; upper?: MathAstNode[] }
  | { kind: 'arrow'; arrow: ChemArrowKind; above?: MathAstNode[]; below?: MathAstNode[] }
  | { kind: 'unsupported'; raw: string };

export const LATEX_SYMBOL_MAP: Readonly<Record<string, string>> = {
  // 希腊字母
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ',
  rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
  phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  // 运算与关系符号
  pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗', star: '⋆',
  circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
  approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
  ll: '≪', gg: '≫', prec: '≺', succ: '≻',
  // 集合与逻辑
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇',
  cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅', setminus: '∖',
  forall: '∀', exists: '∃', neg: '¬', lnot: '¬', land: '∧', wedge: '∧', lor: '∨', vee: '∨',
  therefore: '∴', because: '∵',
  // 几何与物理化学
  angle: '∠', measuredangle: '∡', triangle: '△', bigtriangleup: '△',
  perp: '⊥', bot: '⊥', parallel: '∥', odot: '⊙',
  degree: '°', celsius: '℃',
  infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ', aleph: 'ℵ',
  Re: 'ℜ', Im: 'ℑ', wp: '℘',
  // 箭头
  to: '→', rightarrow: '→', gets: '←', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⇔',
  uparrow: '↑', downarrow: '↓', mapsto: '↦', rightleftharpoons: '⇌',
  // 省略号与空格
  cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
  quad: '　', qquad: '　　', ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ',
  prime: '′', '%': '%', '&': '&', '#': '#', '_': '_', '{': '{', '}': '}',
};

const NAMED_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
  'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'gcd', 'lcm', 'mod', 'arg', 'deg',
]);

const GIANT_COMMANDS: Record<string, GiantOpKind> = {
  sum: 'sum',
  prod: 'prod',
  bigcup: 'cup',
  bigcap: 'cap',
  int: 'int',
  iint: 'iint',
  iiint: 'iiint',
  oint: 'oint',
  oiint: 'oiint',
};

const BLACKBOARD_MAP: Record<string, string> = {
  R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼',
};

function mapDelimiter(token: string): BraceDelim {
  switch (token) {
    case '.': return '';
    case '(': return '(';
    case ')': return ')';
    case '[': return '[';
    case ']': return ']';
    case '{':
    case '\\{':
    case '\\lbrace': return '{';
    case '}':
    case '\\}':
    case '\\rbrace': return '}';
    case '|':
    case '\\vert':
    case '\\lvert':
    case '\\rvert': return '|';
    case '\\|':
    case '\\Vert':
    case '\\lVert':
    case '\\rVert': return '||';
    case '<':
    case '\\langle': return '<';
    case '>':
    case '\\rangle': return '>';
    case '\\lceil': return 'ceil';
    case '\\rceil': return 'ceil';
    case '\\lfloor': return 'floor';
    case '\\rfloor': return 'floor';
    default: return '';
  }
}

class LatexParser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src.trim();
  }

  private eof(): boolean {
    return this.pos >= this.src.length;
  }

  private peek(): string {
    return this.src[this.pos] ?? '';
  }

  private skipSpaces(): void {
    while (!this.eof() && /\s/.test(this.src[this.pos])) {
      this.pos += 1;
    }
  }

  private readCommandName(): string {
    // expects current char is '\\'
    this.pos += 1;
    if (this.eof()) return '';
    const ch = this.src[this.pos];
    if (!/[A-Za-z]/.test(ch)) {
      this.pos += 1;
      return ch;
    }
    const start = this.pos;
    while (!this.eof() && /[A-Za-z]/.test(this.src[this.pos])) {
      this.pos += 1;
    }
    return this.src.slice(start, this.pos);
  }

  private readBraceRaw(): string {
    this.skipSpaces();
    if (this.peek() !== '{') {
      if (this.eof()) return '';
      if (this.peek() === '\\') {
        const start = this.pos;
        this.readCommandName();
        return this.src.slice(start, this.pos);
      }
      return this.src[this.pos++] ?? '';
    }
    this.pos += 1; // skip '{'
    let depth = 1;
    const start = this.pos;
    while (!this.eof() && depth > 0) {
      const ch = this.src[this.pos];
      if (ch === '\\' && this.pos + 1 < this.src.length) {
        this.pos += 2;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      if (depth > 0) this.pos += 1;
    }
    const content = this.src.slice(start, this.pos);
    if (this.peek() === '}') this.pos += 1;
    return content;
  }

  private readOptionalBracketRaw(): string | null {
    const saved = this.pos;
    this.skipSpaces();
    if (this.peek() !== '[') {
      this.pos = saved;
      return null;
    }
    this.pos += 1;
    let depth = 1;
    const start = this.pos;
    while (!this.eof() && depth > 0) {
      const ch = this.src[this.pos];
      if (ch === '\\' && this.pos + 1 < this.src.length) {
        this.pos += 2;
        continue;
      }
      if (ch === '[') depth += 1;
      else if (ch === ']') depth -= 1;
      if (depth > 0) this.pos += 1;
    }
    const content = this.src.slice(start, this.pos);
    if (this.peek() === ']') this.pos += 1;
    return content;
  }

  private readDelimiterToken(): string {
    this.skipSpaces();
    if (this.eof()) return '.';
    if (this.peek() === '\\') {
      const cmd = this.readCommandName();
      return `\\${cmd}`;
    }
    return this.src[this.pos++] ?? '.';
  }

  private readArgNodes(): MathAstNode[] {
    this.skipSpaces();
    if (this.peek() === '{') {
      const raw = this.readBraceRaw();
      return parseLatexMathAst(raw);
    }
    const atom = this.parseAtom();
    return atom ? [atom] : [];
  }

  public parseSequence(stopAt?: Set<string>): MathAstNode[] {
    const nodes: MathAstNode[] = [];
    while (!this.eof()) {
      this.skipSpaces();
      if (this.eof()) break;

      if (stopAt) {
        if (stopAt.has('}') && this.peek() === '}') break;
        if (stopAt.has('\\right') && this.src.startsWith('\\right', this.pos) && !/[A-Za-z]/.test(this.src[this.pos + 6] ?? '')) {
          break;
        }
      }

      // 处理左侧同位素/核素上下标：{}^{14}_{6}C 或 ^{14}_{6}C（仅当行首或空组 {} 后出现）
      if (this.src.startsWith('{}', this.pos)) {
        const afterEmpty = this.pos + 2;
        const nextChar = this.src.slice(afterEmpty).trimStart()[0];
        if (nextChar === '^' || nextChar === '_') {
          this.pos = afterEmpty;
          const scripts = this.parseTrailingScripts();
          nodes.push({
            kind: 'script',
            left: true,
            sup: scripts.sup,
            sub: scripts.sub,
          });
          continue;
        }
      }

      const atom = this.parseAtom();
      if (!atom) break;

      // 检查是否紧跟上/下标（或巨型运算符上下限）
      const scripts = this.parseTrailingScripts();
      if (scripts.sup || scripts.sub) {
        if (atom.kind === 'giant') {
          atom.upper = scripts.sup ?? atom.upper;
          atom.lower = scripts.sub ?? atom.lower;
          nodes.push(atom);
        } else {
          nodes.push({
            kind: 'script',
            base: [atom],
            sup: scripts.sup,
            sub: scripts.sub,
          });
        }
      } else {
        nodes.push(atom);
      }
    }
    return mergeAdjacentText(nodes);
  }

  private parseTrailingScripts(): { sup?: MathAstNode[]; sub?: MathAstNode[] } {
    let sup: MathAstNode[] | undefined;
    let sub: MathAstNode[] | undefined;
    while (!this.eof()) {
      const saved = this.pos;
      this.skipSpaces();
      const ch = this.peek();
      if (ch === '^' && !sup) {
        this.pos += 1;
        sup = this.readArgNodes();
      } else if (ch === '_' && !sub) {
        this.pos += 1;
        sub = this.readArgNodes();
      } else if (this.src.startsWith('\\limits', this.pos)) {
        this.pos += 7;
      } else if (this.src.startsWith('\\nolimits', this.pos)) {
        this.pos += 9;
      } else {
        this.pos = saved;
        break;
      }
    }
    return { sup, sub };
  }

  private parseAtom(): MathAstNode | null {
    this.skipSpaces();
    if (this.eof()) return null;
    const ch = this.peek();

    if (ch === '{') {
      const inner = this.readBraceRaw();
      const parsed = parseLatexMathAst(inner);
      if (parsed.length === 1) return parsed[0];
      return { kind: 'brace', left: '', right: '', body: parsed };
    }

    if (ch === '}' || ch === '^' || ch === '_') {
      // 孤立上/下标（例如直接在前面已有符号后）
      if (ch === '^' || ch === '_') {
        const scripts = this.parseTrailingScripts();
        return { kind: 'script', sup: scripts.sup, sub: scripts.sub };
      }
      this.pos += 1;
      return null;
    }

    if (ch === '\\') {
      return this.parseCommand();
    }

    // 读取普通字符或连贯文本（注意保留单字符以便正确绑定上/下标，如 x^2）
    this.pos += 1;
    if (ch === '-') return { kind: 'text', value: '−' };
    if (ch === "'") return { kind: 'text', value: '′' };
    return { kind: 'text', value: ch };
  }

  private parseCommand(): MathAstNode | null {
    const startPos = this.pos;
    const cmd = this.readCommandName();
    if (!cmd) return null;

    // 忽略纯样式控制指令
    if (
      cmd === 'displaystyle'
      || cmd === 'textstyle'
      || cmd === 'scriptstyle'
      || cmd === 'big'
      || cmd === 'Big'
      || cmd === 'bigg'
      || cmd === 'Bigg'
      || cmd === 'bigl'
      || cmd === 'bigr'
      || cmd === 'limits'
      || cmd === 'nolimits'
    ) {
      return this.parseAtom();
    }

    // 分式
    if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
      const num = this.readArgNodes();
      const den = this.readArgNodes();
      return { kind: 'frac', num, den };
    }

    // 根式
    if (cmd === 'sqrt') {
      const opt = this.readOptionalBracketRaw();
      const rad = this.readArgNodes();
      return {
        kind: 'root',
        index: opt ? parseLatexMathAst(opt) : undefined,
        radicand: rad,
      };
    }

    // 伸缩括号
    if (cmd === 'left') {
      const leftTok = this.readDelimiterToken();
      const body = this.parseSequence(new Set(['\\right']));
      let rightTok = '.';
      if (this.src.startsWith('\\right', this.pos)) {
        this.pos += 6;
        rightTok = this.readDelimiterToken();
      }
      return {
        kind: 'brace',
        left: mapDelimiter(leftTok),
        right: mapDelimiter(rightTok),
        body,
      };
    }

    // 矩阵 / 分段函数环境
    if (cmd === 'begin') {
      const envName = this.readBraceRaw().trim();
      const endTag = `\\end{${envName}}`;
      const endIdx = this.src.indexOf(endTag, this.pos);
      const bodyRaw = endIdx >= 0 ? this.src.slice(this.pos, endIdx) : this.src.slice(this.pos);
      this.pos = endIdx >= 0 ? endIdx + endTag.length : this.src.length;

      // 跳过 array 的列格式如 {cc}
      let cleanedBody = bodyRaw.trim();
      if (envName === 'array' && cleanedBody.startsWith('{')) {
        const closeBrace = cleanedBody.indexOf('}');
        if (closeBrace > 0) cleanedBody = cleanedBody.slice(closeBrace + 1).trim();
      }

      const delimMap: Record<string, '(' | '[' | '|' | '{' | ''> = {
        pmatrix: '(',
        bmatrix: '[',
        vmatrix: '|',
        Vmatrix: '|',
        cases: '{',
        dcases: '{',
        Bmatrix: '{',
        matrix: '',
        aligned: '',
        align: '',
        array: '',
      };
      const rowStrings = splitMatrixRows(cleanedBody);
      const rows = rowStrings.map((rowStr) =>
        splitMatrixCols(rowStr).map((cellStr) => parseLatexMathAst(cellStr)),
      );
      return {
        kind: 'matrix',
        delim: delimMap[envName] ?? '',
        rows,
      };
    }

    // 向量与顶饰
    if (cmd === 'vec' || cmd === 'overrightarrow') {
      return { kind: 'accent', accent: 'vec', body: this.readArgNodes() };
    }
    if (cmd === 'overleftarrow') {
      return { kind: 'accent', accent: 'leftvec', body: this.readArgNodes() };
    }
    if (cmd === 'overleftrightarrow') {
      return { kind: 'accent', accent: 'bothvec', body: this.readArgNodes() };
    }
    if (cmd === 'overline' || cmd === 'bar') {
      return { kind: 'accent', accent: 'overline', body: this.readArgNodes() };
    }
    if (cmd === 'underline') {
      return { kind: 'accent', accent: 'underline', body: this.readArgNodes() };
    }
    if (cmd === 'hat') {
      return { kind: 'accent', accent: 'hat', body: this.readArgNodes() };
    }
    if (cmd === 'widehat') {
      const body = this.readArgNodes();
      // 常见中学几何 \widehat{AB} 表示弧
      const plain = astToPlainText(body);
      return { kind: 'accent', accent: plain.length >= 2 ? 'arc' : 'hat', body };
    }
    if (cmd === 'tilde' || cmd === 'widetilde') {
      return { kind: 'accent', accent: 'tilde', body: this.readArgNodes() };
    }
    if (cmd === 'overset') {
      const top = this.readBraceRaw().trim();
      const base = this.readArgNodes();
      if (top === '\\frown' || top === '⌢') {
        return { kind: 'accent', accent: 'arc', body: base };
      }
      return { kind: 'accent', accent: 'hat', body: base };
    }

    // 大型运算符
    if (cmd in GIANT_COMMANDS) {
      return { kind: 'giant', op: GIANT_COMMANDS[cmd] };
    }

    // 化学反应 / 推理条件箭头
    if (cmd === 'xrightarrow' || cmd === 'xleftarrow' || cmd === 'xrightleftharpoons' || cmd === 'xlongequal') {
      const belowRaw = this.readOptionalBracketRaw();
      const aboveRaw = this.readBraceRaw();
      const arrowMap: Record<string, ChemArrowKind> = {
        xrightarrow: '->',
        xleftarrow: '<-',
        xrightleftharpoons: '<=>',
        xlongequal: 'eq',
      };
      return {
        kind: 'arrow',
        arrow: arrowMap[cmd],
        above: aboveRaw.trim() ? parseLatexMathAst(aboveRaw) : undefined,
        below: belowRaw?.trim() ? parseLatexMathAst(belowRaw) : undefined,
      };
    }

    // 化学 mhchem \ce{...} 与物理单位 \pu{...}
    if (cmd === 'ce') {
      const raw = this.readBraceRaw();
      const parsed = parseMhchemToAst(raw);
      return parsed.length === 1 ? parsed[0] : { kind: 'brace', left: '', right: '', body: parsed };
    }
    if (cmd === 'pu') {
      const raw = this.readBraceRaw();
      return { kind: 'text', value: raw.replace(/\*/g, '·'), upright: true };
    }

    // 正体文本 / 字体包装
    if (
      cmd === 'text'
      || cmd === 'textrm'
      || cmd === 'mathrm'
      || cmd === 'mathbf'
      || cmd === 'textbf'
      || cmd === 'operatorname'
      || cmd === 'rm'
    ) {
      const raw = this.readBraceRaw();
      return { kind: 'text', value: raw, upright: true };
    }
    if (cmd === 'mathbb') {
      const raw = this.readBraceRaw().trim();
      const mapped = [...raw].map((c) => BLACKBOARD_MAP[c] ?? c).join('');
      return { kind: 'text', value: mapped, upright: true };
    }
    if (cmd === 'mathcal' || cmd === 'mathit' || cmd === 'boldsymbol' || cmd === 'bm') {
      const raw = this.readBraceRaw();
      const inner = parseLatexMathAst(raw);
      return inner.length === 1 ? inner[0] : { kind: 'brace', left: '', right: '', body: inner };
    }
    if (cmd === 'color' || cmd === 'textcolor') {
      this.readBraceRaw(); // skip color name
      if (cmd === 'textcolor') {
        const inner = this.readArgNodes();
        return inner.length === 1 ? inner[0] : { kind: 'brace', left: '', right: '', body: inner };
      }
      return this.parseAtom();
    }

    // 常用函数名
    if (NAMED_FUNCTIONS.has(cmd)) {
      return { kind: 'text', value: cmd, upright: true };
    }

    // 符号表映射
    if (cmd in LATEX_SYMBOL_MAP) {
      return { kind: 'text', value: LATEX_SYMBOL_MAP[cmd] };
    }

    // 未知宏：保留原文以便上层决定降级
    return { kind: 'unsupported', raw: this.src.slice(startPos, this.pos) };
  }
}

function splitMatrixRows(raw: string): string[] {
  const rows: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (depth === 0 && ch === '\\' && raw[i + 1] === '\\') {
      rows.push(current.trim());
      current = '';
      i += 1;
      // 跳过可选行距 [4pt]
      if (raw[i + 1] === '[') {
        const close = raw.indexOf(']', i + 1);
        if (close > 0) i = close;
      }
      continue;
    }
    current += ch;
  }
  if (current.trim()) rows.push(current.trim());
  return rows;
}

function splitMatrixCols(row: string): string[] {
  const cols: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '\\' && i + 1 < row.length) {
      current += ch + row[i + 1];
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (depth === 0 && ch === '&') {
      cols.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cols.push(current.trim());
  return cols;
}

function mergeAdjacentText(nodes: MathAstNode[]): MathAstNode[] {
  const out: MathAstNode[] = [];
  for (const node of nodes) {
    const prev = out[out.length - 1];
    if (node.kind === 'text' && prev && prev.kind === 'text' && Boolean(prev.upright) === Boolean(node.upright)) {
      prev.value += node.value;
    } else {
      out.push(node);
    }
  }
  return out;
}

/**
 * 解析 mhchem `\ce{...}` 化学表达式（支持反应条件箭头、元素下标、离子电荷、气体/沉淀符号）
 */
export function parseMhchemToAst(raw: string): MathAstNode[] {
  const nodes: MathAstNode[] = [];
  const src = raw.trim();
  let i = 0;

  const readBracedOrBracketed = (open: string, close: string): string | null => {
    if (src[i] !== open) return null;
    i += 1;
    let depth = 1;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === open) depth += 1;
      else if (src[i] === close) depth -= 1;
      if (depth > 0) i += 1;
    }
    const val = src.slice(start, i);
    if (src[i] === close) i += 1;
    return val;
  };

  while (i < src.length) {
    // 反应箭头：->, <-, <=>, <->, ==
    const arrowMatch = src.slice(i).match(/^(<=>|<->|->|<-|===|==)/);
    if (arrowMatch) {
      const tok = arrowMatch[1];
      i += tok.length;
      const cond1 = readBracedOrBracketed('[', ']');
      const cond2 = readBracedOrBracketed('[', ']');
      const kindMap: Record<string, ChemArrowKind> = {
        '->': '->',
        '<-': '<-',
        '<=>': '<=>',
        '<->': '<->',
        '==': 'eq',
        '===': 'eq',
      };
      const arrowKind = kindMap[tok] ?? '->';
      if (cond1 !== null || cond2 !== null) {
        nodes.push({
          kind: 'arrow',
          arrow: arrowKind,
          above: cond1 ? parseLatexMathAst(cond1) : undefined,
          below: cond2 ? parseLatexMathAst(cond2) : undefined,
        });
      } else {
        const plainArrow: Record<ChemArrowKind, string> = {
          '->': ' → ',
          '<-': ' ← ',
          '<=>': ' ⇌ ',
          '<->': ' ⇄ ',
          eq: ' == ',
          '=>': ' ⇒ ',
          '<==>': ' ⇔ ',
        };
        nodes.push({ kind: 'text', value: plainArrow[arrowKind], upright: true });
      }
      continue;
    }

    // 气体 ↑ 与沉淀 ↓（前后为空格或行尾）
    if (src[i] === '^' && (i === 0 || /\s/.test(src[i - 1])) && (i + 1 === src.length || /[\s,.;)]/.test(src[i + 1]))) {
      nodes.push({ kind: 'text', value: '↑', upright: true });
      i += 1;
      continue;
    }
    if (src[i] === 'v' && (i > 0 && /\s/.test(src[i - 1])) && (i + 1 === src.length || /[\s,.;)]/.test(src[i + 1]))) {
      nodes.push({ kind: 'text', value: '↓', upright: true });
      i += 1;
      continue;
    }

    // 显式上标 ^{2-} / ^+ / ^2+
    if (src[i] === '^') {
      i += 1;
      let supText = '';
      if (src[i] === '{') {
        supText = readBracedOrBracketed('{', '}') ?? '';
      } else {
        const m = src.slice(i).match(/^[0-9]*[+-]?/);
        supText = m?.[0] ?? '';
        i += supText.length;
      }
      if (supText) {
        const prev = nodes[nodes.length - 1];
        if (prev && prev.kind === 'script' && !prev.sup) {
          prev.sup = [{ kind: 'text', value: supText, upright: true }];
        } else {
          nodes.push({ kind: 'script', sup: [{ kind: 'text', value: supText, upright: true }] });
        }
      }
      continue;
    }

    // 显式下标 _{...}
    if (src[i] === '_') {
      i += 1;
      let subText = '';
      if (src[i] === '{') {
        subText = readBracedOrBracketed('{', '}') ?? '';
      } else {
        const m = src.slice(i).match(/^[0-9A-Za-z]+/);
        subText = m?.[0] ?? '';
        i += subText.length;
      }
      if (subText) {
        nodes.push({ kind: 'script', sub: [{ kind: 'text', value: subText, upright: true }] });
      }
      continue;
    }

    // 化学元素/括号后的自动数字下标（如 H2SO4 中的 2, 4；跳过系数如 2H2O 的前导 2）
    const prevNode = nodes[nodes.length - 1];
    const prevEndsWithAtom =
      prevNode?.kind === 'text' && /[A-Za-z)\]]$/.test(prevNode.value);
    if (prevEndsWithAtom && /[0-9]/.test(src[i])) {
      let numStr = '';
      while (i < src.length && /[0-9]/.test(src[i])) {
        numStr += src[i++];
      }
      nodes.push({ kind: 'script', sub: [{ kind: 'text', value: numStr, upright: true }] });
      continue;
    }

    // 结尾电荷 Fe3+ / SO4^2- / Cl-
    if (prevEndsWithAtom && (src[i] === '+' || src[i] === '-') && (i + 1 === src.length || /[\s,;)]/.test(src[i + 1]))) {
      nodes.push({ kind: 'script', sup: [{ kind: 'text', value: src[i], upright: true }] });
      i += 1;
      continue;
    }

    nodes.push({ kind: 'text', value: src[i++], upright: true });
  }

  return mergeAdjacentText(nodes);
}

export function parseLatexMathAst(latex: string): MathAstNode[] {
  const parser = new LatexParser(latex);
  return parser.parseSequence();
}

export function astHasUnsupportedNode(nodes: readonly MathAstNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === 'unsupported') return true;
    if (node.kind === 'frac' && (astHasUnsupportedNode(node.num) || astHasUnsupportedNode(node.den))) return true;
    if (node.kind === 'root' && ((node.index && astHasUnsupportedNode(node.index)) || astHasUnsupportedNode(node.radicand))) return true;
    if (node.kind === 'script') {
      if ((node.base && astHasUnsupportedNode(node.base)) || (node.sup && astHasUnsupportedNode(node.sup)) || (node.sub && astHasUnsupportedNode(node.sub))) {
        return true;
      }
    }
    if (node.kind === 'brace' && astHasUnsupportedNode(node.body)) return true;
    if (node.kind === 'matrix' && node.rows.some((r) => r.some((c) => astHasUnsupportedNode(c)))) return true;
    if (node.kind === 'accent' && astHasUnsupportedNode(node.body)) return true;
    if (node.kind === 'giant' && ((node.lower && astHasUnsupportedNode(node.lower)) || (node.upper && astHasUnsupportedNode(node.upper)))) return true;
    if (node.kind === 'arrow' && ((node.above && astHasUnsupportedNode(node.above)) || (node.below && astHasUnsupportedNode(node.below)))) return true;
  }
  return false;
}

export function astToPlainText(nodes: readonly MathAstNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'text': return node.value;
        case 'frac': return `(${astToPlainText(node.num)})/(${astToPlainText(node.den)})`;
        case 'root': return node.index ? `${astToPlainText(node.index)}√(${astToPlainText(node.radicand)})` : `√(${astToPlainText(node.radicand)})`;
        case 'script':
          return `${node.base ? astToPlainText(node.base) : ''}${node.sub ? `_${astToPlainText(node.sub)}` : ''}${node.sup ? `^${astToPlainText(node.sup)}` : ''}`;
        case 'brace': return `${node.left}${astToPlainText(node.body)}${node.right}`;
        case 'matrix': return node.rows.map((r) => r.map(astToPlainText).join(', ')).join('; ');
        case 'accent': return astToPlainText(node.body);
        case 'giant': return node.op;
        case 'arrow': return node.arrow;
        case 'unsupported': return node.raw;
      }
    })
    .join('');
}
