/**
 * EduEditer (.wsd) Phase 2 递归二进制编解码器（纯 TypeScript 1:1 移植自 rea/wsd-tools/wsd_codec.py）
 *
 * 支持：
 * - 完整递归 esText / esTextLine / esPara / esEquBox
 * - 全部行内公式与考试题型对象（esBlankBox 0x10、esChoiBox 0x26、esTmplFrac..esTmplGiant、esTableAnchor 0x50）
 * - 嵌入式位图（esEmbedder -> esShapeHolder -> esSegImage）与原生可编辑矢量画布（esCanvas -> esShapeLine / esShapeCap）
 * - 与 Document1.wsd / TestFile1.wsd / TestFile2.wsd / demo_phase2_complete.wsd 100% 字节级无损回环兼容
 */

export const BODY_MARKER = new Uint8Array([
  0x80, 0x03, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00,
]);

export const TYPE_BLANK_BOX = 0x10;
export const TYPE_FRAC = 0x11;
export const TYPE_ROOT = 0x12;
export const TYPE_BRACE = 0x13;
export const TYPE_VECTOR = 0x14;
export const TYPE_ARROW = 0x15;
export const TYPE_SCRIPT = 0x16;
export const TYPE_MATRIX = 0x17;
export const TYPE_FUNC = 0x18;
export const TYPE_GIANT = 0x19;
export const TYPE_HORZ_BRACE = 0x1a;
export const TYPE_ARITH = 0x1b;
export const TYPE_TREE = 0x1c;
export const TYPE_CHEM = 0x1d;
export const TYPE_PINYIN = 0x1e;
export const TYPE_CIRCLED = 0x1f;
export const TYPE_SUPER = 0x21;
export const TYPE_ACC = 0x22;
export const TYPE_WORD_OBJ = 0x23;
export const TYPE_AUTO_TEXT = 0x24;
export const TYPE_PRIV_CHAR = 0x25;
export const TYPE_CHOI_BOX = 0x26;
export const TYPE_CHOICE = 0x27;
export const TYPE_BOX = 0x30;
export const TYPE_EMBEDDER = 0x40;
export const TYPE_TABLE = 0x50;
export const TYPE_TABLE_ALT = 0x80;
export const TYPE_CVS_ANCHOR = 0x81;
export const TYPE_BOOKMARK = 0x82;
export const TYPE_NOTE = 0xc0;

export const TYPE_NAMES: Readonly<Record<number, string>> = {
  0x10: 'esBlankBox',
  0x11: 'esTmplFrac',
  0x12: 'esTmplRoot',
  0x13: 'esTmplBrace',
  0x14: 'esTmplVector',
  0x15: 'esTmplArrow',
  0x16: 'esTmplScript',
  0x17: 'esTmplMatrix',
  0x18: 'esTmplFunc',
  0x19: 'esTmplGiant',
  0x1a: 'esTmplHorzBrace',
  0x1b: 'esTmplArith',
  0x1c: 'esTmplTree',
  0x1d: 'esTmplChem',
  0x1e: 'esTmplPinYin',
  0x1f: 'esTmplCirceld',
  0x21: 'esTmplSuper',
  0x22: 'esTmplAcc',
  0x23: 'esWordObj',
  0x24: 'esAutoText',
  0x25: 'esPrivateChar',
  0x26: 'esChoiBox',
  0x27: 'esChoice',
  0x30: 'esTmplBox',
  0x40: 'esEmbedder',
  0x50: 'esTableAnchor',
  0x80: 'esTableAnchor',
  0x81: 'esCvsAnchor',
  0x82: 'esTmplBookMark',
  0xc0: 'esTmplNote',
};

const PURE_TEXT_ITEM_TYPES = new Set([
  TYPE_FRAC,
  TYPE_ROOT,
  TYPE_BRACE,
  TYPE_VECTOR,
  TYPE_ARROW,
  TYPE_SCRIPT,
  TYPE_GIANT,
  TYPE_HORZ_BRACE,
  TYPE_ARITH,
  TYPE_CIRCLED,
]);

export function encodeUtf16Le(text: string): Uint8Array {
  const buf = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    buf[i * 2] = code & 0xff;
    buf[i * 2 + 1] = (code >>> 8) & 0xff;
  }
  return buf;
}

export function decodeUtf16Le(bytes: Uint8Array): string {
  const len = Math.floor(bytes.length / 2);
  const codes = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    codes[i] = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
  }
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < len; i += chunk) {
    out += String.fromCharCode(...codes.slice(i, i + chunk));
  }
  return out;
}

