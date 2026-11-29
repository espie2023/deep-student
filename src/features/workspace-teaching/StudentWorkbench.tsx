import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createTodoItem, ensureInbox, listTodoItems } from '@/features/todo/api';
import {
  teachingApi,
  type AssignmentItemSnapshot,
  type ErrorReasonType,
  type MasteryStatus,
  type NotificationItem,
  type QuestionType,
  type StudentAssignmentListItem,
  type StudentMistakeItem,
  type StudentShareItem,
  type SubmissionItem,
  type TeachingContext,
} from './api';

type StudentTab = 'assignments' | 'mistakes' | 'shares' | 'notifications';

export const StudentWorkbench: React.FC = () => {
  const [tab, setTab] = useState<StudentTab>('assignments');
  const [ctx, setCtx] = useState<TeachingContext | null>(null);
  const [assignments, setAssignments] = useState<StudentAssignmentListItem[]>([]);
  const [mistakes, setMistakes] = useState<StudentMistakeItem[]>([]);
  const [shares, setShares] = useState<StudentShareItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Active assignment taking panel
  const [activeSaDetail, setActiveSaDetail] = useState<{
    studentAssignment: { id: string; status: string; finalScore: number | null };
    assignment: { id: string; title: string; instructions: string; dueAt: string | null; recallReason: string | null };
    answersVisible: boolean;
    items: AssignmentItemSnapshot[];
    submissions: SubmissionItem[];
  } | null>(null);
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});

  // Manual mistake / Student self-authored question form
  const [mOrigin, setMOrigin] = useState<'manual_record' | 'student_authored'>('student_authored');
  const [mSubjectId, setMSubjectId] = useState('');
  const [mQType, setMQType] = useState<QuestionType>('subjective');
  const [mStem, setMStem] = useState('');
  const [mRefAnswer, setMRefAnswer] = useState('');
  const [mMyAnswer, setMMyAnswer] = useState('');
  const [mCorrection, setMCorrection] = useState('');

  // Directed share form
  const [shareSubjectId, setShareSubjectId] = useState('');
  const [shareTeacherId, setShareTeacherId] = useState('');
  const [shareMistakeIds, setShareMistakeIds] = useState<string[]>([]);
  const [shareNote, setShareNote] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [cRes, aRes, mRes, sRes, nRes] = await Promise.all([
        teachingApi.getContext(),
        teachingApi.listStudentAssignments(),
        teachingApi.listStudentMistakes(),
        teachingApi.listStudentShares(),
        teachingApi.listNotifications(),
      ]);
      setCtx(cRes);
      setAssignments(aRes.assignments);
      setMistakes(mRes.mistakes);
      setShares(sRes.shares);
      setNotifications(nRes.notifications);
      if (!mSubjectId && cRes.subjects[0]) setMSubjectId(cRes.subjects[0].id);
      if (!shareSubjectId && cRes.subjects[0]) setShareSubjectId(cRes.subjects[0].id);

      // P2-2: Auto-sync pending assignments into the student's native Todo inbox (idempotent by title)
      const pendingAssignments = aRes.assignments.filter((a) => a.studentAssignment.status === 'pending');
      if (pendingAssignments.length > 0) {
        void (async () => {
          try {
            const inbox = await ensureInbox();
            const existing = await listTodoItems(inbox.id, true);
            const existingTitles = new Set(existing.map((item) => item.title.trim()));
            for (const asg of pendingAssignments) {
              const todoTitle = `[作业] ${asg.title}`;
              if (existingTitles.has(todoTitle)) continue;
              await createTodoItem({
                todoListId: inbox.id,
                title: todoTitle,
                ...(asg.dueAt ? { dueDate: asg.dueAt.slice(0, 10) } : {}),
                description: '来自教师发布的定向作业（自动同步）',
              });
              existingTitles.add(todoTitle);
            }
          } catch {
            // Non-blocking background sync
          }
        })();
      }
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '加载学生工作台失败' });
    }
  }, [mSubjectId, shareSubjectId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const subjectMap = useMemo(() => new Map((ctx?.subjects ?? []).map((s) => [s.id, s.name])), [ctx]);
  const teacherMap = useMemo(() => new Map((ctx?.linkedTeachers ?? []).map((t) => [t.id, t.displayName])), [ctx]);

  const eligibleTeachersForSubject = useMemo(() => {
    if (!ctx) return [];
    const allowedIds = new Set(
      ctx.teachingLinks.filter((l) => l.subjectId === shareSubjectId && l.status === 'active').map((l) => l.teacherId),
    );
    return ctx.linkedTeachers.filter((t) => allowedIds.has(t.id));
  }, [ctx, shareSubjectId]);

  const openAssignment = async (saId: string) => {
    try {
      const detail = await teachingApi.getStudentAssignmentDetail(saId);
      setActiveSaDetail(detail);
      const latestSub = detail.submissions[0];
      const map: Record<string, string> = {};
      if (latestSub) {
        for (const a of latestSub.answers) map[a.assignmentItemId] = a.answerText;
      }
      setAnswerDrafts(map);
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '打开作业失败' });
    }
  };

  const handleSaveOrSubmit = async (submit: boolean) => {
    if (!activeSaDetail) return;
    try {
      const answers = activeSaDetail.items.map((item) => ({
        assignmentItemId: item.id,
        answerText: answerDrafts[item.id] ?? '',
      }));
      await teachingApi.submitStudentAssignment(activeSaDetail.studentAssignment.id, submit, answers);
      setBanner({ kind: 'ok', text: submit ? '作业已提交并锁定，等待老师批改' : '草稿已保存' });
      await openAssignment(activeSaDetail.studentAssignment.id);
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '提交失败' });
    }
  };

  const handleCreateMistake = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await teachingApi.createStudentMistake({
        subjectId: mSubjectId,
        originType: mOrigin,
        questionType: mQType,
        stem: mStem,
        referenceAnswer: mRefAnswer,
        studentAnswer: mMyAnswer,
        correctionContent: mCorrection,
      });
      setMStem('');
      setMRefAnswer('');
      setMMyAnswer('');
      setMCorrection('');
      setBanner({
        kind: 'ok',
        text: mOrigin === 'student_authored' ? '自主编题已保存到个人空间（仅自己可见）' : '错题已手动收录',
      });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '保存失败' });
    }
  };

  const handleCreateShare = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await teachingApi.createStudentShare({
        teacherId: shareTeacherId,
        subjectId: shareSubjectId,
        mistakeIds: shareMistakeIds,
        note: shareNote,
      });
      setShareMistakeIds([]);
      setShareNote('');
      setBanner({ kind: 'ok', text: '已向指定关联老师发送内容快照，随时可撤回' });
      await loadAll();
    } catch (error) {
      setBanner({ kind: 'err', text: error instanceof Error ? error.message : '分享失败' });
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-background text-foreground p-5">
      <div className="max-w-5xl mx-auto space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div>
            <h1 className="text-lg font-semibold text-foreground">我的作业与反馈</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              我的作业、个人错题本与自主编题、订正记录，以及向关联科目的指定老师定向分享
            </p>
          </div>
          <nav className="flex flex-wrap gap-1.5">
            {(
              [
                ['assignments', `我的作业 (${assignments.length})`],
                ['mistakes', `错题本与自主编题 (${mistakes.length})`],
                ['shares', `定向分享 (${shares.length})`],
                ['notifications', `待办通知 (${notifications.filter((n) => !n.isRead).length})`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  tab === k
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-card text-muted-foreground border border-border hover:text-foreground hover:bg-muted'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </header>

        {banner && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between ${
              banner.kind === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-600 dark:text-emerald-300'
                : 'border-red-500/40 bg-red-500/10 text-destructive'
            }`}
          >
            <span>{banner.text}</span>
            <button type="button" onClick={() => setBanner(null)} className="text-xs opacity-70 hover:opacity-100">
              关闭
            </button>
          </div>
        )}

        {/* ---------------- My Assignments ---------------- */}
        {tab === 'assignments' && (
          <div className="space-y-4">
            {assignments.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-card/50 p-10 text-center text-xs text-muted-foreground">
                暂无已布置作业，老师发布定向作业后会在此显示。
              </div>
            ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {assignments.map((a) => (
                <button
                  key={a.studentAssignment.id}
                  type="button"
                  onClick={() => void openAssignment(a.studentAssignment.id)}
                  className="text-left rounded-xl border border-border bg-card hover:border-primary/50 p-4 space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-foreground">{a.title}</span>
                    <span className="px-2 py-0.5 rounded bg-muted text-xs">{a.studentAssignment.status}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {subjectMap.get(a.subjectId) ?? a.subjectId}
                    {a.studentAssignment.finalScore !== null ? ` · 得分：${a.studentAssignment.finalScore}` : ''}
                  </div>
                </button>
              ))}
            </div>
            )}

            {activeSaDetail && (
              <div className="rounded-xl border border-primary/40 bg-card p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-semibold text-foreground">{activeSaDetail.assignment.title}</h2>
                    <div className="text-xs text-muted-foreground">
                      状态：{activeSaDetail.studentAssignment.status}
                      {activeSaDetail.studentAssignment.finalScore !== null
                        ? ` · 总分：${activeSaDetail.studentAssignment.finalScore}`
                        : ''}
                    </div>
                  </div>
                  <button type="button" onClick={() => setActiveSaDetail(null)} className="text-xs text-muted-foreground">关闭</button>
                </div>

                {activeSaDetail.items.map((item, idx) => {
                  const latestAns = activeSaDetail.submissions[0]?.answers.find((a) => a.assignmentItemId === item.id);
                  const editable = activeSaDetail.studentAssignment.status === 'pending';
                  return (
                    <div key={item.id} className="rounded-lg border border-border bg-background p-4 space-y-2">
                      <div className="text-sm text-foreground font-medium">
                        {idx + 1}. {item.stem}（{item.score} 分）
                      </div>
                      {item.options.length > 0 && (
                        <ul className="text-xs text-foreground/80 space-y-1 pl-2">
                          {item.options.map((opt, i) => (
                            <li key={i}>{opt}</li>
                          ))}
                        </ul>
                      )}
                      <textarea
                        rows={2}
                        disabled={!editable}
                        placeholder="请输入你的作答…"
                        value={answerDrafts[item.id] ?? ''}
                        onChange={(e) => setAnswerDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm disabled:opacity-70"
                      />
                      {latestAns?.teacherFeedback && (
                        <div className="text-xs text-amber-600 dark:text-amber-300">老师批注：{latestAns.teacherFeedback}</div>
                      )}
                      {activeSaDetail.answersVisible && (
                        <div className="rounded bg-emerald-500/10 border border-emerald-500/30 p-2 text-xs text-emerald-600 dark:text-emerald-600 dark:text-emerald-300">
                          <div>参考答案：{item.answer}</div>
                          {item.explanation && <div className="mt-0.5 text-emerald-600 dark:text-emerald-300/80">解析：{item.explanation}</div>}
                        </div>
                      )}
                    </div>
                  );
                })}

                {activeSaDetail.studentAssignment.status === 'pending' && (
                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => void handleSaveOrSubmit(true)}
                      className="px-4 py-2 rounded-lg bg-primary hover:opacity-90 text-sm font-medium text-primary-foreground"
                    >
                      提交作业
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveOrSubmit(false)}
                      className="px-4 py-2 rounded-lg border border-border hover:bg-muted text-sm"
                    >
                      保存草稿
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ---------------- Mistakes & Self-Authoring ---------------- */}
        {tab === 'mistakes' && (
          <div className="space-y-6">
            <form onSubmit={handleCreateMistake} className="rounded-xl border border-border bg-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-foreground">手动收录错题 / 学生自主编题（仅个人空间可见）</h2>
                <select
                  value={mOrigin}
                  onChange={(e) => setMOrigin(e.target.value as 'manual_record' | 'student_authored')}
                  className="rounded-lg border border-border bg-background px-3 py-1 text-xs"
                >
                  <option value="student_authored">学生自主编题</option>
                  <option value="manual_record">手动收录错题</option>
                </select>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <select
                  required
                  value={mSubjectId}
                  onChange={(e) => setMSubjectId(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  {(ctx?.subjects ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <select
                  value={mQType}
                  onChange={(e) => setMQType(e.target.value as QuestionType)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="subjective">主观题</option>
                  <option value="single_choice">单选题</option>
                  <option value="fill_blank">填空题</option>
                  <option value="true_false">判断题</option>
                </select>
              </div>
              <textarea
                required
                rows={2}
                placeholder="题干内容"
                value={mStem}
                onChange={(e) => setMStem(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="text"
                  placeholder="我的作答（可选）"
                  value={mMyAnswer}
                  onChange={(e) => setMMyAnswer(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="参考答案（可留空）"
                  value={mRefAnswer}
                  onChange={(e) => setMRefAnswer(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="订正笔记 / 反思"
                  value={mCorrection}
                  onChange={(e) => setMCorrection(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </div>
              <button type="submit" className="rounded-lg bg-primary hover:opacity-90 px-4 py-2 text-sm font-medium text-primary-foreground">
                保存到个人错题本
              </button>
            </form>

            <div className="space-y-3">
              {mistakes.map((m) => (
                <div key={m.id} className="rounded-xl border border-border bg-card p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-muted text-foreground">{subjectMap.get(m.subjectId) ?? m.subjectId}</span>
                      <span className="px-2 py-0.5 rounded bg-blue-500/15 text-primary">{m.originType}</span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300">{m.masteryStatus}</span>
                    </div>
                    <div className="flex gap-2">
                      {(['pending_correction', 'corrected', 'mastered'] as MasteryStatus[]).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={async () => {
                            await teachingApi.updateStudentMistake(m.id, { masteryStatus: st });
                            await loadAll();
                          }}
                          className={`px-2 py-0.5 rounded border text-xs ${
                            m.masteryStatus === st ? 'border-emerald-500 text-emerald-600 dark:text-emerald-300' : 'border-border text-muted-foreground'
                          }`}
                        >
                          {st === 'pending_correction' ? '待订正' : st === 'corrected' ? '已订正' : '已掌握'}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={async () => {
                          await teachingApi.hideStudentMistake(m.id);
                          await loadAll();
                        }}
                        className="px-2 py-0.5 rounded border border-border text-muted-foreground hover:text-destructive"
                      >
                        移除
                      </button>
                    </div>
                  </div>
                  <div className="text-sm text-foreground font-medium">{m.stem}</div>
                  {m.correctionContent && <div className="text-xs text-emerald-600 dark:text-emerald-300">订正：{m.correctionContent}</div>}
                  <div className="flex gap-2 pt-1">
                    <select
                      value={m.errorReasonType ?? ''}
                      onChange={async (e) => {
                        await teachingApi.updateStudentMistake(m.id, {
                          errorReasonType: (e.target.value || null) as ErrorReasonType | null,
                        });
                        await loadAll();
                      }}
                      className="rounded border border-border bg-background px-2 py-1 text-xs"
                    >
                      <option value="">选择错因</option>
                      <option value="concept">概念理解</option>
                      <option value="reading">审题</option>
                      <option value="method">方法选择</option>
                      <option value="calculation">计算</option>
                      <option value="expression">表达</option>
                      <option value="other">其他</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ---------------- Directed Shares to Teachers ---------------- */}
        {tab === 'shares' && (
          <div className="space-y-6">
            <form onSubmit={handleCreateShare} className="rounded-xl border border-border bg-card p-5 space-y-4">
              <h2 className="text-sm font-semibold text-foreground">向关联科目的指定老师定向分享（快照模式，学生间严格隔离）</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select
                  required
                  value={shareSubjectId}
                  onChange={(e) => {
                    setShareSubjectId(e.target.value);
                    setShareTeacherId('');
                  }}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  {(ctx?.subjects ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                <select
                  required
                  value={shareTeacherId}
                  onChange={(e) => setShareTeacherId(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="">选择该科目关联老师</option>
                  {eligibleTeachersForSubject.map((t) => (
                    <option key={t.id} value={t.id}>{t.displayName} ({t.username})</option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="给老师的附言（可选）"
                  value={shareNote}
                  onChange={(e) => setShareNote(e.target.value)}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </div>
              <div className="max-h-40 overflow-y-auto rounded-lg border border-border bg-background p-3 space-y-1.5 text-xs">
                {mistakes.filter((m) => m.subjectId === shareSubjectId).map((m) => (
                  <label key={m.id} className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shareMistakeIds.includes(m.id)}
                      onChange={() =>
                        setShareMistakeIds((prev) =>
                          prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id],
                        )
                      }
                    />
                    <span className="text-foreground">{m.stem}</span>
                  </label>
                ))}
              </div>
              <button
                type="submit"
                disabled={!shareTeacherId || shareMistakeIds.length === 0}
                className="rounded-lg bg-primary hover:opacity-90 disabled:opacity-50 px-4 py-2 text-sm font-medium text-primary-foreground"
              >
                发送内容快照给老师
              </button>
            </form>

            <div className="space-y-3">
              {shares.map((s) => (
                <div key={s.id} className="rounded-xl border border-border bg-card p-4 flex items-center justify-between gap-4">
                  <div className="text-sm">
                    <div className="text-white font-medium">
                      发给：{teacherMap.get(s.teacherId) ?? s.teacherId} · {subjectMap.get(s.subjectId) ?? s.subjectId}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {s.snapshot.mistakes.length} 条错题快照 · 状态：{s.status === 'active' ? '有效' : '已撤回'} · {s.createdAt}
                    </div>
                  </div>
                  {s.status === 'active' && (
                    <button
                      type="button"
                      onClick={async () => {
                        await teachingApi.revokeStudentShare(s.id);
                        setBanner({ kind: 'ok', text: '已撤回分享，老师将无法再打开该详情与附件' });
                        await loadAll();
                      }}
                      className="px-3 py-1.5 rounded-lg border border-red-500/40 text-destructive text-xs"
                    >
                      撤回分享
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ---------------- Notifications ---------------- */}
        {tab === 'notifications' && (
          <div className="space-y-2">
            {notifications.map((n) => (
              <div key={n.id} className="rounded-xl border border-border bg-card p-3 flex items-center justify-between text-sm">
                <div>
                  <div className={n.isRead ? 'text-muted-foreground' : 'text-white font-medium'}>{n.title}</div>
                  <div className="text-xs text-muted-foreground">{n.createdAt}</div>
                </div>
                {!n.isRead && (
                  <button
                    type="button"
                    onClick={async () => {
                      await teachingApi.markNotificationRead(n.id);
                      await loadAll();
                    }}
                    className="px-2.5 py-1 rounded border border-border text-xs text-foreground/80"
                  >
                    标为已读
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
