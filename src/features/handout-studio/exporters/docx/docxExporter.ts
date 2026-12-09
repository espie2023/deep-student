import {
  AlignmentType,
  BorderStyle,
  ColumnBreak,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageNumber,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableOfContents,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalAlign,
  WidthType,
  type ISectionOptions,
  type ParagraphChild,
} from 'docx';
import type {
  HandoutBlockIR,
  HandoutDocumentIR,
  HandoutInlineNode,
  ResolvedAssetBundle,
  ResolvedImageAsset,
} from '../../model/types';
import { renderFormulaToPng } from '../../parser/assetResolver';
import { buildWordOmmlMath } from './latexToOmml';

const FONT_NAME = 'Noto Sans CJK SC';
const FONT_ATTR = { ascii: FONT_NAME, hAnsi: FONT_NAME, eastAsia: FONT_NAME } as const;
const MM_TO_TWIP = 56.6929;
const MM_TO_PX = 3.7795; // 96 DPI

function hexColor(color?: string): string | undefined {
  if (!color) return undefined;
  const cleaned = color.replace(/^#/, '').trim();
  return /^[0-9a-fA-F]{6}$/.test(cleaned) ? cleaned.toUpperCase() : undefined;
}

function makeImageRun(img: ResolvedImageAsset, maxWidthMm: number): ImageRun {
  const maxPx = Math.max(40, Math.round(maxWidthMm * MM_TO_PX));
  const natW = Math.max(1, img.widthPx);
  const natH = Math.max(1, img.heightPx);
  const scale = Math.min(1, maxPx / natW, 520 / natH);
  const width = Math.max(12, Math.round(natW * scale));
  const height = Math.max(12, Math.round(natH * scale));
  return new ImageRun({
    type: img.mime === 'image/jpeg' ? 'jpg' : 'png',
    data: img.bytes,
    transformation: { width, height },
  });
}

function makeFormulaImageRun(img: ResolvedImageAsset, display: boolean): ImageRun {
  // formulaPng 是 scale=3 渲染的，除以 3 得到标准 96 DPI 像素尺寸
  const w = Math.max(10, Math.min(display ? 540 : 420, Math.round(img.widthPx / 3)));
  const h = Math.max(10, Math.round((img.heightPx / 3) * (w / Math.max(1, img.widthPx / 3))));
  return new ImageRun({
    type: 'png',
    data: img.bytes,
    transformation: { width: w, height: h },
  });
}

function buildPageNumberRuns(
  format: HandoutDocumentIR['options']['pageNumberFormat'],
  sizeHalfPt = 18,
): TextRun[] {
  const base = { font: FONT_ATTR, size: sizeHalfPt, color: '666666' };
  if (format === 'slash') {
    return [
      new TextRun({ ...base, children: [PageNumber.CURRENT] }),
      new TextRun({ ...base, text: ' / ' }),
      new TextRun({ ...base, children: [PageNumber.TOTAL_PAGES] }),
    ];
  }
  if (format === 'dash') {
    return [
      new TextRun({ ...base, text: '- ' }),
      new TextRun({ ...base, children: [PageNumber.CURRENT] }),
      new TextRun({ ...base, text: ' -' }),
    ];
  }
  return [
    new TextRun({ ...base, text: '第 ' }),
    new TextRun({ ...base, children: [PageNumber.CURRENT] }),
    new TextRun({ ...base, text: ' 页 / 共 ' }),
    new TextRun({ ...base, children: [PageNumber.TOTAL_PAGES] }),
    new TextRun({ ...base, text: ' 页' }),
  ];
}

const THIN_BORDER = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' } as const;
const NONE_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } as const;

