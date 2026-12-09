import type { VectorPrimitive } from '../model/types';

export interface SvgVectorExtractionResult {
  width: number;
  height: number;
  primitives: VectorPrimitive[];
}

function parseColorToArgb(raw: string | undefined, fallback = 0xff000000): number {
  if (!raw || raw === 'none' || raw === 'transparent') return fallback;
  const s = raw.trim().toLowerCase();
  const named: Record<string, number> = {
    black: 0xff000000,
    white: 0xffffffff,
    red: 0xffc00000,
    blue: 0xff0070c0,
    green: 0xff008000,
    gray: 0xff666666,
    grey: 0xff666666,
    orange: 0xffea580c,
    purple: 0xff7c3aed,
    currentcolor: 0xff111827,
  };
  if (s in named) return named[s];
  const hex6 = s.match(/^#([0-9a-f]{6})$/);
  if (hex6) return (0xff000000 | parseInt(hex6[1], 16)) >>> 0;
  const hex3 = s.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    const [r, g, b] = hex3[1];
    return (0xff000000 | parseInt(`${r}${r}${g}${g}${b}${b}`, 16)) >>> 0;
  }
  const rgb = s.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (rgb) {
    return (
      (0xff000000
        | ((Math.min(255, Number(rgb[1])) & 0xff) << 16)
        | ((Math.min(255, Number(rgb[2])) & 0xff) << 8)
        | (Math.min(255, Number(rgb[3])) & 0xff))
      >>> 0
    );
  }
  return fallback;
}

function parseAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = tag.match(re);
  return m ? (m[1] ?? m[2]) : undefined;
}

function parseNum(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

function parseDash(tag: string): 0 | 1 | 2 {
  const dash = parseAttr(tag, 'stroke-dasharray');
  if (!dash || dash === 'none') return 0;
  const nums = dash.split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length === 0) return 0;
  return nums[0] <= 2 ? 2 : 1;
}

function parseStrokeWidth(tag: string): number {
  const sw = parseNum(parseAttr(tag, 'stroke-width'), 1.5);
  return Math.max(60, Math.min(240, Math.round(sw * 60)));
}

/**
 * 尝试将纯几何 SVG（仅含 line / polyline / polygon / rect / circle / ellipse）提取为
 * EduEditor `.wsd` 原生可编辑矢量图元（esCanvas）。
 *
 * 若 SVG 包含 `<text>`、`<path>`（含贝塞尔曲线）、`<image>`、`<foreignObject>`、`<filter>` 等，
 * 返回 `null`，让调用方无缝回退到高分辨率 PNG 位图嵌入，保证视觉 100% 完整不丢失文字或曲线。
 */
