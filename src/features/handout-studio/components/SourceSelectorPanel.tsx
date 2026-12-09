import React, { useEffect, useMemo, useState } from 'react';
import {
  Books,
  CaretDown,
  CaretRight,
  Check,
  CircleNotch,
  FileText,
  FloppyDisk,
  MagnifyingGlass,
  Plus,
  Trash,
  FolderOpen,
} from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { DsButton } from '@/components/ui/DsButton';
import { Input } from '@/components/ui/shad/Input';
import { Checkbox } from '@/components/ui/shad/Checkbox';
import { CustomScrollArea } from '@/components/custom-scroll-area';
import { getQuestionTypeMeta, QUESTION_TYPE_ORDER } from '@/components/questionTypeMeta';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import type { GeneratedPaper } from '@/stores/questionBankStore';
import { handoutApi, type HandoutExamSummary } from '../api/handoutApi';
import { QUESTION_TYPE_ZH_LABELS } from '../model/assembler';
import type { HandoutQuestionItem, HandoutSavedProject } from '../model/types';
import { useHandoutStudioStore } from '../store/handoutStore';

type SourceCategory = 'all' | 'mine' | 'class' | 'school' | 'teacher';

const CATEGORY_LABELS: Array<{ key: SourceCategory; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'mine', label: '我的' },
  { key: 'class', label: '班级共享' },
  { key: 'school', label: '学校共享' },
  { key: 'teacher', label: '同科共享' },
];

