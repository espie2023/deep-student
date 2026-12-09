import { formatPageNumberTemplate } from '../../model/templates';
import type {
  HandoutBlockIR,
  HandoutDocumentIR,
  HandoutInlineNode,
  ResolvedAssetBundle,
  ResolvedImageAsset,
  VectorPrimitive,
} from '../../model/types';
import { parseMarkdownInline } from '../../parser/markdownToIr';
import { getWsdBaseTemplateBytes } from './baseTemplate';
import { latexToWsdParts } from './latexToWsd';
import {
  blankBox,
  choiceBox,
  FONT_CJK,
  makeAnswerBox,
  makeMergedTable,
  makeStyledPara,
  makeStyledText,
  makeText,
  PARA_BODY_LEFT,
  PARA_CENTER_BODY,
  PARA_CENTER_H1,
  PARA_LEFT_H2,
  PARA_LEFT_H3,
  PARA_LEFT_H4,
  PARA_PAGEBREAK_H2,
  PARA_RIGHT_ALIGN,
  PARA_TABLE,
  patchDocumentLayout,
  STYLE_BLUE,
  STYLE_BODY,
  STYLE_BOLD,
  STYLE_H1_18PT,
  STYLE_H2_15PT,
  STYLE_H3_14PT,
  STYLE_H4_12PT,
  STYLE_ITALIC,
  STYLE_RED,
  type StyledWsdSegment,
  type WsdPart,
} from './wsdBuilder';
import {
  makeImageEmbedder,
  makeVectorCanvasEmbedder,
  readWsd,
  vecArrow,
  vecCircle,
  vecLine,
  vecPolygon,
  vecPolyline,
  vecRect,
  WsdPara,
  WsdTable,
  type WsdInlineObject,
} from './wsdCodec';

function pickFontStyle(opts: { bold?: boolean; italic?: boolean; color?: string }, fallback = STYLE_BODY): number {
  const c = (opts.color ?? '').toLowerCase();
  if (c.includes('c00000') || c.includes('dc2626') || c.includes('991b1b')) return STYLE_RED;
  if (c.includes('0070c0') || c.includes('1d4ed8') || c.includes('2563eb')) return STYLE_BLUE;
  if (opts.bold) return STYLE_BOLD;
  if (opts.italic) return STYLE_ITALIC;
  return fallback;
}

function buildVectorEmbedderFromPrimitives(
  width: number,
  height: number,
  primitives: readonly VectorPrimitive[],
  targetWidthUnits: number,
): WsdInlineObject {
  const scale = targetWidthUnits / Math.max(1, width);
  const wUnits = Math.round(width * scale);
  const hUnits = Math.round(height * scale);
  const shapes: Uint8Array[] = [];
  for (const p of primitives) {
    if (p.kind === 'line') {
      shapes.push(
        vecLine(
          (p.x1 ?? 0) * scale,
          (p.y1 ?? 0) * scale,
          (p.x2 ?? 0) * scale,
          (p.y2 ?? 0) * scale,
          p.colorArgb,
          p.width,
          p.dash,
        ),
      );
    } else if (p.kind === 'arrow') {
      shapes.push(
        vecArrow(
          (p.x1 ?? 0) * scale,
          (p.y1 ?? 0) * scale,
          (p.x2 ?? 0) * scale,
          (p.y2 ?? 0) * scale,
          p.colorArgb,
          p.width,
          p.dash,
          p.startCap ? 0x0402 : 0x0400,
          p.endCap !== false ? 0x0402 : 0x0400,
        ),
      );
    } else if (p.kind === 'rect') {
      shapes.push(
        vecRect(
          (p.x1 ?? 0) * scale,
          (p.y1 ?? 0) * scale,
          (p.x2 ?? 0) * scale,
          (p.y2 ?? 0) * scale,
          p.colorArgb,
          p.width,
          p.dash,
        ),
      );
    } else if (p.kind === 'circle') {
      const r = (p.r ?? 10) * scale;
      shapes.push(vecCircle((p.cx ?? 0) * scale, (p.cy ?? 0) * scale, r, r, p.colorArgb, p.width, p.dash));
    } else if (p.kind === 'polygon') {
      shapes.push(
        vecPolygon(
          (p.cx ?? 0) * scale,
          (p.cy ?? 0) * scale,
          (p.r ?? 10) * scale,
          p.sides ?? 5,
          p.angle ?? 0,
          p.colorArgb,
          p.width,
          p.dash,
        ),
      );
    } else if (p.kind === 'polyline' && p.points && p.points.length >= 2) {
      shapes.push(
        vecPolyline(
          p.points.map(([x, y]) => [x * scale, y * scale] as const),
          p.colorArgb,
          p.width,
          p.dash,
        ),
      );
    }
  }
  return makeVectorCanvasEmbedder(wUnits, hUnits, shapes, true);
}

