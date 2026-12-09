/**
 * EduEditer (.wsd) 高层数理化公式、题型对象、表格与文档版式构建器
 * （纯 TypeScript 1:1 移植自 rea/wsd-tools/wsd_builder.py & wsd_complete_demo.py）
 */

import {
  BinWriter,
  concatBytes,
  encodeUtf16Le,
  findBytes,
  TYPE_ARROW,
  TYPE_BLANK_BOX,
  TYPE_BRACE,
  TYPE_FRAC,
  TYPE_GIANT,
  TYPE_MATRIX,
  TYPE_ROOT,
  TYPE_SCRIPT,
  TYPE_TABLE,
  TYPE_VECTOR,
  WsdAutoText,
  WsdCell,
  WsdChoiBox,
  WsdEquBox,
  WsdFormula,
  WsdPara,
  WsdTable,
  WsdText,
  WsdTextLine,
  type StyleRun,
  type WsdInlineObject,
} from './wsdCodec';

// Built-in font style IDs in TestFile2.wsd's esFontSheet:
export const FONT_CJK = 0;
export const STYLE_BODY = 0;
export const STYLE_H1_18PT = 1;
export const STYLE_H2_15PT = 2;
export const STYLE_H3_14PT = 3;
export const STYLE_H4_12PT = 4;
export const STYLE_BOLD = 5;
export const STYLE_RED = 7;
export const STYLE_BLUE = 8;
export const FONT_MATH_BASE = 9;
export const FONT_MATH_SLOT = 10;
export const FONT_MATH_NUM = 11;
export const FONT_LATIN = 14;
export const STYLE_ITALIC = 15;
export const FONT_MATH_ITALIC = 15;

// Built-in + injected paragraph style IDs:
export const PARA_BODY_LEFT = 1;
export const PARA_CENTER_H1 = 2; // 居中 + 大纲 1 级
export const PARA_LEFT_H2 = 3;   // 左对齐 + 大纲 2 级
export const PARA_LEFT_H3 = 4;   // 左对齐 + 大纲 3 级
export const PARA_LEFT_H4 = 5;   // 左对齐 + 大纲 4 级
export const PARA_TABLE = 14;    // 表格锚点段落
export const PARA_PAGEBREAK_H2 = 16; // 注入: 段前强制分页 + 大纲 2 级
export const PARA_RIGHT_ALIGN = 17;  // 注入: 右对齐正文
export const PARA_CENTER_BODY = 18;  // 注入: 居中正文（不入大纲目录树）

export type WsdPart = string | WsdInlineObject;
export type StyledWsdSegment = readonly [string, number] | WsdInlineObject;

export function makeText(
  parts: readonly WsdPart[],
  defaultFont = FONT_CJK,
  textFont?: number,
): WsdText {
  const chars: string[] = [];
  const runs: StyleRun[] = [];
  const specialItems: Array<[number, WsdInlineObject | number]> = [];

  const pushRun = (length: number, styleId: number) => {
    if (length <= 0) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.fontStyleId === styleId) {
      prev.length += length;
    } else {
      runs.push({ length, fontStyleId: styleId });
    }
  };

  for (const part of parts) {
    if (typeof part === 'string') {
      for (let i = 0; i < part.length; i++) {
        const ch = part[i];
        const cp = part.charCodeAt(i);
        chars.push(ch);
        if (cp < 9) {
          specialItems.push([cp, 0]);
        } else {
          let sid: number;
          if (textFont !== undefined) {
            sid = textFont;
          } else if (cp < 128 && ch !== ' ' && ch !== '\t') {
            sid = FONT_LATIN;
          } else {
            sid = defaultFont;
          }
          pushRun(1, sid);
        }
      }
    } else if (part instanceof WsdTable) {
      chars.push('\x06');
      specialItems.push([6, part]);
    } else {
      chars.push('\x08');
      specialItems.push([8, part]);
    }
  }

  return new WsdText({
    defaultFontStyle: defaultFont,
    text: chars.join(''),
    runs,
    specialItems,
  });
}

