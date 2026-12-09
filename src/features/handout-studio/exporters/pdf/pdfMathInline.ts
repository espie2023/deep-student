import type { Content } from 'pdfmake/interfaces';
import { parseLatexMathAst, type BraceDelim, type ChemArrowKind, type MathAstNode } from '../../parser/latexMathAst';

const SIMPLE_DELIM_SET = new Set<BraceDelim>(['', '(', ')', '[', ']', '{', '}', '|']);

const ARROW_GLYPH_MAP: Partial<Record<ChemArrowKind, string>> = {
  eq: '=',
  '->': ' → ',
  '<-': ' ← ',
  '<=>': ' ⇌ ',
  '<->': ' ↔ ',
  '=>': ' ⇒ ',
};

// NotoSansSC-Regular.ttf 中缺失的少数特殊数学字形，命中时自动走 KaTeX 渲染避免出现缺字方框
const MISSING_NOTO_GLYPHS = new Set([
  0x03d1, 0x03d6, 0x03f1, // ϑ ϖ ϱ
  0x2111, 0x2118, 0x211c, 0x21a6, // ℑ ℘ ℜ ↦
  0x2216, 0x2217, 0x2218, 0x2221, 0x223c, 0x227a, 0x227b, 0x22c6, 0x22ee, 0x22f1, // ∖ ∗ ∘ ∡ ∼ ≺ ≻ ⋆ ⋮ ⋱
]);

function isDegreeSup(sup: readonly MathAstNode[] | undefined): boolean {
  return Boolean(sup && sup.length === 1 && sup[0].kind === 'text' && (sup[0].value === '∘' || sup[0].value === '°'));
}

function isSafeNotoMathChar(cp: number): boolean {
  if (MISSING_NOTO_GLYPHS.has(cp)) return false;
  if (cp >= 0x20 && cp <= 0x7e) return true; // Basic ASCII
  if (cp === 0x00a0 || cp === 0x00b0 || cp === 0x00b1 || cp === 0x00b7 || cp === 0x00d7 || cp === 0x00f7) return true;
  if (cp >= 0x0370 && cp <= 0x03ff) return true; // Greek letters
  if (cp === 0x2013 || cp === 0x2014 || cp === 0x2018 || cp === 0x2019 || cp === 0x201c || cp === 0x201d) return true;
  if (cp === 0x2026 || cp === 0x2032 || cp === 0x2033) return true; // … ′ ″
  if (cp === 0x2103) return true; // ℃
  if (cp >= 0x2190 && cp <= 0x21ff) return true; // Arrows
  if (cp >= 0x2200 && cp <= 0x22ff) return true; // Math operators (≤ ≥ ≠ ≈ ∞ √ ∠ ⊥ ∥ ∈ ⊂ ∪ ∩ …)
  if (cp === 0x25b3 || cp === 0x25b2 || cp === 0x25cb || cp === 0x25a1) return true; // △ ▲ ○ □
  if (cp >= 0x3000 && cp <= 0x303f) return true; // CJK punctuation
  if (cp >= 0x4e00 && cp <= 0x9fff) return true; // CJK unified ideographs
  if (cp >= 0xff00 && cp <= 0xffef) return true; // Fullwidth forms
  return false;
}

