import {
  Math as DocxMath,
  MathFraction,
  MathRadical,
  MathRoundBrackets,
  MathRun,
  MathSquareBrackets,
  MathCurlyBrackets,
  MathAngledBrackets,
  MathSubScript,
  MathSuperScript,
  MathSubSuperScript,
  MathSum,
  MathIntegral,
  latexToMath,
  type MathComponent,
} from 'docx/math';
import {
  parseLatexMathAst,
  type MathAstNode,
} from '../../parser/latexMathAst';

function astToOmmlComponents(nodes: readonly MathAstNode[]): MathComponent[] | null {
  const out: MathComponent[] = [];
  for (const node of nodes) {
    switch (node.kind) {
      case 'text':
        if (node.value) {
          out.push(
            node.upright
              ? new MathRun({ text: node.value, style: 'plain' })
              : new MathRun(node.value),
          );
        }
        break;
      case 'frac': {
        const num = astToOmmlComponents(node.num);
        const den = astToOmmlComponents(node.den);
        if (!num || !den) return null;
        out.push(new MathFraction({ numerator: num, denominator: den }));
        break;
      }
      case 'root': {
        const rad = astToOmmlComponents(node.radicand);
        const deg = node.index ? astToOmmlComponents(node.index) : undefined;
        if (!rad || (node.index && !deg)) return null;
        out.push(new MathRadical({ children: rad, degree: deg }));
        break;
      }
      case 'script': {
        const base = node.base ? astToOmmlComponents(node.base) : [new MathRun('')];
        const sup = node.sup ? astToOmmlComponents(node.sup) : null;
        const sub = node.sub ? astToOmmlComponents(node.sub) : null;
        if (!base) return null;
        if (sup && sub) {
          out.push(new MathSubSuperScript({ children: base, subScript: sub, superScript: sup }));
        } else if (sup) {
          out.push(new MathSuperScript({ children: base, superScript: sup }));
        } else if (sub) {
          out.push(new MathSubScript({ children: base, subScript: sub }));
        } else {
          out.push(...base);
        }
        break;
      }
      case 'brace': {
        const body = astToOmmlComponents(node.body);
        if (!body) return null;
        if (node.left === '(' && node.right === ')') out.push(new MathRoundBrackets({ children: body }));
        else if (node.left === '[' && node.right === ']') out.push(new MathSquareBrackets({ children: body }));
        else if (node.left === '{' && node.right === '}') out.push(new MathCurlyBrackets({ children: body }));
        else if (node.left === '<' && node.right === '>') out.push(new MathAngledBrackets({ children: body }));
        else {
          if (node.left) out.push(new MathRun(node.left));
          out.push(...body);
          if (node.right) out.push(new MathRun(node.right));
        }
        break;
      }
      case 'giant': {
        const sub = node.lower ? astToOmmlComponents(node.lower) ?? undefined : undefined;
        const sup = node.upper ? astToOmmlComponents(node.upper) ?? undefined : undefined;
        if (node.op === 'sum') {
          out.push(new MathSum({ children: [new MathRun('')], subScript: sub, superScript: sup }));
        } else if (node.op === 'int') {
          out.push(new MathIntegral({ children: [new MathRun('')], subScript: sub, superScript: sup }));
        } else {
          return null;
        }
        break;
      }
      case 'arrow': {
        const arrowGlyph: Record<string, string> = {
          eq: ' == ',
          '->': ' → ',
          '<-': ' ← ',
          '<=>': ' ⇌ ',
          '<->': ' ⇄ ',
          '=>': ' ⇒ ',
          '<==>': ' ⇔ ',
        };
        const aboveTxt = node.above ? astToOmmlComponents(node.above) : null;
        const belowTxt = node.below ? astToOmmlComponents(node.below) : null;
        if (!aboveTxt && !belowTxt) {
          out.push(new MathRun({ text: arrowGlyph[node.arrow] ?? ' → ', style: 'plain' }));
        } else {
          // 带上下条件的化学箭头优先尝试 docx/math 原生或退回简洁文本上标
          out.push(new MathRun({ text: ' ', style: 'plain' }));
          if (aboveTxt) out.push(...aboveTxt);
          out.push(new MathRun({ text: arrowGlyph[node.arrow] ?? ' → ', style: 'plain' }));
          if (belowTxt) out.push(...belowTxt);
          out.push(new MathRun({ text: ' ', style: 'plain' }));
        }
        break;
      }
      default:
        return null;
    }
  }
  return out;
}

/**
 * 将 LaTeX / mhchem 公式转换为 Word 原生 OMML `DocxMath` 对象。
 * 1. 优先使用 `docx/math` 内置 `latexToMath`（覆盖分式/根式/矩阵/分段函数/积分/求和/向量/希腊字母等）；
 * 2. 若含 `\ce{...}` 或 `latexToMath` 不支持的命令，尝试通过共享 `latexMathAst` 转为原生 OMML；
 * 3. 若仍属于生僻宏，返回 `null` 由调用方静默降级为 3x 高清 PNG。
 */
export function buildWordOmmlMath(latex: string): DocxMath | null {
  const cleaned = latex.trim();
  if (!cleaned) return null;

  // 若不含 mhchem \ce/\pu，直接优先走 docx/math 官方 OMML 编译器
  if (!/\\(?:ce|pu)\b/.test(cleaned)) {
    try {
      const normalized = cleaned
        .replace(/\\xlongequal\b/g, '\\xrightarrow')
        .replace(/\\bigtriangleup\b/g, '\\triangle');
      const children = latexToMath(normalized);
      if (children.length > 0) {
        return new DocxMath({ children });
      }
    } catch {
      // fall through to AST converter
    }
  }

  try {
    const ast = parseLatexMathAst(cleaned);
    const components = astToOmmlComponents(ast);
    if (components && components.length > 0) {
      return new DocxMath({ children: components });
    }
  } catch {
    // fall through to PNG fallback
  }

  return null;
}
