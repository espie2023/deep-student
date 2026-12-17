import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpenText, SidebarSimple, SlidersHorizontal } from '@phosphor-icons/react';
import { DsButton } from '@/components/ui/DsButton';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import { handoutApi } from './api/handoutApi';
import { HandoutExportBar } from './components/HandoutExportBar';
import { HandoutPreviewCanvas } from './components/HandoutPreviewCanvas';
import { SelectedQuestionsDrawer } from './components/SelectedQuestionsDrawer';
import { SourceSelectorPanel } from './components/SourceSelectorPanel';
import { TemplateOptionsPanel } from './components/TemplateOptionsPanel';
import { assembleHandoutIR } from './model/assembler';
import type { HandoutLaunchPayload } from './model/types';
import { useHandoutStudioStore } from './store/handoutStore';
import './handoutStudio.css';

interface HandoutStudioProps {
  launchPayload?: unknown;
}

export const HandoutStudio: React.FC<HandoutStudioProps> = ({ launchPayload }) => {
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);

  const templateId = useHandoutStudioStore((s) => s.templateId);
  const options = useHandoutStudioStore((s) => s.options);
  const selectedQuestions = useHandoutStudioStore((s) => s.selectedQuestions);
  const previewZoom = useHandoutStudioStore((s) => s.previewZoom);
  const replaceQuestions = useHandoutStudioStore((s) => s.replaceQuestions);

  // 支持从题目集/试卷库一键跳转带入
  const handledLaunchRef = useRef<string | null>(null);
  useEffect(() => {
    if (!launchPayload || typeof launchPayload !== 'object') return;
    const payload = launchPayload as HandoutLaunchPayload;
    const examId = typeof payload.examId === 'string' ? payload.examId.trim() : '';
    const paperId = typeof payload.paperId === 'string' ? payload.paperId.trim() : '';
    const key = `${examId}:${paperId}:${(payload.questionIds ?? []).join(',')}`;
    if (!examId || handledLaunchRef.current === key) return;
    handledLaunchRef.current = key;

    const examName = payload.examName?.trim() || '题目集';
    void (async () => {
      if (paperId) {
        const loaded = await handoutApi.loadPaperQuestions(examId, examName, paperId);
        if (loaded && loaded.questions.length > 0) {
          replaceQuestions(loaded.questions, payload.paperTitle || loaded.paper.title);
          showGlobalNotification('success', `已带入试卷「${loaded.paper.title}」（${loaded.questions.length} 题）`);
          return;
        }
      }
      const all = await handoutApi.listAllQuestionsForExam(examId, examName);
      const qIds = Array.isArray(payload.questionIds) && payload.questionIds.length > 0
        ? new Set(payload.questionIds)
        : null;
      const picked = qIds ? all.filter((q) => qIds.has(q.id)) : all;
      if (picked.length > 0) {
        replaceQuestions(picked, examName);
        showGlobalNotification('success', `已带入「${examName}」的 ${picked.length} 道题目`);
      }
    })();
  }, [launchPayload, replaceQuestions]);

  const ir = useMemo(
    () => assembleHandoutIR(selectedQuestions, options, templateId),
    [selectedQuestions, options, templateId],
  );

  const handleJumpToSection = (sectionId: string) => {
    document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-background text-foreground">
      {/* 顶部简洁标题栏（严格复用题目集极简边框与按钮风格） */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/35 px-3">
        <DsButton
          variant="ghost"
          size="icon"
          iconOnly
          className="h-7 w-7"
          onClick={() => setLeftOpen((v) => !v)}
          title={leftOpen ? '收起选材栏' : '展开选材栏'}
        >
          <SidebarSimple size={16} weight={leftOpen ? 'duotone' : 'regular'} />
        </DsButton>

        <BookOpenText size={17} weight="duotone" className="shrink-0 text-primary" />
        <h2 className="truncate text-sm font-medium text-foreground">组卷及讲义</h2>
        <span className="hidden rounded-md bg-foreground/[0.04] px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground sm:inline-block">
          {selectedQuestions.length} 题 · {ir.template.name}
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <DsButton
            variant={rightOpen ? 'ghost' : 'outline'}
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setRightOpen((v) => !v)}
          >
            <SlidersHorizontal size={14} />
            <span>{rightOpen ? '收起模板与选项' : '模板与选项'}</span>
          </DsButton>
        </div>
      </div>

      {/* 主体三栏区：左选材 + 中分页预览 + 右模板与格式选项 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {leftOpen && (
          <aside className="flex w-72 shrink-0 flex-col border-r border-border/35 lg:w-80">
            <div className="min-h-0 flex-1">
              <SourceSelectorPanel />
            </div>
            <SelectedQuestionsDrawer />
          </aside>
        )}

        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <HandoutExportBar ir={ir} onJumpToSection={handleJumpToSection} />
          <div className="min-h-0 flex-1 overflow-hidden">
            <HandoutPreviewCanvas
              ir={ir}
              selectedQuestions={selectedQuestions}
              zoom={previewZoom}
            />
          </div>
        </main>

        {rightOpen && (
          <aside className="w-72 shrink-0 border-l border-border/35 lg:w-80">
            <TemplateOptionsPanel />
          </aside>
        )}
      </div>
    </div>
  );
};