export function findBytes(haystack: Uint8Array, needle: Uint8Array, start = 0): number {
  outer: for (let i = start; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export class BinReader {
  public readonly data: Uint8Array;
  private readonly view: DataView;
  public pos: number;
  public readonly version: number;

  constructor(data: Uint8Array, pos = 0, version = 0x02000837) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.pos = pos;
    this.version = version;
  }

  public read(n: number): Uint8Array {
    if (this.pos + n > this.data.length) {
      throw new Error(`Unexpected EOF at 0x${this.pos.toString(16)} (wanted ${n} bytes)`);
    }
    const chunk = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return chunk;
  }

  public u8(): number {
    if (this.pos + 1 > this.data.length) throw new Error(`Unexpected EOF at 0x${this.pos.toString(16)}`);
    return this.data[this.pos++];
  }

  public u16(): number {
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  public i16(): number {
    const v = this.view.getInt16(this.pos, true);
    this.pos += 2;
    return v;
  }

  public u32(): number {
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  public i32(): number {
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  public f32(): number {
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
}

export class BinWriter {
  private buf: Uint8Array;
  private view: DataView;
  private length = 0;

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  public get size(): number {
    return this.length;
  }

  public write(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.ensure(bytes.length);
    this.buf.set(bytes, this.length);
    this.length += bytes.length;
  }

  public u8(v: number): void {
    this.ensure(1);
    this.buf[this.length++] = v & 0xff;
  }

  public u16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.length, v & 0xffff, true);
    this.length += 2;
  }

  public i16(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.length, v, true);
    this.length += 2;
  }

  public u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.length, v >>> 0, true);
    this.length += 4;
  }

  public i32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.length, v | 0, true);
    this.length += 4;
  }

  public f32(v: number): void {
    this.ensure(4);
    this.view.setFloat32(this.length, v, true);
    this.length += 4;
  }

  public bytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

export interface StyleRun {
  length: number;
  fontStyleId: number;
}

export type WsdInlineObject = WsdFormula | WsdTable | WsdChoiBox | WsdAutoText | WsdEmbedder;

export class WsdText {
  public defaultFontStyle: number;
  public text: string;
  public runs: StyleRun[];
  public specialItems: Array<[number, WsdInlineObject | number]>;

  constructor(opts?: {
    defaultFontStyle?: number;
    text?: string;
    runs?: StyleRun[];
    specialItems?: Array<[number, WsdInlineObject | number]>;
  }) {
    this.defaultFontStyle = opts?.defaultFontStyle ?? 0;
    this.text = opts?.text ?? '';
    this.runs = opts?.runs ?? [];
    this.specialItems = opts?.specialItems ?? [];
  }

  public write(w: BinWriter, version = 0x02000837): void {
    w.u16(this.defaultFontStyle);
    const utf16 = encodeUtf16Le(this.text);
    const charCount = utf16.length / 2;
    w.i32(charCount);
    if (charCount <= 0) return;
    w.write(utf16);
    const threshold = version < 0x2000634 ? 0x20 : 9;
    let normalCount = 0;
    for (let i = 0; i < this.text.length; i++) {
      if (this.text.charCodeAt(i) >= threshold) normalCount += 1;
    }
    const runs =
      this.runs.length === 0 && normalCount > 0
        ? [{ length: normalCount, fontStyleId: this.defaultFontStyle }]
        : this.runs;
    for (const r of runs) {
      w.u16(r.length);
      w.u16(r.fontStyleId);
    }
    for (const [cp, payload] of this.specialItems) {
      if (cp >= 4 && cp <= 8) {
        (payload as WsdInlineObject).write(w, version);
      } else {
        w.u16(payload as number);
      }
    }
  }
}

export function readText(r: BinReader): WsdText {
  const defaultFontStyle = r.u16();
  const charCount = r.i32();
  if (charCount <= 0) {
    return new WsdText({ defaultFontStyle });
  }
  const raw = r.read(charCount * 2);
  const text = decodeUtf16Le(raw);
  const threshold = r.version < 0x2000634 ? 0x20 : 9;
  const runs: StyleRun[] = [];
  let remainingInRun = 0;
  const specialCps: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp < threshold) {
      specialCps.push(cp);
    } else {
      if (remainingInRun === 0) {
        const rlen = r.u16();
        const rstyle = r.u16();
        runs.push({ length: rlen, fontStyleId: rstyle });
        remainingInRun = rlen;
      }
      remainingInRun -= 1;
    }
  }
  const specialItems: Array<[number, WsdInlineObject | number]> = [];
  for (const cp of specialCps) {
    if (cp >= 4 && cp <= 8) {
      specialItems.push([cp, readInlineObject(r)]);
    } else {
      specialItems.push([cp, r.u16()]);
    }
  }
  return new WsdText({ defaultFontStyle, text, runs, specialItems });
}

export class WsdTextLine {
  public content: WsdText;
  public lineExtra: number;

  constructor(opts?: { content?: WsdText; lineExtra?: number }) {
    this.content = opts?.content ?? new WsdText();
    this.lineExtra = opts?.lineExtra ?? 0;
  }

  public write(w: BinWriter, version = 0x02000837): void {
    this.content.write(w, version);
    w.i16(this.lineExtra);
  }
}

export function readTextLine(r: BinReader): WsdTextLine {
  const content = readText(r);
  const lineExtra = r.version > 0x01080620 ? r.i16() : 0;
  return new WsdTextLine({ content, lineExtra });
}

export class WsdEquBox {
  public boxFlags: number;
  public lines: WsdTextLine[];
  public roleId: number;
  public equExtra: number;

  constructor(opts?: {
    boxFlags?: number;
    lines?: WsdTextLine[];
    roleId?: number;
    equExtra?: number;
  }) {
    this.boxFlags = opts?.boxFlags ?? 0x0010;
    this.lines = opts?.lines ?? [];
    this.roleId = opts?.roleId ?? 0xffff;
    this.equExtra = opts?.equExtra ?? 0;
  }

  public write(w: BinWriter, version = 0x02000837): void {
    w.u16(this.boxFlags);
    w.u32(this.lines.length);
    for (const ln of this.lines) ln.write(w, version);
    w.u16(this.roleId);
    w.i16(this.equExtra);
  }
}