export function extractSvgVectorPrimitives(svgMarkup: string): SvgVectorExtractionResult | null {
  const trimmed = svgMarkup.trim();
  if (!trimmed.startsWith('<svg')) return null;

  // 若包含文字、复杂路径、渐变/滤镜/嵌入图或坐标变换，直接回退为位图
  if (/<(text|tspan|path|image|foreignObject|filter|linearGradient|radialGradient|clipPath|mask)\b/i.test(trimmed)) {
    return null;
  }
  if (/\btransform\s*=/i.test(trimmed)) {
    return null;
  }

  const svgTagMatch = trimmed.match(/<svg\b[^>]*>/i);
  if (!svgTagMatch) return null;
  const svgTag = svgTagMatch[0];

  let minX = 0;
  let minY = 0;
  let vbW = parseNum(parseAttr(svgTag, 'width'), 300);
  let vbH = parseNum(parseAttr(svgTag, 'height'), 200);
  const viewBox = parseAttr(svgTag, 'viewBox');
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      [minX, minY, vbW, vbH] = parts;
    }
  }
  if (vbW <= 0 || vbH <= 0) return null;

  const primitives: VectorPrimitive[] = [];
  const shapeTagRe = /<(line|rect|circle|ellipse|polyline|polygon)\b[^>]*\/?>/gi;
  let match: RegExpExecArray | null;

  while ((match = shapeTagRe.exec(trimmed)) !== null) {
    const kind = match[1].toLowerCase();
    const tag = match[0];
    const stroke = parseAttr(tag, 'stroke');
    const fill = parseAttr(tag, 'fill');
    const colorArgb = parseColorToArgb(stroke && stroke !== 'none' ? stroke : fill, 0xff111827);
    const width = parseStrokeWidth(tag);
    const dash = parseDash(tag);

    if (kind === 'line') {
      const x1 = parseNum(parseAttr(tag, 'x1')) - minX;
      const y1 = parseNum(parseAttr(tag, 'y1')) - minY;
      const x2 = parseNum(parseAttr(tag, 'x2')) - minX;
      const y2 = parseNum(parseAttr(tag, 'y2')) - minY;
      const hasStart = Boolean(parseAttr(tag, 'marker-start'));
      const hasEnd = Boolean(parseAttr(tag, 'marker-end'));
      if (hasStart || hasEnd) {
        primitives.push({
          kind: 'arrow',
          colorArgb,
          width,
          dash,
          x1,
          y1,
          x2,
          y2,
          startCap: hasStart,
          endCap: hasEnd,
        });
      } else {
        primitives.push({ kind: 'line', colorArgb, width, dash, x1, y1, x2, y2 });
      }
    } else if (kind === 'rect') {
      const x = parseNum(parseAttr(tag, 'x')) - minX;
      const y = parseNum(parseAttr(tag, 'y')) - minY;
      const w = parseNum(parseAttr(tag, 'width'));
      const h = parseNum(parseAttr(tag, 'height'));
      if (w > 0 && h > 0) {
        primitives.push({
          kind: 'rect',
          colorArgb,
          width,
          dash,
          x1: x,
          y1: y,
          x2: x + w,
          y2: y + h,
        });
      }
    } else if (kind === 'circle') {
      const cx = parseNum(parseAttr(tag, 'cx')) - minX;
      const cy = parseNum(parseAttr(tag, 'cy')) - minY;
      const r = parseNum(parseAttr(tag, 'r'));
      if (r > 0) {
        primitives.push({ kind: 'circle', colorArgb, width, dash, cx, cy, r });
      }
    } else if (kind === 'ellipse') {
      const cx = parseNum(parseAttr(tag, 'cx')) - minX;
      const cy = parseNum(parseAttr(tag, 'cy')) - minY;
      const rx = parseNum(parseAttr(tag, 'rx'));
      const ry = parseNum(parseAttr(tag, 'ry'));
      if (rx > 0 && ry > 0) {
        if (Math.abs(rx - ry) < 0.5) {
          primitives.push({ kind: 'circle', colorArgb, width, dash, cx, cy, r: rx });
        } else {
          // 椭圆转为平滑 36 点闭合折线（与 PHASE2_SUMMARY_AND_MAPPING.md 一致）
          const pts: Array<[number, number]> = [];
          const segments = 36;
          for (let k = 0; k <= segments; k++) {
            const theta = (2 * Math.PI * k) / segments;
            pts.push([cx + rx * Math.cos(theta), cy + ry * Math.sin(theta)]);
          }
          primitives.push({ kind: 'polyline', colorArgb, width, dash, points: pts });
        }
      }
    } else if (kind === 'polyline' || kind === 'polygon') {
      const ptsRaw = parseAttr(tag, 'points') ?? '';
      const nums = ptsRaw.trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
      const pts: Array<[number, number]> = [];
      for (let k = 0; k + 1 < nums.length; k += 2) {
        pts.push([nums[k] - minX, nums[k + 1] - minY]);
      }
      if (pts.length >= 2) {
        if (kind === 'polygon') pts.push(pts[0]);
        primitives.push({ kind: 'polyline', colorArgb, width, dash, points: pts });
      }
    }
  }

  if (primitives.length === 0) return null;
  return { width: vbW, height: vbH, primitives };
}
