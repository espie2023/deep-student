import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assembleHandoutIR } from '../../../model/assembler';
import { createOptionsForTemplate } from '../../../model/templates';
import type { HandoutQuestionItem, ResolvedAssetBundle } from '../../../model/types';
import { extractSvgVectorPrimitives } from '../../../parser/svgToVectorPrimitives';
import { exportHandoutToWsd } from '../wsdExporter';
import {
  readWsd,
  TYPE_ARROW,
  TYPE_BLANK_BOX,
  TYPE_FRAC,
  TYPE_GIANT,
  TYPE_MATRIX,
  TYPE_ROOT,
  TYPE_VECTOR,
  WsdChoiBox,
  WsdEmbedder,
  WsdFormula,
  WsdTable,
  writeWsd,
  type WsdInlineObject,
} from '../wsdCodec';

const WORKSPACE_ROOT = resolve(__dirname, '../../../../../../..');

// 最小 1x1 合法 PNG（白底）
const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

function collectInlineObjects(doc: ReturnType<typeof readWsd>): WsdInlineObject[] {
  const found: WsdInlineObject[] = [];
  const visitText = (text: { specialItems: Array<[number, WsdInlineObject | number]> }) => {
    for (const [cp, item] of text.specialItems) {
      if (cp < 4 || cp > 8) continue;
      const obj = item as WsdInlineObject;
      found.push(obj);
      if (obj instanceof WsdFormula) {
        for (const slot of obj.slots) {
          for (const line of slot.lines) visitText(line.content);
        }
      } else if (obj instanceof WsdTable) {
        for (const cell of obj.cells) {
          for (const p of cell.paragraphs) visitText(p.content);
        }
      }
    }
  };
  for (const p of doc.paragraphs) visitText(p.content);
  return found;
}