export function readEquBox(r: BinReader): WsdEquBox {
  const boxFlags = r.u16();
  const lineCount = r.u32();
  const lines: WsdTextLine[] = [];
  for (let i = 0; i < lineCount; i++) lines.push(readTextLine(r));
  const roleId = r.u16();
  const equExtra = r.i16();
  return new WsdEquBox({ boxFlags, lines, roleId, equExtra });
}

export class WsdPara {
  public content: WsdText;
  public paraStyleId: number;
  public lineSpacing1: number;
  public lineSpacing2: number;
  public extraU16: number;
  public extraI16: number;
  public propFlags: number;
  public propExtra: Uint8Array;

  constructor(opts?: {
    content?: WsdText;
    paraStyleId?: number;
    lineSpacing1?: number;
    lineSpacing2?: number;
    extraU16?: number;
    extraI16?: number;
    propFlags?: number;
    propExtra?: Uint8Array;
  }) {
    this.content = opts?.content ?? new WsdText();
    this.paraStyleId = opts?.paraStyleId ?? 1;
    this.lineSpacing1 = opts?.lineSpacing1 ?? 50;
    this.lineSpacing2 = opts?.lineSpacing2 ?? 150;
    this.extraU16 = opts?.extraU16 ?? 0;
    this.extraI16 = opts?.extraI16 ?? 0;
    this.propFlags = opts?.propFlags ?? 0;
    this.propExtra = opts?.propExtra ?? new Uint8Array(0);
  }

  public write(w: BinWriter, version = 0x02000837): void {
    this.content.write(w, version);
    w.u16(this.paraStyleId);
    w.i16(this.lineSpacing1);
    w.i16(this.lineSpacing2);
    w.u16(this.extraU16);
    w.i16(this.extraI16);
    w.u8(this.propFlags);
    w.write(this.propExtra);
  }
}

function popcount3(n: number): number {
  let c = 0;
  if (n & 1) c += 1;
  if (n & 2) c += 1;
  if (n & 4) c += 1;
  return c;
}

export function readPara(r: BinReader): WsdPara {
  const content = readText(r);
  let paraStyleId = r.u16();
  const ls1 = r.i16();
  if (paraStyleId & 0x8000) {
    paraStyleId &= 0x7fff;
    if (r.version > 0x01070613) r.u8();
  }
  const ls2 = r.version > 0x01080620 ? r.i16() : 0;
  const exU16 = r.version > 0x02000431 ? r.u16() : 0;
  const exI16 = r.version > 0x02000431 ? r.i16() : 0;
  const propFlags = r.u8();
  const propExtra = propFlags !== 0 ? r.read(popcount3(propFlags & 0x07) * 2).slice() : new Uint8Array(0);
  return new WsdPara({
    content,
    paraStyleId,
    lineSpacing1: ls1,
    lineSpacing2: ls2,
    extraU16: exU16,
    extraI16: exI16,
    propFlags,
    propExtra,
  });
}

export class WsdFormula {
  public typeId: number;
  public fontStyleId: number;
  public subtypeFlags: number;
  public slots: WsdEquBox[];
  public blankExtra: number;
  public matrixExtra: Uint8Array;
  public funcFloat: number;
  public funcName: string;
  public chemBonds: number[];
  public accChar: number;
  public accExtra: Uint8Array;

  constructor(opts: {
    typeId: number;
    fontStyleId?: number;
    subtypeFlags?: number;
    slots?: WsdEquBox[];
    blankExtra?: number;
    matrixExtra?: Uint8Array;
    funcFloat?: number;
    funcName?: string;
    chemBonds?: number[];
    accChar?: number;
    accExtra?: Uint8Array;
  }) {
    this.typeId = opts.typeId;
    this.fontStyleId = opts.fontStyleId ?? 9;
    this.subtypeFlags = opts.subtypeFlags ?? 0;
    this.slots = opts.slots ?? [];
    this.blankExtra = opts.blankExtra ?? 0;
    this.matrixExtra = opts.matrixExtra ?? new Uint8Array(0);
    this.funcFloat = opts.funcFloat ?? 0;
    this.funcName = opts.funcName ?? '';
    this.chemBonds = opts.chemBonds ?? [];
    this.accChar = opts.accChar ?? 0;
    this.accExtra = opts.accExtra ?? new Uint8Array(0);
  }

  public write(w: BinWriter, version = 0x02000837): void {
    w.u16(this.typeId);
    w.u16(this.fontStyleId);
    w.u16(this.subtypeFlags);
    if (this.typeId === TYPE_SUPER) return;
    if (this.typeId === TYPE_ACC) {
      w.u16(this.accChar);
      w.write(this.accExtra);
      return;
    }
    w.u8(this.slots.length);
    for (const s of this.slots) s.write(w, version);
    if (this.typeId === TYPE_BLANK_BOX) {
      w.u16(this.blankExtra);
    } else if (this.typeId === TYPE_MATRIX && (this.subtypeFlags & 0x8000)) {
      w.u8(this.matrixExtra.length);
      w.write(this.matrixExtra);
    } else if (this.typeId === TYPE_FUNC) {
      w.f32(this.funcFloat);
      const utf16 = encodeUtf16Le(this.funcName);
      w.u8(utf16.length / 2);
      w.write(utf16);
    } else if (this.typeId === TYPE_CHEM) {
      w.i16(this.chemBonds.length);
      for (const b of this.chemBonds) w.u16(b);
    }
  }
}

