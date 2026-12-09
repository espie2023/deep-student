import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpenText } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { CustomScrollArea } from '@/components/custom-scroll-area';
import { QuestionContentBlock, QuestionImageSlot } from '@/components/question-bank/QuestionMediaPrimitives';
import { loadQuestionImageUrls } from '@/components/questionImageLoader';
import { renderPageNumberText } from '../model/templates';
import type {
  HandoutBlockIR,
  HandoutDocumentIR,
  HandoutInlineNode,
  HandoutQuestionItem,
} from '../model/types';

interface HandoutPreviewCanvasProps {
  ir: HandoutDocumentIR;
  selectedQuestions: HandoutQuestionItem[];
  zoom: number;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
}

/**
 * 将不含 choice_box / blank_box 的纯 Markdown/公式片段交给现有 MarkdownRenderer（QuestionContentBlock）渲染，
 * 从而 100% 复用当前项目的数理化公式（KaTeX+mhchem）、SMILES、图形对象与多媒体能力。
 */
function wrapMarkdownDelimiter(text: string, delim: string): string {
  const m = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!m || !m[2]) return text;
  return `${m[1]}${delim}${m[2]}${delim}${m[3]}`;
}

function inlineNodesToMarkdownSnippet(runs: readonly HandoutInlineNode[]): string {
  return runs
    .map((run) => {
      if (run.kind === 'text') {
        let s = run.text;
        if (run.code) s = wrapMarkdownDelimiter(s, '`');
        if (run.bold) s = wrapMarkdownDelimiter(s, '**');
        if (run.italic) s = wrapMarkdownDelimiter(s, '*');
        return s;
      }
      if (run.kind === 'line_break') return '  \n';
      if (run.kind === 'math') return run.display ? `$$${run.latex}$$` : `$${run.latex}$`;
      if (run.kind === 'graphic_inline') return `\\smiles{${run.source}}`;
      if (run.kind === 'image') return `![${run.alt}](${run.src})`;
      return '';
    })
    .join('');
}

const InlineRunsPreview: React.FC<{
  runs: readonly HandoutInlineNode[];
  imageUrls: Record<string, string>;
  defaultColor?: string;
}> = React.memo(({ runs, imageUrls, defaultColor }) => {
  const hasWidgets = runs.some(
    (r) => r.kind === 'choice_box' || r.kind === 'blank_box' || r.kind === 'image',
  );

  // 若整段没有特殊控件，直接交由现有 MarkdownRenderer 渲染
  if (!hasWidgets) {
    const md = inlineNodesToMarkdownSnippet(runs);
    return (
      <div className="inline [&>div]:inline [&_p]:inline" style={defaultColor ? { color: defaultColor } : undefined}>
        <QuestionContentBlock content={md} />
      </div>
    );
  }

  // 将连续的普通/公式节点合并成批次交由 MarkdownRenderer，并在精确位置插入 choice_box / blank_box / image
  const segments: Array<
    | { kind: 'md'; md: string }
    | { kind: 'node'; node: HandoutInlineNode }
  > = [];
  let buffer: HandoutInlineNode[] = [];
  const flush = () => {
    if (buffer.length > 0) {
      segments.push({ kind: 'md', md: inlineNodesToMarkdownSnippet(buffer) });
      buffer = [];
    }
  };

  for (const run of runs) {
    if (run.kind === 'choice_box' || run.kind === 'blank_box' || run.kind === 'image') {
      flush();
      segments.push({ kind: 'node', node: run });
    } else {
      buffer.push(run);
    }
  }
  flush();

  return (
    <span style={defaultColor ? { color: defaultColor } : undefined}>
      {segments.map((seg, idx) => {
        if (seg.kind === 'md') {
          return (
            <span key={idx} className="inline [&>div]:inline [&_p]:inline">
              <QuestionContentBlock content={seg.md} />
            </span>
          );
        }
        const { node } = seg;
        if (node.kind === 'choice_box') {
          return (
            <span key={idx} className="handout-choice-box" title="EduEditor 原生选择题对象 (esChoiBox)">
              （
              <span style={{ color: node.showAnswer ? '#C00000' : 'inherit', fontWeight: node.showAnswer ? 700 : 400 }}>
                {node.showAnswer && node.answer ? ` ${node.answer} ` : '\u3000\u3000'}
              </span>
              ）
            </span>
          );
        }
        if (node.kind === 'blank_box') {
          return (
            <span key={idx} className="handout-blank-box" title="EduEditor 原生填空对象 (esBlankBox)">
              {node.showAnswer && node.answer.trim() ? (
                <span className="inline font-semibold text-[#C00000] [&>div]:inline [&_p]:inline">
                  <QuestionContentBlock content={node.answer.trim()} />
                </span>
              ) : (
                <span>{'\u3000\u3000\u3000\u3000'}</span>
              )}
            </span>
          );
        }
        if (node.kind === 'image') {
          const attId = node.src.startsWith('attachment://') ? node.src.slice('attachment://'.length) : null;
          const resolvedUrl = attId ? imageUrls[attId] : node.src;
          return (
            <span key={idx} className="my-1 inline-block max-w-[240px] align-middle">
              <QuestionImageSlot
                url={resolvedUrl}
                alt={node.alt}
                collapsedClassName="max-h-40"
                placeholderClassName="h-16 w-28"
                iconSize={16}
              />
            </span>
          );
        }
        return null;
      })}
    </span>
  );
});
InlineRunsPreview.displayName = 'InlineRunsPreview';