/**
 * 将一段可能含 LaTeX 公式的填空答案字符串转换为原生 WsdPart[]，直接写入 esBlankBox 内部槽位！
 */
function answerStringToWsdSlotParts(answer: string): WsdPart[] {
  if (!answer.trim()) return [];
  const inlineNodes = parseMarkdownInline(answer);
  const parts: WsdPart[] = [];
  for (const node of inlineNodes) {
    if (node.kind === 'math') {
      parts.push(...latexToWsdParts(node.latex));
    } else if (node.kind === 'text') {
      parts.push(node.text);
    } else if (node.kind === 'line_break') {
      parts.push(' ');
    }
  }
  return parts;
}

export function exportHandoutToWsd(ir: HandoutDocumentIR, assets: ResolvedAssetBundle): Uint8Array {
  const doc = readWsd(getWsdBaseTemplateBytes());

  // 复用 TestFile2.wsd 原生表格样式元数据
  let tplTable: WsdTable | null = null;
  for (const p of doc.paragraphs) {
    for (const [, obj] of p.content.specialItems) {
      if (obj instanceof WsdTable) {
        tplTable = obj;
        break;
      }
    }
    if (tplTable) break;
  }

  const embeddedImages: Uint8Array[] = [];
  const imageIndexByKey = new Map<string, number>();

  const registerImage = (img: ResolvedImageAsset): number => {
    const existing = imageIndexByKey.get(img.key);
    if (existing !== undefined) return existing;
    const idx = embeddedImages.length;
    embeddedImages.push(img.bytes);
    imageIndexByKey.set(img.key, idx);
    return idx;
  };

  const usableWidthMm = Math.max(
    60,
    ir.pageSetup.widthMm - ir.pageSetup.marginLeftMm - ir.pageSetup.marginRightMm,
  );
  const usableWidthUnits = Math.round(usableWidthMm * 400);
  const tableWidthUnits = Math.round(usableWidthUnits * 0.96);

  const makeImageObj = (img: ResolvedImageAsset, maxWidthMm = 95): WsdInlineObject => {
    const id = registerImage(img);
    const maxWUnits = Math.min(usableWidthUnits * 0.9, maxWidthMm * 400);
    // 默认按 96 DPI (1px ≈ 0.2646mm ≈ 106 units) 换算显示尺寸，同时不超过 maxWUnits
    const natWUnits = img.widthPx * 106;
    const natHUnits = img.heightPx * 106;
    const scale = Math.min(1, maxWUnits / Math.max(1, natWUnits));
    return makeImageEmbedder(id, Math.round(natWUnits * scale), Math.round(natHUnits * scale));
  };

  const inlineNodesToSegments = (
    runs: readonly HandoutInlineNode[],
    defaultStyle = STYLE_BODY,
  ): StyledWsdSegment[] => {
    const segs: StyledWsdSegment[] = [];
    for (const run of runs) {
      if (run.kind === 'text') {
        if (run.text) {
          segs.push([run.text, pickFontStyle(run, defaultStyle)]);
        }
      } else if (run.kind === 'line_break') {
        segs.push([' ', defaultStyle]);
      } else if (run.kind === 'math') {
        const parts = latexToWsdParts(run.latex);
        for (const p of parts) {
          if (typeof p === 'string') segs.push([p, defaultStyle]);
          else segs.push(p);
        }
      } else if (run.kind === 'choice_box') {
        // 原生 esChoiBox (0x26) 对象：绝不退化为纯文本括号！
        segs.push(
          choiceBox(
            run.showAnswer ? run.answer : '',
            run.options || 'ABCD',
            run.choiceKind,
            run.score,
            run.showAnswer ? STYLE_RED : STYLE_BODY,
          ),
        );
      } else if (run.kind === 'blank_box') {
        // 原生 esBlankBox (0x10) 对象：绝不退化为纯文本下划线！
        const slotParts = run.showAnswer ? answerStringToWsdSlotParts(run.answer) : [];
        segs.push(blankBox(slotParts, run.minWidth || 24, run.score));
      } else if (run.kind === 'image') {
        const img = assets.images.get(run.assetKey);
        if (img) segs.push(makeImageObj(img, run.maxWidthMm ?? 60));
        else if (run.alt) segs.push([`[图片: ${run.alt}]`, STYLE_BODY]);
      } else if (run.kind === 'graphic_inline') {
        const g = assets.graphics.get(run.assetKey);
        if (g?.pngAsset) segs.push(makeImageObj(g.pngAsset, 42));
        else segs.push([`[${run.source}]`, STYLE_BODY]);
      }
    }
    return segs;
  };

  const paragraphs: WsdPara[] = [];

  const emitBlocks = (blocks: readonly HandoutBlockIR[], defaultTextStyle = STYLE_BODY, inCell = false): WsdPara[] => {
    const out: WsdPara[] = [];
    const bodyParaStyle = inCell ? 0 : PARA_BODY_LEFT;

    for (const block of blocks) {
      if (block.kind === 'heading') {
        if (block.level === 1) {
          out.push(makeStyledPara([[block.text, STYLE_H1_18PT]], PARA_CENTER_H1));
          if (block.subtitle) {
            out.push(makeStyledPara([[block.subtitle, STYLE_BODY]], PARA_CENTER_BODY));
          }
          // 若启用目录，在大标题后插入清晰的前置目录区（同时文档大纲标题使用原生 H2/H3 自动进入左侧大纲树）
          if (ir.options.showToc && ir.tocEntries.length > 0 && block.id === 'doc-title') {
            out.push(makeStyledPara([[ir.options.tocTitle || '目 录', STYLE_H3_14PT]], PARA_CENTER_BODY));
            ir.tocEntries.forEach((entry, idx) => {
              const suffix = entry.questionCount ? `（${entry.questionCount} 题）` : '';
              out.push(
                makeStyledPara(
                  [[`${idx + 1}. ${entry.title}${suffix}`, STYLE_BODY]],
                  PARA_BODY_LEFT,
                ),
              );
            });
            out.push(makeStyledPara([['', STYLE_BODY]], PARA_BODY_LEFT));
          }
        } else if (block.level === 2) {
          const pStyle = block.pageBreakBefore ? PARA_PAGEBREAK_H2 : PARA_LEFT_H2;
          out.push(makeStyledPara([[block.text, STYLE_H2_15PT]], pStyle));
        } else if (block.level === 3) {
          out.push(makeStyledPara([[block.text, STYLE_H3_14PT]], PARA_LEFT_H3));
        } else {
          out.push(makeStyledPara([[block.text, STYLE_H4_12PT]], PARA_LEFT_H4));
        }
      } else if (block.kind === 'paragraph') {
        const pStyle = inCell
          ? 0
          : block.align === 'center'
            ? PARA_CENTER_BODY
            : block.align === 'right'
              ? PARA_RIGHT_ALIGN
              : PARA_BODY_LEFT;
        const baseStyle = pickFontStyle({ color: block.color }, defaultTextStyle);
        const segs = inlineNodesToSegments(block.runs, baseStyle);
        const p = makeStyledPara(segs, pStyle);
        if (inCell) {
          p.lineSpacing1 = 0;
          p.lineSpacing2 = 100;
        }
        out.push(p);
      } else if (block.kind === 'math_block') {
        const parts = latexToWsdParts(block.latex);
        const segs: StyledWsdSegment[] = parts.map((p) => (typeof p === 'string' ? [p, defaultTextStyle] : p));
        out.push(makeStyledPara(segs, inCell ? 0 : PARA_CENTER_BODY));
      } else if (block.kind === 'image_block') {
        const img = assets.images.get(block.assetKey);
        if (img) {
          out.push(makeStyledPara([makeImageObj(img, block.maxWidthMm ?? 95)], inCell ? 0 : PARA_CENTER_BODY));
        } else if (block.alt) {
          out.push(makeStyledPara([[`[图片: ${block.alt}]`, STYLE_BODY]], inCell ? 0 : PARA_CENTER_BODY));
        }
      } else if (block.kind === 'graphic_block') {
        const g = assets.graphics.get(block.assetKey);
        if (g?.vectorPrimitives && g.vectorPrimitives.primitives.length > 0) {
          // 纯几何 SVG -> 原生可编辑 esCanvas 矢量画布！
          const vecCanvas = buildVectorEmbedderFromPrimitives(
            g.vectorPrimitives.width,
            g.vectorPrimitives.height,
            g.vectorPrimitives.primitives,
            Math.min(tableWidthUnits * 0.78, 52000),
          );
          out.push(makeStyledPara([vecCanvas], inCell ? 0 : PARA_CENTER_BODY));
        } else if (g?.pngAsset) {
          out.push(makeStyledPara([makeImageObj(g.pngAsset, 110)], inCell ? 0 : PARA_CENTER_BODY));
        } else {
          out.push(makeStyledPara([[`[图形对象: ${block.graphicKind}]`, STYLE_BODY]], inCell ? 0 : PARA_CENTER_BODY));
        }
      } else if (block.kind === 'option_grid') {
        if (block.columns === 1) {
          for (const opt of block.options) {
            const segs: StyledWsdSegment[] = [
              [`${opt.key}. `, STYLE_BOLD],
              ...inlineNodesToSegments(opt.runs, STYLE_BODY),
            ];
            out.push(makeStyledPara(segs, bodyParaStyle));
          }
        } else {
          // 多列选项使用无边框网格排版（整洁对齐）或单行制表符
          const cols = Math.min(block.columns, Math.max(1, block.options.length));
          const rows = Math.ceil(block.options.length / cols);
          const colW = Math.floor(tableWidthUnits / cols);
          const cellSpecs = [];
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const opt = block.options[r * cols + c];
              const segs: StyledWsdSegment[] = opt
                ? [[`${opt.key}. `, STYLE_BOLD], ...inlineNodesToSegments(opt.runs, STYLE_BODY)]
                : [['', STYLE_BODY]];
              const p = makeStyledPara(segs, 0);
              p.lineSpacing1 = 0;
              p.lineSpacing2 = 100;
              cellSpecs.push({
                colStart: c,
                rowStart: r,
                colEnd: c + 1,
                rowEnd: r + 1,
                paragraphs: [p],
                cellStyleId: 0,
              });
            }
          }
          const optTbl = makeMergedTable({
            cols,
            rows,
            cellSpecs,
            colWidths: new Array(cols).fill(colW),
            tplTable,
            borderless: true,
          });
          out.push(new WsdPara({ content: makeText([optTbl], FONT_CJK), paraStyleId: PARA_TABLE }));
        }
      } else if (block.kind === 'table') {
        const allRows = [
          ...(block.headers.length > 0 ? [block.headers] : []),
          ...block.rows,
        ];
        if (allRows.length === 0) continue;
        const cols = Math.max(1, ...allRows.map((r) => r.length));
        const colW = Math.floor(tableWidthUnits / cols);
        const cellSpecs = [];
        for (let r = 0; r < allRows.length; r++) {
          const isHeader = block.headers.length > 0 && r === 0;
          for (let c = 0; c < cols; c++) {
            const cellRuns = allRows[r][c] ?? [];
            const segs = inlineNodesToSegments(cellRuns, isHeader ? STYLE_BOLD : STYLE_BODY);
            const p = makeStyledPara(segs, 0);
            p.lineSpacing1 = 0;
            p.lineSpacing2 = 100;
            cellSpecs.push({
              colStart: c,
              rowStart: r,
              colEnd: c + 1,
              rowEnd: r + 1,
              paragraphs: [p],
              cellStyleId: block.borderless ? 0 : 1,
            });
          }
        }
        const tbl = makeMergedTable({
          cols,
          rows: allRows.length,
          cellSpecs,
          colWidths: new Array(cols).fill(colW),
          tplTable,
          borderless: block.borderless,
        });
        out.push(new WsdPara({ content: makeText([tbl], FONT_CJK), paraStyleId: PARA_TABLE }));
      } else if (block.kind === 'answer_box') {
        const innerParas = block.answerBlocks ? emitBlocks(block.answerBlocks, STYLE_RED, true) : undefined;
        if (block.bordered) {
          const box = makeAnswerBox({
            prompt: block.prompt,
            blankLines: block.blankLines,
            widthUnits: tableWidthUnits,
            answerParas: innerParas,
            tplTable,
          });
          out.push(new WsdPara({ content: makeText([box], FONT_CJK), paraStyleId: PARA_TABLE }));
        } else if (innerParas && innerParas.length > 0) {
          out.push(makeStyledPara([[block.prompt, STYLE_RED]], bodyParaStyle));
          out.push(...innerParas);
        } else {
          out.push(makeStyledPara([[block.prompt, STYLE_BODY]], bodyParaStyle));
          for (let i = 0; i < Math.max(1, block.blankLines); i++) {
            out.push(makeStyledPara([['', STYLE_BODY]], bodyParaStyle));
          }
        }
      } else if (block.kind === 'callout') {
        const labelStyle =
          block.variant === 'answer'
            ? STYLE_RED
            : block.variant === 'explanation'
              ? STYLE_BLUE
              : STYLE_BOLD;
        const innerStyle =
          block.variant === 'answer'
            ? STYLE_RED
            : block.variant === 'explanation'
              ? STYLE_BLUE
              : STYLE_BODY;
        const first = block.blocks[0];
        if (first && first.kind === 'paragraph') {
          const segs: StyledWsdSegment[] = [
            [`${block.label} `, labelStyle],
            ...inlineNodesToSegments(first.runs, innerStyle),
          ];
          out.push(makeStyledPara(segs, bodyParaStyle));
          out.push(...emitBlocks(block.blocks.slice(1), innerStyle, inCell));
        } else {
          out.push(makeStyledPara([[block.label, labelStyle]], bodyParaStyle));
          out.push(...emitBlocks(block.blocks, innerStyle, inCell));
        }
      } else if (block.kind === 'spacer') {
        for (let i = 0; i < Math.max(1, block.lines); i++) {
          out.push(makeStyledPara([['', STYLE_BODY]], bodyParaStyle));
        }
      } else if (block.kind === 'page_break') {
        out.push(makeStyledPara([['', STYLE_BODY]], PARA_PAGEBREAK_H2));
      }
    }
    return out;
  };

  paragraphs.push(...emitBlocks(ir.blocks));
  if (paragraphs.length === 0) {
    paragraphs.push(makeStyledPara([['', STYLE_BODY]], PARA_BODY_LEFT));
  }

  // 页码位置映射：vpos (0=顶, 1=底), hpos (0=左, 1=中, 2=右)
  const vpos = ir.options.pageNumberPosition === 'top_right' ? 0 : 1;
  const hpos = ir.options.pageNumberPosition === 'bottom_center' ? 1 : 2;

  const patched = patchDocumentLayout(doc.prefixRaw, doc.suffixRaw, {
    images: embeddedImages,
    headerText: ir.options.headerText,
    footerText: ir.options.footerText,
    showPageNumbers: ir.options.showPageNumbers,
    showPageNumberOnFirstPage: ir.options.showPageNumberOnFirstPage,
    pageNumFmt: formatPageNumberTemplate(ir.options.pageNumberFormat),
    pageNumVpos: vpos,
    pageNumHpos: hpos,
    paperWMm: ir.pageSetup.widthMm,
    paperHMm: ir.pageSetup.heightMm,
    marginsMm: [
      ir.pageSetup.marginLeftMm,
      ir.pageSetup.marginTopMm,
      ir.pageSetup.marginRightMm,
      ir.pageSetup.marginBottomMm,
    ],
  });

  doc.prefixRaw = patched.prefixRaw;
  doc.suffixRaw = patched.suffixRaw;
  doc.paragraphs = paragraphs;
  // 保障使用空文本样式默认构造合法 UTF-16LE
  makeStyledText([]);

  return doc.toBytes();
}