export function makeStyledText(
  segments: readonly StyledWsdSegment[],
  defaultFont = FONT_CJK,
): WsdText {
  const chars: string[] = [];
  const runs: StyleRun[] = [];
  const specialItems: Array<[number, WsdInlineObject | number]> = [];

  const pushRun = (length: number, styleId: number) => {
    if (length <= 0) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.fontStyleId === styleId) {
      prev.length += length;
    } else {
      runs.push({ length, fontStyleId: styleId });
    }
  };

  for (const seg of segments) {
    if (Array.isArray(seg) && typeof seg[0] === 'string') {
      const [txt, sid] = seg as readonly [string, number];
      for (let i = 0; i < txt.length; i++) {
        const ch = txt[i];
        const cp = txt.charCodeAt(i);
        chars.push(ch);
        if (cp < 9) {
          specialItems.push([cp, 0]);
        } else {
          pushRun(1, sid);
        }
      }
    } else if (seg instanceof WsdTable) {
      chars.push('\x06');
      specialItems.push([6, seg]);
    } else {
      chars.push('\x08');
      specialItems.push([8, seg as WsdInlineObject]);
    }
  }

  return new WsdText({
    defaultFontStyle: defaultFont,
    text: chars.join(''),
    runs,
    specialItems,
  });
}

export function makeStyledPara(
  segments: readonly StyledWsdSegment[],
  paraStyleId = PARA_BODY_LEFT,
): WsdPara {
  return new WsdPara({
    content: makeStyledText(segments, FONT_CJK),
    paraStyleId,
  });
}

export function makePara(parts: readonly WsdPart[] | string, paraStyleId = PARA_BODY_LEFT): WsdPara {
  const list = typeof parts === 'string' ? [parts] : parts;
  return new WsdPara({
    content: makeText(list, FONT_CJK),
    paraStyleId,
  });
}

export function makeSlot(
  parts: readonly WsdPart[] | WsdPart,
  boxFlags = 0x0010,
  textFont = FONT_MATH_NUM,
): WsdEquBox {
  const list = Array.isArray(parts) ? parts : [parts];
  const content = makeText(list, FONT_MATH_SLOT, textFont);
  return new WsdEquBox({
    boxFlags,
    lines: [new WsdTextLine({ content })],
  });
}

// --- Math / Physics / Chemistry Formula Builders ---

export function frac(num: readonly WsdPart[] | WsdPart, den: readonly WsdPart[] | WsdPart): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_FRAC,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: 0x0000,
    slots: [makeSlot(num), makeSlot(den)],
  });
}

export function sqrt(radicand: readonly WsdPart[] | WsdPart): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_ROOT,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: 0x0301,
    slots: [makeSlot(radicand)],
  });
}

export function nthroot(index: readonly WsdPart[] | WsdPart, radicand: readonly WsdPart[] | WsdPart): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_ROOT,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: 0x0302,
    slots: [makeSlot(index, 0x0092), makeSlot(radicand, 0x0010)],
  });
}

export function sup(text: readonly WsdPart[] | WsdPart): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_SCRIPT,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: 0x0041,
    slots: [makeSlot(text)],
  });
}

export function sub(text: readonly WsdPart[] | WsdPart): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_SCRIPT,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: 0x0081,
    slots: [makeSlot(text)],
  });
}

export function supsub(superText: readonly WsdPart[] | WsdPart, subText: readonly WsdPart[] | WsdPart): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_SCRIPT,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: 0x00c2,
    slots: [makeSlot(superText), makeSlot(subText)],
  });
}

export function leftSupsub(massNum: readonly WsdPart[] | WsdPart, atomicNum: readonly WsdPart[] | WsdPart): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_SCRIPT,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: 0x10c2,
    slots: [makeSlot(massNum), makeSlot(atomicNum)],
  });
}

const BRACE_LEFT: Record<string, number> = {
  '': 0x00,
  '(': 0x44,
  '[': 0x22,
  '{': 0x11,
  '|': 0x35,
  '||': 0x36,
  '<': 0x38,
  ceil: 0x2b,
  floor: 0x2a,
};