const BlockPreview: React.FC<{
  block: HandoutBlockIR;
  ir: HandoutDocumentIR;
  imageUrls: Record<string, string>;
  onJumpToSection?: (id: string) => void;
  defaultColor?: string;
}> = ({ block, ir, imageUrls, onJumpToSection, defaultColor }) => {
  if (block.kind === 'heading') {
    if (block.level === 1) {
      return (
        <div id={block.id} className="handout-full-span mb-3 text-center">
          <h1 className="text-[1.45em] font-bold tracking-wide text-slate-900">{block.text}</h1>
          {block.subtitle && <p className="mt-1 text-[0.88em] text-slate-500">{block.subtitle}</p>}
          {ir.options.showToc && ir.tocEntries.length > 0 && block.id === 'doc-title' && (
            <div className="my-4 rounded-md border border-slate-200 bg-slate-50/70 px-4 py-3 text-left">
              <div className="mb-2 text-center text-[1.05em] font-semibold text-slate-800">
                {ir.options.tocTitle || '目 录'}
              </div>
              <ol className="space-y-1 text-[0.92em]">
                {ir.tocEntries.map((entry, idx) => (
                  <li key={entry.id} className="flex items-baseline gap-2">
                    <button
                      type="button"
                      onClick={() => onJumpToSection?.(entry.id)}
                      className="text-left text-slate-700 hover:text-blue-700 hover:underline"
                    >
                      {idx + 1}. {entry.title}
                    </button>
                    <span className="flex-1 border-b border-dotted border-slate-300" />
                    <span className="font-mono text-[0.82em] text-slate-500">
                      {entry.id === 'sec-appendix' ? '末页' : `第 ${idx + 1} 节`}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        id={block.id}
        className={cn(
          'mt-4 mb-2 font-bold text-slate-900',
          block.level === 2 ? 'text-[1.12em] border-b border-slate-200 pb-1' : 'text-[1.02em]',
          block.align === 'center' && 'text-center',
        )}
      >
        {block.text}
      </div>
    );
  }

  if (block.kind === 'paragraph') {
    return (
      <div
        className={cn(
          'my-1.5',
          block.align === 'center' && 'text-center',
          block.align === 'right' && 'text-right',
          block.role === 'meta' && 'handout-full-span mb-2 text-[0.88em] text-slate-700',
          block.role === 'notice' && 'handout-full-span mb-3 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-[0.85em] text-slate-600',
          block.role === 'review_check' && 'mt-1 text-[0.86em] text-slate-500',
        )}
      >
        <InlineRunsPreview runs={block.runs} imageUrls={imageUrls} defaultColor={block.color ?? defaultColor} />
      </div>
    );
  }

  if (block.kind === 'math_block') {
    return (
      <div className="my-2 text-center">
        <QuestionContentBlock content={`$$\n${block.latex}\n$$`} />
      </div>
    );
  }

  if (block.kind === 'image_block') {
    const attId = block.src.startsWith('attachment://') ? block.src.slice('attachment://'.length) : null;
    const resolvedUrl = attId ? imageUrls[attId] : block.src;
    return (
      <div className="my-2 flex justify-center">
        <div className="handout-figure-wrap max-w-[52%] overflow-hidden rounded border border-slate-200/80 bg-white p-1">
          <QuestionImageSlot
            url={resolvedUrl}
            alt={block.alt}
            collapsedClassName="max-h-40"
            placeholderClassName="h-20 w-40"
            iconSize={18}
          />
        </div>
      </div>
    );
  }

  if (block.kind === 'graphic_block') {
    const fenced = `\`\`\`${block.graphicKind}\n${block.source}\n\`\`\``;
    return (
      <div className="my-2.5 overflow-x-auto rounded border border-slate-200/70 bg-white p-2">
        <QuestionContentBlock content={fenced} />
      </div>
    );
  }

  if (block.kind === 'option_grid') {
    const gridClass =
      block.columns === 4
        ? 'grid-cols-4'
        : block.columns === 2
          ? 'grid-cols-2'
          : 'grid-cols-1';
    return (
      <div className={cn('my-1.5 ml-4 grid gap-x-4 gap-y-1', gridClass)}>
        {block.options.map((opt) => (
          <div key={opt.key} className="flex items-baseline gap-1.5">
            <span className="shrink-0 font-semibold">{opt.key}.</span>
            <div className="min-w-0 flex-1">
              <InlineRunsPreview runs={opt.runs} imageUrls={imageUrls} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (block.kind === 'table') {
    return (
      <div className="my-2.5 overflow-x-auto">
        <table className="w-full border-collapse text-center text-[0.92em]">
          {block.headers.length > 0 && (
            <thead>
              <tr className="bg-slate-100">
                {block.headers.map((cell, idx) => (
                  <th key={idx} className="border border-slate-300 px-2 py-1 font-semibold">
                    <InlineRunsPreview runs={cell} imageUrls={imageUrls} />
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {block.rows.map((row, rIdx) => (
              <tr key={rIdx}>
                {row.map((cell, cIdx) => (
                  <td key={cIdx} className="border border-slate-300 px-2 py-1">
                    <InlineRunsPreview runs={cell} imageUrls={imageUrls} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (block.kind === 'answer_box') {
    const inner = block.answerBlocks && block.answerBlocks.length > 0 ? (
      <div className="space-y-1">
        <div className="font-semibold text-[#C00000]">{block.prompt}</div>
        {block.answerBlocks.map((child, idx) => (
          <BlockPreview key={idx} block={child} ir={ir} imageUrls={imageUrls} defaultColor="#C00000" />
        ))}
      </div>
    ) : (
      <div>
        <div className="text-slate-700">{block.prompt}</div>
        <div style={{ height: `${Math.max(2, block.blankLines) * 1.45}em` }} />
      </div>
    );

    return block.bordered ? <div className="handout-answer-box">{inner}</div> : <div className="my-2">{inner}</div>;
  }

  if (block.kind === 'callout') {
    const color =
      block.color ?? (block.variant === 'answer' ? '#C00000' : block.variant === 'explanation' ? '#0070C0' : '#374151');
    return (
      <div
        className={cn(
          'my-2 rounded px-2.5 py-1.5',
          block.variant === 'material' ? 'border border-slate-200 bg-slate-50/80' : 'border-l-2 bg-slate-50/40',
        )}
        style={block.variant !== 'material' ? { borderLeftColor: color } : undefined}
      >
        <div className="text-[0.94em] font-semibold" style={{ color }}>
          {block.label}
        </div>
        <div className="mt-0.5 space-y-1">
          {block.blocks.map((child, idx) => (
            <BlockPreview key={idx} block={child} ir={ir} imageUrls={imageUrls} defaultColor={color} />
          ))}
        </div>
      </div>
    );
  }

  if (block.kind === 'spacer') {
    return <div style={{ height: `${Math.max(1, block.lines) * 1.4}em` }} />;
  }

  if (block.kind === 'page_break') {
    return <hr className="my-6 border-dashed border-slate-300" />;
  }

  return null;
};

export const HandoutPreviewCanvas: React.FC<HandoutPreviewCanvasProps> = ({
  ir,
  selectedQuestions,
  zoom,
}) => {
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(820);

  const hasQuestions = selectedQuestions.length > 0;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 120) setContainerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasQuestions]);

  // 批量加载已选题目及材料中的全部 VFS 附件图片
  const allImageRefs = useMemo(() => {
    const map = new Map<string, { id: string; mime: string }>();
    for (const q of selectedQuestions) {
      for (const img of q.images) {
        if (img.id) map.set(img.id, { id: img.id, mime: img.mime || 'image/png' });
      }
      for (const mat of q.materials) {
        for (const img of mat.images ?? []) {
          if (img.id) map.set(img.id, { id: img.id, mime: img.mime || 'image/png' });
        }
      }
    }
    return [...map.values()];
  }, [selectedQuestions]);

  useEffect(() => {
    if (allImageRefs.length === 0) {
      setImageUrls({});
      return;
    }
    let cancelled = false;
    void loadQuestionImageUrls(allImageRefs).then((urls) => {
      if (!cancelled) setImageUrls(urls);
    });
    return () => {
      cancelled = true;
    };
  }, [allImageRefs]);

  const jumpToSection = (sectionId: string) => {
    const el = document.getElementById(sectionId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // 将正文块与「最后一页参考答案/解析块」分成独立仿真纸张
  const mainBlocks = useMemo(() => {
    if (ir.appendixBlocks.length === 0) return ir.blocks;
    return ir.blocks.slice(0, ir.blocks.length - ir.appendixBlocks.length);
  }, [ir.blocks, ir.appendixBlocks.length]);

  const pages = useMemo(() => {
    const list: Array<{ key: string; blocks: HandoutBlockIR[]; isAppendix: boolean }> = [
      { key: 'main', blocks: mainBlocks, isAppendix: false },
    ];
    if (ir.appendixBlocks.length > 0) {
      list.push({ key: 'appendix', blocks: ir.appendixBlocks, isAppendix: true });
    }
    return list;
  }, [mainBlocks, ir.appendixBlocks]);

  if (selectedQuestions.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center text-muted-foreground">
        <BookOpenText size={40} weight="duotone" className="mb-3 opacity-35" />
        <p className="text-sm font-medium text-foreground/80">尚未选择题目</p>
        <p className="mt-1 max-w-sm text-xs leading-relaxed">
          请在左侧展开「题目集」，勾选整套题目集、已组试卷或单个题目；随后在右侧选择模板与格式选项，即可实时预览并一键导出 Word、LaTeX、PDF 或 EduEditor (.wsd)。
        </p>
      </div>
    );
  }

  const pxWidth = Math.round(ir.pageSetup.widthMm * 3.7795);
  const pxMinHeight = Math.round(ir.pageSetup.heightMm * 3.7795);
  const fitScale = Math.min(1, Math.max(0.45, (containerWidth - 40) / pxWidth));
  const scale = fitScale * (zoom / 100);
  const scaledWidth = Math.round(pxWidth * scale);

  return (
    <div ref={containerRef} className="h-full w-full overflow-hidden">
      <CustomScrollArea className="h-full bg-muted/25" viewportClassName="p-5">
        <div
          className="handout-print-root mx-auto flex flex-col items-center gap-6"
          style={{ width: `${scaledWidth}px` }}
        >
          {pages.map((page, pageIdx) => {
            const pageNum = pageIdx + 1;
            const totalPages = pages.length;
            const showPn =
              ir.options.showPageNumbers && (pageNum > 1 || ir.options.showPageNumberOnFirstPage);
            const pnText = showPn
              ? renderPageNumberText(ir.options.pageNumberFormat, pageNum, totalPages)
              : '';

            return (
              <div
                key={page.key}
                className="handout-print-page-wrap"
                style={{
                  width: `${scaledWidth}px`,
                  minHeight: `${Math.round(pxMinHeight * scale)}px`,
                }}
              >
                <article
                  className="handout-paper-sheet flex flex-col justify-between"
                  style={{
                    width: `${pxWidth}px`,
                    minHeight: `${pxMinHeight}px`,
                    paddingTop: `${ir.pageSetup.marginTopMm}mm`,
                    paddingBottom: `${ir.pageSetup.marginBottomMm}mm`,
                    paddingLeft: `${ir.pageSetup.marginLeftMm}mm`,
                    paddingRight: `${ir.pageSetup.marginRightMm}mm`,
                    fontSize: `${ir.pageSetup.bodyFontPt}pt`,
                    transform: scale !== 1 ? `scale(${scale})` : undefined,
                    transformOrigin: 'top left',
                  }}
                >
                  {/* 页眉 */}
                  {(ir.options.headerText.trim() || (showPn && ir.options.pageNumberPosition === 'top_right')) && (
                    <header
                      className={cn(
                        'mb-4 flex items-center justify-between pb-1.5 text-[8.5pt] text-slate-500',
                        ir.options.showHeaderFooterDivider && 'border-b border-slate-200',
                      )}
                    >
                      <span className={cn(!showPn && 'mx-auto')}>{ir.options.headerText}</span>
                      {showPn && ir.options.pageNumberPosition === 'top_right' && (
                        <span className="handout-preview-pagenum">{pnText}</span>
                      )}
                    </header>
                  )}

                  {/* 正文区 */}
                  <div
                    className={cn(
                      'flex-1',
                      ir.pageSetup.columns === 2 && !page.isAppendix && 'handout-paper-two-col',
                    )}
                  >
                    {page.blocks.map((block, bIdx) => (
                      <BlockPreview
                        key={bIdx}
                        block={block}
                        ir={ir}
                        imageUrls={imageUrls}
                        onJumpToSection={jumpToSection}
                      />
                    ))}
                  </div>

                  {/* 页脚 */}
                  {(ir.options.footerText.trim() || (showPn && ir.options.pageNumberPosition !== 'top_right')) && (
                    <footer
                      className={cn(
                        'mt-6 flex items-center justify-between pt-2 text-[8.5pt] text-slate-500',
                        ir.options.showHeaderFooterDivider && 'border-t border-slate-200',
                      )}
                    >
                      <span>{ir.options.footerText}</span>
                      {showPn && ir.options.pageNumberPosition !== 'top_right' && (
                        <span
                          className={cn(
                            'handout-preview-pagenum',
                            !ir.options.footerText.trim() && ir.options.pageNumberPosition === 'bottom_center' && 'mx-auto',
                          )}
                        >
                          {pnText}
                        </span>
                      )}
                    </footer>
                  )}
                </article>
              </div>
            );
          })}
        </div>
      </CustomScrollArea>
    </div>
  );
};
