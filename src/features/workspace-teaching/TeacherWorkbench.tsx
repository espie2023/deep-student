import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { workbenchBus } from '@/features/workbench/core/workbenchBus';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import { AdminTeachingGovernancePanel } from './AdminTeachingGovernancePanel';
import {
  teachingApi,
  type AssignmentItem,
  type AssignmentItemSnapshot,
  type QuestionType,
  type ShareCommentItem,
  type ShareLevel,
  type SharedQuestionItem,
  type StudentShareItem,
  type SubmissionItem,
  type TeacherQuestionItem,
  type TeachingContext,
} from './api';

type TeacherTab = 'my_qbank' | 'shared_qbank' | 'assignments' | 'feedback';

interface NativeExamSheet {
  id: string;
  exam_name?: string | null;
  name?: string | null;
}

function mapNativeQuestionType(raw: unknown): QuestionType {
  const v = String(raw ?? '').toLowerCase();
  if (v.includes('single') || v === 'choice' || v === 'mcq') return 'single_choice';
  if (v.includes('multi')) return 'multi_choice';
  if (v.includes('fill') || v.includes('blank') || v.includes('cloze')) return 'fill_blank';
  if (v.includes('true') || v.includes('bool') || v.includes('judge')) return 'true_false';
  return 'subjective';
}

function parseImportedQuestionsFromFile(fileName: string, content: string): Array<{
  questionType: QuestionType;
  stem: string;
  options: string[];
  answer: string;
  explanation: string;
}> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json')) {
    const parsed = JSON.parse(content) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { questions?: unknown }).questions)
        ? ((parsed as { questions: unknown[] }).questions)
        : [];
    return list
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => ({
        questionType: mapNativeQuestionType(item.questionType ?? item.question_type ?? item.type),
        stem: String(item.stem ?? item.content ?? item.question ?? '').trim(),
        options: Array.isArray(item.options) ? item.options.map(String) : [],
        answer: String(item.answer ?? item.referenceAnswer ?? '').trim(),
        explanation: String(item.explanation ?? item.analysis ?? '').trim(),
      }))
      .filter((q) => q.stem.length > 0);
  }

  if (lower.endsWith('.csv')) {
    const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    // Expected columns: type,stem,options(| separated),answer,explanation
    return lines.slice(1).map((line) => {
      const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      return {
        questionType: mapNativeQuestionType(cols[0]),
        stem: cols[1] ?? '',
        options: cols[2] ? cols[2].split('|').map((o) => o.trim()).filter(Boolean) : [],
        answer: cols[3] ?? '见解析',
        explanation: cols[4] ?? '',
      };
    }).filter((q) => q.stem.length > 0);
  }

  // Markdown / Plain text blocks separated by `---` or numbered items
  const blocks = content.split(/\n---+\n/).map((b) => b.trim()).filter(Boolean);
  return blocks.map((block) => {
    const ansMatch = /(?:参考答案|答案|Answer)\s*[:：]\s*(.+)/i.exec(block);
    const expMatch = /(?:解析|Explanation)\s*[:：]\s*([\s\S]+)$/i.exec(block);
    const stem = block
      .replace(/(?:参考答案|答案|Answer)\s*[:：][\s\S]*$/i, '')
      .trim();
    return {
      questionType: 'subjective' as QuestionType,
      stem: stem || block,
      options: [],
      answer: ansMatch?.[1]?.trim() || '见解析',
      explanation: expMatch?.[1]?.trim() || '',
    };
  }).filter((q) => q.stem.length > 0);
}

export interface TeacherWorkbenchProps {
  launchPayload?: unknown;
}