function stripMarkdownPreview(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, '[图形/代码块]')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
    .replace(/\$\$?([^$\n]+)\$\$?/g, '$1')
    .replace(/[#*_>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export const SourceSelectorPanel: React.FC = () => {
  const [tab, setTab] = useState<'sources' | 'projects'>('sources');
  const [category, setCategory] = useState<SourceCategory>('all');
  const [search, setSearch] = useState('');
  const [questionSearch, setQuestionSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');

  const [exams, setExams] = useState<HandoutExamSummary[]>([]);
  const [loadingExams, setLoadingExams] = useState(false);

  const [expandedExamId, setExpandedExamId] = useState<string | null>(null);
  const [papersByExam, setPapersByExam] = useState<Record<string, GeneratedPaper[]>>({});
  const [questionsByExam, setQuestionsByExam] = useState<Record<string, HandoutQuestionItem[]>>({});
  const [loadingExamDetail, setLoadingExamDetail] = useState<string | null>(null);

  const selectedQuestions = useHandoutStudioStore((s) => s.selectedQuestions);
  const savedProjects = useHandoutStudioStore((s) => s.savedProjects);
  const activeProjectId = useHandoutStudioStore((s) => s.activeProjectId);
  const addQuestions = useHandoutStudioStore((s) => s.addQuestions);
  const removeQuestion = useHandoutStudioStore((s) => s.removeQuestion);
  const replaceQuestions = useHandoutStudioStore((s) => s.replaceQuestions);
  const setTemplate = useHandoutStudioStore((s) => s.setTemplate);
  const updateOptions = useHandoutStudioStore((s) => s.updateOptions);
  const setSavedProjects = useHandoutStudioStore((s) => s.setSavedProjects);
  const setActiveProjectId = useHandoutStudioStore((s) => s.setActiveProjectId);

  const selectedIdSet = useMemo(() => new Set(selectedQuestions.map((q) => q.id)), [selectedQuestions]);

  useEffect(() => {
    let cancelled = false;
    setLoadingExams(true);
    void Promise.all([handoutApi.listExamSets(), handoutApi.listSavedProjects()])
      .then(([examList, projects]) => {
        if (cancelled) return;
        setExams(examList);
        setSavedProjects(projects);
      })
      .finally(() => {
        if (!cancelled) setLoadingExams(false);
      });
    return () => {
      cancelled = true;
    };
  }, [setSavedProjects]);

  const filteredExams = useMemo(() => {
    const q = search.trim().toLowerCase();
    return exams.filter((exam) => {
      if (category !== 'all' && exam.sourceCategory !== category) return false;
      if (q && !exam.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [exams, category, search]);

  const ensureExamLoaded = async (exam: HandoutExamSummary) => {
    if (questionsByExam[exam.id] && papersByExam[exam.id]) return;
    setLoadingExamDetail(exam.id);
    try {
      const [papers, questions] = await Promise.all([
        handoutApi.listPapersForExam(exam.id),
        handoutApi.listAllQuestionsForExam(exam.id, exam.title),
      ]);
      setPapersByExam((prev) => ({ ...prev, [exam.id]: papers }));
      setQuestionsByExam((prev) => ({ ...prev, [exam.id]: questions }));
    } finally {
      setLoadingExamDetail(null);
    }
  };

  const handleToggleExpand = (exam: HandoutExamSummary) => {
    if (expandedExamId === exam.id) {
      setExpandedExamId(null);
      return;
    }
    setExpandedExamId(exam.id);
    void ensureExamLoaded(exam);
  };

  const handleAddWholeExam = async (exam: HandoutExamSummary) => {
    setLoadingExamDetail(exam.id);
    try {
      const questions = questionsByExam[exam.id] ?? (await handoutApi.listAllQuestionsForExam(exam.id, exam.title));
      setQuestionsByExam((prev) => ({ ...prev, [exam.id]: questions }));
      if (questions.length === 0) {
        showGlobalNotification('info', `「${exam.title}」中暂无题目`);
        return;
      }
      addQuestions(questions);
      if (selectedQuestions.length === 0) {
        updateOptions({ title: exam.title, headerText: exam.title });
      }
      showGlobalNotification('success', `已加入「${exam.title}」的 ${questions.length} 道题目`);
    } finally {
      setLoadingExamDetail(null);
    }
  };

  const handleAddPaper = async (exam: HandoutExamSummary, paper: GeneratedPaper) => {
    const loaded = await handoutApi.loadPaperQuestions(exam.id, exam.title, paper.id);
    if (!loaded || loaded.questions.length === 0) {
      showGlobalNotification('info', `试卷「${paper.title}」中暂无题目`);
      return;
    }
    addQuestions(loaded.questions);
    if (selectedQuestions.length === 0) {
      updateOptions({ title: paper.title, headerText: paper.title });
    }
    showGlobalNotification('success', `已加入试卷「${paper.title}」的 ${loaded.questions.length} 道题目`);
  };

  const handleLoadProject = async (project: HandoutSavedProject) => {
    const groupedByExam = new Map<string, { examName: string; ids: string[] }>();
    for (const item of project.items) {
      const entry = groupedByExam.get(item.examId) ?? { examName: item.examName, ids: [] };
      entry.ids.push(item.questionId);
      groupedByExam.set(item.examId, entry);
    }

    const questionMap = new Map<string, HandoutQuestionItem>();
    for (const [examId, info] of groupedByExam.entries()) {
      const all = questionsByExam[examId] ?? (await handoutApi.listAllQuestionsForExam(examId, info.examName));
      setQuestionsByExam((prev) => ({ ...prev, [examId]: all }));
      for (const q of all) questionMap.set(q.id, q);
    }

    const ordered = project.items
      .map((item) => questionMap.get(item.questionId))
      .filter((q): q is HandoutQuestionItem => Boolean(q));

    setTemplate(project.templateId);
    updateOptions(project.options);
    replaceQuestions(ordered);
    setActiveProjectId(project.id);
    showGlobalNotification('success', `已载入讲义方案「${project.title}」（${ordered.length} 题）`);
  };

  const handleDeleteProject = async (id: string) => {
    await handoutApi.deleteProject(id);
    setSavedProjects(savedProjects.filter((p) => p.id !== id));
    if (activeProjectId === id) setActiveProjectId(null);
    showGlobalNotification('success', '已删除讲义方案');
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      {/* 顶部模式切换：严格复用题目集紧凑 Tab 风格 */}
      <div className="flex items-center gap-1 border-b border-border/35 px-3 py-2.5">
        <button
          type="button"
          onClick={() => setTab('sources')}
          className={cn(
            'flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
            tab === 'sources'
              ? 'bg-foreground/[0.07] text-foreground'
              : 'text-muted-foreground hover:bg-foreground/[0.03] hover:text-foreground',
          )}
        >
          <Books size={14} />
          <span>题库选材</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('projects')}
          className={cn(
            'flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
            tab === 'projects'
              ? 'bg-foreground/[0.07] text-foreground'
              : 'text-muted-foreground hover:bg-foreground/[0.03] hover:text-foreground',
          )}
        >
          <FolderOpen size={14} />
          <span>已存方案</span>
          {savedProjects.length > 0 && (
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
              {savedProjects.length}
            </span>
          )}
        </button>
      </div>

      {tab === 'sources' ? (
        <>
          {/* 搜索框 + 共享四段分类标签（严格沿用题目集） */}
          <div className="space-y-2 border-b border-border/35 px-3 py-2.5">
            <div className="relative">
              <MagnifyingGlass
                size={15}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/60"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索题目集…"
                className="h-8 border-transparent bg-muted/30 pl-8 text-xs focus:border-border focus:bg-muted/20 focus-visible:ring-0"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {CATEGORY_LABELS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setCategory(item.key)}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-[11px] transition-colors',
                    category === item.key
                      ? 'bg-primary/12 font-medium text-primary'
                      : 'bg-foreground/[0.04] text-muted-foreground hover:bg-foreground/[0.08]',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <CustomScrollArea className="min-h-0 flex-1" viewportClassName="space-y-2 p-3">
            {loadingExams ? (
              <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
                <CircleNotch size={16} className="mr-2 animate-spin" />
                正在加载题目集…
              </div>
            ) : filteredExams.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted-foreground">
                暂无匹配的题目集，请先在「题目集」中导入或创建试题
              </div>
            ) : (
              filteredExams.map((exam) => {
                const isExpanded = expandedExamId === exam.id;
                const papers = papersByExam[exam.id] ?? [];
                const allQs = questionsByExam[exam.id] ?? [];
                const filteredQs = allQs.filter((q) => {
                  if (typeFilter !== 'all' && q.questionType !== typeFilter) return false;
                  if (questionSearch.trim()) {
                    const kw = questionSearch.trim().toLowerCase();
                    if (!q.content.toLowerCase().includes(kw) && !q.tags.some((t) => t.toLowerCase().includes(kw))) {
                      return false;
                    }
                  }
                  return true;
                });

                return (
                  <div
                    key={exam.id}
                    className="rounded-xl border border-border/40 bg-card/30 transition-colors hover:border-border/65"
                  >
                    {/* 一级：题目集行 */}
                    <div className="flex items-center gap-1.5 px-2.5 py-2">
                      <button
                        type="button"
                        onClick={() => handleToggleExpand(exam)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        {isExpanded ? (
                          <CaretDown size={14} className="shrink-0 text-muted-foreground" />
                        ) : (
                          <CaretRight size={14} className="shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate text-xs font-medium text-foreground">{exam.title}</span>
                      </button>
                      {exam.sourceCategory !== 'mine' && (
                        <span className="shrink-0 rounded bg-foreground/[0.05] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          共享
                        </span>
                      )}
                      <DsButton
                        size="sm"
                        variant="ghost"
                        className="h-6 px-1.5 text-[11px]"
                        title="加入整套题目集"
                        onClick={() => void handleAddWholeExam(exam)}
                      >
                        <Plus size={12} />
                        全选
                      </DsButton>
                    </div>

                    {isExpanded && (
                      <div className="space-y-2.5 border-t border-border/35 px-2.5 py-2.5">
                        {loadingExamDetail === exam.id ? (
                          <div className="flex items-center justify-center py-4 text-xs text-muted-foreground">
                            <CircleNotch size={14} className="mr-1.5 animate-spin" />
                            加载试卷与题目…
                          </div>
                        ) : (
                          <>
                            {/* 二级：试卷列表 */}
                            {papers.length > 0 && (
                              <div className="space-y-1">
                                <div className="text-[11px] font-medium text-muted-foreground">
                                  已组试卷（{papers.length}）
                                </div>
                                {papers.map((paper) => (
                                  <div
                                    key={paper.id}
                                    className="flex items-center gap-2 rounded-lg border border-border/35 bg-background/70 px-2 py-1.5"
                                  >
                                    <FileText size={13} className="shrink-0 text-muted-foreground" />
                                    <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                                      {paper.title}
                                    </span>
                                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                                      {paper.questions?.length ?? 0}题
                                    </span>
                                    <DsButton
                                      size="sm"
                                      variant="outline"
                                      className="h-6 px-2 text-[11px]"
                                      onClick={() => void handleAddPaper(exam, paper)}
                                    >
                                      带入
                                    </DsButton>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* 三级：单题筛选与勾选 */}
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="text-[11px] font-medium text-muted-foreground">
                                  题目明细（{filteredQs.length}/{allQs.length}）
                                </span>
                                {filteredQs.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => addQuestions(filteredQs)}
                                    className="text-[11px] text-primary hover:underline"
                                  >
                                    加入筛选结果
                                  </button>
                                )}
                              </div>

                              <div className="flex items-center gap-1.5">
                                <Input
                                  value={questionSearch}
                                  onChange={(e) => setQuestionSearch(e.target.value)}
                                  placeholder="筛题干/标签…"
                                  className="h-7 flex-1 border-transparent bg-muted/30 px-2 text-[11px] focus:border-border focus-visible:ring-0"
                                />
                                <select
                                  value={typeFilter}
                                  onChange={(e) => setTypeFilter(e.target.value)}
                                  className="h-7 rounded-md border border-border/45 bg-background px-1.5 text-[11px] text-foreground"
                                >
                                  <option value="all">全部题型</option>
                                  {QUESTION_TYPE_ORDER.map((qt) => (
                                    <option key={qt} value={qt}>
                                      {QUESTION_TYPE_ZH_LABELS[qt]}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="max-h-64 space-y-1 overflow-y-auto pr-0.5">
                                {filteredQs.map((q, idx) => {
                                  const checked = selectedIdSet.has(q.id);
                                  const meta = getQuestionTypeMeta(q.questionType);
                                  return (
                                    <label
                                      key={q.id}
                                      className={cn(
                                        'flex cursor-pointer items-start gap-2 rounded-lg border px-2 py-1.5 text-xs transition-colors',
                                        checked
                                          ? 'border-primary/40 bg-primary/[0.05]'
                                          : 'border-border/30 bg-background/60 hover:bg-foreground/[0.03]',
                                      )}
                                    >
                                      <Checkbox
                                        checked={checked}
                                        onCheckedChange={(v) => {
                                          if (v) addQuestions([q]);
                                          else removeQuestion(q.id);
                                        }}
                                        className="mt-0.5"
                                      />
                                      <div className="min-w-0 flex-1 space-y-0.5">
                                        <div className="flex items-center gap-1.5">
                                          <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                                            {q.questionLabel || `#${idx + 1}`}
                                          </span>
                                          <span className={cn('rounded px-1.5 py-0.2 text-[10px]', meta.pill)}>
                                            {QUESTION_TYPE_ZH_LABELS[q.questionType]}
                                          </span>
                                          {q.images.length > 0 && (
                                            <span className="rounded bg-foreground/[0.04] px-1 text-[10px] text-muted-foreground">
                                              图×{q.images.length}
                                            </span>
                                          )}
                                        </div>
                                        <p className="line-clamp-2 text-[11px] leading-snug text-foreground/85">
                                          {stripMarkdownPreview(q.content) || '（无文本题干）'}
                                        </p>
                                      </div>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </CustomScrollArea>
        </>
      ) : (
        <CustomScrollArea className="min-h-0 flex-1" viewportClassName="space-y-2 p-3">
          {savedProjects.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              <FloppyDisk size={24} className="mx-auto mb-2 opacity-40" />
              暂无已保存的讲义方案，点击顶部「保存方案」即可存档复用
            </div>
          ) : (
            savedProjects.map((proj) => {
              const active = proj.id === activeProjectId;
              return (
                <div
                  key={proj.id}
                  className={cn(
                    'flex items-center gap-2 rounded-xl border px-3 py-2.5 transition-colors',
                    active
                      ? 'border-primary/50 bg-primary/[0.05]'
                      : 'border-border/40 bg-card/30 hover:border-border/70 hover:bg-foreground/[0.03]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void handleLoadProject(proj)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      {active && <Check size={12} className="text-primary" />}
                      <span className="truncate text-xs font-medium text-foreground">{proj.title}</span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                      {proj.items.length} 题 · {new Date(proj.updatedAt).toLocaleDateString()}
                    </p>
                  </button>
                  <DsButton
                    variant="ghost"
                    size="icon"
                    iconOnly
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    onClick={() => void handleDeleteProject(proj.id)}
                    title="删除方案"
                  >
                    <Trash size={14} />
                  </DsButton>
                </div>
              );
            })
          )}
        </CustomScrollArea>
      )}
    </div>
  );
};
