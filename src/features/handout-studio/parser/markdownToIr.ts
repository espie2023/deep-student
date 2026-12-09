import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { PhrasingContent, Root, RootContent } from 'mdast';
import type { GraphicKind, HandoutBlockIR, HandoutInlineNode } from '../model/types';

const GRAPHIC_LANG_MAP: Record<string, GraphicKind> = {
  svg: 'svg',
  mermaid: 'mermaid',
  smiles: 'smiles',
  dot: 'dot',
  graphviz: 'dot',
  'vega-lite': 'vega-lite',
  vegalite: 'vega-lite',
  wavedrom: 'wavedrom',
  abc: 'abc',
  mol: 'molecule-2d',
  sdf: 'molecule-2d',
  'molecule-2d': 'molecule-2d',
  pdb: 'molecule-3d',
  'molecule-3d': 'molecule-3d',
  geojson: 'geojson',
};

function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * 规范化常见 LaTeX 数学定界符，将 `\( ... \)` / `\[ ... \]` 转为 remark-math 识别的 `$ ... $` / `$$ ... $$`
 * （跳过代码块内部）
 */
export function normalizeMathDelimiters(markdown: string): string {
  if (!markdown) return '';
  const parts = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part; // 代码块内原样保留
      return part
        .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);
    })
    .join('');
}

function splitInlineSmiles(
  text: string,
  style: { bold?: boolean; italic?: boolean; underline?: boolean },
): HandoutInlineNode[] {
  const re = /\\smiles\{([^}]+)\}/g;
  if (!re.test(text)) {
    return [{ kind: 'text', text, ...style }];
  }
  re.lastIndex = 0;
  const out: HandoutInlineNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      out.push({ kind: 'text', text: text.slice(last, match.index), ...style });
    }
    const smiles = match[1].trim();
    if (smiles) {
      out.push({
        kind: 'graphic_inline',
        assetKey: `graphic:smiles:${simpleHash(smiles)}`,
        graphicKind: 'smiles',
        source: smiles,
      });
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    out.push({ kind: 'text', text: text.slice(last), ...style });
  }
  return out;
}

function phrasingToInlineNodes(
  nodes: PhrasingContent[],
  style: { bold?: boolean; italic?: boolean; underline?: boolean } = {},
): HandoutInlineNode[] {
  const out: HandoutInlineNode[] = [];
  for (const node of nodes) {
    if (node.type === 'inlineMath') {
      out.push({ kind: 'math', latex: node.value.trim(), display: false });
    } else if (node.type === 'image') {
      out.push({
        kind: 'image',
        assetKey: node.url,
        src: node.url,
        alt: node.alt ?? '',
      });
    } else if (node.type === 'break') {
      out.push({ kind: 'line_break' });
    } else if (node.type === 'inlineCode') {
      out.push({ kind: 'text', text: node.value, code: true, ...style });
    } else if (node.type === 'html') {
      const cleaned = node.value.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '');
      if (cleaned) out.push({ kind: 'text', text: cleaned, ...style });
    } else if (node.type === 'strong') {
      out.push(...phrasingToInlineNodes(node.children as PhrasingContent[], { ...style, bold: true }));
    } else if (node.type === 'emphasis') {
      out.push(...phrasingToInlineNodes(node.children as PhrasingContent[], { ...style, italic: true }));
    } else if ('children' in node && Array.isArray(node.children)) {
      out.push(...phrasingToInlineNodes(node.children as PhrasingContent[], style));
    } else if ('value' in node && typeof node.value === 'string') {
      out.push(...splitInlineSmiles(node.value, style));
    }
  }
  return out;
}

export function parseMarkdownInline(markdown: string): HandoutInlineNode[] {
  const normalized = normalizeMathDelimiters(markdown);
  if (!normalized.trim()) return [];
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(normalized) as Root;
  const out: HandoutInlineNode[] = [];
  tree.children.forEach((child, idx) => {
    if (idx > 0) out.push({ kind: 'line_break' });
    if (child.type === 'paragraph') {
      out.push(...phrasingToInlineNodes(child.children));
    } else if (child.type === 'math') {
      out.push({ kind: 'math', latex: child.value.trim(), display: true });
    } else if ('value' in child && typeof child.value === 'string') {
      out.push({ kind: 'text', text: child.value });
    }
  });
  return out;
}