export const TeacherWorkbench: React.FC<TeacherWorkbenchProps> = ({ launchPayload }) => {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const scopes = useMemo(() => new Set(principal?.scopes ?? []), [principal?.scopes]);
  const hasTeacherScopes =
    scopes.has('qbank:item:manage:own') ||
    scopes.has('qbank:item:read:shared') ||
    scopes.has('assignment:manage:own') ||
    scopes.has('feedback:read:shared');
  const hasAdminGovScopes =
    scopes.has('resource:share:manage:all') ||
    scopes.has('assignment:manage:all') ||
    scopes.has('feedback:read:all');

  const [viewMode, setViewMode] = useState<'teacher' | 'admin'>(
    !hasTeacherScopes && hasAdminGovScopes ? 'admin' : 'teacher',
  );
  useEffect(() => {
    if (!hasTeacherScopes && hasAdminGovScopes) setViewMode('admin');
    else if (hasTeacherScopes && !hasAdminGovScopes) setViewMode('teacher');
  }, [hasTeacherScopes, hasAdminGovScopes]);

  const [tab, setTab] = useState<TeacherTab>('my_qbank');
  const [ctx, setCtx] = useState<TeachingContext | null>(null);
  const [myQuestions, setMyQuestions] = useState<TeacherQuestionItem[]>([]);
  const [sharedQuestions, setSharedQuestions] = useState<SharedQuestionItem[]>([]);
  const [sharedLevelFilter, setSharedLevelFilter] = useState<ShareLevel | ''>('');
  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [receivedShares, setReceivedShares] = useState<StudentShareItem[]>([]);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Native DeepStudent Exam Sheets (for one-click import from AI-generated / PDF-imported sets)
  const [nativeExams, setNativeExams] = useState<NativeExamSheet[]>([]);
  const [selectedNativeExamId, setSelectedNativeExamId] = useState('');
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Create question form
  const [qSubjectId, setQSubjectId] = useState('');
  const [qGradeId, setQGradeId] = useState('');
  const [qType, setQType] = useState<QuestionType>('single_choice');
  const [qStem, setQStem] = useState('');
  const [qOptionsText, setQOptionsText] = useState('A. \nB. \nC. \nD. ');
  const [qAnswer, setQAnswer] = useState('');
  const [qExplanation, setQExplanation] = useState('');

  // Share panel state
  const [sharingQid, setSharingQid] = useState<string | null>(null);
  const [shareLevel, setShareLevel] = useState<ShareLevel>('user');
  const [shareTargetUserId, setShareTargetUserId] = useState('');
  const [shareTargetClassId, setShareTargetClassId] = useState('');

  // Assignment authoring form
  const [asgTitle, setAsgTitle] = useState('');
  const [asgSubjectId, setAsgSubjectId] = useState('');
  const [asgSelectedQids, setAsgSelectedQids] = useState<string[]>([]);
  const [asgSelectedStudentIds, setAsgSelectedStudentIds] = useState<string[]>([]);
  const [asgPolicy, setAsgPolicy] = useState<'after_grade' | 'after_deadline'>('after_grade');

  // Grading panel
  const [gradingAssignmentId, setGradingAssignmentId] = useState<string | null>(null);
  const [gradingData, setGradingData] = useState<{
    assignment: AssignmentItem;
    items: AssignmentItemSnapshot[];
    records: Array<{
      studentAssignment: { id: string; studentId: string; status: string; finalScore: number | null };
      studentName: string;
      submissions: SubmissionItem[];
    }>;
  } | null>(null);
  const [gradeInputs, setGradeInputs] = useState<Record<string, { score: string; feedback: string }>>({});

  // Share feedback detail
  const [activeShareDetail, setActiveShareDetail] = useState<{
    share: StudentShareItem;
    comments: ShareCommentItem[];
  } | null>(null);
  const [commentText, setCommentText] = useState('');

  const loadAll = useCallback(async () => {
    if (!hasTeacherScopes) return;
    try {
      const [cRes, myQRes, shQRes, asgRes, fbRes] = await Promise.all([
        teachingApi.getContext(),
        scopes.has('qbank:item:manage:own') ? teachingApi.listMyQuestions() : Promise.resolve({ questions: [] }),
        scopes.has('qbank:item:read:shared')
          ? teachingApi.listSharedQuestions(sharedLevelFilter || undefined)
          : Promise.resolve({ questions: [] }),
        scopes.has('assignment:manage:own') ? teachingApi.listTeacherAssignments() : Promise.resolve({ assignments: [] }),
        scopes.has('feedback:read:shared') ? teachingApi.listTeacherShares() : Promise.resolve({ shares: [] }),
      ]);
      setCtx(cRes);
      setMyQuestions(myQRes.questions);
      setSharedQuestions(shQRes.questions);
      setAssignments(asgRes.assignments);
      setReceivedShares(fbRes.shares);
      if (!qSubjectId && cRes.subjects[0]) setQSubjectId(cRes.subjects[0].id);
      if (!asgSubjectId && cRes.subjects[0]) setAsgSubjectId(cRes.subjects[0].id);

      // Load native DeepStudent exam sheets (from AI generation / PDF OCR) for one-click sync
      const exams = await invoke<NativeExamSheet[]>('vfs_list_exam_sheets', {}).catch(() => [] as NativeExamSheet[]);
      if (Array.isArray(exams)) {
        setNativeExams(exams);
        if (!selectedNativeExamId && exams[0]) setSelectedNativeExamId(exams[0].id);
      }
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '加载教学管理模块失败' });
    }
  }, [hasTeacherScopes, scopes, sharedLevelFilter, qSubjectId, asgSubjectId, selectedNativeExamId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const lastAssignedExamRef = useRef<string | null>(null);
  useEffect(() => {
    if (!hasTeacherScopes || !launchPayload || typeof launchPayload !== 'object') return;
    const payload = launchPayload as { assignExamId?: unknown; assignExamName?: unknown };
    const examId = typeof payload.assignExamId === 'string' ? payload.assignExamId.trim() : '';
    if (!examId || lastAssignedExamRef.current === examId) return;
    const subjectId = asgSubjectId || qSubjectId || ctx?.subjects[0]?.id || '';
    if (!subjectId) return;
    lastAssignedExamRef.current = examId;
    const examName = typeof payload.assignExamName === 'string' && payload.assignExamName.trim()
      ? payload.assignExamName.trim()
      : '随堂测验作业';
    setViewMode('teacher');
    setTab('assignments');
    setAsgTitle(examName);
    setAsgSubjectId(subjectId);

    void (async () => {
      try {
        const doc = await invoke<{ questions?: Array<Record<string, unknown>> }>('qbank_export_document', { examId });
        const qs = Array.isArray(doc?.questions) ? doc.questions : [];
        if (qs.length === 0) return;
        const existingByStem = new Map(myQuestions.map((q) => [q.stem.trim(), q.id]));
        const selectedIds: string[] = [];
        let createdCount = 0;
        for (const item of qs) {
          const stem = String(item.content ?? item.stem ?? '').trim();
          if (!stem) continue;
          const existingId = existingByStem.get(stem);
          if (existingId) {
            selectedIds.push(existingId);
            continue;
          }
          const rawOpts = item.options;
          const options = Array.isArray(rawOpts)
            ? rawOpts.map((o) =>
                typeof o === 'string'
                  ? o
                  : typeof o === 'object' && o !== null
                    ? `${String((o as { label?: unknown; key?: unknown }).label ?? (o as { key?: unknown }).key ?? '')}. ${String((o as { content?: unknown; text?: unknown }).content ?? (o as { text?: unknown }).text ?? '')}`.trim()
                    : String(o),
              )
            : [];
          const res = await teachingApi.createQuestion({
            subjectId,
            gradeId: qGradeId || null,
            questionType: mapNativeQuestionType(item.question_type ?? item.questionType),
            stem,
            options,
            answer: String(item.answer ?? '').trim() || '见解析',
            explanation: String(item.explanation ?? '').trim(),
            status: 'published',
          });
          selectedIds.push(res.question.id);
          existingByStem.set(stem, res.question.id);
          createdCount += 1;
        }
        if (createdCount > 0) await loadAll();
        if (selectedIds.length > 0) {
          setAsgSelectedQids([...new Set(selectedIds)]);
          setBanner({
            kind: 'ok',
            text: `已自动带入试卷「${examName}」的 ${selectedIds.length} 道题目，请选择收件学生并发布作业`,
          });
        }
      } catch (err) {
        setBanner({ kind: 'err', text: err instanceof Error ? err.message : '自动带入试卷题目失败' });
      }
    })();
  }, [launchPayload, hasTeacherScopes, asgSubjectId, qSubjectId, qGradeId, ctx?.subjects, myQuestions, loadAll]);

  const subjectMap = useMemo(() => new Map((ctx?.subjects ?? []).map((s) => [s.id, s.name])), [ctx]);
  const gradeMap = useMemo(() => new Map((ctx?.grades ?? []).map((g) => [g.id, g.name])), [ctx]);

  const handleImportFromNativeExam = async () => {
    if (!selectedNativeExamId || !qSubjectId) return;
    setImporting(true);
    try {
      const doc = await invoke<{ questions?: Array<Record<string, unknown>> }>('qbank_export_document', {
        examId: selectedNativeExamId,
      });
      const qs = Array.isArray(doc?.questions) ? doc.questions : [];
      if (qs.length === 0) {
        setBanner({ kind: 'err', text: '该题目集中暂无可导入的题目' });
        return;
      }
      let imported = 0;
      for (const item of qs) {
        const stem = String(item.content ?? item.stem ?? '').trim();
        if (!stem) continue;
        const rawOpts = item.options;
        const options = Array.isArray(rawOpts)
          ? rawOpts.map((o) =>
              typeof o === 'string'
                ? o
                : typeof o === 'object' && o !== null
                  ? `${String((o as { label?: unknown; key?: unknown }).label ?? (o as { key?: unknown }).key ?? '')}. ${String((o as { content?: unknown; text?: unknown }).content ?? (o as { text?: unknown }).text ?? '')}`.trim()
                  : String(o),
            )
          : [];
        await teachingApi.createQuestion({
          subjectId: qSubjectId,
          gradeId: qGradeId || null,
          questionType: mapNativeQuestionType(item.question_type ?? item.questionType),
          stem,
          options,
          answer: String(item.answer ?? '').trim() || '见解析',
          explanation: String(item.explanation ?? '').trim(),
          status: 'published',
        });
        imported += 1;
      }
      setBanner({ kind: 'ok', text: `已从原生题目集成功导入 ${imported} 道题目到教师分科题库` });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '导入原生题目集失败' });
    } finally {
      setImporting(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !qSubjectId) return;
    setImporting(true);
    try {
      const text = await file.text();
      const parsed = parseImportedQuestionsFromFile(file.name, text);
      if (parsed.length === 0) {
        setBanner({ kind: 'err', text: '未从文件中解析出有效题目（支持 JSON / CSV / Markdown）' });
        return;
      }
      for (const q of parsed) {
        await teachingApi.createQuestion({
          subjectId: qSubjectId,
          gradeId: qGradeId || null,
          questionType: q.questionType,
          stem: q.stem,
          options: q.options,
          answer: q.answer || '见解析',
          explanation: q.explanation,
          status: 'published',
        });
      }
      setBanner({ kind: 'ok', text: `已从文件「${file.name}」批量导入 ${parsed.length} 道题目` });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '文件解析导入失败' });
    } finally {
      setImporting(false);
    }
  };

  const handleCreateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const options =
        qType === 'single_choice' || qType === 'multi_choice'
          ? qOptionsText
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
          : [];
      await teachingApi.createQuestion({
        subjectId: qSubjectId,
        gradeId: qGradeId || null,
        questionType: qType,
        stem: qStem,
        options,
        answer: qAnswer,
        explanation: qExplanation,
        status: 'published',
      });
      setQStem('');
      setQAnswer('');
      setQExplanation('');
      setBanner({ kind: 'ok', text: '题目已录入并发布到个人题库' });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '录入失败' });
    }
  };

  const handleShareQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sharingQid) return;
    try {
      await teachingApi.shareQuestion(sharingQid, {
        shareLevel,
        targetUserId: shareLevel === 'user' ? shareTargetUserId : null,
        targetClassId: shareLevel === 'class' ? shareTargetClassId : null,
      });
      setSharingQid(null);
      setBanner({ kind: 'ok', text: '题目共享成功' });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '共享失败' });
    }
  };

  const handleCreateAndPublishAssignment = async (publishNow: boolean) => {
    try {
      const created = await teachingApi.createAssignment({
        subjectId: asgSubjectId,
        title: asgTitle.trim(),
        answerReleasePolicy: asgPolicy,
        items: asgSelectedQids.map((questionId, idx) => ({ questionId, score: 10, sortOrder: idx })),
        studentIds: asgSelectedStudentIds,
      });
      if (publishNow) {
        await teachingApi.publishAssignment(created.assignment.id);
        setBanner({ kind: 'ok', text: `作业「${asgTitle}」已发布并冻结题目快照` });
      } else {
        setBanner({ kind: 'ok', text: `作业草稿「${asgTitle}」已保存` });
      }
      setAsgTitle('');
      setAsgSelectedQids([]);
      setAsgSelectedStudentIds([]);
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '作业操作失败' });
    }
  };

  const openGrading = async (assignmentId: string) => {
    try {
      const data = await teachingApi.getAssignmentSubmissions(assignmentId);
      setGradingAssignmentId(assignmentId);
      setGradingData(data);
      const nextInputs: Record<string, { score: string; feedback: string }> = {};
      for (const rec of data.records) {
        const sub = rec.submissions[0];
        if (!sub) continue;
        for (const ans of sub.answers) {
          nextInputs[`${sub.id}:${ans.assignmentItemId}`] = {
            score: String(ans.finalScore ?? ans.autoScore ?? 0),
            feedback: ans.teacherFeedback ?? '',
          };
        }
      }
      setGradeInputs(nextInputs);
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '加载提交失败' });
    }
  };

  const handleGradeSubmission = async (sub: SubmissionItem) => {
    if (!gradingData) return;
    try {
      const grades = gradingData.items.map((item) => {
        const entry = gradeInputs[`${sub.id}:${item.id}`];
        return {
          assignmentItemId: item.id,
          score: Number(entry?.score ?? 0),
          teacherFeedback: entry?.feedback ?? '',
        };
      });
      await teachingApi.gradeSubmission(sub.id, { grades });
      setBanner({ kind: 'ok', text: '评分已保存，错题已按规则自动同步至学生错题本' });
      if (gradingAssignmentId) await openGrading(gradingAssignmentId);
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '评分失败' });
    }
  };

  const openShareDetail = async (shareId: string) => {
    try {
      const detail = await teachingApi.getShareDetail(shareId);
      setActiveShareDetail(detail);
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '无法打开该分享' });
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShareDetail || !commentText.trim()) return;
    try {
      await teachingApi.addShareComment(activeShareDetail.share.id, commentText.trim());
      setCommentText('');
      await openShareDetail(activeShareDetail.share.id);
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '留言失败' });
    }
  };

  const selectableQuestions = [...myQuestions.filter((q) => q.status === 'published'), ...sharedQuestions];
  const eligibleStudentsForSubject = useMemo(() => {
    if (!ctx) return [];
    const allowedIds = new Set(
      ctx.teachingLinks.filter((l) => l.subjectId === asgSubjectId && l.status === 'active').map((l) => l.studentId),
    );
    return ctx.linkedStudents.filter((s) => allowedIds.has(s.id));
  }, [ctx, asgSubjectId]);

  return (
    <div className="h-full w-full overflow-y-auto bg-background text-foreground p-5">
      <div className="max-w-5xl mx-auto space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold text-foreground">教学管理</h1>
              {hasTeacherScopes && hasAdminGovScopes && (
                <div className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setViewMode('teacher')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      viewMode === 'teacher'
                        ? 'bg-background font-medium text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    我的教学
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('admin')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      viewMode === 'admin'
                        ? 'bg-background font-medium text-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    全校治理（管理员）
                  </button>
                </div>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {viewMode === 'admin'
                ? '管理员全校统筹视角 · 统一管理所有教师的共享关系、作业进度与师生反馈沟通过程'
                : '无缝协同 AI 出题与试卷导入 · 全校/同科按年级/班级三级共享 · 定向作业与学生反馈'}
            </p>
          </div>
          {viewMode === 'teacher' && (
            <nav className="flex flex-wrap gap-1.5">
              {(
                [
                  ['my_qbank', `我的题库 (${myQuestions.length})`],
                  ['shared_qbank', `共享题库 (${sharedQuestions.length})`],
                  ['assignments', `作业与批改 (${assignments.length})`],
                  ['feedback', `学生反馈 (${receivedShares.length})`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    tab === k
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-card text-muted-foreground border border-border hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
          )}
        </header>

        {viewMode === 'admin' ? (
          <AdminTeachingGovernancePanel />
        ) : (
          <>

        {banner && (
          <div
            className={`rounded-xl border px-4 py-2.5 text-xs flex items-center justify-between ${
              banner.kind === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                : 'border-destructive/40 bg-destructive/10 text-destructive'
            }`}
          >
            <span>{banner.text}</span>
            <button type="button" onClick={() => setBanner(null)} className="opacity-70 hover:opacity-100">
              关闭
            </button>
          </div>
        )}

        {/* ---------------- My Question Bank ---------------- */}
        {tab === 'my_qbank' && (
          <div className="space-y-5">
            {/* Native AI Generation & File Import Bridge */}
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-foreground">AI 出题与试卷/文件导入联动</div>
                  <div className="text-xs text-muted-foreground">
                    直接使用工作台原生的「AI 对话 / 试卷 PDF 识题」生成题目集，再一键导入到当前学科教师题库，或直接上传 JSON / CSV / Markdown 文件。
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void workbenchBus.launch({ typeId: 'chat', reason: 'api' })}
                    className="px-3 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium"
                  >
                    打开 AI 对话出题
                  </button>
                  <button
                    type="button"
                    onClick={() => void workbenchBus.launch({ typeId: 'exam', reason: 'api' })}
                    className="px-3 py-1.5 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium"
                  >
                    打开原生试卷识别/题目集
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:opacity-90 text-xs font-medium"
                  >
                    {importing ? '正在导入…' : '导入本地文件 (JSON/CSV/MD)'}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.csv,.md,.txt"
                    className="hidden"
                    onChange={(e) => void handleImportFile(e)}
                  />
                </div>
              </div>

              {nativeExams.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
                  <span className="text-xs text-muted-foreground">从工作台原生题目集同步：</span>
                  <select
                    value={selectedNativeExamId}
                    onChange={(e) => setSelectedNativeExamId(e.target.value)}
                    className="flex-1 min-w-[200px] rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                  >
                    {nativeExams.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        {ex.exam_name || ex.name || ex.id}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={importing || !selectedNativeExamId}
                    onClick={() => void handleImportFromNativeExam()}
                    className="px-3 py-1.5 rounded-lg border border-primary/40 text-primary hover:bg-primary/10 text-xs font-medium"
                  >
                    一键导入到当前学科题库
                  </button>
                </div>
              )}
            </div>

            <form onSubmit={handleCreateQuestion} className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h2 className="text-sm font-semibold text-foreground">快速手动录题</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <select
                  required
                  value={qSubjectId}
                  onChange={(e) => setQSubjectId(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                >
                  {(ctx?.subjects ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <select
                  value={qGradeId}
                  onChange={(e) => setQGradeId(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                >
                  <option value="">不限年级</option>
                  {(ctx?.grades ?? []).map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
                <select
                  value={qType}
                  onChange={(e) => setQType(e.target.value as QuestionType)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                >
                  <option value="single_choice">单选题</option>
                  <option value="multi_choice">多选题</option>
                  <option value="fill_blank">填空题</option>
                  <option value="true_false">判断题</option>
                  <option value="subjective">主观题</option>
                </select>
              </div>
              <textarea
                required
                rows={2}
                placeholder="题干内容"
                value={qStem}
                onChange={(e) => setQStem(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
              />
              {(qType === 'single_choice' || qType === 'multi_choice') && (
                <textarea
                  rows={3}
                  placeholder="选项（每行一项）"
                  value={qOptionsText}
                  onChange={(e) => setQOptionsText(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-xs"
                />
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  placeholder="参考答案（如 A / 42 / 解题要点）"
                  value={qAnswer}
                  onChange={(e) => setQAnswer(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                />
                <input
                  type="text"
                  placeholder="解析说明（可选）"
                  value={qExplanation}
                  onChange={(e) => setQExplanation(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                />
              </div>
              <button type="submit" className="rounded-lg bg-primary text-primary-foreground hover:opacity-90 px-4 py-1.5 text-xs font-medium">
                保存到我的题库
              </button>
            </form>

            {sharingQid && (
              <form onSubmit={handleShareQuestion} className="rounded-xl border border-primary/40 bg-primary/5 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-primary">共享题目（支持三级共享 + 定向同科老师）</span>
                  <button type="button" onClick={() => setSharingQid(null)} className="text-xs text-muted-foreground">取消</button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <select
                    value={shareLevel}
                    onChange={(e) => setShareLevel(e.target.value as ShareLevel)}
                    className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                  >
                    <option value="user">定向共享给同科老师</option>
                    <option value="class">共享到指定班级</option>
                    <option value="subject_grade">共享到同科（按年级）库</option>
                    <option value="school">发布到全校共享库</option>
                  </select>
                  {shareLevel === 'user' && (
                    <select
                      required
                      value={shareTargetUserId}
                      onChange={(e) => setShareTargetUserId(e.target.value)}
                      className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                    >
                      <option value="">选择同科老师</option>
                      {(ctx?.colleagueTeachers ?? []).map((t) => (
                        <option key={t.id} value={t.id}>{t.displayName} ({t.username})</option>
                      ))}
                    </select>
                  )}
                  {shareLevel === 'class' && (
                    <select
                      required
                      value={shareTargetClassId}
                      onChange={(e) => setShareTargetClassId(e.target.value)}
                      className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                    >
                      <option value="">选择班级</option>
                      {(ctx?.classes ?? []).map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  )}
                  <button type="submit" className="rounded-lg bg-primary text-primary-foreground px-4 py-1.5 text-xs font-medium">
                    确认共享
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-2.5">
              {myQuestions.map((q) => (
                <div key={q.id} className="rounded-xl border border-border bg-card p-3.5 flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="px-2 py-0.5 rounded bg-muted text-foreground">{subjectMap.get(q.subjectId) ?? q.subjectId}</span>
                      {q.gradeId && <span className="px-2 py-0.5 rounded bg-muted">{gradeMap.get(q.gradeId)}</span>}
                      <span>{q.questionType}</span>
                      <span>v{q.version}</span>
                      {q.originQuestionId && <span className="text-amber-500">复制自共享题（不可转授权）</span>}
                    </div>
                    <div className="text-sm text-foreground font-medium">{q.stem}</div>
                    <div className="text-xs text-emerald-600 dark:text-emerald-400">参考答案：{q.answer}</div>
                  </div>
                  {q.allowReshare && (
                    <button
                      type="button"
                      onClick={() => setSharingQid(q.id)}
                      className="shrink-0 px-2.5 py-1 rounded-lg border border-primary/40 text-primary hover:bg-primary/10 text-xs"
                    >
                      共享
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ---------------- Shared Question Bank ---------------- */}
        {tab === 'shared_qbank' && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5 text-xs">
              {(
                [
                  ['', '全部共享'],
                  ['school', '全校共享库'],
                  ['subject_grade', '同科（按年级）'],
                  ['class', '班级共享'],
                  ['user', '定向共享给我'],
                ] as const
              ).map(([lv, label]) => (
                <button
                  key={lv}
                  type="button"
                  onClick={() => setSharedLevelFilter(lv)}
                  className={`px-3 py-1 rounded-lg border ${
                    sharedLevelFilter === lv
                      ? 'border-primary bg-primary/10 text-primary font-medium'
                      : 'border-border bg-card text-muted-foreground'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {sharedQuestions.map((q) => (
              <div key={q.id} className="rounded-xl border border-border bg-card p-3.5 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="px-2 py-0.5 rounded bg-primary/10 text-primary">{q.shareLevel}</span>
                    <span>{subjectMap.get(q.subjectId) ?? q.subjectId}</span>
                    <span>{q.questionType}</span>
                  </div>
                  <div className="text-sm text-foreground">{q.stem}</div>
                  <div className="text-xs text-emerald-600 dark:text-emerald-400">答案：{q.answer}</div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await teachingApi.copySharedQuestion(q.id);
                    setBanner({ kind: 'ok', text: '已复制到我的题库（保留来源且受转授权限制）' });
                    await loadAll();
                  }}
                  className="shrink-0 px-2.5 py-1 rounded-lg border border-border hover:bg-muted text-xs"
                >
                  复制到我的题库
                </button>
              </div>
            ))}
          </div>
        )}

        {/* ---------------- Assignments & Grading ---------------- */}
        {tab === 'assignments' && (
          <div className="space-y-5">
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
              <h2 className="text-sm font-semibold text-foreground">组卷并定向推送作业</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  placeholder="作业名称（如：高一数学函数随堂测）"
                  value={asgTitle}
                  onChange={(e) => setAsgTitle(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                />
                <select
                  value={asgSubjectId}
                  onChange={(e) => setAsgSubjectId(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                >
                  {(ctx?.subjects ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <select
                  value={asgPolicy}
                  onChange={(e) => setAsgPolicy(e.target.value as 'after_grade' | 'after_deadline')}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                >
                  <option value="after_grade">批改完成后公布答案（默认）</option>
                  <option value="after_deadline">截止时间后统一公布答案</option>
                </select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="space-y-1">
                  <div className="text-muted-foreground font-medium">勾选题目（个人题库 + 获授权共享题）：</div>
                  <div className="max-h-36 overflow-y-auto space-y-1 rounded-lg border border-border p-2 bg-background">
                    {selectableQuestions.filter((q) => q.subjectId === asgSubjectId).map((q) => (
                      <label key={q.id} className="flex items-start gap-2 cursor-pointer py-0.5">
                        <input
                          type="checkbox"
                          checked={asgSelectedQids.includes(q.id)}
                          onChange={() =>
                            setAsgSelectedQids((prev) =>
                              prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id],
                            )
                          }
                        />
                        <span className="text-foreground line-clamp-1">{q.stem}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-muted-foreground font-medium">
                    勾选收件学生（已选 {asgSelectedStudentIds.length} 人）：
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-1 rounded-lg border border-border p-2 bg-background">
                    {eligibleStudentsForSubject.map((s) => (
                      <label key={s.id} className="flex items-center gap-2 cursor-pointer py-0.5">
                        <input
                          type="checkbox"
                          checked={asgSelectedStudentIds.includes(s.id)}
                          onChange={() =>
                            setAsgSelectedStudentIds((prev) =>
                              prev.includes(s.id) ? prev.filter((id) => id !== s.id) : [...prev, s.id],
                            )
                          }
                        />
                        <span className="text-foreground">{s.displayName} ({s.username})</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!asgTitle.trim() || asgSelectedQids.length === 0 || asgSelectedStudentIds.length === 0}
                  onClick={() => void handleCreateAndPublishAssignment(true)}
                  className="rounded-lg bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium"
                >
                  立即发布作业
                </button>
                <button
                  type="button"
                  disabled={!asgTitle.trim()}
                  onClick={() => void handleCreateAndPublishAssignment(false)}
                  className="rounded-lg border border-border hover:bg-muted disabled:opacity-50 px-3.5 py-1.5 text-xs"
                >
                  保存草稿
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              {assignments.map((a) => (
                <div key={a.id} className="rounded-xl border border-border bg-card p-3.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-foreground">{a.title}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {subjectMap.get(a.subjectId) ?? a.subjectId} · 状态：{a.status}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    {a.status === 'draft' && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await teachingApi.publishAssignment(a.id);
                            setBanner({ kind: 'ok', text: '草稿已发布' });
                            await loadAll();
                          } catch (err) {
                            setBanner({ kind: 'err', text: err instanceof Error ? err.message : '发布失败' });
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-xs"
                      >
                        发布
                      </button>
                    )}
                    {a.status === 'published' && (
                      <>
                        <button
                          type="button"
                          onClick={() => void openGrading(a.id)}
                          className="px-2.5 py-1 rounded-lg border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 text-xs"
                        >
                          查看提交与批改
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const reason = window.prompt('请输入撤回原因：');
                            if (!reason) return;
                            await teachingApi.recallAssignment(a.id, reason);
                            setBanner({ kind: 'ok', text: '作业已撤回并通知学生' });
                            await loadAll();
                          }}
                          className="px-2.5 py-1 rounded-lg border border-destructive/40 text-destructive text-xs"
                        >
                          撤回
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {gradingData && (
              <div className="rounded-xl border border-emerald-500/30 bg-card p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground">批改作业：{gradingData.assignment.title}</h3>
                  <button type="button" onClick={() => setGradingData(null)} className="text-xs text-muted-foreground">关闭</button>
                </div>
                {gradingData.records.map((rec) => {
                  const sub = rec.submissions[0];
                  return (
                    <div key={rec.studentAssignment.id} className="rounded-lg border border-border bg-background p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-foreground">{rec.studentName}</span>
                        <span className="text-muted-foreground">
                          状态：{rec.studentAssignment.status}
                          {rec.studentAssignment.finalScore !== null ? ` · 得分：${rec.studentAssignment.finalScore}` : ''}
                        </span>
                      </div>
                      {sub ? (
                        <div className="space-y-2.5">
                          {gradingData.items.map((item, idx) => {
                            const ans = sub.answers.find((a) => a.assignmentItemId === item.id);
                            const key = `${sub.id}:${item.id}`;
                            return (
                              <div key={item.id} className="rounded border border-border p-2.5 text-xs space-y-1">
                                <div className="text-foreground font-medium">
                                  {idx + 1}. {item.stem}（满分 {item.score}）
                                </div>
                                <div className="text-primary">学生作答：{ans?.answerText || '（未作答）'}</div>
                                <div className="text-emerald-600 dark:text-emerald-400">参考答案：{item.answer}</div>
                                <div className="flex gap-2 pt-1">
                                  <input
                                    type="number"
                                    min={0}
                                    max={item.score}
                                    value={gradeInputs[key]?.score ?? '0'}
                                    onChange={(e) =>
                                      setGradeInputs((prev) => ({
                                        ...prev,
                                        [key]: { score: e.target.value, feedback: prev[key]?.feedback ?? '' },
                                      }))
                                    }
                                    className="w-20 rounded border border-border bg-card px-2 py-1"
                                  />
                                  <input
                                    type="text"
                                    placeholder="批注反馈"
                                    value={gradeInputs[key]?.feedback ?? ''}
                                    onChange={(e) =>
                                      setGradeInputs((prev) => ({
                                        ...prev,
                                        [key]: { score: prev[key]?.score ?? '0', feedback: e.target.value },
                                      }))
                                    }
                                    className="flex-1 rounded border border-border bg-card px-2 py-1"
                                  />
                                </div>
                              </div>
                            );
                          })}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => void handleGradeSubmission(sub)}
                              className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
                            >
                              保存评分 / 改判
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await teachingApi.returnSubmission(sub.id, '请订正后重新提交');
                                setBanner({ kind: 'ok', text: '已退回学生重做（保留历史提交记录）' });
                                if (gradingAssignmentId) await openGrading(gradingAssignmentId);
                              }}
                              className="px-3 py-1 rounded-lg border border-amber-500/40 text-amber-600 dark:text-amber-300 text-xs"
                            >
                              退回重做
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="text-xs text-muted-foreground">尚未提交</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ---------------- Student Directed Feedback ---------------- */}
        {tab === 'feedback' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              {receivedShares.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => void openShareDetail(s.id)}
                  className="w-full text-left rounded-xl border border-border bg-card hover:border-primary/50 p-3.5 space-y-1"
                >
                  <div className="text-sm font-medium text-foreground">
                    {subjectMap.get(s.subjectId) ?? s.subjectId} · {s.snapshot.mistakes.length} 条错题快照
                  </div>
                  <div className="text-xs text-muted-foreground">{s.note || '无附言'} · {s.createdAt}</div>
                </button>
              ))}
              {receivedShares.length === 0 && <div className="text-xs text-muted-foreground">暂无收到的学生定向分享</div>}
            </div>

            {activeShareDetail && (
              <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                <div className="text-sm font-semibold text-foreground">分享快照详情（不可转发）</div>
                <div className="text-xs text-muted-foreground">学生附言：{activeShareDetail.share.note || '无'}</div>
                <div className="space-y-2">
                  {activeShareDetail.share.snapshot.mistakes.map((m, i) => (
                    <div key={i} className="rounded-lg border border-border bg-background p-2.5 text-xs space-y-1">
                      <div className="text-foreground font-medium">{String(m.stem ?? '')}</div>
                      <div className="text-muted-foreground">学生作答：{String(m.studentAnswer ?? '')}</div>
                      <div className="text-emerald-600 dark:text-emerald-400">订正：{String(m.correctionContent ?? '未填写')}</div>
                    </div>
                  ))}
                </div>
                <div className="space-y-2 border-t border-border pt-2.5">
                  <div className="text-xs font-medium text-foreground">指导留言</div>
                  {activeShareDetail.comments.map((c) => (
                    <div key={c.id} className="rounded bg-muted px-3 py-1.5 text-xs text-foreground">
                      {c.content}
                    </div>
                  ))}
                  <form onSubmit={handleAddComment} className="flex gap-2">
                    <input
                      type="text"
                      placeholder="输入指导建议…"
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
                    />
                    <button type="submit" className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs">发送</button>
                  </form>
                </div>
              </div>
            )}
          </div>
        )}
          </>
        )}
      </div>
    </div>
  );
};