const BRACE_RIGHT: Record<string, number> = {
  '': 0x00,
  ')': 0xc4,
  ']': 0xa2,
  '}': 0x91,
  '|': 0xb5,
  '||': 0xb6,
  '>': 0xb8,
  ceil: 0xab,
  floor: 0xaa,
};

export function brace(content: readonly WsdPart[] | WsdPart, left = '(', right = ')'): WsdFormula {
  const lbyte = BRACE_LEFT[left] ?? 0x44;
  const rbyte = BRACE_RIGHT[right] ?? 0xc4;
  return new WsdFormula({
    typeId: TYPE_BRACE,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: (lbyte << 8) | rbyte,
    slots: [makeSlot(content)],
  });
}

export function giantOp(
  op: string,
  lower?: readonly WsdPart[] | WsdPart,
  upper?: readonly WsdPart[] | WsdPart,
): WsdFormula {
  const topBottom: Record<string, number> = { sum: 0x0000, prod: 0x9000, cup: 0xb000, cap: 0xc000 };
  const integrals: Record<string, number> = {
    int: 0x1040,
    iint: 0x2040,
    iiint: 0x3040,
    oint: 0x4040,
    oiint: 0x5040,
  };
  const slots: WsdEquBox[] = [];
  let limitBits = 0;
  let base = 0;
  if (op in topBottom) {
    base = topBottom[op];
    if (upper !== undefined) {
      limitBits |= 0x0100;
      slots.push(makeSlot(upper));
    }
    if (lower !== undefined) {
      limitBits |= 0x0200;
      slots.push(makeSlot(lower));
    }
  } else {
    base = integrals[op] ?? 0x1040;
    if (upper !== undefined) {
      limitBits |= 0x0400;
      slots.push(makeSlot(upper));
    }
    if (lower !== undefined) {
      limitBits |= 0x0800;
      slots.push(makeSlot(lower));
    }
  }
  return new WsdFormula({
    typeId: TYPE_GIANT,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: base | limitBits | slots.length,
    slots,
  });
}

export function vec(symbol: readonly WsdPart[] | WsdPart, flags = 0x4011): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_VECTOR,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: flags,
    slots: [makeSlot(symbol, 0x8018, FONT_MATH_ITALIC)],
  });
}

export const overline = (s: readonly WsdPart[] | WsdPart) => vec(s, 0x3001);
export const underline = (s: readonly WsdPart[] | WsdPart) => vec(s, 0xb001);
export const hat = (s: readonly WsdPart[] | WsdPart) => vec(s, 0x1002);
export const tilde = (s: readonly WsdPart[] | WsdPart) => vec(s, 0x1001);
export const arc = (s: readonly WsdPart[] | WsdPart) => vec(s, 0x1003);

export function chemArrow(
  above: readonly WsdPart[] | WsdPart = '',
  below?: readonly WsdPart[] | WsdPart,
  kind = 'eq',
): WsdFormula {
  const kindMap: Record<string, number> = {
    eq: 0x0020,
    '->': 0x0001,
    '<-': 0x1000,
    '<=>': 0x3003,
    '<->': 0x2002,
    '=>': 0x000a,
    '<==>': 0xa00a,
  };
  const base = kindMap[kind] ?? 0x0020;
  if (below !== undefined) {
    return new WsdFormula({
      typeId: TYPE_ARROW,
      fontStyleId: FONT_MATH_BASE,
      subtypeFlags: base | 0x0300,
      slots: [makeSlot(above, 0x0010, FONT_CJK), makeSlot(below, 0x0010, FONT_CJK)],
    });
  }
  return new WsdFormula({
    typeId: TYPE_ARROW,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: base | 0x0100,
    slots: [makeSlot(above, 0x0010, FONT_CJK)],
  });
}

