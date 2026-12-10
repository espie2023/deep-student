/**
 * Workbench 场景 learning action handlers — 走 workbenchBus 确定性路由
 */

import i18next from 'i18next';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import { workbenchBus } from '@/features/workbench';
import { getTodayLearningSnapshot } from '@/features/learning-today/todayLearningStore';
import { openTodayReviewTarget } from '@/features/learning-today/openTodayReview';
import { fileManager } from '@/utils/fileManager';
import type { GenerativeActionDefinition } from '../types';

/** Fallback labels resolve on read so module-level handler maps follow language switches. */
function fallbackLabel(key: string, defaultValue: string): string {
  const text = i18next.t(`generativeUi:${key}`, { defaultValue });
  return typeof text === 'string' && text ? text : defaultValue;
}

export interface WorkbenchLearningHandlerLabels {
  startReview?: string;
  openQbank?: string;
  exportPlan?: string;
  openTaskDashboard?: string;
  reviewNotes?: string;
  reviewMistakes?: string;
}

export interface WorkbenchLearningHandlerOptions {
  getPlanMarkdown?: () => string | null | undefined;
  planTitle?: string;
}

export function createWorkbenchLearningHandlers(
  labels: WorkbenchLearningHandlerLabels = {},
  options?: WorkbenchLearningHandlerOptions,
): Record<string, GenerativeActionDefinition> {
  return {
    'start-review': {
      id: 'start-review',
      get label() { return labels.startReview ?? fallbackLabel('workbench.briefing.start_review', '开始复习'); },
      riskLevel: 'low',
      handler: async () => {
        const today = getTodayLearningSnapshot();
        if (today.mistakes > 0) openTodayReviewTarget('mistakes');
        else if (today.notes > 0) openTodayReviewTarget('notes');
        else workbenchBus.launch({ typeId: 'exam', reason: 'api' });
      },
    },
    'review-mistakes': {
      id: 'review-mistakes',
      get label() { return labels.reviewMistakes ?? fallbackLabel('workbench.dashboard.review_mistakes', '复习错题'); },
      riskLevel: 'low',
      handler: async () => {
        openTodayReviewTarget('mistakes');
      },
    },
    'open-qbank': {
      id: 'open-qbank',
      get label() { return labels.openQbank ?? fallbackLabel('workbench.briefing.open_qbank', '打开题目集'); },
      riskLevel: 'low',
      handler: async () => {
        workbenchBus.launch({ typeId: 'exam', reason: 'api' });
      },
    },
    'export-plan': {
      id: 'export-plan',
      get label() { return labels.exportPlan ?? fallbackLabel('research.actions.export_plan', '导出计划'); },
      riskLevel: 'medium',
      handler: async () => {
        const markdown = options?.getPlanMarkdown?.()?.trim();
        if (markdown) {
          const base = (options?.planTitle?.trim() || 'study-plan').replace(/[\\/:*?"<>|]+/g, '_');
          const fileName = `${base}.md`;
          const result = await fileManager.saveTextFile({
            title: fileName,
            defaultFileName: fileName,
            content: markdown,
            filters: [{ name: 'Markdown', extensions: ['md'] }],
          });
          if (result?.canceled) return;
          showGlobalNotification(
            'success',
            i18next.t('chatV2:codeBlock.saved', { defaultValue: '已保存' }),
          );
          return;
        }
        workbenchBus.launch({ typeId: 'files', reason: 'api' });
      },
    },
    'review-notes': {
      id: 'review-notes',
      get label() { return labels.reviewNotes ?? fallbackLabel('workbench.dashboard.review_notes', '复习笔记'); },
      riskLevel: 'low',
      handler: async () => {
        openTodayReviewTarget('notes');
      },
    },
  };
}

export const workbenchLearningHandlers = createWorkbenchLearningHandlers();