export async function exportHandoutToDocx(
  ir: HandoutDocumentIR,
  assets: ResolvedAssetBundle,
): Promise<Uint8Array> {
  const bodySizeHalfPt = Math.round(ir.pageSetup.bodyFontPt * 2);
  const usableWidthMm = Math.max(
    60,
    ir.pageSetup.widthMm - ir.pageSetup.marginLeftMm - ir.pageSetup.marginRightMm,
  );
  const colUsableWidthMm =
    ir.pageSetup.columns === 2 ? Math.max(50, (usableWidthMm - 10) / 2) : usableWidthMm;
  const tableWidthTwip = Math.round(colUsableWidthMm * MM_TO_TWIP);

  const convertInlineRuns = async (
    runs: readonly HandoutInlineNode[],
    opts: { size?: number; defaultColor?: string; bold?: boolean } = {},
  ): Promise<ParagraphChild[]> => {
    const size = opts.size ?? bodySizeHalfPt;
    const out: ParagraphChild[] = [];

    for (const run of runs) {
      if (run.kind === 'text') {
        const color = hexColor(run.color) ?? hexColor(opts.defaultColor) ?? '111827';
        const lines = run.text.split('\n');
        lines.forEach((line, idx) => {
          out.push(
            new TextRun({
              text: line,
              break: idx > 0 ? 1 : undefined,
              font: FONT_ATTR,
              size,
              color,
              bold: opts.bold || run.bold ? true : undefined,
              italics: run.italic ? true : undefined,
              underline: run.underline ? { type: UnderlineType.SINGLE } : undefined,
            }),
          );
        });
      } else if (run.kind === 'line_break') {
        out.push(new TextRun({ text: '', break: 1 }));
      } else if (run.kind === 'math') {
        // 原生 OMML 可编辑公式优先，生僻宏自动静默降级 3x PNG
        const omml = buildWordOmmlMath(run.latex);
        if (omml) {
          out.push(omml);
        } else {
          const cacheKey = `${run.display ? 'D' : 'I'}:${run.latex}`;
          const png = assets.formulaImages.get(cacheKey) ?? (await renderFormulaToPng(run.latex, run.display));
          if (png) {
            out.push(makeFormulaImageRun(png, run.display));
          } else {
            out.push(new TextRun({ text: run.latex, font: FONT_ATTR, size, italics: true }));
          }
        }
      } else if (run.kind === 'choice_box') {
        const ans = run.showAnswer && run.answer ? ` ${run.answer} ` : '　　';
        out.push(
          new TextRun({ text: '（', font: FONT_ATTR, size, color: '111827' }),
          new TextRun({
            text: ans,
            font: FONT_ATTR,
            size,
            bold: run.showAnswer ? true : undefined,
            color: run.showAnswer ? 'C00000' : '111827',
          }),
          new TextRun({ text: '）', font: FONT_ATTR, size, color: '111827' }),
        );
      } else if (run.kind === 'blank_box') {
        if (run.showAnswer && run.answer.trim()) {
          out.push(
            new TextRun({
              text: `　${run.answer.trim()}　`,
              font: FONT_ATTR,
              size,
              bold: true,
              color: 'C00000',
              underline: { type: UnderlineType.SINGLE },
            }),
          );
        } else {
          out.push(
            new TextRun({
              text: '　　　　　　',
              font: FONT_ATTR,
              size,
              underline: { type: UnderlineType.SINGLE },
            }),
          );
        }
      } else if (run.kind === 'image') {
        const img = assets.images.get(run.assetKey);
        if (img) out.push(makeImageRun(img, Math.min(colUsableWidthMm * 0.85, run.maxWidthMm ?? 65)));
      } else if (run.kind === 'graphic_inline') {
        const g = assets.graphics.get(run.assetKey);
        if (g?.pngAsset) out.push(makeImageRun(g.pngAsset, 42));
      }
    }

    return out;
  };

  const renderBlocks = async (
    blocks: readonly HandoutBlockIR[],
    defaultColor?: string,
  ): Promise<Array<Paragraph | Table | TableOfContents>> => {
    const elements: Array<Paragraph | Table | TableOfContents> = [];

    for (const block of blocks) {
      if (block.kind === 'heading') {
        const align =
          block.align === 'center'
            ? AlignmentType.CENTER
            : block.align === 'right'
              ? AlignmentType.RIGHT
              : AlignmentType.LEFT;

        if (block.level === 1) {
          elements.push(
            new Paragraph({
              heading: HeadingLevel.TITLE,
              alignment: align,
              spacing: { after: 100 },
              children: [
                new TextRun({
                  text: block.text,
                  font: FONT_ATTR,
                  size: 36,
                  bold: true,
                  color: '111827',
                }),
              ],
            }),
          );
          if (block.subtitle) {
            elements.push(
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 140 },
                children: [
                  new TextRun({
                    text: block.subtitle,
                    font: FONT_ATTR,
                    size: 20,
                    color: '4B5563',
                  }),
                ],
              }),
            );
          }
          // 若启用目录，插入 Word 原生 TableOfContents + 静态大纲概览
          if (ir.options.showToc && ir.tocEntries.length > 0 && block.id === 'doc-title') {
            elements.push(
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 120, after: 80 },
                children: [
                  new TextRun({
                    text: ir.options.tocTitle || '目 录',
                    font: FONT_ATTR,
                    size: 26,
                    bold: true,
                    color: '111827',
                  }),
                ],
              }),
              new TableOfContents(ir.options.tocTitle || '目 录', {
                hyperlink: true,
                headingStyleRange: '1-3',
              }),
            );
          }
        } else {
          const headingLevel =
            block.level === 2
              ? HeadingLevel.HEADING_1
              : block.level === 3
                ? HeadingLevel.HEADING_2
                : HeadingLevel.HEADING_3;
          const size = block.level === 2 ? 28 : block.level === 3 ? 24 : 22;
          elements.push(
            new Paragraph({
              heading: headingLevel,
              alignment: align,
              pageBreakBefore: block.pageBreakBefore,
              keepNext: true,
              spacing: { before: 180, after: 100 },
              children: [
                new TextRun({
                  text: block.text,
                  font: FONT_ATTR,
                  size,
                  bold: true,
                  color: '111827',
                }),
              ],
            }),
          );
        }
      } else if (block.kind === 'paragraph') {
        const align =
          block.align === 'center'
            ? AlignmentType.CENTER
            : block.align === 'right'
              ? AlignmentType.RIGHT
              : AlignmentType.LEFT;
        const children = await convertInlineRuns(block.runs, {
          defaultColor: block.color ?? defaultColor,
          size: block.role === 'meta' || block.role === 'notice' ? Math.max(18, bodySizeHalfPt - 2) : bodySizeHalfPt,
        });
        elements.push(
          new Paragraph({
            alignment: align,
            spacing: { after: block.role === 'meta' ? 120 : 100, line: 300 },
            children,
          }),
        );
      } else if (block.kind === 'math_block') {
        const omml = buildWordOmmlMath(block.latex);
        let child: ParagraphChild;
        if (omml) {
          child = omml;
        } else {
          const png = assets.formulaImages.get(`D:${block.latex}`) ?? (await renderFormulaToPng(block.latex, true));
          child = png
            ? makeFormulaImageRun(png, true)
            : new TextRun({ text: block.latex, font: FONT_ATTR, size: bodySizeHalfPt });
        }
        elements.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 80, after: 100 },
            children: [child],
          }),
        );
      } else if (block.kind === 'image_block') {
        const img = assets.images.get(block.assetKey);
        if (img) {
          elements.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 80, after: 100 },
              children: [makeImageRun(img, Math.min(colUsableWidthMm * 0.9, block.maxWidthMm ?? 95))],
            }),
          );
        }
      } else if (block.kind === 'graphic_block') {
        const g = assets.graphics.get(block.assetKey);
        if (g?.pngAsset) {
          elements.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { before: 80, after: 100 },
              children: [makeImageRun(g.pngAsset, Math.min(colUsableWidthMm * 0.92, 115))],
            }),
          );
        }
      } else if (block.kind === 'option_grid') {
        if (block.columns === 1) {
          for (const opt of block.options) {
            const runs = await convertInlineRuns(opt.runs);
            elements.push(
              new Paragraph({
                spacing: { after: 60, line: 280 },
                indent: { left: 280 },
                children: [
                  new TextRun({ text: `${opt.key}. `, font: FONT_ATTR, size: bodySizeHalfPt, bold: true }),
                  ...runs,
                ],
              }),
            );
          }
        } else {
          const cols = Math.min(block.columns, Math.max(1, block.options.length));
          const rowsCount = Math.ceil(block.options.length / cols);
          const colW = Math.floor(tableWidthTwip / cols);
          const tableRows: TableRow[] = [];
          for (let r = 0; r < rowsCount; r++) {
            const cells: TableCell[] = [];
            for (let c = 0; c < cols; c++) {
              const opt = block.options[r * cols + c];
              const runs = opt ? await convertInlineRuns(opt.runs) : [];
              cells.push(
                new TableCell({
                  width: { size: colW, type: WidthType.DXA },
                  borders: { top: NONE_BORDER, bottom: NONE_BORDER, left: NONE_BORDER, right: NONE_BORDER },
                  children: [
                    new Paragraph({
                      spacing: { after: 50, line: 260 },
                      children: opt
                        ? [
                            new TextRun({ text: `${opt.key}. `, font: FONT_ATTR, size: bodySizeHalfPt, bold: true }),
                            ...runs,
                          ]
                        : [],
                    }),
                  ],
                }),
              );
            }
            tableRows.push(new TableRow({ children: cells }));
          }
          elements.push(
            new Table({
              width: { size: tableWidthTwip, type: WidthType.DXA },
              borders: {
                top: NONE_BORDER,
                bottom: NONE_BORDER,
                left: NONE_BORDER,
                right: NONE_BORDER,
                insideHorizontal: NONE_BORDER,
                insideVertical: NONE_BORDER,
              },
              rows: tableRows,
            }),
          );
        }
      } else if (block.kind === 'table') {
        const allRows = [...(block.headers.length > 0 ? [block.headers] : []), ...block.rows];
        if (allRows.length === 0) continue;
        const cols = Math.max(1, ...allRows.map((r) => r.length));
        const colW = Math.floor(tableWidthTwip / cols);
        const tableRows: TableRow[] = [];
        for (let rIdx = 0; rIdx < allRows.length; rIdx++) {
          const isHeader = block.headers.length > 0 && rIdx === 0;
          const cells: TableCell[] = [];
          for (let cIdx = 0; cIdx < cols; cIdx++) {
            const cellRuns = allRows[rIdx][cIdx] ?? [];
            const children = await convertInlineRuns(cellRuns, {
              size: Math.max(18, bodySizeHalfPt - 1),
              bold: isHeader,
            });
            cells.push(
              new TableCell({
                width: { size: colW, type: WidthType.DXA },
                verticalAlign: VerticalAlign.CENTER,
                shading: isHeader ? { type: ShadingType.CLEAR, fill: 'F1F5F9', color: 'auto' } : undefined,
                children: [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 40, after: 40 }, children })],
              }),
            );
          }
          tableRows.push(new TableRow({ children: cells }));
        }
        const b = block.borderless ? NONE_BORDER : THIN_BORDER;
        elements.push(
          new Table({
            width: { size: tableWidthTwip, type: WidthType.DXA },
            borders: { top: b, bottom: b, left: b, right: b, insideHorizontal: b, insideVertical: b },
            rows: tableRows,
          }),
        );
      } else if (block.kind === 'answer_box') {
        const innerChildren: Array<Paragraph | Table | TableOfContents> = [];
        if (block.answerBlocks && block.answerBlocks.length > 0) {
          innerChildren.push(
            new Paragraph({
              spacing: { after: 60 },
              children: [new TextRun({ text: block.prompt, font: FONT_ATTR, size: bodySizeHalfPt, bold: true, color: 'C00000' })],
            }),
            ...(await renderBlocks(block.answerBlocks, '#C00000')),
          );
        } else {
          innerChildren.push(
            new Paragraph({
              spacing: { after: 60 },
              children: [new TextRun({ text: block.prompt, font: FONT_ATTR, size: bodySizeHalfPt })],
            }),
          );
          for (let i = 0; i < Math.max(1, block.blankLines); i++) {
            innerChildren.push(new Paragraph({ spacing: { after: 140 }, children: [new TextRun({ text: ' ' })] }));
          }
        }
        if (block.bordered) {
          const safeParagraphs = innerChildren.filter((el): el is Paragraph | Table => !(el instanceof TableOfContents));
          elements.push(
            new Table({
              width: { size: tableWidthTwip, type: WidthType.DXA },
              borders: { top: THIN_BORDER, bottom: THIN_BORDER, left: THIN_BORDER, right: THIN_BORDER },
              rows: [
                new TableRow({
                  children: [
                    new TableCell({
                      width: { size: tableWidthTwip, type: WidthType.DXA },
                      margins: { top: 100, bottom: 100, left: 140, right: 140 },
                      children: safeParagraphs,
                    }),
                  ],
                }),
              ],
            }),
          );
        } else {
          elements.push(...innerChildren);
        }
      } else if (block.kind === 'callout') {
        const color = hexColor(block.color) ?? (block.variant === 'answer' ? 'C00000' : block.variant === 'explanation' ? '0070C0' : '374151');
        const first = block.blocks[0];
        if (first && first.kind === 'paragraph') {
          const runs = await convertInlineRuns(first.runs, { defaultColor: `#${color}` });
          elements.push(
            new Paragraph({
              spacing: { before: 60, after: 80, line: 290 },
              children: [
                new TextRun({ text: `${block.label} `, font: FONT_ATTR, size: bodySizeHalfPt, bold: true, color }),
                ...runs,
              ],
            }),
          );
          elements.push(...(await renderBlocks(block.blocks.slice(1), `#${color}`)));
        } else {
          elements.push(
            new Paragraph({
              spacing: { before: 60, after: 60 },
              children: [new TextRun({ text: block.label, font: FONT_ATTR, size: bodySizeHalfPt, bold: true, color })],
            }),
          );
          elements.push(...(await renderBlocks(block.blocks, `#${color}`)));
        }
      } else if (block.kind === 'spacer') {
        for (let i = 0; i < Math.max(1, block.lines); i++) {
          elements.push(new Paragraph({ spacing: { after: 140 }, children: [new TextRun({ text: ' ' })] }));
        }
      } else if (block.kind === 'page_break') {
        elements.push(new Paragraph({ pageBreakBefore: true, children: [] }));
      }
    }

    return elements;
  };

  const docChildren = await renderBlocks(ir.blocks);

  // 页眉与页脚（支持动态页码与位置配置）
  const headerChildren: Paragraph[] = [];
  if (ir.options.headerText.trim() || (ir.options.showPageNumbers && ir.options.pageNumberPosition === 'top_right')) {
    const runs: TextRun[] = [];
    if (ir.options.headerText.trim()) {
      runs.push(new TextRun({ text: ir.options.headerText.trim(), font: FONT_ATTR, size: 18, color: '6B7280' }));
    }
    if (ir.options.showPageNumbers && ir.options.pageNumberPosition === 'top_right') {
      if (runs.length > 0) runs.push(new TextRun({ text: '　　', font: FONT_ATTR, size: 18 }));
      runs.push(...buildPageNumberRuns(ir.options.pageNumberFormat, 18));
    }
    headerChildren.push(
      new Paragraph({
        alignment: ir.options.pageNumberPosition === 'top_right' ? AlignmentType.RIGHT : AlignmentType.CENTER,
        border: ir.options.showHeaderFooterDivider
          ? { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB', space: 4 } }
          : undefined,
        children: runs,
      }),
    );
  }

  const footerChildren: Paragraph[] = [];
  if (ir.options.footerText.trim() || (ir.options.showPageNumbers && ir.options.pageNumberPosition !== 'top_right')) {
    const runs: TextRun[] = [];
    if (ir.options.footerText.trim()) {
      runs.push(new TextRun({ text: ir.options.footerText.trim(), font: FONT_ATTR, size: 18, color: '6B7280' }));
    }
    if (ir.options.showPageNumbers && ir.options.pageNumberPosition !== 'top_right') {
      if (runs.length > 0) runs.push(new TextRun({ text: '　　', font: FONT_ATTR, size: 18 }));
      runs.push(...buildPageNumberRuns(ir.options.pageNumberFormat, 18));
    }
    footerChildren.push(
      new Paragraph({
        alignment: ir.options.pageNumberPosition === 'bottom_right' ? AlignmentType.RIGHT : AlignmentType.CENTER,
        border: ir.options.showHeaderFooterDivider
          ? { top: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB', space: 4 } }
          : undefined,
        children: runs,
      }),
    );
  }

  const section: ISectionOptions = {
    properties: {
      titlePage: !ir.options.showPageNumberOnFirstPage,
      page: {
        size: {
          width: Math.round(ir.pageSetup.widthMm * MM_TO_TWIP),
          height: Math.round(ir.pageSetup.heightMm * MM_TO_TWIP),
          orientation:
            ir.pageSetup.orientation === 'landscape'
              ? PageOrientation.LANDSCAPE
              : PageOrientation.PORTRAIT,
        },
        margin: {
          top: Math.round(ir.pageSetup.marginTopMm * MM_TO_TWIP),
          bottom: Math.round(ir.pageSetup.marginBottomMm * MM_TO_TWIP),
          left: Math.round(ir.pageSetup.marginLeftMm * MM_TO_TWIP),
          right: Math.round(ir.pageSetup.marginRightMm * MM_TO_TWIP),
        },
      },
      column:
        ir.pageSetup.columns === 2
          ? { count: 2, space: 420, separate: true }
          : undefined,
    },
    headers: headerChildren.length > 0 ? { default: new Header({ children: headerChildren }) } : undefined,
    footers: footerChildren.length > 0 ? { default: new Footer({ children: footerChildren }) } : undefined,
    children: docChildren,
  };

  // 引用 ColumnBreak 防止未使用告警的同时保持分栏支持可扩展
  void ColumnBreak;

  const document = new Document({
    title: ir.options.title,
    creator: 'DeepStudent Handout Studio',
    features: { updateFields: true },
    sections: [section],
  });

  const arrayBuf = await Packer.toArrayBuffer(document);
  return new Uint8Array(arrayBuf);
}
