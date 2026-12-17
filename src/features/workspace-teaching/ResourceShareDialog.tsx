/**
 * Unified Multi-Object Resource Share Dialog (`<ResourceShareDialog />`).
 *
 * Allows teachers & admins to share any Class-A object (`exam`, `question`, `note`,
 * `mindmap`, `file`, `translation`, `media`, `deck`, `rubric`) across:
 * - 班级共享 (`class`)
 * - 同科共享（按年级）(`subject_grade`)
 * - 全校共享 (`school`)
 * - 同科教师定向共享 (`user`)
 *
 * Also lists existing active shares for the target resource with one-click revoke.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import {
  teachingApi,
  type EnrichedResourceShareItem,
  type QbankFolderItem,
  type ShareableResourceType,
  type ShareLevel,
  type TeachingContext,
} from './api';

export const RESOURCE_TYPE_LABELS: Record<ShareableResourceType, string> = {
  exam: '题目集 / 试卷',
  exam_sheet: '题目集 / 试卷',
  question: '单题',
  note: '笔记',
  mindmap: '思维导图',
  file: '文档 / 教材',
  folder: '文件夹',
  translation: '文档翻译',
  media: '音视频讲义',
  deck: '闪卡组',
  rubric: '作文量表模板',
  diagnosis: '学情诊断',
  diagnosis_folder: '学情诊断文件夹',
};

export const SHARE_LEVEL_LABELS: Record<ShareLevel, string> = {
  class: '班级共享',
  subject_grade: '同科共享（按年级）',
  school: '全校共享',
  user: '同科教师定向共享',
};

export interface ResourceShareDialogProps {
  open: boolean;
  onClose: () => void;
  resourceType: ShareableResourceType;
  resourceId: string;
  resourceTitle: string;
  resourceMeta?: Record<string, unknown>;
  onChanged?: () => void;
}

export const ResourceShareDialog: React.FC<ResourceShareDialogProps> = ({
  open,
  onClose,
  resourceType,
  resourceId,
  resourceTitle,
  resourceMeta,
  onChanged,
}) => {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const [ctx, setCtx] = useState<TeachingContext | null>(null);
  const [shares, setShares] = useState<EnrichedResourceShareItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const availableLevels = useMemo<ShareLevel[]>(() => {
    const scopes = new Set(principal?.scopes ?? []);
    const levels: ShareLevel[] = [];
    if (scopes.has('resource:share:class') || scopes.has('qbank:item:share:class')) levels.push('class');
    if (scopes.has('resource:share:subject_grade') || scopes.has('qbank:item:share:subject_grade')) levels.push('subject_grade');
    if (scopes.has('resource:share:school') || scopes.has('qbank:item:share:school')) levels.push('school');
    if (scopes.has('resource:share:teacher') || scopes.has('qbank:item:share:teacher')) levels.push('user');
    return levels;
  }, [principal?.scopes]);

  const [shareLevel, setShareLevel] = useState<ShareLevel>('class');
  const [targetClassId, setTargetClassId] = useState('');
  const [targetSubjectId, setTargetSubjectId] = useState('');
  const [targetGradeId, setTargetGradeId] = useState('');
  const [targetUserId, setTargetUserId] = useState('');
  const [targetFolderId, setTargetFolderId] = useState('');
  const [publicSchoolFolders, setPublicSchoolFolders] = useState<QbankFolderItem[]>([]);
  const [publicSubjectFolders, setPublicSubjectFolders] = useState<QbankFolderItem[]>([]);
  const isDiagnosisResource = resourceType === 'diagnosis' || resourceType === 'diagnosis_folder';
  const [permission, setPermission] = useState<'view' | 'copy' | 'use_in_assignment'>(
    isDiagnosisResource ? 'view' : 'copy',
  );

  useEffect(() => {
    if (isDiagnosisResource) {
      setPermission('view');
    }
  }, [isDiagnosisResource]);

  useEffect(() => {
    if (availableLevels.length > 0 && !availableLevels.includes(shareLevel)) {
      setShareLevel(availableLevels[0]!);
    }
  }, [availableLevels, shareLevel]);

  const refresh = useCallback(async () => {
    if (!open || !resourceId) return;
    setLoading(true);
    setError('');
    try {
      const isQbankMount = resourceType === 'exam' || resourceType === 'folder';
      const isDiagnosisMount = resourceType === 'diagnosis' || resourceType === 'diagnosis_folder';
      const [contextRes, mySharesRes, workspaceDir] = await Promise.all([
        teachingApi.getContext(),
        teachingApi.listMyResourceShares({ resourceType, resourceId }),
        isQbankMount
          ? teachingApi.getQbankWorkspaceDirectory().catch(() => null)
          : isDiagnosisMount
            ? teachingApi.getDiagnosisWorkspaceDirectory().catch(() => null)
            : Promise.resolve(null),
      ]);
      setCtx(contextRes);
      setShares(mySharesRes.shares);
      if (workspaceDir) {
        setPublicSchoolFolders(workspaceDir.publicSchoolFolders ?? []);
        setPublicSubjectFolders(workspaceDir.publicSubjectFolders ?? []);
      }
      if (!targetClassId && contextRes.classes[0]) setTargetClassId(contextRes.classes[0].id);
      if (!targetSubjectId && contextRes.subjects[0]) setTargetSubjectId(String(resourceMeta?.subjectId || contextRes.subjects[0].id));
      if (!targetUserId && contextRes.colleagueTeachers[0]) setTargetUserId(contextRes.colleagueTeachers[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载共享信息失败');
    } finally {
      setLoading(false);
    }
  }, [open, resourceId, resourceType, resourceMeta?.subjectId, targetClassId, targetSubjectId, targetUserId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!open) return null;

  const handleShare = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const mergedMeta: Record<string, unknown> = { ...(resourceMeta ?? {}) };
      if (targetFolderId && (shareLevel === 'school' || shareLevel === 'subject_grade' || shareLevel === 'user')) {
        mergedMeta.targetFolderId = targetFolderId;
      }
      await teachingApi.createResourceShare({
        resourceType,
        resourceId,
        resourceTitle,
        resourceMeta: mergedMeta,
        shareLevel,
        targetClassId: shareLevel === 'class' ? targetClassId || null : null,
        targetSubjectId:
          shareLevel === 'subject_grade' || shareLevel === 'class' || shareLevel === 'school'
            ? targetSubjectId || null
            : null,
        targetGradeId: shareLevel === 'subject_grade' ? targetGradeId || null : null,
        targetUserId: shareLevel === 'user' ? targetUserId || null : null,
        permission,
      });
      setNotice('已添加共享范围');
      await refresh();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '发起共享失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (shareId: string) => {
    setError('');
    setNotice('');
    try {
      await teachingApi.revokeResourceShare(shareId);
      setNotice('已撤销该条共享，对方即时失去原件访问权');
      await refresh();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤销共享失败');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`共享设置 · ${RESOURCE_TYPE_LABELS[resourceType]}`}
        className="w-full max-w-lg rounded-xl border border-border bg-card text-foreground shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <h3 className="text-sm font-semibold">共享设置 · {RESOURCE_TYPE_LABELS[resourceType]}</h3>
            <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{resourceTitle || resourceId}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            关闭
          </button>
        </div>

        <div className="space-y-4 p-4">
          {(resourceType === 'folder' || resourceType === 'diagnosis_folder') && (
            <div className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-foreground">
              {resourceType === 'diagnosis_folder'
                ? '文件夹级共享支持动态继承：该文件夹及其子文件夹下现有和后续新增的学情诊断，将自动对接收方只读可见。'
                : '文件夹级共享支持动态继承：该文件夹及其子文件夹下现有和后续新增的题目集，将自动对接收方只读可见。'}
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {availableLevels.length === 0 ? (
            <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
              当前账号没有配置共享权限 Scope，仅可在个人空间使用。
            </div>
          ) : (
            <form onSubmit={(e) => void handleShare(e)} className="space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-muted-foreground">共享范围</label>
                <div className="grid grid-cols-2 gap-1.5">
                  {availableLevels.map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setShareLevel(lvl)}
                      className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                        shareLevel === lvl
                          ? 'border-primary bg-primary/10 font-medium text-primary'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {SHARE_LEVEL_LABELS[lvl]}
                    </button>
                  ))}
                </div>
              </div>

              {shareLevel === 'class' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">目标班级</label>
                  <select
                    value={targetClassId}
                    onChange={(e) => setTargetClassId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  >
                    {(ctx?.classes ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {shareLevel === 'subject_grade' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-muted-foreground">目标学科</label>
                    <select
                      value={targetSubjectId}
                      onChange={(e) => setTargetSubjectId(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                    >
                      {(ctx?.subjects ?? []).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-muted-foreground">目标年级（可选）</label>
                    <select
                      value={targetGradeId}
                      onChange={(e) => setTargetGradeId(e.target.value)}
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                    >
                      <option value="">不限年级（全学科）</option>
                      {(ctx?.grades ?? []).map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {shareLevel === 'user' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">指定本校老师</label>
                  <select
                    value={targetUserId}
                    onChange={(e) => setTargetUserId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  >
                    {(ctx?.colleagueTeachers ?? []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.displayName} ({t.username})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {shareLevel === 'school' && publicSchoolFolders.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">
                    挂载到学校公共目录（可选）
                  </label>
                  <select
                    value={targetFolderId}
                    onChange={(e) => setTargetFolderId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  >
                    <option value="">不挂载（显示在学校共享根目录）</option>
                    {publicSchoolFolders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {(shareLevel === 'subject_grade' || shareLevel === 'user') && publicSubjectFolders.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">
                    挂载到同科公共目录（可选）
                  </label>
                  <select
                    value={targetFolderId}
                    onChange={(e) => setTargetFolderId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  >
                    <option value="">不挂载（显示在同科共享根目录）</option>
                    {publicSubjectFolders
                      .filter((f) => !targetSubjectId || !f.subjectId || f.subjectId === targetSubjectId)
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.subjectName ? `[${f.subjectName}] ` : ''}{f.name}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                {isDiagnosisResource ? (
                  <span className="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                    仅只读查看与导出
                  </span>
                ) : (
                  <select
                    value={permission}
                    onChange={(e) => setPermission(e.target.value as 'view' | 'copy' | 'use_in_assignment')}
                    className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                  >
                    <option value="view">仅只读查看/练习</option>
                    <option value="copy">允许复制到个人空间（禁止转授权）</option>
                    <option value="use_in_assignment">允许选入作业与复制</option>
                  </select>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {submitting ? '提交中...' : '确认共享'}
                </button>
              </div>
            </form>
          )}

          <div className="border-t border-border pt-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">当前已生效共享 ({shares.length})</span>
              {loading && <span className="text-[11px] text-muted-foreground">刷新中...</span>}
            </div>
            {shares.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂未共享，目前仅本人私有可见。</p>
            ) : (
              <div className="max-h-40 space-y-1.5 overflow-auto pr-1">
                {shares.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-foreground">{SHARE_LEVEL_LABELS[s.shareLevel]}</span>
                      <span className="ml-1.5 text-muted-foreground">
                        {s.targetClassName
                          ? `· ${s.targetClassName}`
                          : s.targetUserName
                            ? `· ${s.targetUserName}`
                            : s.targetSubjectName
                              ? `· ${s.targetSubjectName}${s.targetGradeName ? ` / ${s.targetGradeName}` : ''}`
                              : '· 全校师生'}
                        {s.targetFolderName ? ` · 目录：${s.targetFolderName}` : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRevoke(s.id)}
                      className="ml-2 shrink-0 rounded px-2 py-0.5 text-[11px] text-destructive hover:bg-destructive/10"
                    >
                      撤销
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
