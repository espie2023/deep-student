import React from 'react';
import {
  CircleNotch,
  FileCode,
  FileDoc,
  FilePdf,
  FileText,
  FloppyDisk,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Printer,
} from '@phosphor-icons/react';
import { DsButton } from '@/components/ui/DsButton';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import { getErrorMessage } from '@/utils/errorUtils';
import { handoutApi } from '../api/handoutApi';
import { exportHandout, type HandoutExportFormat } from '../exporters';
import type { HandoutDocumentIR } from '../model/types';
import { useHandoutStudioStore } from '../store/handoutStore';

interface HandoutExportBarProps {
  ir: HandoutDocumentIR;
  onJumpToSection?: (sectionId: string) => void;
}

function getCssPageSize(ir: HandoutDocumentIR): string {
  const { widthMm, heightMm } = ir.pageSetup;
  return `${widthMm}mm ${heightMm}mm`;
}

/**
 * 使用独立隐藏 iframe 打印讲义预览区：
 * 彻底隔离桌面壳层的 `100vh / overflow: hidden` 与预览缩放变换，
 * 确保浏览器「打印 / 另存为 PDF」正常多页分页、不裁切右边界且无双倍页边距。
 */
async function printHandoutPreview(ir: HandoutDocumentIR): Promise<void> {
  const sourceRoot = document.querySelector<HTMLElement>('.handout-print-root');
  if (!sourceRoot) {
    window.print();
    return;
  }

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;pointer-events:none;';
  document.body.appendChild(iframe);

  const cleanup = () => {
    try {
      iframe.remove();
    } catch {
      // ignore
    }
  };

  try {
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) {
      cleanup();
      window.print();
      return;
    }

    const headNodes: string[] = [];
    for (const el of Array.from(document.head.querySelectorAll('link[rel="stylesheet"], style'))) {
      headNodes.push(el.outerHTML);
    }

    const { marginTopMm, marginRightMm, marginBottomMm, marginLeftMm, bodyFontPt } = ir.pageSetup;
    const printOverrideCss = `
      @page {
        size: ${getCssPageSize(ir)};
        margin: ${marginTopMm}mm ${marginRightMm}mm ${marginBottomMm}mm ${marginLeftMm}mm;
      }
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        height: auto !important;
        background: #ffffff !important;
        color: #111827 !important;
        overflow: visible !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      .handout-print-root,
      .handout-print-root * {
        visibility: visible !important;
      }
      .handout-print-root {
        position: static !important;
        display: block !important;
        width: 100% !important;
        max-width: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        transform: none !important;
        overflow: visible !important;
      }
      .handout-print-page-wrap {
        width: 100% !important;
        min-height: 0 !important;
        height: auto !important;
        margin: 0 !important;
      }
      .handout-print-page-wrap + .handout-print-page-wrap {
        break-before: page;
        page-break-before: always;
      }
      .handout-paper-sheet {
        position: static !important;
        display: block !important;
        width: 100% !important;
        max-width: 100% !important;
        min-height: 0 !important;
        height: auto !important;
        margin: 0 !important;
        padding: 0 !important;
        border: none !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        transform: none !important;
        overflow: visible !important;
        font-size: ${bodyFontPt}pt !important;
        page-break-after: auto !important;
      }
      .handout-figure-wrap {
        max-width: 55% !important;
        border: none !important;
      }
      .handout-figure-wrap img {
        max-height: 145px !important;
        width: auto !important;
        object-fit: contain !important;
      }
      .handout-preview-pagenum {
        display: none !important;
      }
      img, svg {
        max-width: 100% !important;
      }
    `;

    doc.open();
    doc.write(
      `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${(ir.options.title || '讲义').replace(/</g, '&lt;')}</title>${headNodes.join('\n')}<style>${printOverrideCss}</style></head><body></body></html>`,
    );
    doc.close();

    const cloned = sourceRoot.cloneNode(true) as HTMLElement;
    // 将动态 canvas 转为静态 img 以便打印
    const srcCanvases = Array.from(sourceRoot.querySelectorAll('canvas'));
    const dstCanvases = Array.from(cloned.querySelectorAll('canvas'));
    srcCanvases.forEach((srcCanvas, idx) => {
      const dstCanvas = dstCanvases[idx];
      if (!dstCanvas) return;
      try {
        const img = doc.createElement('img');
        img.src = srcCanvas.toDataURL('image/png');
        img.style.maxWidth = '100%';
        dstCanvas.replaceWith(img);
      } catch {
        // ignore tainted canvas
      }
    });

    // 清除内联缩放与固定像素宽度，交由 @page 控制真实纸张宽度与分页
    cloned.style.width = '100%';
    cloned.querySelectorAll<HTMLElement>('.handout-print-page-wrap').forEach((wrap) => {
      wrap.style.width = '100%';
      wrap.style.minHeight = '0';
    });
    cloned.querySelectorAll<HTMLElement>('.handout-paper-sheet').forEach((sheet) => {
      sheet.style.width = '100%';
      sheet.style.minHeight = '0';
      sheet.style.padding = '0';
      sheet.style.transform = 'none';
    });

    doc.body.appendChild(cloned);

    // 等待样式表、字体和图片就绪后再呼起打印预览（最多等待 1.5s 防止卡死）
    const waitImgs = Promise.all(
      Array.from(doc.images).map(
        (img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((res) => {
                img.onload = () => res();
                img.onerror = () => res();
              }),
      ),
    );
    await Promise.race([
      Promise.all([doc.fonts?.ready ?? Promise.resolve(), waitImgs]),
      new Promise<void>((res) => setTimeout(res, 1500)),
    ]);

    win.addEventListener('afterprint', cleanup, { once: true });
    win.focus();
    win.print();
    setTimeout(cleanup, 60_000);
  } catch {
    cleanup();
    window.print();
  }
}

