/**
 * Campus Admin Governance Panel inside 「教学管理」:
 * - 全校共享关系总览与一键强制撤销 (`resource:share:manage:all`)
 * - 全校作业数据总览、提交进度查看与强制撤回 (`assignment:manage:all`)
 * - 全校师生反馈与沟通过程查阅 (`feedback:read:all`)
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import {
  teachingApi,
  type AdminAssignmentOverviewItem,
  type AdminStudentShareOverviewItem,
  type EnrichedResourceShareItem,
  type ShareableResourceType,
  type ShareCommentItem,
  type ShareLevel,
  type StudentShareItem,
  type TeachingContext,
} from './api';
import { RESOURCE_TYPE_LABELS, SHARE_LEVEL_LABELS } from './ResourceShareDialog';

type AdminGovTab = 'all_shares' | 'all_assignments' | 'all_feedbacks';

export const AdminTeachingGovernancePanel: React.FC = () => {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const scopes = useMemo(() => new Set(principal?.scopes ?? []), [principal?.scopes]);
  const canManageShares = scopes.has('resource:share:manage:all');
  const canManageAssignments = scopes.has('assignment:manage:all');
  const canReadFeedbacks = scopes.has('feedback:read:all');

  const defaultTab: AdminGovTab = canManageShares
    ? 'all_shares'
    : canManageAssignments
      ? 'all_assignments'
      : 'all_feedbacks';
  const [tab, setTab] = useState<AdminGovTab>(defaultTab);
  const [ctx, setCtx] = useState<TeachingContext | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  // Filters
  const [filterTeacherId, setFilterTeacherId] = useState('');
  const [filterSubjectId, setFilterSubjectId] = useState('');
  const [filterResourceType, setFilterResourceType] = useState<ShareableResourceType | ''>('');
  const [filterShareLevel, setFilterShareLevel] = useState<ShareLevel | ''>('');
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [filterAsgStatus, setFilterAsgStatus] = useState('');
  const [filterFeedbackStatus, setFilterFeedbackStatus] = useState<'active' | 'revoked' | ''>('');

  // Data
  const [allShares, setAllShares] = useState<EnrichedResourceShareItem[]>([]);
  const [allAssignments, setAllAssignments] = useState<AdminAssignmentOverviewItem[]>([]);
  const [allFeedbacks, setAllFeedbacks] = useState<AdminStudentShareOverviewItem[]>([]);

  // Detail drawers
  const [activeFeedbackDetail, setActiveFeedbackDetail] = useState<{
    share: StudentShareItem;
    comments: ShareCommentItem[];
    studentName: string;
    teacherName: string;
    subjectName: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const c = await teachingApi.getContext();
      setCtx(c);
      const tasks: Promise<unknown>[] = [];
      if (canManageShares) {
        tasks.push(
          teachingApi
            .listAdminShares({
              granterId: filterTeacherId || undefined,
              targetSubjectId: filterSubjectId || undefined,
              resourceType: filterResourceType || undefined,
              shareLevel: filterShareLevel || undefined,
              includeRevoked,
            })
            .then((r) => setAllShares(r.shares)),
        );
      }
      if (canManageAssignments) {
        tasks.push(
          teachingApi
            .listAdminAssignments({
              teacherId: filterTeacherId || undefined,
              subjectId: filterSubjectId || undefined,
              status: filterAsgStatus || undefined,
            })
            .then((r) => setAllAssignments(r.assignments)),
        );
      }
      if (canReadFeedbacks) {
        tasks.push(
          teachingApi
            .listAdminFeedbacks({
              teacherId: filterTeacherId || undefined,
              subjectId: filterSubjectId || undefined,
              status: filterFeedbackStatus || undefined,
            })
            .then((r) => setAllFeedbacks(r.feedbacks)),
        );
      }
      await Promise.all(tasks);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : '加载全校教学数据失败' });
    } finally {
      setLoading(false);
    }
  }, [
    canManageShares,
    canManageAssignments,
    canReadFeedbacks,
    filterTeacherId,
    filterSubjectId,
    filterResourceType,
    filterShareLevel,
    includeRevoked,
    filterAsgStatus,
    filterFeedbackStatus,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleForceRevokeShare = async (shareId: string) => {
    try {
      await teachingApi.revokeResourceShare(shareId);
      setBanner({ kind: 'ok', text: '已强制撤销该共享关系并写入审计日志' });
      await loadData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : '撤销失败' });
    }
  };

  const handleForceRecallAssignment = async (asg: AdminAssignmentOverviewItem) => {
    const reason = window.prompt(`请输入强制撤回作业「${asg.title}」的原因：`, '管理员数据治理撤回');
    if (!reason || !reason.trim()) return;
    try {
      await teachingApi.recallAssignment(asg.id, reason.trim());
      setBanner({ kind: 'ok', text: `已撤回作业「${asg.title}」并通知未提交学生` });
      await loadData();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : '撤回作业失败' });
    }
  };

  const handleOpenFeedback = async (item: AdminStudentShareOverviewItem) => {
    try {
      const detail = await teachingApi.getShareDetail(item.id);
      setActiveFeedbackDetail({
        share: detail.share,
        comments: detail.comments,
        studentName: item.studentName,
        teacherName: item.teacherName,
        subjectName: item.subjectName,
      });
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : '加载师生反馈详情失败' });
    }
  };

  return (
    <div className="space-y-4">
      {banner && (
        <div
          className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
            banner.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-destructive/40 bg-destructive/10 text-destructive'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="ml-3 opacity-70 hover:opacity-100">
            ×
          </button>
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {canManageShares && (
            <button
              type="button"
              onClick={() => setTab('all_shares')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                tab === 'all_shares'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground hover:text-foreground'
              }`}
            >
              全校共享关系 ({allShares.length})
            </button>
          )}
          {canManageAssignments && (
            <button
              type="button"
              onClick={() => setTab('all_assignments')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                tab === 'all_assignments'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground hover:text-foreground'
              }`}
            >
              全校作业治理 ({allAssignments.length})
            </button>
          )}
          {canReadFeedbacks && (
            <button
              type="button"
              onClick={() => setTab('all_feedbacks')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                tab === 'all_feedbacks'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground hover:text-foreground'
              }`}
            >
              师生反馈与沟通 ({allFeedbacks.length})
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {loading ? '刷新中...' : '刷新'}
        </button>
      </div>

      {/* Common Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 p-2.5 text-xs">
        <select
          value={filterTeacherId}
          onChange={(e) => setFilterTeacherId(e.target.value)}
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
        >
          <option value="">全部教师</option>
          {(ctx?.allTeachers ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.displayName} ({t.username})
            </option>
          ))}
        </select>

        <select
          value={filterSubjectId}
          onChange={(e) => setFilterSubjectId(e.target.value)}
          className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
        >
          <option value="">全部学科</option>
          {(ctx?.subjects ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>

        {tab === 'all_shares' && (
          <>
            <select
              value={filterResourceType}
              onChange={(e) => setFilterResourceType(e.target.value as ShareableResourceType | '')}
              className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
            >
              <option value="">全部对象类型</option>
              {(Object.keys(RESOURCE_TYPE_LABELS) as ShareableResourceType[]).map((rt) => (
                <option key={rt} value={rt}>
                  {RESOURCE_TYPE_LABELS[rt]}
                </option>
              ))}
            </select>

            <select
              value={filterShareLevel}
              onChange={(e) => setFilterShareLevel(e.target.value as ShareLevel | '')}
              className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
            >
              <option value="">全部共享层级</option>
              {(Object.keys(SHARE_LEVEL_LABELS) as ShareLevel[]).map((lvl) => (
                <option key={lvl} value={lvl}>
                  {SHARE_LEVEL_LABELS[lvl]}
                </option>
              ))}
            </select>

            <label className="ml-1 inline-flex items-center gap-1 text-muted-foreground">
              <input
                type="checkbox"
                checked={includeRevoked}
                onChange={(e) => setIncludeRevoked(e.target.checked)}
              />
              显示已撤销
            </label>
          </>
        )}

        {tab === 'all_assignments' && (
          <select
            value={filterAsgStatus}
            onChange={(e) => setFilterAsgStatus(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
          >
            <option value="">全部状态</option>
            <option value="draft">草稿</option>
            <option value="published">已发布</option>
            <option value="recalled">已撤回</option>
          </select>
        )}

        {tab === 'all_feedbacks' && (
          <select
            value={filterFeedbackStatus}
            onChange={(e) => setFilterFeedbackStatus(e.target.value as 'active' | 'revoked' | '')}
            className="rounded-md border border-border bg-background px-2 py-1 text-foreground"
          >
            <option value="">全部状态</option>
            <option value="active">生效中</option>
            <option value="revoked">学生已撤回</option>
          </select>
        )}
      </div>

      {/* Tab 1: All Shares */}
      {tab === 'all_shares' && (
        <div className="space-y-2">
          {allShares.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
              暂无符合条件的共享关系记录
            </div>
          ) : (
            allShares.map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{s.resourceTitle || s.resourceId}</span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {RESOURCE_TYPE_LABELS[s.resourceType] ?? s.resourceType}
                    </span>
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                      {SHARE_LEVEL_LABELS[s.shareLevel]}
                    </span>
                    {s.revokedAt && (
                      <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">
                        已撤销
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    发起教师：{s.granterName} → 目标：
                    {s.targetClassName
                      ? `班级 ${s.targetClassName}`
                      : s.targetUserName
                        ? `教师 ${s.targetUserName}`
                        : s.targetSubjectName
                          ? `${s.targetSubjectName}${s.targetGradeName ? ` / ${s.targetGradeName}` : ''}`
                          : '全校师生'}
                    {' · '}
                    {new Date(s.createdAt).toLocaleString()}
                  </div>
                </div>
                {!s.revokedAt && (
                  <button
                    type="button"
                    onClick={() => void handleForceRevokeShare(s.id)}
                    className="rounded-md border border-destructive/40 px-2.5 py-1 text-xs text-destructive hover:bg-destructive/10"
                  >
                    强制撤销
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Tab 2: All Assignments */}
      {tab === 'all_assignments' && (
        <div className="space-y-2">
          {allAssignments.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
              暂无符合条件的全校作业记录
            </div>
          ) : (
            allAssignments.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{a.title}</span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {a.subjectName}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        a.status === 'published'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : a.status === 'recalled'
                            ? 'bg-destructive/15 text-destructive'
                            : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {a.status === 'published' ? '已发布' : a.status === 'recalled' ? '已撤回' : '草稿'}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    发布教师：{a.teacherName} · 收件 {a.totalRecipients} 人 · 已交 {a.submittedCount} · 已批{' '}
                    {a.gradedCount}
                    {a.dueAt ? ` · 截止 ${new Date(a.dueAt).toLocaleString()}` : ''}
                    {a.recallReason ? ` · 撤回原因：${a.recallReason}` : ''}
                  </div>
                </div>
                {a.status === 'published' && (
                  <button
                    type="button"
                    onClick={() => void handleForceRecallAssignment(a)}
                    className="rounded-md border border-destructive/40 px-2.5 py-1 text-xs text-destructive hover:bg-destructive/10"
                  >
                    强制撤回
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Tab 3: All Student-Teacher Feedbacks */}
      {tab === 'all_feedbacks' && (
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-2">
            {allFeedbacks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                暂无符合条件的师生反馈沟通记录
              </div>
            ) : (
              allFeedbacks.map((fb) => (
                <button
                  key={fb.id}
                  type="button"
                  onClick={() => void handleOpenFeedback(fb)}
                  className={`w-full rounded-lg border px-3.5 py-2.5 text-left text-xs transition ${
                    activeFeedbackDetail?.share.id === fb.id
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-card hover:border-primary/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {fb.studentName} → {fb.teacherName}（{fb.subjectName}）
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {fb.commentCount} 条回复
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-1 text-[11px] text-muted-foreground">
                    {fb.note || '（无附言）'} · 错题 {fb.snapshot.mistakes.length} 条
                  </p>
                  <div className="mt-1 text-[10px] text-muted-foreground">
                    {new Date(fb.createdAt).toLocaleString()}
                    {fb.status === 'revoked' ? ' · 学生已撤回' : ''}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
            {!activeFeedbackDetail ? (
              <div className="py-10 text-center text-muted-foreground">
                点击左侧任意记录，查看完整反馈快照与师生沟通留痕
              </div>
            ) : (
              <div className="space-y-3">
                <div className="border-b border-border pb-2">
                  <div className="font-semibold text-foreground">
                    {activeFeedbackDetail.studentName} → {activeFeedbackDetail.teacherName}（
                    {activeFeedbackDetail.subjectName}）
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    学生附言：{activeFeedbackDetail.share.note || '（无）'}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 font-medium text-muted-foreground">
                    分享快照（{activeFeedbackDetail.share.snapshot.mistakes.length} 道错题）
                  </div>
                  <div className="max-h-40 space-y-1.5 overflow-auto">
                    {activeFeedbackDetail.share.snapshot.mistakes.map((m, idx) => (
                      <div key={idx} className="rounded border border-border bg-background p-2 text-[11px]">
                        <div className="font-medium text-foreground">{String(m.stem ?? '未命名题目')}</div>
                        {typeof m.correctionContent === 'string' && m.correctionContent && (
                          <div className="mt-0.5 text-muted-foreground">订正：{m.correctionContent}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 font-medium text-muted-foreground">
                    师生沟通过程（{activeFeedbackDetail.comments.length} 条）
                  </div>
                  {activeFeedbackDetail.comments.length === 0 ? (
                    <p className="text-muted-foreground">暂无回复记录</p>
                  ) : (
                    <div className="max-h-48 space-y-1.5 overflow-auto">
                      {activeFeedbackDetail.comments.map((c) => (
                        <div key={c.id} className="rounded border border-border bg-background p-2">
                          <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                            <span>
                              {c.authorId === activeFeedbackDetail.share.teacherId
                                ? `教师 · ${activeFeedbackDetail.teacherName}`
                                : `学生 · ${activeFeedbackDetail.studentName}`}
                            </span>
                            <span>{new Date(c.createdAt).toLocaleString()}</span>
                          </div>
                          <div className="mt-1 text-foreground">{c.content}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