export class WsdCell {
  public boxFlags: number;
  public paragraphs: WsdPara[];
  public roleId: number;
  public paraboxFlag: number;
  public paraboxU32: number;
  public cellFlags: number;
  public colStart: number;
  public rowStart: number;
  public colEnd: number;
  public rowEnd: number;
  public cellStyleId: number;

  constructor(opts?: Partial<WsdCell>) {
    this.boxFlags = opts?.boxFlags ?? 0;
    this.paragraphs = opts?.paragraphs ?? [];
    this.roleId = opts?.roleId ?? 0xffff;
    this.paraboxFlag = opts?.paraboxFlag ?? 0;
    this.paraboxU32 = opts?.paraboxU32 ?? 0;
    this.cellFlags = opts?.cellFlags ?? 0;
    this.colStart = opts?.colStart ?? 0;
    this.rowStart = opts?.rowStart ?? 0;
    this.colEnd = opts?.colEnd ?? 1;
    this.rowEnd = opts?.rowEnd ?? 1;
    this.cellStyleId = opts?.cellStyleId ?? 1;
  }

  public write(w: BinWriter, version = 0x02000837): void {
    w.u16(this.boxFlags);
    w.u32(this.paragraphs.length);
    for (const p of this.paragraphs) p.write(w, version);
    w.u16(this.roleId);
    w.u8(this.paraboxFlag);
    if (this.paraboxFlag & 2) w.u32(this.paraboxU32);
    w.u16(this.cellFlags);
    w.u16(this.colStart);
    w.u16(this.rowStart);
    w.u16(this.colEnd);
    w.u16(this.rowEnd);
    w.u16(this.cellStyleId);
  }
}

export function readCell(r: BinReader): WsdCell {
  const boxFlags = r.u16();
  const paraCount = r.u32();
  const paragraphs: WsdPara[] = [];
  for (let i = 0; i < paraCount; i++) paragraphs.push(readPara(r));
  const roleId = r.u16();
  const paraboxFlag = r.u8();
  const paraboxU32 = paraboxFlag & 2 ? r.u32() : 0;
  const cellFlags = r.u16();
  const colStart = r.u16();
  const rowStart = r.u16();
  const colEnd = r.u16();
  const rowEnd = r.u16();
  const cellStyleId = r.u16();
  return new WsdCell({
    boxFlags,
    paragraphs,
    roleId,
    paraboxFlag,
    paraboxU32,
    cellFlags,
    colStart,
    rowStart,
    colEnd,
    rowEnd,
    cellStyleId,
  });
}

export class WsdTable {
  public typeId: number;
  public cols: number;
  public rows: number;
  public cells: WsdCell[];
  public borderColor: number;
  public tU16_2c: number;
  public tU16_2e: number;
  public tU16_30: number;
  public tU16_32: number;
  public tU16_34: number;
  public colWidths: number[];
  public rowHeights: number[];
  public dtI32_40: number;
  public dtI32_44: number;
  public dtU8_54: number;
  public dtU32_58: number;
  public dtU16_60: number;
  public dtU16_5c: number;
  public dtU16_62: number;
  public dtU16_5e: number;
  public roleId: number;

  constructor(opts?: Partial<WsdTable>) {
    this.typeId = opts?.typeId ?? TYPE_TABLE;
    this.cols = opts?.cols ?? 0;
    this.rows = opts?.rows ?? 0;
    this.cells = opts?.cells ?? [];
    this.borderColor = opts?.borderColor ?? 0;
    this.tU16_2c = opts?.tU16_2c ?? 0;
    this.tU16_2e = opts?.tU16_2e ?? 0;
    this.tU16_30 = opts?.tU16_30 ?? 0;
    this.tU16_32 = opts?.tU16_32 ?? 0;
    this.tU16_34 = opts?.tU16_34 ?? 0;
    this.colWidths = opts?.colWidths ?? [];
    this.rowHeights = opts?.rowHeights ?? [];
    this.dtI32_40 = opts?.dtI32_40 ?? 0;
    this.dtI32_44 = opts?.dtI32_44 ?? 0;
    this.dtU8_54 = opts?.dtU8_54 ?? 0;
    this.dtU32_58 = opts?.dtU32_58 ?? 0;
    this.dtU16_60 = opts?.dtU16_60 ?? 0;
    this.dtU16_5c = opts?.dtU16_5c ?? 0;
    this.dtU16_62 = opts?.dtU16_62 ?? 0;
    this.dtU16_5e = opts?.dtU16_5e ?? 0;
    this.roleId = opts?.roleId ?? 0xffff;
  }

  public write(w: BinWriter, version = 0x02000837): void {
    w.u16(this.typeId);
    w.u32(this.cells.length);
    w.u16(this.cols);
    w.u16(this.rows);
    for (const c of this.cells) c.write(w, version);
    w.u32(this.borderColor);
    w.u16(this.tU16_2c);
    w.u16(this.tU16_2e);
    w.u16(this.tU16_30);
    w.u16(this.tU16_32);
    w.u16(this.tU16_34);
    for (const cw of this.colWidths) w.i32(cw);
    for (const rh of this.rowHeights) w.i32(rh);
    w.i32(this.dtI32_40);
    w.i32(this.dtI32_44);
    w.u8(this.dtU8_54);
    w.u32(this.dtU32_58);
    w.u16(this.dtU16_60);
    w.u16(this.dtU16_5c);
    w.u16(this.dtU16_62);
    w.u16(this.dtU16_5e);
    w.u16(this.roleId);
  }
}

