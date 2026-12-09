import { fileManager } from '@/utils/fileManager';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import type { HandoutDocumentIR } from '../model/types';
import { resolveHandoutAssets } from '../parser/assetResolver';
import { exportHandoutToDocx } from './docx/docxExporter';
import { exportHandoutToLatex } from './latex/latexExporter';
import { exportHandoutToPdf } from './pdf/pdfExporter';
import { exportHandoutToWsd } from './wsd/wsdExporter';

export type HandoutExportFormat = 'docx' | 'latex' | 'pdf' | 'wsd';

function sanitizeFilename(raw: string): string {
  return (
    raw
      .replace(/[\\/:*?"<>|\r\n]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || '讲义'
  );
}

export async function exportHandout(
  ir: HandoutDocumentIR,
  format: HandoutExportFormat,
  onProgress?: (stage: string) => void,
): Promise<{ canceled: boolean; fileName: string }> {
  const baseName = sanitizeFilename(ir.options.title);

  onProgress?.('正在解析图片与图形对象…');
  const assets = await resolveHandoutAssets(ir, {
    // PDF 导出内置混合引擎（简单公式原生行内矢量文字 + 复杂公式整段批量 KaTeX 渲染），无需逐条预渲染公式图；
    // Word / WSD / LaTeX 均优先原生公式（Word 个别生僻宏按需单条降级）
    renderFormulas: false,
    onProgress,
  });

  let data: Uint8Array;
  let extension: string;
  let filterName: string;

  if (format === 'docx') {
    onProgress?.('正在生成 Word (.docx) 原生公式文档…');
    data = await exportHandoutToDocx(ir, assets);
    extension = 'docx';
    filterName = 'Word 文档';
  } else if (format === 'latex') {
    onProgress?.('正在生成 LaTeX 源码…');
    const result = await exportHandoutToLatex(ir, assets);
    data = result.data;
    extension = result.extension;
    filterName = result.extension === 'zip' ? 'LaTeX 讲义压缩包' : 'LaTeX 文档';
  } else if (format === 'pdf') {
    onProgress?.('正在排版生成 PDF…');
    data = await exportHandoutToPdf(ir, assets, { onProgress });
    extension = 'pdf';
    filterName = 'PDF 文档';
  } else {
    onProgress?.('正在编码 EduEditor (.wsd) 原生二进制文档…');
    data = exportHandoutToWsd(ir, assets);
    extension = 'wsd';
    filterName = 'EduEditor 文档';
  }

  onProgress?.('正在保存文件…');
  const defaultFileName = `${baseName}.${extension}`;
  const res = await fileManager.saveBinaryFile({
    data,
    defaultFileName,
    title: `导出 ${filterName}`,
    filters: [{ name: filterName, extensions: [extension] }],
  });

  if (!res.canceled) {
    showGlobalNotification('success', `已导出 ${defaultFileName}`);
  }
  return { canceled: Boolean(res.canceled), fileName: defaultFileName };
}