export function matrix(rows: number, cols: number, cells: ReadonlyArray<readonly WsdPart[] | WsdPart>): WsdFormula {
  const clampedR = Math.max(1, Math.min(15, rows));
  const clampedC = Math.max(1, Math.min(15, cols));
  const padded: Array<readonly WsdPart[] | WsdPart> = [];
  for (let i = 0; i < clampedR * clampedC; i++) {
    padded.push(cells[i] ?? '');
  }
  return new WsdFormula({
    typeId: TYPE_MATRIX,
    fontStyleId: FONT_MATH_BASE,
    subtypeFlags: (clampedR << 4) | clampedC,
    slots: padded.map((c) => makeSlot(c)),
  });
}

export function pmatrix(rowsData: ReadonlyArray<ReadonlyArray<readonly WsdPart[] | WsdPart>>): WsdFormula {
  const r = rowsData.length;
  const c = Math.max(1, ...rowsData.map((row) => row.length));
  const flat = rowsData.flatMap((row) => Array.from({ length: c }, (_, i) => row[i] ?? ''));
  return brace([matrix(r, c, flat)], '(', ')');
}

export function bmatrix(rowsData: ReadonlyArray<ReadonlyArray<readonly WsdPart[] | WsdPart>>): WsdFormula {
  const r = rowsData.length;
  const c = Math.max(1, ...rowsData.map((row) => row.length));
  const flat = rowsData.flatMap((row) => Array.from({ length: c }, (_, i) => row[i] ?? ''));
  return brace([matrix(r, c, flat)], '[', ']');
}

export function vmatrix(rowsData: ReadonlyArray<ReadonlyArray<readonly WsdPart[] | WsdPart>>): WsdFormula {
  const r = rowsData.length;
  const c = Math.max(1, ...rowsData.map((row) => row.length));
  const flat = rowsData.flatMap((row) => Array.from({ length: c }, (_, i) => row[i] ?? ''));
  return brace([matrix(r, c, flat)], '|', '|');
}

export function cases(lines: ReadonlyArray<readonly WsdPart[] | WsdPart>): WsdFormula {
  return brace([matrix(lines.length, 1, lines)], '{', '');
}

/**
 * 原生填空题下划线空位对象（esBlankBox 0x10）
 * - answer 支持纯文本或包含原生 WsdFormula 的数组
 */
export function blankBox(answer: readonly WsdPart[] | WsdPart = '', minWidth = 24, score = 0): WsdFormula {
  return new WsdFormula({
    typeId: TYPE_BLANK_BOX,
    fontStyleId: FONT_CJK,
    subtypeFlags: minWidth & 0x3ff,
    slots: [makeSlot(answer, 0x0010, FONT_CJK)],
    blankExtra: score & 0x3ff,
  });
}

/**
 * 原生选择题/判断题括号框对象（esChoiBox 0x26）
 */
export function choiceBox(
  answer = '',
  options = 'ABCD',
  kind: 'single' | 'multi' | 'judge' = 'single',
  score = 0,
  fontStyleId = FONT_CJK,
): WsdChoiBox {
  const kmap = { single: 0x1000, multi: 0x2000, judge: 0x3000 } as const;
  const flags70 = (kmap[kind] ?? 0x1000) | (score & 0x3ff);
  return new WsdChoiBox({ fontStyleId, flags70, options, answer });
}

export function autoText(kind: 'author' | 'title' | 'subject' | 'part', fontStyleId = FONT_CJK): WsdAutoText {
  const kmap = { author: 0x10, title: 0x20, subject: 0x40, part: 0x80 } as const;
  return new WsdAutoText({ fontStyleId, subtypeFlags: kmap[kind] });
}

export interface MergedCellSpec {
  colStart: number;
  rowStart: number;
  colEnd: number;
  rowEnd: number;
  paragraphs: WsdPara[];
  cellStyleId?: number;
}

