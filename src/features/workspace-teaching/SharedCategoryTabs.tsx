/**
 * Unified 4-Section Resource Category Bar & Shared Resource List (`<SharedCategoryTabs />`).
 *
 * Implements the unified mental model across all Class-A resource modules:
 * - 我的（个人私有）
 * - 班级共享（含具体班级 + 同科按年级共享）
 * - 学校共享
 * - 同科教师共享（仅具备教师共享查看权限时露出）
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { dstu } from '@/dstu';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import {
  teachingApi,
  type EnrichedResourceShareItem,
  type ShareableResourceType,
} from './api';
import { RESOURCE_TYPE_LABELS, SHARE_LEVEL_LABELS } from './ResourceShareDialog';

/**
 * One-click clone of a shared Class-A resource into the current user's personal space ("我的").
 * The backend multi-tenant isolation hook automatically assigns ownership of the new copy
 * to the current user while leaving the original untouched.
 */
export async function copySharedResourceToMine(share: EnrichedResourceShareItem): Promise<boolean> {
  if (share.resourceType === 'question') {
    await teachingApi.copySharedQuestion(share.resourceId);
    return true;
  }
  const srcPath =
    typeof share.resourceMeta?.dstuPath === 'string' && share.resourceMeta.dstuPath.trim()
      ? share.resourceMeta.dstuPath.trim()
      : `/${share.resourceId}`;
  const res = await dstu.copy(srcPath, '/');
  if (!res.ok) {
    throw new Error(res.error?.message || '复制到我的空间失败');
  }
  return true;
}

export type ResourceCategoryKey = 'mine' | 'class' | 'school' | 'teacher';

export interface SharedCategoryTabsProps {
  resourceType?: ShareableResourceType;
  value: ResourceCategoryKey;
  onChange: (next: ResourceCategoryKey) => void;
  className?: string;
}

export const SharedCategoryTabs: React.FC<SharedCategoryTabsProps> = ({
  value,
  onChange,
  className = '',
}) => {
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const canSeeTeacherShares = useMemo(() => {
    const scopes = new Set(principal?.scopes ?? []);
    return (
      scopes.has('qbank:item:read:shared') ||
      scopes.has('resource:share:teacher') ||
      scopes.has('resource:share:manage:all')
    );
  }, [principal?.scopes]);

  const tabs: Array<{ key: ResourceCategoryKey; label: string; hint?: string }> = [
    { key: 'mine', label: '我的' },
    { key: 'class', label: '班级共享', hint: '含班级与同科按年级' },
    { key: 'school', label: '学校共享' },
    ...(canSeeTeacherShares ? [{ key: 'teacher' as const, label: '同科教师共享' }] : []),
  ];

  return (
    <div className={`inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/40 p-1 ${className}`}>
      {tabs.map((tab) => {
        const active = value === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            title={tab.hint}
            onClick={() => onChange(tab.key)}
            className={`rounded-md px-2.5 py-1 text-xs transition ${
              active
                ? 'bg-background font-medium text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
};

export interface SharedResourceListPanelProps {
  resourceType?: ShareableResourceType;
  category: Exclude<ResourceCategoryKey, 'mine'>;
  searchQuery?: string;
  onOpenResource?: (share: EnrichedResourceShareItem) => void;
  onCopyResource?: (share: EnrichedResourceShareItem) => void;
  onCopied?: (share: EnrichedResourceShareItem) => void;
}

export const SharedResourceListPanel: React.FC<SharedResourceListPanelProps> = ({
  resourceType,
  category,
  searchQuery = '',
  onOpenResource,
  onCopyResource,
  onCopied,
}) => {
  const [items, setItems] = useState<EnrichedResourceShareItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const handleDefaultCopy = useCallback(
    async (share: EnrichedResourceShareItem) => {
      if (onCopyResource) {
        onCopyResource(share);
        return;
      }
      setCopyingId(share.id);
      try {
        await copySharedResourceToMine(share);
        showGlobalNotification('success', `已将「${share.resourceTitle || share.resourceId}」复制到「我的」空间`);
        onCopied?.(share);
      } catch (err) {
        showGlobalNotification('error', err instanceof Error ? err.message : '复制失败');
      } finally {
        setCopyingId(null);
      }
    },
    [onCopyResource, onCopied],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await teachingApi.listReceivedResourceShares({ resourceType, category });
      setItems(res.shares);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载共享列表失败');
    } finally {
      setLoading(false);
    }
  }, [resourceType, category]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        (i.resourceTitle || i.resourceId).toLowerCase().includes(q) ||
        (i.granterName || '').toLowerCase().includes(q),
    );
  }, [items, searchQuery]);

  const groupedByClass = useMemo(() => {
    if (category !== 'class') return null;
    const directClass = filteredItems.filter((i) => i.shareLevel === 'class');
    const subjectGrade = filteredItems.filter((i) => i.shareLevel === 'subject_grade');
    return { directClass, subjectGrade };
  }, [category, filteredItems]);

  if (loading) {
    return <div className="p-6 text-center text-xs text-muted-foreground">正在加载共享内容...</div>;
  }
  if (error) {
    return (
      <div className="m-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
        {error}
      </div>
    );
  }
  if (filteredItems.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border p-10 text-center text-xs text-muted-foreground">
        <span>
          {searchQuery.trim()
            ? '未找到匹配的共享内容'
            : `暂无${category === 'class' ? '班级或同科' : category === 'school' ? '学校' : '同科教师'}共享的${resourceType ? RESOURCE_TYPE_LABELS[resourceType] : '资料'}`}
        </span>
      </div>
    );
  }

  const renderCard = (share: EnrichedResourceShareItem) => (
    <div
      key={share.id}
      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5 transition hover:border-primary/40"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">
            {share.resourceTitle || share.resourceId}
          </span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {RESOURCE_TYPE_LABELS[share.resourceType] ?? share.resourceType}
          </span>
          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
            {share.targetClassName
              ? share.targetClassName
              : share.targetSubjectName
                ? `同科 · ${share.targetSubjectName}${share.targetGradeName ? `(${share.targetGradeName})` : ''}`
                : SHARE_LEVEL_LABELS[share.shareLevel]}
          </span>
        </div>
        <div className="mt-1 text-[11px] text-muted-foreground">
          分享人：{share.granterName} · {new Date(share.createdAt).toLocaleString()}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {onOpenResource && (
          <button
            type="button"
            onClick={() => onOpenResource(share)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-muted"
          >
            查看
          </button>
        )}
        {share.permission !== 'view' && (
          <button
            type="button"
            disabled={copyingId === share.id}
            onClick={() => void handleDefaultCopy(share)}
            className="rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {copyingId === share.id ? '复制中...' : '复制到我的'}
          </button>
        )}
      </div>
    </div>
  );

  if (groupedByClass) {
    return (
      <div className="space-y-4">
        {groupedByClass.directClass.length > 0 && (
          <section className="space-y-2">
            <h4 className="text-xs font-semibold text-muted-foreground">
              班级专属共享 ({groupedByClass.directClass.length})
            </h4>
            <div className="space-y-2">{groupedByClass.directClass.map(renderCard)}</div>
          </section>
        )}
        {groupedByClass.subjectGrade.length > 0 && (
          <section className="space-y-2">
            <h4 className="text-xs font-semibold text-muted-foreground">
              同科共享（按年级） ({groupedByClass.subjectGrade.length})
            </h4>
            <div className="space-y-2">{groupedByClass.subjectGrade.map(renderCard)}</div>
          </section>
        )}
      </div>
    );
  }

  return <div className="space-y-2">{filteredItems.map(renderCard)}</div>;
};