export const HandoutExportBar: React.FC<HandoutExportBarProps> = ({ ir, onJumpToSection }) => {
  const previewZoom = useHandoutStudioStore((s) => s.previewZoom);
  const setPreviewZoom = useHandoutStudioStore((s) => s.setPreviewZoom);
  const exportingFormat = useHandoutStudioStore((s) => s.exportingFormat);
  const exportStage = useHandoutStudioStore((s) => s.exportStage);
  const setExportStatus = useHandoutStudioStore((s) => s.setExportStatus);
  const selectedQuestions = useHandoutStudioStore((s) => s.selectedQuestions);
  const templateId = useHandoutStudioStore((s) => s.templateId);
  const options = useHandoutStudioStore((s) => s.options);
  const activeProjectId = useHandoutStudioStore((s) => s.activeProjectId);
  const savedProjects = useHandoutStudioStore((s) => s.savedProjects);
  const setSavedProjects = useHandoutStudioStore((s) => s.setSavedProjects);
  const setActiveProjectId = useHandoutStudioStore((s) => s.setActiveProjectId);

  const disabled = selectedQuestions.length === 0 || Boolean(exportingFormat);

  const handleExport = async (format: HandoutExportFormat) => {
    if (disabled) return;
    setExportStatus(format, '正在准备导出…');
    try {
      await exportHandout(ir, format, (stage) => setExportStatus(format, stage));
    } catch (err) {
      showGlobalNotification('error', `导出失败：${getErrorMessage(err)}`);
    } finally {
      setExportStatus(null, null);
    }
  };

  const handleSaveProject = async () => {
    if (selectedQuestions.length === 0) {
      showGlobalNotification('info', '请先选择至少一道题目');
      return;
    }
    try {
      const saved = await handoutApi.saveProject({
        id: activeProjectId ?? undefined,
        title: options.title.trim() || '未命名讲义',
        templateId,
        options,
        items: selectedQuestions.map((q) => ({
          questionId: q.id,
          examId: q.examId,
          examName: q.examName,
          paperId: q.paperId,
          paperTitle: q.paperTitle,
        })),
      });
      const rest = savedProjects.filter((p) => p.id !== saved.id);
      setSavedProjects([saved, ...rest]);
      setActiveProjectId(saved.id);
      showGlobalNotification('success', `已保存讲义方案「${saved.title}」`);
    } catch (err) {
      showGlobalNotification('error', `保存方案失败：${getErrorMessage(err)}`);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border/35 bg-background px-3 py-2">
      {/* 缩放与目录快速跳转 */}
      <div className="flex items-center gap-1">
        <DsButton
          variant="ghost"
          size="icon"
          iconOnly
          className="h-7 w-7"
          onClick={() => setPreviewZoom(previewZoom - 10)}
          title="缩小预览"
        >
          <MagnifyingGlassMinus size={14} />
        </DsButton>
        <span className="w-10 text-center font-mono text-xs tabular-nums text-muted-foreground">
          {previewZoom}%
        </span>
        <DsButton
          variant="ghost"
          size="icon"
          iconOnly
          className="h-7 w-7"
          onClick={() => setPreviewZoom(previewZoom + 10)}
          title="放大预览"
        >
          <MagnifyingGlassPlus size={14} />
        </DsButton>
      </div>

      {ir.tocEntries.length > 0 && onJumpToSection && (
        <select
          aria-label="目录跳转"
          defaultValue=""
          onChange={(e) => {
            if (e.target.value) onJumpToSection(e.target.value);
            e.target.value = '';
          }}
          className="h-7 max-w-[160px] rounded-md border border-border/45 bg-background px-2 text-xs text-muted-foreground"
        >
          <option value="">目录跳转…</option>
          {ir.tocEntries.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.title}
            </option>
          ))}
        </select>
      )}

      {exportStage && (
        <span className="flex items-center gap-1.5 text-xs text-primary">
          <CircleNotch size={13} className="animate-spin" />
          {exportStage}
        </span>
      )}

      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <DsButton
          variant="ghost"
          size="sm"
          disabled={selectedQuestions.length === 0}
          onClick={() => void handleSaveProject()}
        >
          <FloppyDisk size={14} />
          保存方案
        </DsButton>

        <DsButton
          variant="ghost"
          size="icon"
          iconOnly
          className="h-8 w-8"
          disabled={selectedQuestions.length === 0}
          onClick={() => void printHandoutPreview(ir)}
          title="打印 / 浏览器另存为 PDF"
        >
          <Printer size={15} />
        </DsButton>

        <DsButton
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void handleExport('docx')}
        >
          {exportingFormat === 'docx' ? <CircleNotch size={14} className="animate-spin" /> : <FileDoc size={14} />}
          Word
        </DsButton>

        <DsButton
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void handleExport('latex')}
        >
          {exportingFormat === 'latex' ? <CircleNotch size={14} className="animate-spin" /> : <FileCode size={14} />}
          LaTeX
        </DsButton>

        <DsButton
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void handleExport('pdf')}
        >
          {exportingFormat === 'pdf' ? <CircleNotch size={14} className="animate-spin" /> : <FilePdf size={14} />}
          PDF
        </DsButton>

        <DsButton
          variant="default"
          size="sm"
          disabled={disabled}
          onClick={() => void handleExport('wsd')}
        >
          {exportingFormat === 'wsd' ? <CircleNotch size={14} className="animate-spin" /> : <FileText size={14} />}
          EduEditor (.wsd)
        </DsButton>
      </div>
    </div>
  );
};
