import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { assembleHandoutIR, ensureLatexMathDelimiters } from '../model/assembler';
import { createOptionsForTemplate, HANDOUT_TEMPLATES } from '../model/templates';
import type { AnswerOutputMode, HandoutQuestionItem, ResolvedAssetBundle } from '../model/types';
import { parseLatexMathAst } from '../parser/latexMathAst';
import { exportHandoutToDocx } from '../exporters/docx/docxExporter';
import { exportHandoutToLatex } from '../exporters/latex/latexExporter';
import { exportHandoutToPdf } from '../exporters/pdf/pdfExporter';
import { canRenderMathInlineInPdf, renderInlineMathToPdfRuns } from '../exporters/pdf/pdfMathInline';

const REPO_ROOT = resolve(__dirname, '../../../..');

// 1x1 合法 RGB PNG（无 alpha 通道，兼容 jsdom 无 WebWorker 环境）
const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  ),
);

const SAMPLE_QUESTIONS: HandoutQuestionItem[] = [
  {
    id: 'q-choice-1',
    examId: 'exam-1',
    examName: '立体几何与化学平衡测试',
    questionType: 'single_choice',
    content: '在四面体 $ABCD$ 中，若 $\\overrightarrow{MN} = x\\overrightarrow{AB} + y\\overrightarrow{AC}$，则 $x + y$ 的值是（　　）',
    options: [
      { key: 'A', content: '$-\\frac{1}{2}$' },
      { key: 'B', content: '$\\frac{1}{2}$' },
      { key: 'C', content: '$\\frac{3}{2}$' },
      { key: 'D', content: '$-\\frac{3}{2}$' },
    ],
    answer: 'A',
    explanation: '由空间向量基本定理可得 $x = -\\frac{1}{2}$，故选 A。',
    difficulty: 'medium',
    tags: ['空间向量'],
    images: [{ id: 'img-a', name: 'figA.png', mime: 'image/png', hash: 'ha', role: 'question' }],
    materials: [],
  },
  {
    id: 'q-choice-2',
    examId: 'exam-1',
    examName: '立体几何与化学平衡测试',
    questionType: 'true_false',
    content: '在 $25℃$ 条件下，化学反应 $\\ce{2H2 + O2 ->[点燃] 2H2O}$ 放热。（　　）',
    options: [],
    answer: 'true',
    explanation: '氢气燃烧为典型放热反应。',
    difficulty: 'easy',
    tags: ['热化学'],
    images: [],
    materials: [],
  },
  {
    id: 'q-blank-1',
    examId: 'exam-1',
    examName: '立体几何与化学平衡测试',
    questionType: 'fill_blank',
    content: '若 $a \\perp b$ 且 $\\angle ABC = 90°$，则结果等于 ______。',
    options: [],
    answer: '$\\sqrt{2}$',
    explanation: '勾股定理直接求解。',
    structuredData: { blanks: [{ answers: ['$\\sqrt{2}$'] }] },
    difficulty: 'easy',
    tags: ['几何'],
    images: [],
    materials: [],
  },
];

const EMPTY_ASSETS: ResolvedAssetBundle = {
  images: new Map([
    [
      'attachment://img-a',
      {
        key: 'attachment://img-a',
        dataUrl: `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString('base64')}`,
        bytes: TINY_PNG_BYTES,
        mime: 'image/png',
        widthPx: 120,
        heightPx: 80,
      },
    ],
  ]),
  graphics: new Map(),
  formulaImages: new Map(),
};