export function readTable(r: BinReader, typeId: number): WsdTable {
  const cellCount = r.u32();
  const cols = r.u16();
  const rows = r.u16();
  const cells: WsdCell[] = [];
  for (let i = 0; i < cellCount; i++) cells.push(readCell(r));
  const borderColor = r.u32();
  const tU16_2c = r.u16();
  const tU16_2e = r.u16();
  const tU16_30 = r.u16();
  const tU16_32 = r.u16();
  const tU16_34 = r.u16();
  const colWidths: number[] = [];
  for (let i = 0; i < cols; i++) colWidths.push(r.i32());
  const rowHeights: number[] = [];
  for (let i = 0; i < rows; i++) rowHeights.push(r.i32());
  const dtI32_40 = r.i32();
  const dtI32_44 = r.i32();
  const dtU8_54 = r.u8();
  const dtU32_58 = r.u32();
  const dtU16_60 = r.u16();
  const dtU16_5c = r.u16();
  const dtU16_62 = r.u16();
  const dtU16_5e = r.u16();
  const roleId = r.u16();
  return new WsdTable({
    typeId,
    cols,
    rows,
    cells,
    borderColor,
    tU16_2c,
    tU16_2e,
    tU16_30,
    tU16_32,
    tU16_34,
    colWidths,
    rowHeights,
    dtI32_40,
    dtI32_44,
    dtU8_54,
    dtU32_58,
    dtU16_60,
    dtU16_5c,
    dtU16_62,
    dtU16_5e,
    roleId,
  });
}

/**
 * 原生选择题/判断题括号框对象（esChoiBox, type_id = 0x26）
 * - flags70: 0x1000=单选, 0x2000=多选, 0x3000=判断 | (score & 0x3FF)
 * - options: 第一串（如 "ABCD" / "√×"）
 * - answer: 第二串（如 "C" — 直接显示在括号内 "( C )"）
 */
export class WsdChoiBox {
  public fontStyleId: number;
  public subtypeFlags: number;
  public flags70: number;
  public options: string;
  public answer: string;

  constructor(opts?: {
    fontStyleId?: number;
    subtypeFlags?: number;
    flags70?: number;
    options?: string;
    answer?: string;
  }) {
    this.fontStyleId = opts?.fontStyleId ?? 0;
    this.subtypeFlags = opts?.subtypeFlags ?? 0;
    this.flags70 = opts?.flags70 ?? 0x1000;
    this.options = opts?.options ?? 'ABCD';
    this.answer = opts?.answer ?? '';
  }

  public write(w: BinWriter): void {
    w.u16(TYPE_CHOI_BOX);
    w.u16(this.fontStyleId);
    w.u16(this.subtypeFlags);
    w.u16(this.flags70);
    const b1 = encodeUtf16Le(this.options);
    const b2 = encodeUtf16Le(this.answer);
    w.u8(b1.length / 2);
    w.u8(b2.length / 2);
    if (b1.length > 0) w.write(b1);
    if (b2.length > 0) w.write(b2);
  }
}

export class WsdAutoText {
  public fontStyleId: number;
  public subtypeFlags: number;
  public scale: number;

  constructor(opts?: { fontStyleId?: number; subtypeFlags?: number; scale?: number }) {
    this.fontStyleId = opts?.fontStyleId ?? 0;
    this.subtypeFlags = opts?.subtypeFlags ?? 0x20;
    this.scale = opts?.scale ?? 1.0;
  }

  public write(w: BinWriter): void {
    w.u16(TYPE_AUTO_TEXT);
    w.u16(this.fontStyleId);
    w.u16(this.subtypeFlags);
    w.f32(this.scale);
    w.u8(0);
  }
}

export class WsdEmbedder {
  public fontStyleId: number;
  public subtypeFlags: number;
  public canvasRaw: Uint8Array;
  public embedderExtra: number;

  constructor(opts?: {
    fontStyleId?: number;
    subtypeFlags?: number;
    canvasRaw?: Uint8Array;
    embedderExtra?: number;
  }) {
    this.fontStyleId = opts?.fontStyleId ?? 0;
    this.subtypeFlags = opts?.subtypeFlags ?? 0;
    this.canvasRaw = opts?.canvasRaw ?? new Uint8Array(0);
    this.embedderExtra = opts?.embedderExtra ?? 0;
  }

  public write(w: BinWriter): void {
    w.u16(TYPE_EMBEDDER);
    w.u16(this.fontStyleId);
    w.u16(this.subtypeFlags);
    w.write(this.canvasRaw);
    w.i32(this.embedderExtra);
  }
}

function writePen(cw: BinWriter, colorArgb = 0xff000000, dashStyle = 0, width = 100): void {
  cw.u32(colorArgb);
  cw.i32(dashStyle);
  cw.i32(width);
}