export function makeMergedTable(opts: {
  cols: number;
  rows: number;
  cellSpecs: readonly MergedCellSpec[];
  colWidths: number[];
  rowHeights?: number[];
  tplTable?: WsdTable | null;
  borderless?: boolean;
}): WsdTable {
  const rowHeights = opts.rowHeights ?? new Array(opts.rows).fill(0);
  const cells = opts.cellSpecs.map(
    (s) =>
      new WsdCell({
        boxFlags: 0,
        paragraphs: s.paragraphs.length > 0 ? s.paragraphs : [new WsdPara({ paraStyleId: 0, lineSpacing1: 0, lineSpacing2: 100 })],
        roleId: 0xffff,
        paraboxFlag: 0,
        cellFlags: 0,
        colStart: s.colStart,
        rowStart: s.rowStart,
        colEnd: s.colEnd,
        rowEnd: s.rowEnd,
        cellStyleId: s.cellStyleId ?? (opts.borderless ? 0 : 1),
      }),
  );

  const tbl = new WsdTable({
    typeId: TYPE_TABLE,
    cols: opts.cols,
    rows: opts.rows,
    cells,
    borderColor: opts.borderless ? 0 : 0xff000000,
    tU16_2c: opts.borderless ? 0 : 1,
    colWidths: opts.colWidths,
    rowHeights,
    roleId: 0xffff,
  });

  if (opts.tplTable) {
    const t = opts.tplTable;
    if (!opts.borderless) {
      tbl.borderColor = t.borderColor;
      tbl.tU16_2c = t.tU16_2c;
    }
    tbl.tU16_2e = t.tU16_2e;
    tbl.tU16_30 = t.tU16_30;
    tbl.tU16_32 = t.tU16_32;
    tbl.tU16_34 = t.tU16_34;
    tbl.dtI32_40 = t.dtI32_40;
    tbl.dtI32_44 = t.dtI32_44;
    tbl.dtU8_54 = t.dtU8_54;
    tbl.dtU32_58 = t.dtU32_58;
    tbl.dtU16_60 = t.dtU16_60;
    tbl.dtU16_5c = t.dtU16_5c;
    tbl.dtU16_62 = t.dtU16_62;
    tbl.dtU16_5e = t.dtU16_5e;
    tbl.roleId = t.roleId;
  }
  return tbl;
}

export function makeAnswerBox(opts: {
  prompt?: string;
  blankLines?: number;
  widthUnits?: number;
  answerParas?: WsdPara[];
  tplTable?: WsdTable | null;
}): WsdTable {
  const paras: WsdPara[] = [];
  if (opts.answerParas && opts.answerParas.length > 0) {
    if (opts.prompt) {
      paras.push(
        new WsdPara({
          content: makeStyledText([[opts.prompt, STYLE_RED]], FONT_CJK),
          paraStyleId: 0,
          lineSpacing1: 0,
          lineSpacing2: 100,
        }),
      );
    }
    for (const p of opts.answerParas) {
      paras.push(
        new WsdPara({
          content: p.content,
          paraStyleId: 0,
          lineSpacing1: 0,
          lineSpacing2: 100,
        }),
      );
    }
  } else {
    paras.push(
      new WsdPara({
        content: makeText([opts.prompt ?? '解：'], FONT_CJK),
        paraStyleId: 0,
        lineSpacing1: 0,
        lineSpacing2: 100,
      }),
    );
    const lines = Math.max(1, opts.blankLines ?? 4);
    for (let i = 0; i < lines; i++) {
      paras.push(new WsdPara({ content: new WsdText({ defaultFontStyle: FONT_CJK }), paraStyleId: 0, lineSpacing1: 0, lineSpacing2: 100 }));
    }
  }

  return makeMergedTable({
    cols: 1,
    rows: 1,
    cellSpecs: [{ colStart: 0, rowStart: 0, colEnd: 1, rowEnd: 1, paragraphs: paras }],
    colWidths: [opts.widthUnits ?? 66000],
    rowHeights: [0],
    tplTable: opts.tplTable,
  });
}

// --- Document Layout Patching (verified against TestFile2.wsd) ---

export function encodeZwstr(s: string): Uint8Array {
  const safe = s.slice(0, 250);
  const utf16 = encodeUtf16Le(safe);
  const w = new BinWriter(4 + utf16.length);
  w.u8(0xff);
  w.u8(0xfe);
  w.u8(0xff);
  w.u8(utf16.length / 2);
  w.write(utf16);
  return w.bytes();
}

