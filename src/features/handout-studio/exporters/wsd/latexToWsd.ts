import { parseLatexMathAst, type MathAstNode } from '../../parser/latexMathAst';
import {
  arc,
  bmatrix,
  brace,
  cases,
  chemArrow,
  frac,
  giantOp,
  hat,
  leftSupsub,
  matrix,
  nthroot,
  overline,
  pmatrix,
  sqrt,
  sub,
  sup,
  supsub,
  tilde,
  underline,
  vec,
  vmatrix,
  type WsdPart,
} from './wsdBuilder';

/**
 * 将共享 LaTeX / mhchem Math AST 编译为 EduEditor 原生公式对象序列（WsdPart[]）
 */
export function mathAstToWsdParts(nodes: readonly MathAstNode[]): WsdPart[] {
  const out: WsdPart[] = [];
  for (const node of nodes) {
    switch (node.kind) {
      case 'text':
        if (node.value) out.push(node.value);
        break;
      case 'frac':
        out.push(frac(mathAstToWsdParts(node.num), mathAstToWsdParts(node.den)));
        break;
      case 'root':
        if (node.index && node.index.length > 0) {
          out.push(nthroot(mathAstToWsdParts(node.index), mathAstToWsdParts(node.radicand)));
        } else {
          out.push(sqrt(mathAstToWsdParts(node.radicand)));
        }
        break;
      case 'script': {
        if (node.base && node.base.length > 0) {
          out.push(...mathAstToWsdParts(node.base));
        }
        const supParts = node.sup ? mathAstToWsdParts(node.sup) : null;
        const subParts = node.sub ? mathAstToWsdParts(node.sub) : null;
        if (node.left && supParts && subParts) {
          out.push(leftSupsub(supParts, subParts));
        } else if (supParts && subParts) {
          out.push(supsub(supParts, subParts));
        } else if (supParts) {
          out.push(sup(supParts));
        } else if (subParts) {
          out.push(sub(subParts));
        }
        break;
      }
      case 'brace': {
        const bodyParts = mathAstToWsdParts(node.body);
        if (!node.left && !node.right) {
          out.push(...bodyParts);
        } else {
          out.push(brace(bodyParts, node.left, node.right));
        }
        break;
      }
      case 'matrix': {
        const rowsParts = node.rows.map((row) => row.map((cell) => mathAstToWsdParts(cell)));
        if (rowsParts.length === 0) break;
        if (node.delim === '(') {
          out.push(pmatrix(rowsParts));
        } else if (node.delim === '[') {
          out.push(bmatrix(rowsParts));
        } else if (node.delim === '|') {
          out.push(vmatrix(rowsParts));
        } else if (node.delim === '{') {
          const lines = rowsParts.map((row) =>
            row.reduce<WsdPart[]>((acc, cell, idx) => {
              if (idx > 0) acc.push('，');
              acc.push(...cell);
              return acc;
            }, []),
          );
          out.push(cases(lines));
        } else {
          const cols = Math.max(1, ...rowsParts.map((r) => r.length));
          const flat = rowsParts.flatMap((r) => Array.from({ length: cols }, (_, i) => r[i] ?? ''));
          out.push(matrix(rowsParts.length, cols, flat));
        }
        break;
      }
      case 'accent': {
        const body = mathAstToWsdParts(node.body);
        switch (node.accent) {
          case 'vec': out.push(vec(body, 0x4011)); break;
          case 'leftvec': out.push(vec(body, 0x4110)); break;
          case 'bothvec': out.push(vec(body, 0x4111)); break;
          case 'overline': out.push(overline(body)); break;
          case 'underline': out.push(underline(body)); break;
          case 'hat': out.push(hat(body)); break;
          case 'tilde': out.push(tilde(body)); break;
          case 'arc': out.push(arc(body)); break;
        }
        break;
      }
      case 'giant':
        out.push(
          giantOp(
            node.op,
            node.lower ? mathAstToWsdParts(node.lower) : undefined,
            node.upper ? mathAstToWsdParts(node.upper) : undefined,
          ),
        );
        break;
      case 'arrow':
        out.push(
          chemArrow(
            node.above ? mathAstToWsdParts(node.above) : '',
            node.below ? mathAstToWsdParts(node.below) : undefined,
            node.arrow,
          ),
        );
        break;
      case 'unsupported':
        out.push(node.raw);
        break;
    }
  }
  return out;
}

export function latexToWsdParts(latex: string): WsdPart[] {
  if (!latex.trim()) return [];
  const ast = parseLatexMathAst(latex);
  return mathAstToWsdParts(ast);
}
