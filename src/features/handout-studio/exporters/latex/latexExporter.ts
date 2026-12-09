import JSZip from 'jszip';
import type {
  HandoutBlockIR,
  HandoutDocumentIR,
  HandoutInlineNode,
  ResolvedAssetBundle,
  ResolvedImageAsset,
} from '../../model/types';

const UNICODE_TO_LATEX: Readonly<Record<string, string>> = {
  '±': '$\\pm$',
  '∓': '$\\mp$',
  '×': '$\\times$',
  '÷': '$\\div$',
  '≤': '$\\le$',
  '≥': '$\\ge$',
  '≠': '$\\ne$',
  '≈': '$\\approx$',
  '≡': '$\\equiv$',
  '∝': '$\\propto$',
  '∞': '$\\infty$',
  '∂': '$\\partial$',
  '∇': '$\\nabla$',
  '∈': '$\\in$',
  '∉': '$\\notin$',
  '⊂': '$\\subset$',
  '⊆': '$\\subseteq$',
  '∪': '$\\cup$',
  '∩': '$\\cap$',
  '∅': '$\\emptyset$',
  '∀': '$\\forall$',
  '∃': '$\\exists$',
  '⊥': '$\\perp$',
  '∥': '$\\parallel$',
  '∠': '$\\angle$',
  '△': '$\\triangle$',
  '⊙': '$\\odot$',
  '≅': '$\\cong$',
  '∼': '$\\sim$',
  '→': '$\\rightarrow$',
  '←': '$\\leftarrow$',
  '↔': '$\\leftrightarrow$',
  '⇒': '$\\Rightarrow$',
  '⇔': '$\\Leftrightarrow$',
  '⇌': '$\\rightleftharpoons$',
  '↑': '$\\uparrow$',
  '↓': '$\\downarrow$',
  '℃': '$^\\circ\\mathrm{C}$',
  '°': '$^\\circ$',
  '√': '$\\checkmark$',
  '□': '$\\square$',
  'α': '$\\alpha$',
  'β': '$\\beta$',
  'γ': '$\\gamma$',
  'δ': '$\\delta$',
  'ε': '$\\varepsilon$',
  'θ': '$\\theta$',
  'λ': '$\\lambda$',
  'μ': '$\\mu$',
  'π': '$\\pi$',
  'ρ': '$\\rho$',
  'σ': '$\\sigma$',
  'φ': '$\\varphi$',
  'ω': '$\\omega$',
  'Δ': '$\\Delta$',
  'Ω': '$\\Omega$',
};

export function escapeLatexText(text: string): string {
  let out = '';
  for (const ch of text) {
    if (ch in UNICODE_TO_LATEX) {
      out += UNICODE_TO_LATEX[ch];
      continue;
    }
    switch (ch) {
      case '\\': out += '\\textbackslash{}'; break;
      case '{': out += '\\{'; break;
      case '}': out += '\\}'; break;
      case '$': out += '\\$'; break;
      case '&': out += '\\&'; break;
      case '#': out += '\\#'; break;
      case '%': out += '\\%'; break;
      case '_': out += '\\_'; break;
      case '^': out += '\\textasciicircum{}'; break;
      case '~': out += '\\textasciitilde{}'; break;
      default: out += ch;
    }
  }
  return out;
}

function paperGeometryArg(ir: HandoutDocumentIR): string {
  const { widthMm, heightMm, marginTopMm, marginBottomMm, marginLeftMm, marginRightMm } = ir.pageSetup;
  return `paperwidth=${widthMm}mm,paperheight=${heightMm}mm,top=${marginTopMm}mm,bottom=${marginBottomMm}mm,left=${marginLeftMm}mm,right=${marginRightMm}mm`;
}