describe('Pure-TS EduEditor (.wsd) binary codec & handout exporter', () => {
  const sampleFiles = [
    'Document1.wsd',
    'TestFile1.wsd',
    'TestFile2.wsd',
    'rea/wsd-tools/demo_phase2_complete.wsd',
  ];

  for (const relPath of sampleFiles) {
    it(`achieves 100% byte-exact round-trip on ${relPath}`, () => {
      const fullPath = resolve(WORKSPACE_ROOT, relPath);
      if (!existsSync(fullPath)) return;
      const original = new Uint8Array(readFileSync(fullPath));
      const parsed = readWsd(original);
      const rebuilt = writeWsd(parsed);
      expect(rebuilt.length).toBe(original.length);
      expect(Buffer.compare(Buffer.from(rebuilt), Buffer.from(original))).toBe(0);
    });
  }

  it('exports native esChoiBox, esBlankBox (with formula slot), STEM formulas, vector canvas, bitmap & TOC', () => {
    const geomSvg = `<svg viewBox="0 0 200 100" width="200" height="100">
      <rect x="10" y="10" width="80" height="50" stroke="#0070C0" stroke-width="2" fill="none" />
      <circle cx="140" cy="40" r="24" stroke="#C00000" stroke-width="2" fill="none" />
      <line x1="10" y1="80" x2="180" y2="80" stroke="#111827" stroke-width="2" marker-end="url(#arrow)" />
    </svg>`;

    const questions: HandoutQuestionItem[] = [
      {
        id: 'q1',
        examId: 'e1',
        examName: '高二数理化综合测试',
        questionType: 'single_choice',
        content: '已知向量 $\\overrightarrow{AB}$ 与求根公式 $x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$，且满足 $\\sum_{i=1}^{n} a_i = \\int_0^\\pi \\sin x\\,dx$，则下列说法正确的是（　　）',
        options: [
          { key: 'A', content: '$-\\frac{1}{2}$' },
          { key: 'B', content: '$\\frac{1}{2}$' },
          { key: 'C', content: '$\\sqrt[3]{2}$' },
          { key: 'D', content: '$\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}$' },
        ],
        answer: 'C',
        explanation: '由积分与化学平衡 $\\ce{N2 + 3H2 <=>[催化剂][高温高压] 2NH3}$ 综合推得选 C。',
        difficulty: 'medium',
        tags: ['空间向量', '微积分'],
        images: [{ id: 'img-1', name: 'fig1.png', mime: 'image/png', hash: 'h1', role: 'question' }],
        materials: [],
      },
      {
        id: 'q2',
        examId: 'e1',
        examName: '高二数理化综合测试',
        questionType: 'fill_blank',
        content: '在标准状况下，反应结果值为 ______，同位素核素为 ______。',
        options: [],
        answer: '$\\frac{1}{2}$; ${}^{14}_{6}\\text{C}$',
        explanation: '分式与同位素核素直接填入原生 esBlankBox 槽位。',
        structuredData: {
          blanks: [
            { answers: ['$\\frac{1}{2}$'] },
            { answers: ['${}^{14}_{6}\\text{C}$'] },
          ],
        },
        difficulty: 'hard',
        tags: ['填空'],
        images: [],
        materials: [],
      },
      {
        id: 'q3',
        examId: 'e1',
        examName: '高二数理化综合测试',
        questionType: 'calculation',
        content: `如图几何示意图：\n\n\`\`\`svg\n${geomSvg}\n\`\`\`\n\n求阴影部分面积。`,
        options: [],
        answer: '$S = 40\\pi$',
        explanation: '利用圆与矩形面积公式即可。',
        difficulty: 'medium',
        tags: ['几何'],
        images: [],
        materials: [],
      },
    ];

    // 模式 1：输出到题目填空中（验证 esChoiBox 与 esBlankBox 内嵌公式答案！）
    const inlineOpts = {
      ...createOptionsForTemplate('teacher_annotated'),
      title: 'WSD 原生对象全量验证讲义',
      showToc: true,
      showPageNumbers: true,
      answerOutputMode: 'inline_in_blank' as const,
      explanationOutputMode: 'last_page' as const,
      answerSpaceMode: 'box' as const,
    };

    const ir = assembleHandoutIR(questions, inlineOpts, 'teacher_annotated');
    const graphicBlock = ir.blocks.find((b) => b.kind === 'graphic_block');
    expect(graphicBlock).toBeDefined();

    const assets: ResolvedAssetBundle = {
      images: new Map([
        [
          'attachment://img-1',
          {
            key: 'attachment://img-1',
            dataUrl: `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString('base64')}`,
            bytes: TINY_PNG_BYTES,
            mime: 'image/png',
            widthPx: 160,
            heightPx: 100,
          },
        ],
      ]),
      graphics: new Map(
        graphicBlock && graphicBlock.kind === 'graphic_block'
          ? [
              [
                graphicBlock.assetKey,
                {
                  key: graphicBlock.assetKey,
                  kind: 'svg',
                  source: geomSvg,
                  svgMarkup: geomSvg,
                  vectorPrimitives: extractSvgVectorPrimitives(geomSvg) ?? undefined,
                },
              ],
            ]
          : [],
      ),
      formulaImages: new Map(),
    };

    const bytes = exportHandoutToWsd(ir, assets);
    // 可被自身 readWsd 完整回读且 100% 字节级回环一致
    const reparsed = readWsd(bytes);
    const roundTripped = writeWsd(reparsed);
    expect(Buffer.compare(Buffer.from(roundTripped), Buffer.from(bytes))).toBe(0);

    const objs = collectInlineObjects(reparsed);

    // 1. 验证原生选择题括号对象 esChoiBox (0x26) 且已写入答案 "C"
    const choiBoxes = objs.filter((o): o is WsdChoiBox => o instanceof WsdChoiBox);
    expect(choiBoxes.length).toBe(1);
    expect(choiBoxes[0].options).toBe('ABCD');
    expect(choiBoxes[0].answer).toBe('C');

    // 2. 验证原生填空题对象 esBlankBox (0x10) 且包含 2 个独立空位，第 1 空内部直接含原生 esTmplFrac!
    const blankBoxes = objs.filter((o): o is WsdFormula => o instanceof WsdFormula && o.typeId === TYPE_BLANK_BOX);
    expect(blankBoxes.length).toBe(2);
    const blank1SlotObjs = blankBoxes[0].slots[0].lines[0].content.specialItems.map(([, o]) => o);
    expect(blank1SlotObjs.some((o) => o instanceof WsdFormula && o.typeId === TYPE_FRAC)).toBe(true);

    // 3. 验证全量原生公式对象均存在（分式、根式、向量、巨型运算符、矩阵、化学条件箭头）
    const formulaTypeIds = new Set(objs.filter((o): o is WsdFormula => o instanceof WsdFormula).map((f) => f.typeId));
    expect(formulaTypeIds.has(TYPE_FRAC)).toBe(true);
    expect(formulaTypeIds.has(TYPE_ROOT)).toBe(true);
    expect(formulaTypeIds.has(TYPE_VECTOR)).toBe(true);
    expect(formulaTypeIds.has(TYPE_GIANT)).toBe(true);
    expect(formulaTypeIds.has(TYPE_MATRIX)).toBe(true);
    expect(formulaTypeIds.has(TYPE_ARROW)).toBe(true);

    // 4. 验证原生可编辑矢量画布 + 嵌入位图 (WsdEmbedder) 及解答题边框答题框 (WsdTable)
    expect(objs.filter((o) => o instanceof WsdEmbedder).length).toBeGreaterThanOrEqual(2);
    expect(objs.filter((o) => o instanceof WsdTable).length).toBeGreaterThanOrEqual(1);

    // 5. 验证「不输出答案」模式时 esChoiBox 与 esBlankBox 均为空白原生对象
    const blankIr = assembleHandoutIR(
      questions,
      { ...inlineOpts, answerOutputMode: 'none', explanationOutputMode: 'none' },
      'exam_standard',
    );
    const blankDoc = readWsd(exportHandoutToWsd(blankIr, assets));
    const blankModeObjs = collectInlineObjects(blankDoc);
    const emptyChoi = blankModeObjs.find((o): o is WsdChoiBox => o instanceof WsdChoiBox);
    expect(emptyChoi?.answer).toBe('');
    const emptyBlanks = blankModeObjs.filter((o): o is WsdFormula => o instanceof WsdFormula && o.typeId === TYPE_BLANK_BOX);
    expect(emptyBlanks.length).toBe(2);
    expect(emptyBlanks[0].slots[0].lines[0].content.text).toBe('');

    // 6. 跨语言校验：使用原版 Python rea/wsd-tools/wsd_codec.py 解析并验证 TS 生成的 .wsd 100% 字节级回环一致
    const pyCodecPath = resolve(WORKSPACE_ROOT, 'rea/wsd-tools/wsd_codec.py');
    if (existsSync(pyCodecPath)) {
      const tmpWsd = join(tmpdir(), `handout_ts_verify_${Date.now()}.wsd`);
      writeFileSync(tmpWsd, bytes);
      try {
        const pyOut = execFileSync('python3', [pyCodecPath, tmpWsd], { encoding: 'utf8' });
        expect(pyOut).toContain('Byte-exact round-trip: True');
        expect(pyOut).toContain('<CHOI_BOX(');
        expect(pyOut).toContain('<esBlankBox(');
        expect(pyOut).toContain('<esTmplFrac(');
        expect(pyOut).toContain('<esTmplArrow(');
        expect(pyOut).toContain('<CANVAS_EMBEDDER(');
      } finally {
        try { unlinkSync(tmpWsd); } catch { /* ignore */ }
      }
    }
  });
});