export function parseMarkdownToBlocks(markdown: string): HandoutBlockIR[] {
  const normalized = normalizeMathDelimiters(markdown);
  if (!normalized.trim()) return [];
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(normalized) as Root;
  const blocks: HandoutBlockIR[] = [];

  const visit = (node: RootContent): void => {
    if (node.type === 'paragraph') {
      // 如果段落只包含单个图片，提升为居中块级图片
      if (node.children.length === 1 && node.children[0].type === 'image') {
        const img = node.children[0];
        blocks.push({
          kind: 'image_block',
          assetKey: img.url,
          src: img.url,
          alt: img.alt ?? '',
          maxWidthMm: 100,
        });
        return;
      }
      blocks.push({
        kind: 'paragraph',
        runs: phrasingToInlineNodes(node.children),
      });
    } else if (node.type === 'heading') {
      const level = Math.min(4, Math.max(2, node.depth)) as 2 | 3 | 4;
      blocks.push({
        kind: 'heading',
        id: `h-${simpleHash(JSON.stringify(node.children))}`,
        level,
        text: phrasingToInlineNodes(node.children)
          .map((n) => (n.kind === 'text' ? n.text : n.kind === 'math' ? n.latex : ''))
          .join(''),
      });
    } else if (node.type === 'math') {
      blocks.push({ kind: 'math_block', latex: node.value.trim() });
    } else if (node.type === 'code') {
      const lang = (node.lang ?? '').trim().toLowerCase();
      if (lang === 'math' || lang === 'latex') {
        blocks.push({ kind: 'math_block', latex: node.value.trim() });
      } else if (lang in GRAPHIC_LANG_MAP) {
        const gKind = GRAPHIC_LANG_MAP[lang];
        blocks.push({
          kind: 'graphic_block',
          assetKey: `graphic:${gKind}:${simpleHash(node.value)}`,
          graphicKind: gKind,
          source: node.value,
        });
      } else {
        blocks.push({
          kind: 'paragraph',
          runs: [{ kind: 'text', text: node.value, code: true }],
        });
      }
    } else if (node.type === 'table') {
      const [headerRow, ...bodyRows] = node.children;
      const headers = headerRow
        ? headerRow.children.map((cell) => phrasingToInlineNodes(cell.children))
        : [];
      const rows = bodyRows.map((row) =>
        row.children.map((cell) => phrasingToInlineNodes(cell.children)),
      );
      blocks.push({ kind: 'table', headers, rows });
    } else if (node.type === 'list') {
      node.children.forEach((item, index) => {
        const prefix = node.ordered ? `${index + 1}. ` : '• ';
        item.children.forEach((child, cIdx) => {
          if (child.type === 'paragraph') {
            blocks.push({
              kind: 'paragraph',
              runs: [
                ...(cIdx === 0 ? [{ kind: 'text' as const, text: prefix }] : []),
                ...phrasingToInlineNodes(child.children),
              ],
            });
          } else {
            visit(child as RootContent);
          }
        });
      });
    } else if (node.type === 'blockquote') {
      for (const child of node.children) {
        visit(child as RootContent);
      }
    } else if (node.type === 'html') {
      const trimmed = node.value.trim();
      if (trimmed.startsWith('<svg') && trimmed.endsWith('</svg>')) {
        blocks.push({
          kind: 'graphic_block',
          assetKey: `graphic:svg:${simpleHash(trimmed)}`,
          graphicKind: 'svg',
          source: trimmed,
        });
      } else {
        const text = trimmed.replace(/<[^>]*>/g, '').trim();
        if (text) blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text }] });
      }
    }
  };

  for (const child of tree.children) {
    visit(child);
  }
  return blocks;
}