export function buildPageNumberBytes(opts: {
  fmt?: string;
  show?: boolean;
  showFirst?: boolean;
  vpos?: number; // 0=Top, 1=Bottom, 2=VCenter
  hpos?: number; // 0=Left, 1=Center, 2=Right
  numFmt?: number;
  fontId?: number;
  offsetV?: number;
  offsetH?: number;
}): Uint8Array {
  let flags = 0;
  if (!(opts.show ?? true)) flags |= 1;
  if (opts.showFirst ?? true) flags |= 2;
  flags |= ((opts.vpos ?? 1) & 7) << 2;
  flags |= ((opts.hpos ?? 1) & 7) << 5;
  flags |= ((opts.numFmt ?? 0) & 0xf) << 8;

  const w = new BinWriter(48);
  w.u16(flags);
  w.u16(opts.fontId ?? 0);
  w.i16(opts.offsetV ?? 50);
  w.i16(opts.offsetH ?? 50);
  w.write(encodeZwstr(opts.fmt ?? '第 #n 页 / 共 #c 页'));
  return w.bytes();
}

export function buildImageSheet(images: readonly Uint8Array[]): Uint8Array {
  const w = new BinWriter(64);
  w.u16(images.length);
  w.u16(images.length > 0 ? images.length - 1 : 0);
  images.forEach((imgBytes, idx) => {
    w.u16(idx);
    w.u32(0x00780078); // 120x120 DPI raster image
    w.u32(imgBytes.length);
    w.write(imgBytes);
    w.i32(-1);
  });
  return w.bytes();
}

export function buildHeaderOrFooter(
  text: string,
  fontStyle = STYLE_BODY,
  paraStyle = PARA_CENTER_BODY,
  widthUnits = 66000,
): Uint8Array {
  const w = new BinWriter(256);
  w.u8(1); // bit 0 = default header/footer
  w.u16(0x0180); // esFrameTable+4
  w.u32(1); // cell_count
  w.u16(1); // cols
  w.u16(1); // rows
  const p = makeStyledPara([[text, fontStyle]], paraStyle);
  const cell = new WsdCell({
    boxFlags: 0,
    paragraphs: [p],
    roleId: 0xffff,
    paraboxFlag: 0,
    cellFlags: 0,
    colStart: 0,
    rowStart: 0,
    colEnd: 1,
    rowEnd: 1,
    cellStyleId: 0,
  });
  cell.write(w);
  w.u16(0); // esCellEx+0x40
  w.u8(0);  // esCellEx+0x44
  w.u32(0); // border_color = none
  w.u16(0);
  w.u16(0);
  w.u16(0);
  w.u16(0);
  w.u16(0);
  w.i32(widthUnits);
  w.i32(0);
  return w.bytes();
}

const ORIG_PN_BYTES = new Uint8Array([
  0x27, 0x00, 0x00, 0x00, 0x32, 0x00, 0x32, 0x00,
  0xff, 0xfe, 0xff, 0x04, 0xb7, 0x00, 0x23, 0x00, 0x6e, 0x00, 0xb7, 0x00,
]);

export interface PatchWsdLayoutOptions {
  images: readonly Uint8Array[];
  headerText: string;
  footerText: string;
  showPageNumbers: boolean;
  showPageNumberOnFirstPage: boolean;
  pageNumFmt: string;
  pageNumVpos: number;
  pageNumHpos: number;
  paperWMm: number;
  paperHMm: number;
  marginsMm: readonly [number, number, number, number]; // left, top, right, bottom
}