describe('Handout Studio AST, Assembler & Word/LaTeX/PDF Exporters', () => {
  it('parses LaTeX + mhchem formulas into structured AST', () => {
    const mathAst = parseLatexMathAst('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}');
    expect(mathAst.some((n) => n.kind === 'frac')).toBe(true);

    const chemAst = parseLatexMathAst('\\ce{N2 + 3H2 <=>[催化剂][高温高压] 2NH3}');
    const flat = JSON.stringify(chemAst);
    expect(flat).toContain('"kind":"arrow"');
    expect(flat).toContain('"arrow":"<=>"');
  });

  it('supports all 5 built-in templates and all 4 answerOutputMode values', () => {
    for (const tpl of HANDOUT_TEMPLATES) {
      const opts = createOptionsForTemplate(tpl.id);
      const ir = assembleHandoutIR(SAMPLE_QUESTIONS, opts, tpl.id);
      expect(ir.totalQuestions).toBe(3);
      expect(ir.blocks.length).toBeGreaterThan(3);
    }

    const modes: AnswerOutputMode[] = ['none', 'inline_in_blank', 'after_each_question', 'last_page'];
    for (const mode of modes) {
      const opts = {
        ...createOptionsForTemplate('handout_lecture'),
        answerOutputMode: mode,
        explanationOutputMode: mode === 'last_page' ? ('last_page' as const) : ('after_each_question' as const),
      };
      const ir = assembleHandoutIR(SAMPLE_QUESTIONS, opts, 'handout_lecture');

      if (mode === 'last_page') {
        expect(ir.appendixBlocks.length).toBeGreaterThan(0);
        // 两道选择题触发紧凑选择题速查表
        expect(ir.appendixBlocks.some((b) => b.kind === 'table')).toBe(true);
      } else {
        expect(ir.appendixBlocks.length).toBe(0);
      }

      if (mode === 'inline_in_blank') {
        const hasFilledChoice = JSON.stringify(ir.blocks).includes('"showAnswer":true');
        expect(hasFilledChoice).toBe(true);
      }
    }
  });

  it('exports Word (.docx) with native OMML math, TOC, dynamic page numbers & images', async () => {
    const opts = {
      ...createOptionsForTemplate('handout_lecture'),
      title: 'Word 导出验证讲义',
      showToc: true,
      showPageNumbers: true,
      answerOutputMode: 'last_page' as const,
      explanationOutputMode: 'last_page' as const,
    };
    const ir = assembleHandoutIR(SAMPLE_QUESTIONS, opts, 'handout_lecture');
    const bytes = await exportHandoutToDocx(ir, EMPTY_ASSETS);

    expect(bytes[0]).toBe(0x50); // 'P'
    expect(bytes[1]).toBe(0x4b); // 'K'

    const zip = await JSZip.loadAsync(bytes);
    const docXml = await zip.file('word/document.xml')?.async('string');
    expect(docXml).toBeDefined();
    expect(docXml).toContain('m:oMath'); // 原生 Word OMML 公式
    expect(docXml).toContain('TOC');     // 原生 Word 目录域
    expect(zip.file(/word\/media\//).length).toBeGreaterThanOrEqual(1); // 嵌入插图
  });

  it('exports LaTeX (.zip with main.tex + images/ when images exist, and pure .tex when disabled)', async () => {
    const opts = {
      ...createOptionsForTemplate('handout_lecture'),
      title: 'LaTeX 导出验证讲义',
      showToc: true,
      showPageNumbers: true,
      answerOutputMode: 'after_each_question' as const,
      explanationOutputMode: 'after_each_question' as const,
      latexBundleZipWithImages: true,
    };
    const ir = assembleHandoutIR(SAMPLE_QUESTIONS, opts, 'handout_lecture');
    const bundled = await exportHandoutToLatex(ir, EMPTY_ASSETS);

    expect(bundled.extension).toBe('zip');
    expect(bundled.texSource).toContain('\\documentclass');
    expect(bundled.texSource).toContain('\\tableofcontents');
    expect(bundled.texSource).toContain('\\pageref{LastPage}');
    expect(bundled.texSource).toContain('\\ce{2H2 + O2 ->[点燃] 2H2O}');
    expect(bundled.texSource).toContain('images/fig_001.png');

    const zip = await JSZip.loadAsync(bundled.data);
    expect(zip.file('main.tex')).toBeTruthy();
    expect(zip.file('images/fig_001.png')).toBeTruthy();

    const pureTex = await exportHandoutToLatex(
      assembleHandoutIR(SAMPLE_QUESTIONS, { ...opts, latexBundleZipWithImages: false }, 'handout_lecture'),
      EMPTY_ASSETS,
    );
    expect(pureTex.extension).toBe('tex');
  });

  it('exports self-contained PDF (.pdf) via pdfmake with bundled NotoSansSC fonts, TOC & page numbers', async () => {
    const regularB64 = readFileSync(resolve(REPO_ROOT, 'public/fonts/paper-export/NotoSansSC-Regular.ttf')).toString('base64');
    const boldB64 = readFileSync(resolve(REPO_ROOT, 'public/fonts/paper-export/NotoSansSC-Bold.ttf')).toString('base64');

    const opts = {
      ...createOptionsForTemplate('exam_standard'),
      title: 'PDF 导出验证试卷',
      showToc: true,
      showPageNumbers: true,
      answerOutputMode: 'last_page' as const,
      explanationOutputMode: 'last_page' as const,
    };
    const ir = assembleHandoutIR(SAMPLE_QUESTIONS, opts, 'exam_standard');
    const pdfBytes = await exportHandoutToPdf(ir, EMPTY_ASSETS, {
      vfsFonts: {
        'NotoSansSC-Regular.ttf': regularB64,
        'NotoSansSC-Bold.ttf': boldB64,
      },
    });

    expect(pdfBytes.length).toBeGreaterThan(5000);
    expect(Buffer.from(pdfBytes.subarray(0, 5)).toString('ascii')).toBe('%PDF-');
  });

  it('groups questions by knowledge point, ignores review workflow tags, and appends uncategorized last', async () => {
    const questions: HandoutQuestionItem[] = [
      { ...SAMPLE_QUESTIONS[0], id: 'kp-q1', tags: ['待校对', '空间向量'] },
      { ...SAMPLE_QUESTIONS[1], id: 'kp-q2', tags: ['待编辑'] },
      { ...SAMPLE_QUESTIONS[2], id: 'kp-q3', tags: ['空间向量', '几何'] },
      {
        ...SAMPLE_QUESTIONS[1],
        id: 'kp-q4',
        tags: ['其他标签'],
        knowledgePoints: ['热化学'],
      },
    ];

    const opts = {
      ...createOptionsForTemplate('handout_lecture'),
      groupBy: 'knowledge_point' as const,
      showToc: true,
    };
    const ir = assembleHandoutIR(questions, opts, 'handout_lecture');

    expect(ir.sections.map((s) => s.title)).toEqual([
      '一、空间向量（共 2 题）',
      '二、热化学（共 1 题）',
      '三、未分类知识点（共 1 题）',
    ]);
    expect(ir.sections[0].questions.map((q) => q.questionId)).toEqual(['kp-q1', 'kp-q3']);
    expect(ir.sections[1].questions.map((q) => q.questionId)).toEqual(['kp-q4']);
    expect(ir.sections[2].questions.map((q) => q.questionId)).toEqual(['kp-q2']);
    expect(ir.tocEntries.slice(0, 3).map((e) => e.title)).toEqual([
      '一、空间向量（共 2 题）',
      '二、热化学（共 1 题）',
      '三、未分类知识点（共 1 题）',
    ]);

    const latex = await exportHandoutToLatex(ir, EMPTY_ASSETS);
    expect(latex.texSource).toContain('一、空间向量（共 2 题）');
    expect(latex.texSource).toContain('二、热化学（共 1 题）');
    expect(latex.texSource).toContain('三、未分类知识点（共 1 题）');
  });

  it('auto-wraps bare LaTeX in answers and classifies simple vs complex PDF inline math', () => {
    expect(ensureLatexMathDelimiters('\\frac{2}{5}（或0.4）')).toBe('$\\frac{2}{5}$ （或0.4）'.replace(' （', '（'));
    expect(ensureLatexMathDelimiters('$\\frac{2}{5}$')).toBe('$\\frac{2}{5}$');
    expect(ensureLatexMathDelimiters('ABD')).toBe('ABD');

    // Simple inline math -> native pdfmake inline vector runs (0ms, never breaks line)
    expect(canRenderMathInlineInPdf('ABCD', false)).toBe(true);
    expect(canRenderMathInlineInPdf('x^2 + y_1 = 1', false)).toBe(true);
    expect(canRenderMathInlineInPdf('\\angle A_1AB = 120^\\circ', false)).toBe(true);
    const runs = renderInlineMathToPdfRuns('x^2 + y_1');
    expect(runs).not.toBeNull();
    expect(JSON.stringify(runs)).toContain('"sup":true');
    expect(JSON.stringify(runs)).toContain('"sub":true');

    // Complex 2D math -> routed to batched KaTeX paragraph rendering
    expect(canRenderMathInlineInPdf('\\frac{1}{2}', false)).toBe(false);
    expect(canRenderMathInlineInPdf('\\overrightarrow{MN}', false)).toBe(false);
    expect(canRenderMathInlineInPdf('\\sqrt{7}', false)).toBe(false);
    expect(canRenderMathInlineInPdf('x + y', true)).toBe(false);
  });
});
