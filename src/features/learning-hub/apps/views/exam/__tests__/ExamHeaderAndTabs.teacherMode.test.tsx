import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Star, Tag } from '@phosphor-icons/react';
import { ExamHeaderAndTabs, type ExamHeaderAndTabsProps } from '../ExamHeaderAndTabs';
import {
  DEFAULT_EXAM_VIEW_MODE,
  HIDDEN_EXAM_VIEW_MODES,
  HIDE_STUDENT_EXAM_VIEWS,
} from '../ExamViewPrimitives';

function createBaseProps(overrides: Partial<ExamHeaderAndTabsProps> = {}): ExamHeaderAndTabsProps {
  return {
    sessionId: 'exam-1',
    readOnly: false,
    isSmallScreen: false,
    isLoading: false,
    hasQuestions: true,
    questionsCount: 5,
    stats: {
      total: 5,
      newCount: 5,
      inProgress: 0,
      mastered: 0,
      review: 0,
      correctRate: 0,
    },
    viewMode: DEFAULT_EXAM_VIEW_MODE,
    gradingMode: 'on_submit',
    practiceMode: 'sequential',
    modeOptions: [],
    secondaryTabs: [
      { mode: 'favorites', label: '收藏', icon: Star, badge: 0 },
      { mode: 'tags', label: '知识点', icon: Tag, badge: 0 },
    ],
    sm2DueCount: 3,
    isImportingSession: false,
    isResuming: false,
    resumeError: null,
    error: null,
    isAdvancedRuntimeTimer: false,
    advancedTimerRemaining: null,
    elapsedTime: 0,
    isTimerRunning: false,
    onToggleTimer: vi.fn(),
    activeQuestionId: null,
    activeDragQuestion: null,
    activeDragQuestionIndex: -1,
    activeDragQuestionMeta: null,
    onQuestionDragStart: vi.fn(),
    onRequestViewMode: vi.fn(() => true),
    onSelectMode: vi.fn(),
    onResumeImport: vi.fn(),
    onRetryQuestions: vi.fn(),
    onOpenExport: vi.fn(),
    onCreateQuestionEntry: vi.fn(),
    onOpenAiGeneration: vi.fn(),
    onOpenUploadEntry: vi.fn(),
    onOpenCsvImport: vi.fn(),
    onOpenImportAudit: vi.fn(),
    pendingReviewExitView: null,
    onCancelReviewExit: vi.fn(),
    onConfirmReviewExit: vi.fn(),
    pendingPracticeExitView: null,
    onCancelPracticeExit: vi.fn(),
    onConfirmPracticeExit: vi.fn(),
    pendingDraftNavigation: null,
    onCancelDiscardDraft: vi.fn(),
    onConfirmDiscardDraft: vi.fn(),
    activeGenerationTask: null,
    onOpenGenerationProgress: vi.fn(),
    pendingAuthoringDrafts: [],
    confirmingDraftJobId: null,
    onConfirmPendingDraft: vi.fn(),
    onReviewPendingDraft: vi.fn(),
    onRevertQuestions: vi.fn(async () => undefined),
    onFocusQuestionById: vi.fn(),
    ...overrides,
  };
}

describe('ExamHeaderAndTabs (teacher-focused mode)', () => {
  it('defaults to manage view and marks student views as hidden without deleting code', () => {
    expect(HIDE_STUDENT_EXAM_VIEWS).toBe(true);
    expect(DEFAULT_EXAM_VIEW_MODE).toBe('manage');
    expect(HIDDEN_EXAM_VIEW_MODES.has('list')).toBe(true);
    expect(HIDDEN_EXAM_VIEW_MODES.has('practice')).toBe(true);
    expect(HIDDEN_EXAM_VIEW_MODES.has('launcher')).toBe(true);
    expect(HIDDEN_EXAM_VIEW_MODES.has('review')).toBe(true);
    expect(HIDDEN_EXAM_VIEW_MODES.has('sm2')).toBe(true);
    expect(HIDDEN_EXAM_VIEW_MODES.has('stats')).toBe(true);
    expect(HIDDEN_EXAM_VIEW_MODES.has('manage')).toBe(false);
    expect(HIDDEN_EXAM_VIEW_MODES.has('papers')).toBe(false);
    expect(HIDDEN_EXAM_VIEW_MODES.has('favorites')).toBe(false);
    expect(HIDDEN_EXAM_VIEW_MODES.has('tags')).toBe(false);
  });

  it('hides questionBank, practice tabs and mastery/correctRate stats while keeping manage, papers, and more', () => {
    render(<ExamHeaderAndTabs {...createBaseProps()} />);

    expect(screen.getByRole('button', { name: '管理' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '试卷' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '更多' })).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: '题库' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '做题' })).not.toBeInTheDocument();
    expect(screen.queryByText('掌握')).not.toBeInTheDocument();
    expect(screen.queryByText('正确率')).not.toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });

  it('keeps manage tab enabled even when the question set is empty', () => {
    render(<ExamHeaderAndTabs {...createBaseProps({ hasQuestions: false, questionsCount: 0 })} />);

    const manageBtn = screen.getByRole('button', { name: '管理' });
    expect(manageBtn).not.toBeDisabled();
    expect(manageBtn).toHaveAttribute('data-active', 'true');
  });
});