export function vecLine(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color = 0xff000000,
  width = 100,
  dash = 0,
): Uint8Array {
  const cw = new BinWriter(64);
  cw.u16(0x3109);
  cw.u32(0x04070007);
  cw.u16(0xffff);
  cw.u16(0x4701);
  cw.u8(0);
  cw.u16(2);
  cw.i32(Math.round(x1));
  cw.i32(Math.round(y1));
  cw.i32(Math.round(x2));
  cw.i32(Math.round(y2));
  writePen(cw, color, dash, width);
  return cw.bytes();
}

export function vecPolyline(
  points: ReadonlyArray<readonly [number, number]>,
  color = 0xff000000,
  width = 100,
  dash = 0,
): Uint8Array {
  const cw = new BinWriter(32 + points.length * 8);
  cw.u16(0x3109);
  cw.u32(0x04070007);
  cw.u16(0xffff);
  cw.u16(0x4702);
  cw.u8(0);
  cw.u16(points.length);
  for (const [x, y] of points) {
    cw.i32(Math.round(x));
    cw.i32(Math.round(y));
  }
  writePen(cw, color, dash, width);
  return cw.bytes();
}

export function vecArrow(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color = 0xff000000,
  width = 100,
  dash = 0,
  startCap = 0x0400,
  endCap = 0x0402,
): Uint8Array {
  const cw = new BinWriter(64);
  cw.u16(0x320b);
  cw.u32(0x04070037);
  cw.u16(0xffff);
  cw.u16(0x5004);
  cw.u8(0);
  cw.u16(2);
  cw.i32(Math.round(x1));
  cw.i32(Math.round(y1));
  cw.i32(Math.round(x2));
  cw.i32(Math.round(y2));
  cw.u8(0x80);
  writePen(cw, color, dash, width);
  cw.u16(startCap);
  cw.u16(endCap);
  return cw.bytes();
}

export function vecRect(
  left: number,
  top: number,
  right: number,
  bottom: number,
  color = 0xff000000,
  width = 100,
  dash = 0,
): Uint8Array {
  const cw = new BinWriter(64);
  cw.u16(0x3109);
  cw.u32(0x04070007);
  cw.u16(0xffff);
  cw.u16(0x4281);
  cw.u8(0);
  cw.u16(2);
  cw.i32(Math.round(left));
  cw.i32(Math.round(top));
  cw.i32(Math.round(right));
  cw.i32(Math.round(bottom));
  cw.u8(0);
  cw.f32(0.0);
  writePen(cw, color, dash, width);
  return cw.bytes();
}

export function vecCircle(
  cx: number,
  cy: number,
  rx: number,
  ry?: number,
  color = 0xff000000,
  width = 100,
  dash = 0,
): Uint8Array {
  const effRy = ry ?? rx;
  const cw = new BinWriter(64);
  cw.u16(0x3109);
  cw.u32(0x04070007);
  cw.u16(0xffff);
  cw.u16(0x4284);
  cw.u8(0);
  cw.u16(0);
  cw.f32(rx);
  cw.f32(cx);
  cw.f32(cy);
  cw.f32(effRy);
  writePen(cw, color, dash, width);
  return cw.bytes();
}

export function vecPolygon(
  cx: number,
  cy: number,
  radius: number,
  sides = 5,
  angleRad = 0.0,
  color = 0xff000000,
  width = 100,
  dash = 0,
): Uint8Array {
  const cw = new BinWriter(64);
  cw.u16(0x3109);
  cw.u32(0x04070007);
  cw.u16(0xffff);
  cw.u16(0x4286);
  cw.u8(0);
  cw.u8(sides + 1); // esSegPolygon::Build uses (stored_n - 1) edges
  cw.i32(Math.round(cx));
  cw.i32(Math.round(cy));
  cw.f32(angleRad);
  cw.i32(Math.round(radius));
  writePen(cw, color, dash, width);
  return cw.bytes();
}