export async function exportHandoutToLatex(
  ir: HandoutDocumentIR,
  assets: ResolvedAssetBundle,
): Promise<{ data: Uint8Array; extension: 'tex' | 'zip'; texSource: string }> {
  const imageFiles = new Map<string, { filename: string; bytes: Uint8Array }>();
  let figCounter = 0;

  const registerFigure = (img: ResolvedImageAsset): string => {
    const existing = imageFiles.get(img.key);
    if (existing) return existing.filename;
    figCounter += 1;
    const ext = img.mime === 'image/jpeg' ? 'jpg' : 'png';
    const filename = `images/fig_${String(figCounter).padStart(3, '0')}.${ext}`;
    imageFiles.set(img.key, { filename, bytes: img.bytes });
    return filename;
  };

  const renderInlines = (runs: readonly HandoutInlineNode[]): string => {
    const parts: string[] = [];
    for (const run of runs) {
      if (run.kind === 'text') {
        let content = escapeLatexText(run.text);
        if (run.code) content = `\\texttt{${content}}`;
        if (run.bold) content = `\\textbf{${content}}`;
        if (run.italic) content = `\\textit{${content}}`;
        if (run.underline) content = `\\underline{${content}}`;
        if (run.color) {
          const hex = run.color.replace(/^#/, '').toUpperCase();
          if (/^[0-9A-F]{6}$/.test(hex)) {
            content = `\\textcolor[HTML]{${hex}}{${content}}`;
          }
        }
        parts.push(content);
      } else if (run.kind === 'line_break') {
        parts.push(' \\\\\n');
      } else if (run.kind === 'math') {
        parts.push(run.display ? `\\[${run.latex}\\]` : `\\(${run.latex}\\)`);
      } else if (run.kind === 'choice_box') {
        if (run.showAnswer && run.answer) {
          parts.push(`（\\textcolor{AnsRed}{\\textbf{${escapeLatexText(run.answer)}}}）`);
        } else {
          parts.push('（\\hspace{2.5em}）');
        }
      } else if (run.kind === 'blank_box') {
        if (run.showAnswer && run.answer.trim()) {
          // 若答案含 $...$ 直接保留数学公式
          const ansLatex = run.answer.includes('$') ? run.answer : escapeLatexText(run.answer);
          parts.push(`\\underline{\\hspace{0.8em}\\textcolor{AnsRed}{${ansLatex}}\\hspace{0.8em}}`);
        } else {
          parts.push('\\underline{\\hspace{4em}}');
        }
      } else if (run.kind === 'image') {
        const img = assets.images.get(run.assetKey);
        if (img) {
          const fname = registerFigure(img);
          parts.push(`\\includegraphics[width=0.35\\linewidth]{${fname}}`);
        }
      } else if (run.kind === 'graphic_inline') {
        const g = assets.graphics.get(run.assetKey);
        if (g?.pngAsset) {
          const fname = registerFigure(g.pngAsset);
          parts.push(`\\includegraphics[height=2.2em]{${fname}}`);
        }
      }
    }
    return parts.join('');
  };

  const renderBlocks = (blocks: readonly HandoutBlockIR[]): string[] => {
    const lines: string[] = [];
    for (const block of blocks) {
      if (block.kind === 'heading') {
        if (block.pageBreakBefore) lines.push('\\clearpage');
        if (block.level === 1) {
          lines.push('\\begin{center}');
          lines.push(`  {\\LARGE\\bfseries ${escapeLatexText(block.text)}}\\\\[0.5em]`);
          if (block.subtitle) {
            lines.push(`  {\\small\\color{gray} ${escapeLatexText(block.subtitle)}}\\\\[0.4em]`);
          }
          lines.push('\\end{center}');
          if (ir.options.showToc && ir.tocEntries.length > 0 && block.id === 'doc-title') {
            lines.push(`\\renewcommand{\\contentsname}{${escapeLatexText(ir.options.tocTitle || '目 录')}}`);
            lines.push('\\tableofcontents');
            lines.push('\\vspace{0.8em}');
          }
        } else if (block.level === 2) {
          lines.push(`\\section{${escapeLatexText(block.text)}}`);
        } else if (block.level === 3) {
          lines.push(`\\subsection{${escapeLatexText(block.text)}}`);
        } else {
          lines.push(`\\subsubsection*{${escapeLatexText(block.text)}}`);
        }
      } else if (block.kind === 'paragraph') {
        const txt = renderInlines(block.runs);
        if (block.align === 'center') {
          lines.push(`\\begin{center}\n${txt}\n\\end{center}`);
        } else if (block.align === 'right') {
          lines.push(`\\begin{flushright}\n${txt}\n\\end{flushright}`);
        } else {
          lines.push(txt);
        }
      } else if (block.kind === 'math_block') {
        lines.push(`\\[\n  ${block.latex}\n\\]`);
      } else if (block.kind === 'image_block') {
        const img = assets.images.get(block.assetKey);
        if (img) {
          const fname = registerFigure(img);
          const ratio = Math.min(0.85, Math.max(0.25, (block.maxWidthMm ?? 95) / 165)).toFixed(2);
          lines.push(`\\begin{center}\n  \\includegraphics[width=${ratio}\\linewidth]{${fname}}\n\\end{center}`);
        }
      } else if (block.kind === 'graphic_block') {
        const g = assets.graphics.get(block.assetKey);
        if (g?.pngAsset) {
          const fname = registerFigure(g.pngAsset);
          lines.push(`\\begin{center}\n  \\includegraphics[width=0.72\\linewidth]{${fname}}\n\\end{center}`);
        }
      } else if (block.kind === 'option_grid') {
        if (block.columns === 1) {
          lines.push('\\begin{itemize}[leftmargin=2em,label={},itemsep=0.2em]');
          for (const opt of block.options) {
            lines.push(`  \\item \\textbf{${escapeLatexText(opt.key)}.} ${renderInlines(opt.runs)}`);
          }
          lines.push('\\end{itemize}');
        } else {
          const cols = Math.min(block.columns, Math.max(1, block.options.length));
          const colSpec = Array.from({ length: cols }, () => 'X').join(' ');
          lines.push(`\\begin{tabularx}{\\linewidth}{${colSpec}}`);
          for (let i = 0; i < block.options.length; i += cols) {
            const slice = block.options.slice(i, i + cols);
            const rowCells = Array.from({ length: cols }, (_, c) => {
              const opt = slice[c];
              return opt ? `\\textbf{${escapeLatexText(opt.key)}.} ${renderInlines(opt.runs)}` : '';
            });
            lines.push(`  ${rowCells.join(' & ')} \\\\`);
          }
          lines.push('\\end{tabularx}');
        }
      } else if (block.kind === 'table') {
        const allRows = [...(block.headers.length > 0 ? [block.headers] : []), ...block.rows];
        if (allRows.length === 0) continue;
        const cols = Math.max(1, ...allRows.map((r) => r.length));
        const colSpec = block.borderless
          ? Array.from({ length: cols }, () => 'l').join(' ')
          : `|${Array.from({ length: cols }, () => 'c').join('|')}|`;
        lines.push('\\begin{center}');
        lines.push(`\\begin{tabular}{${colSpec}}`);
        if (!block.borderless) lines.push('\\hline');
        allRows.forEach((row) => {
          const cells = Array.from({ length: cols }, (_, c) => renderInlines(row[c] ?? []));
          lines.push(`  ${cells.join(' & ')} \\\\`);
          if (!block.borderless) lines.push('\\hline');
        });
        lines.push('\\end{tabular}');
        lines.push('\\end{center}');
      } else if (block.kind === 'answer_box') {
        const inner = block.answerBlocks ? renderBlocks(block.answerBlocks).join('\n\n') : '';
        if (block.bordered) {
          lines.push('\\begin{tcolorbox}[colback=white,colframe=black!45,boxrule=0.5pt,arc=2pt]');
          if (inner) {
            lines.push(`\\textcolor{AnsRed}{\\textbf{${escapeLatexText(block.prompt)}}}\\\\[0.3em]`);
            lines.push(inner);
          } else {
            lines.push(`${escapeLatexText(block.prompt)}`);
            lines.push(`\\vspace{${Math.max(2, block.blankLines) * 1.4}em}`);
          }
          lines.push('\\end{tcolorbox}');
        } else if (inner) {
          lines.push(`\\textcolor{AnsRed}{\\textbf{${escapeLatexText(block.prompt)}}} ${inner}`);
        } else {
          lines.push(`${escapeLatexText(block.prompt)}\\vspace{${Math.max(2, block.blankLines) * 1.4}em}`);
        }
      } else if (block.kind === 'callout') {
        const colorName =
          block.variant === 'answer'
            ? 'AnsRed'
            : block.variant === 'explanation'
              ? 'ExpBlue'
              : 'black!75';
        const inner = renderBlocks(block.blocks).join('\n\n');
        lines.push(`\\noindent\\textcolor{${colorName}}{\\textbf{${escapeLatexText(block.label)}}} ${inner}`);
      } else if (block.kind === 'spacer') {
        lines.push(`\\vspace{${Math.max(1, block.lines) * 1.2}em}`);
      } else if (block.kind === 'page_break') {
        lines.push('\\clearpage');
      }
    }
    return lines;
  };

  const bodyLines = renderBlocks(ir.blocks);

  const pageNumExpr =
    ir.options.pageNumberFormat === 'slash'
      ? '\\thepage\\ / \\pageref{LastPage}'
      : ir.options.pageNumberFormat === 'dash'
        ? '- \\thepage\\ -'
        : '第 \\thepage 页 / 共 \\pageref{LastPage} 页';

  const docClassOpts = [
    `${Math.round(ir.pageSetup.bodyFontPt)}pt`,
    ir.pageSetup.columns === 2 ? 'twocolumn' : null,
  ]
    .filter(Boolean)
    .join(',');

  const preamble = [
    '% 由 DeepStudent 讲义管理（Handout Studio）自动生成，建议使用 XeLaTeX 编译',
    `\\documentclass[${docClassOpts}]{ctexart}`,
    `\\usepackage[${paperGeometryArg(ir)}]{geometry}`,
    '\\usepackage{amsmath,amssymb,mathtools}',
    '\\usepackage[version=4]{mhchem}',
    '\\usepackage{graphicx,float}',
    '\\usepackage{booktabs,multirow,tabularx}',
    '\\usepackage{xcolor}',
    '\\usepackage{tcolorbox}',
    '\\usepackage{fancyhdr,lastpage}',
    '\\usepackage{enumitem}',
    '\\usepackage[hidelinks]{hyperref}',
    '\\definecolor{AnsRed}{HTML}{C00000}',
    '\\definecolor{ExpBlue}{HTML}{0070C0}',
    '\\setlength{\\parindent}{0pt}',
    `\\setlength{\\parskip}{${Math.round(ir.pageSetup.questionGapPt * 0.45)}pt}`,
    ir.pageSetup.columns === 2 ? '\\setlength{\\columnseprule}{0.4pt}' : '',
    '\\pagestyle{fancy}',
    '\\fancyhf{}',
    ir.options.headerText.trim() ? `\\fancyhead[C]{\\small\\color{gray} ${escapeLatexText(ir.options.headerText.trim())}}` : '',
    ir.options.footerText.trim() ? `\\fancyfoot[L]{\\small\\color{gray} ${escapeLatexText(ir.options.footerText.trim())}}` : '',
    ir.options.showPageNumbers
      ? ir.options.pageNumberPosition === 'top_right'
        ? `\\fancyhead[R]{\\small\\color{gray} ${pageNumExpr}}`
        : ir.options.pageNumberPosition === 'bottom_right'
          ? `\\fancyfoot[R]{\\small\\color{gray} ${pageNumExpr}}`
          : `\\fancyfoot[C]{\\small\\color{gray} ${pageNumExpr}}`
      : '',
    `\\renewcommand{\\headrulewidth}{${ir.options.showHeaderFooterDivider && ir.options.headerText.trim() ? '0.4pt' : '0pt'}}`,
    `\\renewcommand{\\footrulewidth}{${ir.options.showHeaderFooterDivider && (ir.options.footerText.trim() || ir.options.showPageNumbers) ? '0.4pt' : '0pt'}}`,
    '\\begin{document}',
    !ir.options.showPageNumberOnFirstPage ? '\\thispagestyle{empty}' : '',
  ]
    .filter(Boolean)
    .join('\n');

  const texSource = `${preamble}\n\n${bodyLines.join('\n\n')}\n\n\\end{document}\n`;

  if (imageFiles.size > 0 && ir.options.latexBundleZipWithImages) {
    const zip = new JSZip();
    zip.file('main.tex', texSource);
    for (const { filename, bytes } of imageFiles.values()) {
      zip.file(filename, bytes);
    }
    const zipBytes = await zip.generateAsync({ type: 'uint8array' });
    return { data: zipBytes, extension: 'zip', texSource };
  }

  return {
    data: new TextEncoder().encode(texSource),
    extension: 'tex',
    texSource,
  };
}