export function patchDocumentLayout(
  origPrefix: Uint8Array,
  origSuffix: Uint8Array,
  opts: PatchWsdLayoutOptions,
): { prefixRaw: Uint8Array; suffixRaw: Uint8Array } {
  const pv = new DataView(origPrefix.buffer, origPrefix.byteOffset, origPrefix.byteLength);
  const sflags1 = pv.getUint32(0x0191, true);
  const sflags2 = pv.getUint32(0x0195, true);
  const psCnt = pv.getUint16(0x041b, true);
  const dpFlags = pv.getUint32(0x0853, true);

  const hasImages = opts.images.length > 0;
  const sflagsWriter = new BinWriter(8);
  sflagsWriter.u32(hasImages ? (sflags1 | 0x800) >>> 0 : sflags1);
  sflagsWriter.u32(hasImages ? (sflags2 | 0x800) >>> 0 : sflags2);
  const imgSheet = hasImages ? buildImageSheet(opts.images) : new Uint8Array(0);

  // 追加 3 个标准扩展段落样式: 16(段前分页+H2), 17(右对齐正文), 18(居中正文不入大纲)
  const extraPs = new BinWriter(27);
  extraPs.u16(16); extraPs.u8(0x01); extraPs.u32(0x00000402); extraPs.u16(0x20e4);
  extraPs.u16(17); extraPs.u8(0x01); extraPs.u32(0x00000c00); extraPs.u16(0x00e4);
  extraPs.u16(18); extraPs.u8(0x01); extraPs.u32(0x00000800); extraPs.u16(0x00e4);

  const psHdr = new BinWriter(4);
  psHdr.u16(psCnt + 3);
  psHdr.u16(18);

  // 纸张尺寸与边距（400 单位/mm）
  const pw = Math.round(opts.paperWMm * 400);
  const ph = Math.round(opts.paperHMm * 400);
  const [ml, mt, mr, mb] = opts.marginsMm.map((m) => Math.round(m * 400));
  const mstGeom = new BinWriter(28);
  mstGeom.i32(pw);
  mstGeom.i32(ph);
  mstGeom.i32(ml);
  mstGeom.i32(mt);
  mstGeom.i32(mr);
  mstGeom.i32(mb);
  mstGeom.u16(1200);
  mstGeom.u16(1200);

  const newPn = buildPageNumberBytes({
    fmt: opts.pageNumFmt,
    show: opts.showPageNumbers,
    showFirst: opts.showPageNumberOnFirstPage,
    vpos: opts.pageNumVpos,
    hpos: opts.pageNumHpos,
    offsetV: 50,
    offsetH: opts.pageNumHpos === 1 ? 50 : 20,
  });

  const usableWidth = Math.max(20000, pw - ml - mr);
  const hasHeaderFooter = Boolean(opts.headerText.trim() || opts.footerText.trim());
  const dpWriter = new BinWriter(4);
  dpWriter.u32(hasHeaderFooter ? (dpFlags | 0x0900) >>> 0 : dpFlags);

  let hfChunk: Uint8Array;
  if (hasHeaderFooter) {
    const hdrBytes = buildHeaderOrFooter(opts.headerText.trim(), STYLE_BODY, PARA_CENTER_BODY, usableWidth);
    const ftrBytes = buildHeaderOrFooter(opts.footerText.trim(), STYLE_BODY, PARA_BODY_LEFT, usableWidth);
    hfChunk = concatBytes([new Uint8Array([0x03]), hdrBytes, ftrBytes]);
  } else {
    hfChunk = origPrefix.slice(0x0868, 0x0869);
  }

  const newPrefix = concatBytes([
    origPrefix.slice(0x0000, 0x0191),
    sflagsWriter.bytes(),
    imgSheet,
    origPrefix.slice(0x0199, 0x041b),
    psHdr.bytes(),
    origPrefix.slice(0x041f, 0x04b9),
    extraPs.bytes(),
    origPrefix.slice(0x04b9, 0x04ca),
    mstGeom.bytes(),
    origPrefix.slice(0x04e6, 0x056f),
    newPn,
    origPrefix.slice(0x056f + ORIG_PN_BYTES.length, 0x0853),
    dpWriter.bytes(),
    origPrefix.slice(0x0857, 0x0868),
    hfChunk,
    origPrefix.slice(0x0869),
  ]);

  const pnIdx = findBytes(origSuffix, ORIG_PN_BYTES);
  const newSuffix =
    pnIdx >= 0
      ? concatBytes([
          origSuffix.slice(0, pnIdx),
          newPn,
          origSuffix.slice(pnIdx + ORIG_PN_BYTES.length),
        ])
      : origSuffix;

  return { prefixRaw: newPrefix, suffixRaw: newSuffix };
}