function isSimpleNodeList(nodes: readonly MathAstNode[], inScript: boolean): boolean {
  for (const node of nodes) {
    if (node.kind === 'text') {
      if (node.value.includes('\\')) return false;
      for (const ch of node.value) {
        const cp = ch.codePointAt(0);
        if (cp === undefined || !isSafeNotoMathChar(cp)) return false;
      }
      continue;
    }

    if (node.kind === 'brace') {
      if (!SIMPLE_DELIM_SET.has(node.left) || !SIMPLE_DELIM_SET.has(node.right)) return false;
      if (!isSimpleNodeList(node.body, inScript)) return false;
      continue;
    }

    if (node.kind === 'script') {
      // 嵌套上下标、左侧上下标（同位素）、同基同时带上下标均交由 KaTeX 渲染以保证专业排版
      if (inScript || node.left) return false;
      if (node.sup && node.sub) return false;
      if (node.base && !isSimpleNodeList(node.base, false)) return false;
      if (node.sup && !isDegreeSup(node.sup) && !isSimpleNodeList(node.sup, true)) return false;
      if (node.sub && !isSimpleNodeList(node.sub, true)) return false;
      continue;
    }

    if (node.kind === 'arrow') {
      if ((node.above && node.above.length > 0) || (node.below && node.below.length > 0)) return false;
      if (!ARROW_GLYPH_MAP[node.arrow]) return false;
      continue;
    }

    // frac / root / matrix / accent / giant / unsupported -> 交由 KaTeX 高清图渲染
    return false;
  }
  return true;
}

/**
 * 判断该公式是否适合直接用 pdfmake 原生行内矢量文字 + sup/sub 渲染。
 * - 行间大公式（display=true）始终使用 KaTeX 渲染；
 * - 含分式、根式、积分、矩阵、向量箭头、带条件化学箭头、复合上下标的公式交由 KaTeX 批量渲染；
 * - 常规行内变量、希腊字母、关系符号、单层上下标（如 $x^2 + y_1 = 1$、$\angle ABC = 90^\circ$）
 *   直接以原生矢量字体行内排布，既避免断行，又将 70%~85% 公式的渲染耗时降至 ~0ms。
 */
export function canRenderMathInlineInPdf(latex: string, display: boolean): boolean {
  if (display) return false;
  const trimmed = latex.trim();
  if (!trimmed || trimmed.length > 120) return false;
  const ast = parseLatexMathAst(trimmed);
  if (ast.length === 0) return false;
  return isSimpleNodeList(ast, false);
}

function emitNodesToPdfRuns(
  nodes: readonly MathAstNode[],
  out: Content[],
  opts: { color?: string; bold?: boolean; script?: 'sup' | 'sub' },
): void {
  const pushText = (text: string, italic?: boolean) => {
    if (!text) return;
    const run: Record<string, unknown> = { text };
    if (opts.bold) run.bold = true;
    if (italic) run.italics = true;
    if (opts.color) run.color = opts.color;
    if (opts.script === 'sup') run.sup = true;
    if (opts.script === 'sub') run.sub = true;
    out.push(run as unknown as Content);
  };

  for (const node of nodes) {
    if (node.kind === 'text') {
      const useItalic = !node.upright && /^[A-Za-z]+$/.test(node.value);
      pushText(node.value, useItalic);
    } else if (node.kind === 'brace') {
      if (node.left) pushText(node.left, false);
      emitNodesToPdfRuns(node.body, out, opts);
      if (node.right) pushText(node.right, false);
    } else if (node.kind === 'script') {
      if (node.base) emitNodesToPdfRuns(node.base, out, opts);
      if (isDegreeSup(node.sup)) {
        pushText('°', false);
      } else if (node.sup) {
        emitNodesToPdfRuns(node.sup, out, { ...opts, script: 'sup' });
      }
      if (node.sub) emitNodesToPdfRuns(node.sub, out, { ...opts, script: 'sub' });
    } else if (node.kind === 'arrow') {
      pushText(ARROW_GLYPH_MAP[node.arrow] ?? ' → ', false);
    }
  }
}

export function renderInlineMathToPdfRuns(
  latex: string,
  defaultColor?: string,
  forceBold?: boolean,
): Content[] | null {
  if (!canRenderMathInlineInPdf(latex, false)) return null;
  const ast = parseLatexMathAst(latex.trim());
  const out: Content[] = [];
  emitNodesToPdfRuns(ast, out, { color: defaultColor, bold: forceBold });
  return out.length > 0 ? out : null;
}