const REFLINE_HDR = new Uint8Array([0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
const IMAGE_BRIGHTNESS_CONTRAST = new Uint8Array([0x10, 0x80, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00]);

export function makeVectorCanvasEmbedder(
  widthUnits: number,
  heightUnits: number,
  shapes: readonly Uint8Array[],
  autoFit = true,
): WsdEmbedder {
  const cw = new BinWriter(128 + shapes.length * 64);
  cw.u16(0x2020);
  cw.u16(0xffff);
  cw.write(REFLINE_HDR);
  cw.i16(0);
  cw.i16(0);
  cw.u32(autoFit ? 0x00000000 : 0x00001000);
  cw.u32(0);
  cw.u32(shapes.length);
  for (const sh of shapes) cw.write(sh);
  if (autoFit) {
    cw.i16(50);
    cw.i16(50);
    cw.i16(50);
    cw.i16(50);
  } else {
    cw.i32(0);
    cw.i32(0);
    cw.i32(Math.round(widthUnits));
    cw.i32(Math.round(heightUnits));
  }
  cw.u8(0);
  return new WsdEmbedder({ canvasRaw: cw.bytes(), embedderExtra: 0 });
}

export function makeImageEmbedder(imgId: number, widthUnits: number, heightUnits: number): WsdEmbedder {
  const w = Math.max(400, Math.round(widthUnits));
  const h = Math.max(400, Math.round(heightUnits));
  const cw = new BinWriter(160);
  cw.u16(0x2020);
  cw.u16(0xffff);
  cw.write(REFLINE_HDR);
  cw.i16(0);
  cw.i16(0);
  cw.u32(0x00001000);
  cw.u32(0);
  cw.u32(1);
  // esShapeHolder (0x3908)
  cw.u16(0x3908);
  cw.u32(0x04001007);
  cw.u16(0xffff);
  // esSegImage (0xA010)
  cw.u16(0xa010);
  cw.u8(0);
  cw.u16(3);
  cw.i32(0);
  cw.i32(0);
  cw.i32(w);
  cw.i32(h);
  cw.i32(0);
  cw.i32(0);
  cw.u8(0x18);
  cw.f32(w / Math.max(1.0, h));
  cw.u16(0);
  cw.u8(0xff);
  cw.u16(imgId);
  cw.write(IMAGE_BRIGHTNESS_CONTRAST);
  // esPenInfo (12B) + esShapeHolder+0x5c
  cw.u32(0);
  cw.i32(0);
  cw.i32(0);
  cw.u32(0);
  // esCanvas tagRECT + identity matrix
  cw.i32(0);
  cw.i32(0);
  cw.i32(w);
  cw.i32(h);
  cw.u8(0);
  return new WsdEmbedder({ canvasRaw: cw.bytes(), embedderExtra: 0 });
}

export function readInlineObject(r: BinReader): WsdInlineObject {
  const typeId = r.u16();
  if (typeId === TYPE_TABLE || typeId === TYPE_TABLE_ALT) {
    return readTable(r, typeId);
  }
  const fontStyleId = r.u16();
  const subtypeFlags = r.u16();

  if (typeId === TYPE_SUPER) {
    return new WsdFormula({ typeId, fontStyleId, subtypeFlags });
  }
  if (typeId === TYPE_ACC) {
    const accChar = r.u16();
    const accExtra = r.read(subtypeFlags * 2).slice();
    return new WsdFormula({ typeId, fontStyleId, subtypeFlags, accChar, accExtra });
  }
  if (
    PURE_TEXT_ITEM_TYPES.has(typeId)
    || typeId === TYPE_BLANK_BOX
    || typeId === TYPE_MATRIX
    || typeId === TYPE_FUNC
    || typeId === TYPE_CHEM
  ) {
    const slotCount = r.u8();
    const slots: WsdEquBox[] = [];
    for (let i = 0; i < slotCount; i++) slots.push(readEquBox(r));
    const obj = new WsdFormula({ typeId, fontStyleId, subtypeFlags, slots });
    if (typeId === TYPE_BLANK_BOX) {
      obj.blankExtra = r.u16();
    } else if (typeId === TYPE_MATRIX && (subtypeFlags & 0x8000)) {
      const mlen = r.u8();
      obj.matrixExtra = r.read(mlen).slice();
    } else if (typeId === TYPE_FUNC) {
      obj.funcFloat = r.f32();
      const flen = r.u8();
      obj.funcName = flen > 0 ? decodeUtf16Le(r.read(flen * 2)) : '';
    } else if (typeId === TYPE_CHEM) {
      const bcount = r.i16();
      const bonds: number[] = [];
      for (let i = 0; i < Math.max(0, bcount); i++) bonds.push(r.u16());
      obj.chemBonds = bonds;
    }
    return obj;
  }

  if (typeId === TYPE_CHOI_BOX) {
    const flags70 = r.u16();
    const len1 = r.u8();
    const len2 = r.u8();
    const s1 = len1 > 0 ? decodeUtf16Le(r.read(len1 * 2)) : '';
    const s2 = len2 > 0 ? decodeUtf16Le(r.read(len2 * 2)) : '';
    return new WsdChoiBox({ fontStyleId, subtypeFlags, flags70, options: s1, answer: s2 });
  }

  if (typeId === TYPE_AUTO_TEXT) {
    const scale = r.f32();
    const alen = r.u8();
    if (alen > 0) r.read(alen * 2);
    return new WsdAutoText({ fontStyleId, subtypeFlags, scale });
  }

  if (typeId === TYPE_EMBEDDER) {
    const start = r.pos;
    r.u16(); // canvas id
    r.u16(); // role
    r.read(12); // esRefLine
    const n1 = r.i16();
    const n2 = r.i16();
    if (n1 > 0) r.read(n1 * 4);
    if (n2 > 0) r.read(n2 * 4);
    const cFlags = r.u32();
    r.u32(); // c_extra
    const shapeCount = r.u32();
    for (let s = 0; s < shapeCount; s++) {
      const shId = r.u16();
      const shFlags = r.u32();
      r.u16(); // sh_role
      if (shId !== 0x330f) {
        const segId = r.u16();
        const mFlags = r.u8();
        for (let bit = 0; bit < 6; bit++) {
          if (mFlags & (1 << bit)) r.f32();
        }
        if (segId === 0x4286) {
          r.u8();
          r.i32();
          r.i32();
          r.f32();
          r.i32();
        } else {
          const npts = r.u16();
          r.read(npts * 8);
          if (segId === 0x4701 || segId === 0x4702) {
            // no extra
          } else if (segId === 0x5004) {
            r.u8();
          } else if (segId === 0x4281) {
            r.u8();
            r.f32();
          } else if (segId === 0x4284) {
            r.f32();
            r.f32();
            r.f32();
            r.f32();
          } else if (segId === 0xa010) {
            r.u8();
            r.f32();
            const tb = r.u16();
            if (tb === 7) throw new Error('esSegHolder nested textbox not supported');
            r.u8();
            r.u16();
            r.read(8);
          } else {
            throw new Error(`Unsupported seg_id 0x${segId.toString(16)}`);
          }
        }
      }
      r.read(12); // esPenInfo
      if (shId === 0x320b) {
        if (shFlags & 0x30) {
          r.u16();
          r.u16();
        }
      } else if (shId === 0x3908) {
        const hFlags = r.u32();
        if (hFlags & 0x20000000) r.u16();
        if (hFlags & 0x80000000) r.read(0x28);
      } else if (shId !== 0x3109) {
        throw new Error(`Unsupported shape_id 0x${shId.toString(16)}`);
      }
    }
    if (cFlags & 0x1000) {
      r.read(16);
    } else if (cFlags & 0x2000) {
      const nc = r.u16();
      r.read(nc * 8);
    } else {
      r.read(8);
    }
    const cm = r.u8();
    for (let bit = 0; bit < 6; bit++) {
      if (cm & (1 << bit)) r.f32();
    }
    const canvasRaw = r.data.slice(start, r.pos);
    const embedderExtra = r.i32();
    return new WsdEmbedder({ fontStyleId, subtypeFlags, canvasRaw, embedderExtra });
  }

  throw new Error(`Unsupported inline object type 0x${typeId.toString(16)} (${TYPE_NAMES[typeId] ?? '?'})`);
}

export class WsdDocument {
  public prefixRaw: Uint8Array;
  public paragraphs: WsdPara[];
  public suffixRaw: Uint8Array;
  public version: number;

  constructor(opts: {
    prefixRaw: Uint8Array;
    paragraphs: WsdPara[];
    suffixRaw: Uint8Array;
    version: number;
  }) {
    this.prefixRaw = opts.prefixRaw;
    this.paragraphs = opts.paragraphs;
    this.suffixRaw = opts.suffixRaw;
    this.version = opts.version;
  }

  public toBytes(): Uint8Array {
    const w = new BinWriter(this.prefixRaw.length + this.suffixRaw.length + 1024);
    w.write(this.prefixRaw);
    w.u32(this.paragraphs.length);
    for (const p of this.paragraphs) p.write(w, this.version);
    w.write(this.suffixRaw);
    const totalSize = w.size + 8;
    w.u32(totalSize);
    w.u32(0xffffffff);
    return w.bytes();
  }
}

const WSD_MAGIC = new Uint8Array([0x00, 0x57, 0x53, 0x54, 0x55, 0x44, 0x49, 0x4f]); // \x00WSTUDIO

export function readWsd(data: Uint8Array): WsdDocument {
  if (data.length < 24) throw new Error('WSD buffer too short');
  for (let i = 0; i < 8; i++) {
    if (data[i] !== WSD_MAGIC[i]) throw new Error('Invalid WSD magic header');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = view.getUint32(8, true);
  const declaredSize = view.getUint32(data.length - 8, true);
  const endMarker = view.getUint32(data.length - 4, true);
  if (declaredSize !== data.length || endMarker !== 0xffffffff) {
    throw new Error(`Invalid WSD trailer: declared=${declaredSize}, actual=${data.length}`);
  }
  const markerPos = findBytes(data, BODY_MARKER);
  if (markerPos < 0) throw new Error('WSD body marker not found');
  const paraCountPos = markerPos + BODY_MARKER.length;
  const r = new BinReader(data, paraCountPos, version);
  const paraCount = r.u32();
  const paragraphs: WsdPara[] = [];
  for (let i = 0; i < paraCount; i++) paragraphs.push(readPara(r));
  return new WsdDocument({
    prefixRaw: data.slice(0, paraCountPos),
    paragraphs,
    suffixRaw: data.slice(r.pos, data.length - 8),
    version,
  });
}

export function writeWsd(doc: WsdDocument): Uint8Array {
  return doc.toBytes();
}

export function formatInlineObj(obj: WsdInlineObject): string {
  if (obj instanceof WsdTable) {
    return `<TABLE ${obj.rows}x${obj.cols}>`;
  }
  if (obj instanceof WsdChoiBox) {
    return `<CHOI_BOX(opts=${obj.options}, ans=${obj.answer})>`;
  }
  if (obj instanceof WsdAutoText) {
    return `<AUTO_TEXT(0x${obj.subtypeFlags.toString(16)})>`;
  }
  if (obj instanceof WsdEmbedder) {
    return `<CANVAS_EMBEDDER(${obj.canvasRaw.length}B)>`;
  }
  const name = TYPE_NAMES[obj.typeId] ?? `0x${obj.typeId.toString(16)}`;
  const slots = obj.slots
    .map((s) => s.lines.map((ln) => formatWsdText(ln.content)).join('|'))
    .join(', ');
  return `<${name}(flags=0x${obj.subtypeFlags.toString(16)}): ${slots}>`;
}

export function formatWsdText(t: WsdText): string {
  const out: string[] = [];
  let idx = 0;
  for (let i = 0; i < t.text.length; i++) {
    const cp = t.text.charCodeAt(i);
    if (cp >= 4 && cp <= 8) {
      const item = t.specialItems[idx++];
      if (item) out.push(formatInlineObj(item[1] as WsdInlineObject));
    } else if (cp < 9) {
      idx++;
      out.push(`\\x0${cp}`);
    } else {
      out.push(t.text[i]);
    }
  }
  return out.join('');
}
