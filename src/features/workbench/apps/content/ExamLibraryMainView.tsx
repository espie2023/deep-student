import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowClockwise,
  ArrowLeft,
  BookOpenText,
  CaretRight,
  ClipboardText,
  CopySimple,
  DotsThree,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSimple,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  ShareNetwork,
  SortAscending,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { DsButton } from '@/components/ui/DsButton';
import { DsAlertDialog, DsDialog, DsDialogBody, DsDialogHeader, DsDialogTitle } from '@/components/ui/DsDialog';
import { Input } from '@/components/ui/shad/Input';
import {
  AppMenu,
  AppMenuContent,
  AppMenuGroup,
  AppMenuItem,
  AppMenuSeparator,
  AppMenuTrigger,
} from '@/components/ui/app-menu';
import { CustomScrollArea } from '@/components/custom-scroll-area';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import { Z_INDEX } from '@/config/zIndex';
import type { DstuNode } from '@/dstu';
import {
  teachingApi,
  type EnrichedResourceShareItem,
  type QbankFolderItem,
  type QbankFolderScope,
  type SharedFolderContentsPayload,
} from '@/features/workspace-teaching/api';
import { copySharedResourceToMine } from '@/features/workspace-teaching/SharedCategoryTabs';
import { SHARE_LEVEL_LABELS } from '@/features/workspace-teaching/ResourceShareDialog';
import { workbenchBus } from '@/features/workbench/core/workbenchBus';

export type ExamNavFilter = 'all' | 'recent' | 'mine' | 'class' | 'school' | 'teacher';

export type ExamSortField = 'updatedAt' | 'name';

export function formatExamTimestamp(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export interface ExamLibraryMainViewProps {
  navFilter: ExamNavFilter;
  activePersonalFolderId: string | null;
  activePublicFolderId: string | null;
  activeSharedFolderId: string | null;
  onSelectPersonalFolder: (folderId: string | null) => void;
  onSelectPublicFolder: (folderId: string | null) => void;
  onSelectSharedFolder: (folderId: string | null) => void;
  items: DstuNode[];
  loading: boolean;
  error: string | null;
  creating: boolean;
  query: string;
  onQueryChange: (next: string) => void;
  personalFolders: QbankFolderItem[];
  publicSchoolFolders: QbankFolderItem[];
  publicSubjectFolders: QbankFolderItem[];
  itemFolderMap: Record<string, string | null>;
  ownerNamesByExamId: Record<string, string>;
  defaultOwnerName: string;
  myShares: EnrichedResourceShareItem[];
  receivedExamShares: EnrichedResourceShareItem[];
  receivedFolderShares: EnrichedResourceShareItem[];
  canSeeTeacherShares: boolean;
  canShareItems: boolean;
  canAssignExam: boolean;
  canManagePublicFolders: boolean;
  onRetry: () => void;
  onCreateExam: () => void;
  onSelectExam: (examId: string, meta?: { title?: string; readOnly?: boolean; dstuPath?: string }) => void;
  onRenameExam: (item: DstuNode, nextName: string) => Promise<void>;
  onDeleteExam: (item: DstuNode) => void;
  onShareExam: (item: DstuNode) => void;
  onShareFolder: (folder: QbankFolderItem) => void;
  onDirectoryChanged: () => void;
}

const NAV_TITLES: Record<ExamNavFilter, string> = {
  all: '全部题目集',
  recent: '最近使用',
  mine: '我的题目集',
  class: '班级共享',
  school: '学校共享',
  teacher: '同科教师共享',
};

function shareCategoryLabel(category: 'class' | 'school' | 'teacher'): string {
  if (category === 'class') return '班级共享';
  if (category === 'school') return '学校共享';
  return '同科教师共享';
}

export const ExamLibraryMainView: React.FC<ExamLibraryMainViewProps> = ({
  navFilter,
  activePersonalFolderId,
  activePublicFolderId,
  activeSharedFolderId,
  onSelectPersonalFolder,
  onSelectPublicFolder,
  onSelectSharedFolder,
  items,
  loading,
  error,
  creating,
  query,
  onQueryChange,
  personalFolders,
  publicSchoolFolders,
  publicSubjectFolders,
  itemFolderMap,
  ownerNamesByExamId,
  defaultOwnerName,
  myShares,
  receivedExamShares,
  receivedFolderShares,
  canSeeTeacherShares,
  canShareItems,
  canAssignExam,
  canManagePublicFolders,
  onRetry,
  onCreateExam,
  onSelectExam,
  onRenameExam,
  onDeleteExam,
  onShareExam,
  onShareFolder,
  onDirectoryChanged,
}) => {
  const [sortField, setSortField] = useState<ExamSortField>('updatedAt');
  const [sharedFolderContents, setSharedFolderContents] = useState<SharedFolderContentsPayload | null>(null);
  const [loadingSharedFolder, setLoadingSharedFolder] = useState(false);
  const [sharedFolderError, setSharedFolderError] = useState<string | null>(null);
  const [copyingShareId, setCopyingShareId] = useState<string | null>(null);

  // Dialog states
  const [folderDialog, setFolderDialog] = useState<
    | { mode: 'create'; scope: QbankFolderScope; parentId: string | null }
    | { mode: 'rename'; folder: QbankFolderItem }
    | null
  >(null);
  const [folderNameInput, setFolderNameInput] = useState('');
  const [folderSaving, setFolderSaving] = useState(false);

  const [deletingFolder, setDeletingFolder] = useState<QbankFolderItem | null>(null);
  const [deletingFolderBusy, setDeletingFolderBusy] = useState(false);

  const [movingExam, setMovingExam] = useState<DstuNode | null>(null);
  const [moveTargetFolderId, setMoveTargetFolderId] = useState<string>('');
  const [movingExamBusy, setMovingExamBusy] = useState(false);

  const [renamingExam, setRenamingExam] = useState<DstuNode | null>(null);
  const [renameExamInput, setRenameExamInput] = useState('');
  const [renamingExamBusy, setRenamingExamBusy] = useState(false);

  // Load dynamic shared folder contents when drilling into a shared folder
  useEffect(() => {
    if (!activeSharedFolderId) {
      setSharedFolderContents(null);
      setSharedFolderError(null);
      return;
    }
    let cancelled = false;
    setLoadingSharedFolder(true);
    setSharedFolderError(null);
    void teachingApi
      .getSharedFolderContents(activeSharedFolderId)
      .then((res) => {
        if (!cancelled) setSharedFolderContents(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setSharedFolderError(err instanceof Error ? err.message : '加载共享文件夹失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSharedFolder(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSharedFolderId]);

  const personalFolderMap = useMemo(
    () => new Map(personalFolders.map((f) => [f.id, f])),
    [personalFolders],
  );
  const ownItemsById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );
  const activePublicFoldersList = useMemo(
    () => (navFilter === 'school' ? publicSchoolFolders : navFilter === 'teacher' ? publicSubjectFolders : []),
    [navFilter, publicSchoolFolders, publicSubjectFolders],
  );
  const publicFolderMap = useMemo(
    () => new Map(activePublicFoldersList.map((f) => [f.id, f])),
    [activePublicFoldersList],
  );

  // Map resourceId -> active shares created by me (for badge display & move-into-shared warning)
  const mySharesByResourceId = useMemo(() => {
    const map = new Map<string, EnrichedResourceShareItem[]>();
    for (const s of myShares) {
      const list = map.get(s.resourceId) ?? [];
      list.push(s);
      map.set(s.resourceId, list);
    }
    return map;
  }, [myShares]);

  const getFolderInheritedShares = useCallback(
    (folderId: string | null): EnrichedResourceShareItem[] => {
      if (!folderId) return [];
      const hits: EnrichedResourceShareItem[] = [];
      const visited = new Set<string>();
      let cur: string | null = folderId;
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const direct = mySharesByResourceId.get(cur);
        if (direct) hits.push(...direct);
        cur = personalFolderMap.get(cur)?.parentId ?? null;
      }
      return hits;
    },
    [mySharesByResourceId, personalFolderMap],
  );

  const normalizedQuery = query.trim().toLocaleLowerCase();

  // Compute breadcrumbs
  const breadcrumbs = useMemo(() => {
    if (activeSharedFolderId && sharedFolderContents) {
      return sharedFolderContents.breadcrumbs;
    }
    if (navFilter === 'mine' && activePersonalFolderId) {
      const trail: Array<{ id: string; name: string }> = [];
      const visited = new Set<string>();
      let cur: string | null = activePersonalFolderId;
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const f = personalFolderMap.get(cur);
        if (!f) break;
        trail.unshift({ id: f.id, name: f.name });
        cur = f.parentId;
      }
      return trail;
    }
    if ((navFilter === 'school' || navFilter === 'teacher') && activePublicFolderId) {
      const trail: Array<{ id: string; name: string }> = [];
      const visited = new Set<string>();
      let cur: string | null = activePublicFolderId;
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const f = publicFolderMap.get(cur);
        if (!f) break;
        trail.unshift({ id: f.id, name: f.name });
        cur = f.parentId;
      }
      return trail;
    }
    return [];
  }, [
    activePersonalFolderId,
    activePublicFolderId,
    activeSharedFolderId,
    navFilter,
    personalFolderMap,
    publicFolderMap,
    sharedFolderContents,
  ]);

  // Visible personal subfolders (when browsing 'mine' or 'all' root)
  const visiblePersonalSubfolders = useMemo(() => {
    if (activeSharedFolderId) return [];
    if (navFilter !== 'mine' && navFilter !== 'all') return [];
    const targetParentId = navFilter === 'mine' ? (activePersonalFolderId ?? null) : null;
    return personalFolders.filter((f) => {
      if (normalizedQuery) {
        return f.name.toLocaleLowerCase().includes(normalizedQuery);
      }
      return (f.parentId ?? null) === targetParentId;
    });
  }, [activePersonalFolderId, activeSharedFolderId, navFilter, normalizedQuery, personalFolders]);

  // Visible public subfolders (when browsing 'school' or 'teacher')
  const visiblePublicSubfolders = useMemo(() => {
    if (activeSharedFolderId || (navFilter !== 'school' && navFilter !== 'teacher')) return [];
    return activePublicFoldersList.filter((f) => {
      if (normalizedQuery) {
        return f.name.toLocaleLowerCase().includes(normalizedQuery);
      }
      return (f.parentId ?? null) === (activePublicFolderId ?? null);
    });
  }, [activePublicFolderId, activePublicFoldersList, activeSharedFolderId, navFilter, normalizedQuery]);

  // Visible personal exams
  const visiblePersonalExams = useMemo(() => {
    if (activeSharedFolderId) return [];
    if (navFilter === 'class' || navFilter === 'school' || navFilter === 'teacher') return [];
    const recentThreshold = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const list = items.filter((item) => {
      if (navFilter === 'recent' && item.updatedAt < recentThreshold) return false;
      if (navFilter === 'mine' && !normalizedQuery) {
        const itemFolder = itemFolderMap[item.id] ?? null;
        if (itemFolder !== (activePersonalFolderId ?? null)) return false;
      }
      if (normalizedQuery) {
        const owner = (ownerNamesByExamId[item.id] || defaultOwnerName).toLocaleLowerCase();
        return (
          item.name.toLocaleLowerCase().includes(normalizedQuery) ||
          owner.includes(normalizedQuery)
        );
      }
      return true;
    });
    return [...list].sort((a, b) =>
      sortField === 'name'
        ? a.name.localeCompare(b.name, 'zh-CN')
        : (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
    );
  }, [
    activePersonalFolderId,
    activeSharedFolderId,
    defaultOwnerName,
    itemFolderMap,
    items,
    navFilter,
    normalizedQuery,
    ownerNamesByExamId,
    sortField,
  ]);

  // Visible shared folders & shared exams (include both received shares and my own outgoing shares in shared categories)
  const visibleSharedFolders = useMemo(() => {
    if (activeSharedFolderId) return [];
    if (navFilter === 'mine' || navFilter === 'recent') return [];
    const candidates =
      navFilter === 'all'
        ? receivedFolderShares
        : [
            ...myShares.filter((s) => s.resourceType === 'folder'),
            ...receivedFolderShares,
          ];
    const seen = new Set<string>();
    return candidates.filter((s) => {
      if (!canSeeTeacherShares && s.category === 'teacher') return false;
      if (navFilter !== 'all' && s.category !== navFilter) return false;
      if (navFilter === 'all' && personalFolderMap.has(s.resourceId)) return false;
      if ((navFilter === 'school' || navFilter === 'teacher') && !normalizedQuery) {
        if ((s.targetFolderId ?? null) !== (activePublicFolderId ?? null)) return false;
      }
      if (normalizedQuery) {
        const title = (personalFolderMap.get(s.resourceId)?.name || s.resourceTitle || s.resourceId).toLocaleLowerCase();
        const granter = (s.granterName || '').toLocaleLowerCase();
        if (!title.includes(normalizedQuery) && !granter.includes(normalizedQuery)) return false;
      }
      if (seen.has(s.resourceId)) return false;
      seen.add(s.resourceId);
      return true;
    });
  }, [
    activePublicFolderId,
    activeSharedFolderId,
    canSeeTeacherShares,
    myShares,
    navFilter,
    normalizedQuery,
    personalFolderMap,
    receivedFolderShares,
  ]);

  const visibleSharedExams = useMemo(() => {
    if (activeSharedFolderId) return [];
    if (navFilter === 'mine' || navFilter === 'recent') return [];
    const ownIds = new Set(items.map((i) => i.id));
    const candidates =
      navFilter === 'all'
        ? receivedExamShares
        : [
            ...myShares.filter((s) => s.resourceType === 'exam'),
            ...receivedExamShares,
          ];
    const seen = new Set<string>();
    const list = candidates.filter((s) => {
      if (!canSeeTeacherShares && s.category === 'teacher') return false;
      if (navFilter !== 'all' && s.category !== navFilter) return false;
      if (navFilter === 'all' && ownIds.has(s.resourceId)) return false;
      if ((navFilter === 'school' || navFilter === 'teacher') && !normalizedQuery) {
        if ((s.targetFolderId ?? null) !== (activePublicFolderId ?? null)) return false;
      }
      if (normalizedQuery) {
        const liveTitle = ownItemsById.get(s.resourceId)?.name || s.resourceTitle || s.resourceId;
        const title = liveTitle.toLocaleLowerCase();
        const granter = (s.granterName || '').toLocaleLowerCase();
        if (!title.includes(normalizedQuery) && !granter.includes(normalizedQuery)) return false;
      }
      if (seen.has(s.resourceId)) return false;
      seen.add(s.resourceId);
      return true;
    });
    return [...list].sort((a, b) => {
      const aTitle = ownItemsById.get(a.resourceId)?.name || a.resourceTitle || a.resourceId;
      const bTitle = ownItemsById.get(b.resourceId)?.name || b.resourceTitle || b.resourceId;
      if (sortField === 'name') {
        return aTitle.localeCompare(bTitle, 'zh-CN');
      }
      const aTime =
        ownItemsById.get(a.resourceId)?.updatedAt ??
        (Date.parse(String(a.resourceMeta?.updatedAt || a.createdAt)) || 0);
      const bTime =
        ownItemsById.get(b.resourceId)?.updatedAt ??
        (Date.parse(String(b.resourceMeta?.updatedAt || b.createdAt)) || 0);
      return bTime - aTime;
    });
  }, [
    activePublicFolderId,
    activeSharedFolderId,
    canSeeTeacherShares,
    items,
    myShares,
    navFilter,
    normalizedQuery,
    ownItemsById,
    receivedExamShares,
    sortField,
  ]);

  // Count of exams inside a personal folder (direct + descendants)
  const personalFolderExamCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      let cur = itemFolderMap[item.id] ?? null;
      const visited = new Set<string>();
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        counts.set(cur, (counts.get(cur) ?? 0) + 1);
        cur = personalFolderMap.get(cur)?.parentId ?? null;
      }
    }
    return counts;
  }, [itemFolderMap, items, personalFolderMap]);

  const canCreateFolderHere =
    !activeSharedFolderId &&
    (navFilter === 'all' ||
      navFilter === 'mine' ||
      (canManagePublicFolders && (navFilter === 'school' || navFilter === 'teacher')));

  const createFolderScope: QbankFolderScope =
    navFilter === 'school' ? 'school' : navFilter === 'teacher' ? 'subject' : 'personal';

  const createFolderParentId =
    createFolderScope === 'personal'
      ? (navFilter === 'mine' ? activePersonalFolderId : null)
      : activePublicFolderId;

  const handleSubmitFolderDialog = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderNameInput.trim();
    if (!trimmed || !folderDialog) return;
    setFolderSaving(true);
    try {
      if (folderDialog.mode === 'create') {
        await teachingApi.createQbankFolder({
          scope: folderDialog.scope,
          name: trimmed,
          parentId: folderDialog.parentId,
        });
        showGlobalNotification('success', `已创建文件夹「${trimmed}」`);
      } else {
        await teachingApi.updateQbankFolder(folderDialog.folder.id, { name: trimmed });
        showGlobalNotification('success', `文件夹已重命名为「${trimmed}」`);
      }
      setFolderDialog(null);
      setFolderNameInput('');
      onDirectoryChanged();
    } catch (err) {
      showGlobalNotification('error', err instanceof Error ? err.message : '保存文件夹失败');
    } finally {
      setFolderSaving(false);
    }
  };

  const handleConfirmDeleteFolder = async () => {
    if (!deletingFolder) return;
    setDeletingFolderBusy(true);
    try {
      await teachingApi.deleteQbankFolder(deletingFolder.id);
      if (activePersonalFolderId === deletingFolder.id) {
        onSelectPersonalFolder(deletingFolder.parentId);
      }
      if (activePublicFolderId === deletingFolder.id) {
        onSelectPublicFolder(deletingFolder.parentId);
      }
      showGlobalNotification('success', `已删除文件夹「${deletingFolder.name}」（内含题目集已安全移回上级）`);
      setDeletingFolder(null);
      onDirectoryChanged();
    } catch (err) {
      showGlobalNotification('error', err instanceof Error ? err.message : '删除文件夹失败');
    } finally {
      setDeletingFolderBusy(false);
    }
  };

  const handleConfirmMoveExam = async () => {
    if (!movingExam) return;
    setMovingExamBusy(true);
    try {
      const targetId = moveTargetFolderId || null;
      const res = await teachingApi.moveExamToQbankFolder({
        examId: movingExam.id,
        folderId: targetId,
        examTitle: movingExam.name,
        updatedAt: new Date(movingExam.updatedAt || Date.now()).toISOString(),
      });
      const targetName = targetId ? (personalFolderMap.get(targetId)?.name ?? '目标文件夹') : '根目录';
      showGlobalNotification(
        'success',
        res.inheritedShares.length > 0
          ? `已移入「${targetName}」（已自动同步至该文件夹的 ${res.inheritedShares.length} 条共享范围）`
          : `已移动到「${targetName}」`,
      );
      setMovingExam(null);
      onDirectoryChanged();
    } catch (err) {
      showGlobalNotification('error', err instanceof Error ? err.message : '移动失败');
    } finally {
      setMovingExamBusy(false);
    }
  };

  const handleConfirmRenameExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingExam) return;
    const trimmed = renameExamInput.trim();
    if (!trimmed) return;
    setRenamingExamBusy(true);
    try {
      await onRenameExam(renamingExam, trimmed);
      setRenamingExam(null);
    } finally {
      setRenamingExamBusy(false);
    }
  };

  const handleCopyShare = async (share: EnrichedResourceShareItem) => {
    setCopyingShareId(share.id);
    try {
      await copySharedResourceToMine(share);
      showGlobalNotification('success', `已将「${share.resourceTitle || share.resourceId}」复制到「我的」`);
      onDirectoryChanged();
    } catch (err) {
      showGlobalNotification('error', err instanceof Error ? err.message : '复制失败');
    } finally {
      setCopyingShareId(null);
    }
  };

  const moveTargetInheritedShares = useMemo(
    () => getFolderInheritedShares(moveTargetFolderId || null),
    [getFolderInheritedShares, moveTargetFolderId],
  );

  // Build flat indented personal folder options for Move dialog
  const personalFolderOptions = useMemo(() => {
    const byParent = new Map<string | null, QbankFolderItem[]>();
    for (const f of personalFolders) {
      const key = f.parentId ?? null;
      const arr = byParent.get(key) ?? [];
      arr.push(f);
      byParent.set(key, arr);
    }
    const out: Array<{ folder: QbankFolderItem; depth: number }> = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const f of byParent.get(parentId) ?? []) {
        out.push({ folder: f, depth });
        if (depth < 8) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [personalFolders]);

  const totalVisibleRows = activeSharedFolderId
    ? (sharedFolderContents?.subfolders.length ?? 0) + (sharedFolderContents?.exams.length ?? 0)
    : visiblePersonalSubfolders.length +
      visiblePublicSubfolders.length +
      visiblePersonalExams.length +
      visibleSharedFolders.length +
      visibleSharedExams.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Top toolbar: Breadcrumb + Search + Sort + Create buttons */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          {activeSharedFolderId ? (
            <DsButton
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => onSelectSharedFolder(null)}
            >
              <ArrowLeft size={14} />
              返回
            </DsButton>
          ) : null}
          <button
            type="button"
            onClick={() => {
              onSelectSharedFolder(null);
              if (navFilter === 'mine') onSelectPersonalFolder(null);
              if (navFilter === 'school' || navFilter === 'teacher') onSelectPublicFolder(null);
            }}
            className={`truncate font-semibold transition ${
              breadcrumbs.length > 0 ? 'text-muted-foreground hover:text-foreground' : 'text-foreground'
            }`}
          >
            {NAV_TITLES[navFilter]}
          </button>
          {breadcrumbs.map((crumb, idx) => (
            <React.Fragment key={crumb.id}>
              <CaretRight size={12} className="shrink-0 text-muted-foreground" />
              <button
                type="button"
                onClick={() => {
                  if (activeSharedFolderId) {
                    onSelectSharedFolder(crumb.id);
                  } else if (navFilter === 'mine') {
                    onSelectPersonalFolder(crumb.id);
                  } else {
                    onSelectPublicFolder(crumb.id);
                  }
                }}
                className={`truncate transition ${
                  idx === breadcrumbs.length - 1
                    ? 'font-semibold text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {crumb.name}
              </button>
            </React.Fragment>
          ))}
          <span className="ml-1 shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            {totalVisibleRows}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <MagnifyingGlass
              size={14}
              className="pointer-events-none absolute left-2.5 text-muted-foreground"
            />
            <Input
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="搜索题目集、文件夹或创建人..."
              aria-label="搜索题目集"
              className="h-8 w-44 pl-8 pr-7 text-xs sm:w-56"
            />
            {query && (
              <button
                type="button"
                onClick={() => onQueryChange('')}
                className="absolute right-2 text-muted-foreground hover:text-foreground"
                aria-label="清空搜索"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <DsButton
            variant="ghost"
            size="sm"
            className="h-8 gap-1 px-2.5 text-xs text-muted-foreground"
            onClick={() => setSortField((prev) => (prev === 'updatedAt' ? 'name' : 'updatedAt'))}
            title="切换排序方式"
          >
            <SortAscending size={14} />
            {sortField === 'updatedAt' ? '按修改时间' : '按名称'}
          </DsButton>

          {canCreateFolderHere && (
            <DsButton
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 px-2.5 text-xs"
              onClick={() => {
                setFolderNameInput('');
                setFolderDialog({
                  mode: 'create',
                  scope: createFolderScope,
                  parentId: createFolderParentId,
                });
              }}
            >
              <FolderPlus size={14} />
              {createFolderScope === 'personal' ? '新建文件夹' : '新建公共目录'}
            </DsButton>
          )}

          {!activeSharedFolderId && (navFilter === 'all' || navFilter === 'mine' || navFilter === 'recent') && (
            <DsButton
              size="sm"
              className="h-8 gap-1.5 px-3 text-xs"
              onClick={onCreateExam}
              disabled={creating}
            >
              {creating ? <ArrowClockwise size={14} className="animate-spin" /> : <Plus size={14} />}
              新建题目集
            </DsButton>
          )}
        </div>
      </div>

      {/* Big right-hand list / table */}
      <CustomScrollArea className="min-h-0 flex-1" viewportClassName="p-4">
        {activeSharedFolderId ? (
          loadingSharedFolder ? (
            <div className="py-12 text-center text-xs text-muted-foreground">正在加载共享文件夹...</div>
          ) : sharedFolderError ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive">
              {sharedFolderError}
            </div>
          ) : sharedFolderContents ? (
            <div className="overflow-hidden rounded-xl border border-border/60 bg-card/40">
              {sharedFolderContents.grantShare && (
                <div className="flex items-center justify-between border-b border-border/50 bg-primary/5 px-4 py-2 text-xs text-muted-foreground">
                  <span>
                    共享文件夹 · 分享人：
                    <strong className="font-medium text-foreground">
                      {sharedFolderContents.grantShare.granterName}
                    </strong>
                    （动态继承，只读）
                  </span>
                  <span>{SHARE_LEVEL_LABELS[sharedFolderContents.grantShare.shareLevel]}</span>
                </div>
              )}
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border/50 bg-muted/30 text-xs font-medium text-muted-foreground">
                    <th className="px-4 py-2.5">名称</th>
                    <th className="w-32 px-3 py-2.5">创建人</th>
                    <th className="w-40 px-3 py-2.5">修改时间</th>
                    <th className="w-28 px-3 py-2.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40">
                  {sharedFolderContents.subfolders.map((sf) => (
                    <tr
                      key={`sf:${sf.id}`}
                      onClick={() => onSelectSharedFolder(sf.id)}
                      className="cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <Folder size={18} weight="duotone" className="shrink-0 text-primary" />
                          <span className="truncate font-medium text-foreground">{sf.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{sf.ownerName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatExamTimestamp(sf.updatedAt)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <DsButton variant="ghost" size="sm" className="h-7 px-2 text-xs">
                          打开
                        </DsButton>
                      </td>
                    </tr>
                  ))}
                  {sharedFolderContents.exams.map((ex) => (
                    <tr
                      key={`sexam:${ex.examId}`}
                      onClick={() =>
                        onSelectExam(ex.examId, {
                          title: ex.examTitle,
                          readOnly: true,
                          dstuPath: `/${ex.examId}`,
                        })
                      }
                      className="cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <ClipboardText size={17} weight="duotone" className="shrink-0 text-muted-foreground" />
                          <span className="truncate font-medium text-foreground">{ex.examTitle}</span>
                          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                            共享只读
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{ex.ownerName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatExamTimestamp(ex.updatedAt)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <DsButton variant="outline" size="sm" className="h-7 px-2.5 text-xs">
                          查看
                        </DsButton>
                      </td>
                    </tr>
                  ))}
                  {sharedFolderContents.subfolders.length === 0 && sharedFolderContents.exams.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-12 text-center text-xs text-muted-foreground">
                        该共享文件夹下暂无题目集
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : null
        ) : error ? (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center text-sm text-muted-foreground">
            <WarningCircle size={24} className="text-destructive" />
            <span>{error}</span>
            <DsButton variant="outline" size="sm" onClick={onRetry}>
              重试
            </DsButton>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground">正在加载题目集清单...</div>
        ) : totalVisibleRows === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 py-16 text-center">
            <ClipboardText size={32} weight="thin" className="text-muted-foreground/60" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                {normalizedQuery ? '没有匹配的题目集或文件夹' : '当前目录下暂无题目集'}
              </p>
              <p className="text-xs text-muted-foreground">
                {normalizedQuery
                  ? '可尝试调整关键词或切换左侧过滤导航'
                  : navFilter === 'mine' || navFilter === 'all'
                    ? '点击右上角「新建题目集」或「新建文件夹」开始整理'
                    : '暂无共享到当前范围的题目集'}
              </p>
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border/60 bg-card/40">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-border/50 bg-muted/30 text-xs font-medium text-muted-foreground">
                  <th className="px-4 py-2.5">名称</th>
                  <th className="w-36 px-3 py-2.5">创建人</th>
                  <th className="w-40 px-3 py-2.5">修改时间</th>
                  <th className="w-44 px-3 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {/* 1. Personal subfolders */}
                {visiblePersonalSubfolders.map((folder) => {
                  const folderShares = getFolderInheritedShares(folder.id);
                  const count = personalFolderExamCounts.get(folder.id) ?? 0;
                  return (
                    <tr
                      key={`pf:${folder.id}`}
                      onClick={() => onSelectPersonalFolder(folder.id)}
                      className="group cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Folder size={18} weight="duotone" className="shrink-0 text-primary" />
                          <span className="truncate font-medium text-foreground">{folder.name}</span>
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                            {count} 项
                          </span>
                          {folderShares.length > 0 && (
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                              已共享 ({folderShares.length})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{folder.ownerName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatExamTimestamp(folder.updatedAt)}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1">
                          {canShareItems && (
                            <DsButton
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() => onShareFolder(folder)}
                            >
                              <ShareNetwork size={13} />
                              共享
                            </DsButton>
                          )}
                          <AppMenu>
                            <AppMenuTrigger asChild>
                              <DsButton variant="ghost" size="icon" iconOnly className="h-7 w-7" aria-label="文件夹操作">
                                <DotsThree size={15} weight="bold" />
                              </DsButton>
                            </AppMenuTrigger>
                            <AppMenuContent align="end" width={160} style={{ zIndex: Z_INDEX.contextMenu }}>
                              <AppMenuGroup>
                                <AppMenuItem
                                  icon={<FolderOpen size={14} />}
                                  onClick={() => onSelectPersonalFolder(folder.id)}
                                >
                                  打开文件夹
                                </AppMenuItem>
                                <AppMenuItem
                                  icon={<FolderPlus size={14} />}
                                  onClick={() => {
                                    setFolderNameInput('');
                                    setFolderDialog({ mode: 'create', scope: 'personal', parentId: folder.id });
                                  }}
                                >
                                  新建子文件夹
                                </AppMenuItem>
                                {canShareItems && (
                                  <AppMenuItem
                                    icon={<ShareNetwork size={14} />}
                                    onClick={() => onShareFolder(folder)}
                                  >
                                    共享文件夹
                                  </AppMenuItem>
                                )}
                                <AppMenuItem
                                  icon={<PencilSimple size={14} />}
                                  onClick={() => {
                                    setFolderNameInput(folder.name);
                                    setFolderDialog({ mode: 'rename', folder });
                                  }}
                                >
                                  重命名
                                </AppMenuItem>
                                <AppMenuSeparator />
                                <AppMenuItem
                                  icon={<Trash size={14} />}
                                  destructive
                                  onClick={() => setDeletingFolder(folder)}
                                >
                                  删除文件夹
                                </AppMenuItem>
                              </AppMenuGroup>
                            </AppMenuContent>
                          </AppMenu>
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {/* 2. Admin-maintained public school/subject subfolders */}
                {visiblePublicSubfolders.map((folder) => (
                  <tr
                    key={`pubf:${folder.id}`}
                    onClick={() => onSelectPublicFolder(folder.id)}
                    className="group cursor-pointer transition-colors hover:bg-muted/40"
                  >
                    <td className="px-4 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Folder size={18} weight="duotone" className="shrink-0 text-amber-500" />
                        <span className="truncate font-medium text-foreground">{folder.name}</span>
                        <span className="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                          {folder.scope === 'school' ? '学校公共目录' : '同科公共目录'}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-xs text-muted-foreground">{folder.ownerName}</td>
                    <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                      {formatExamTimestamp(folder.updatedAt)}
                    </td>
                    <td
                      className="px-3 py-2.5 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center justify-end gap-1">
                        <DsButton
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => onSelectPublicFolder(folder.id)}
                        >
                          打开
                        </DsButton>
                        {canManagePublicFolders && (
                          <AppMenu>
                            <AppMenuTrigger asChild>
                              <DsButton variant="ghost" size="icon" iconOnly className="h-7 w-7" aria-label="公共目录操作">
                                <DotsThree size={15} weight="bold" />
                              </DsButton>
                            </AppMenuTrigger>
                            <AppMenuContent align="end" width={160} style={{ zIndex: Z_INDEX.contextMenu }}>
                              <AppMenuGroup>
                                <AppMenuItem
                                  icon={<FolderPlus size={14} />}
                                  onClick={() => {
                                    setFolderNameInput('');
                                    setFolderDialog({ mode: 'create', scope: folder.scope, parentId: folder.id });
                                  }}
                                >
                                  新建子目录
                                </AppMenuItem>
                                <AppMenuItem
                                  icon={<PencilSimple size={14} />}
                                  onClick={() => {
                                    setFolderNameInput(folder.name);
                                    setFolderDialog({ mode: 'rename', folder });
                                  }}
                                >
                                  重命名
                                </AppMenuItem>
                                <AppMenuSeparator />
                                <AppMenuItem
                                  icon={<Trash size={14} />}
                                  destructive
                                  onClick={() => setDeletingFolder(folder)}
                                >
                                  删除目录
                                </AppMenuItem>
                              </AppMenuGroup>
                            </AppMenuContent>
                          </AppMenu>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}

                {/* 3. Shared folders (mine outgoing + colleagues received) */}
                {visibleSharedFolders.map((share) => {
                  const ownFolder = personalFolderMap.get(share.resourceId) ?? null;
                  const isOwnShare = Boolean(ownFolder);
                  return (
                    <tr
                      key={`shf:${share.id}`}
                      onClick={() =>
                        isOwnShare
                          ? onSelectPersonalFolder(share.resourceId)
                          : onSelectSharedFolder(share.resourceId)
                      }
                      className="group cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Folder size={18} weight="duotone" className="shrink-0 text-primary" />
                          <span className="truncate font-medium text-foreground">
                            {ownFolder?.name || share.resourceTitle || share.resourceId}
                          </span>
                          {isOwnShare && (
                            <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                              我共享的
                            </span>
                          )}
                          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                            共享文件夹 · {shareCategoryLabel(share.category)}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{share.granterName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatExamTimestamp(ownFolder?.updatedAt || share.createdAt)}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <DsButton
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            onClick={() =>
                              isOwnShare
                                ? onSelectPersonalFolder(share.resourceId)
                                : onSelectSharedFolder(share.resourceId)
                            }
                          >
                            打开文件夹
                          </DsButton>
                          {isOwnShare && ownFolder && canShareItems && (
                            <DsButton
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() => onShareFolder(ownFolder)}
                            >
                              <ShareNetwork size={13} />
                              共享范围
                            </DsButton>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {/* 4. Personal question sets */}
                {visiblePersonalExams.map((item) => {
                  const folderId = itemFolderMap[item.id] ?? null;
                  const folderName = folderId ? personalFolderMap.get(folderId)?.name : null;
                  const directShares = mySharesByResourceId.get(item.id) ?? [];
                  const inheritedShares = getFolderInheritedShares(folderId);
                  const totalShares = directShares.length + inheritedShares.length;
                  const creatorName = ownerNamesByExamId[item.id] || defaultOwnerName || '我';

                  return (
                    <tr
                      key={`exam:${item.id}`}
                      data-resource-id={item.id}
                      onClick={() => onSelectExam(item.id)}
                      className="group cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ClipboardText size={17} weight="duotone" className="shrink-0 text-muted-foreground" />
                          <span className="truncate font-medium text-foreground">{item.name}</span>
                          {folderName && navFilter !== 'mine' && (
                            <span className="shrink-0 inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              <FolderSimple size={11} />
                              {folderName}
                            </span>
                          )}
                          {totalShares > 0 && (
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                              已共享{inheritedShares.length > 0 && directShares.length === 0 ? '(继承)' : ''}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{creatorName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatExamTimestamp(item.updatedAt)}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1">
                          {canShareItems && (
                            <DsButton
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() => onShareExam(item)}
                            >
                              <ShareNetwork size={13} />
                              共享
                            </DsButton>
                          )}
                          <AppMenu>
                            <AppMenuTrigger asChild>
                              <DsButton variant="ghost" size="icon" iconOnly className="h-7 w-7" aria-label={`更多操作 ${item.name}`}>
                                <DotsThree size={15} weight="bold" />
                              </DsButton>
                            </AppMenuTrigger>
                            <AppMenuContent align="end" width={176} style={{ zIndex: Z_INDEX.contextMenu }}>
                              <AppMenuGroup>
                                <AppMenuItem
                                  icon={<FolderSimple size={14} />}
                                  onClick={() => {
                                    setMoveTargetFolderId(folderId ?? '');
                                    setMovingExam(item);
                                  }}
                                >
                                  移动到文件夹
                                </AppMenuItem>
                                {canShareItems && (
                                  <AppMenuItem
                                    icon={<ShareNetwork size={14} />}
                                    onClick={() => onShareExam(item)}
                                  >
                                    共享范围
                                  </AppMenuItem>
                                )}
                                {canAssignExam && (
                                  <AppMenuItem
                                    icon={<ClipboardText size={14} />}
                                    onClick={() => {
                                      void workbenchBus.launch({
                                        typeId: 'teacher-qbank',
                                        payload: { assignExamId: item.id, assignExamName: item.name },
                                        reason: 'api',
                                      });
                                    }}
                                  >
                                    布置为作业
                                  </AppMenuItem>
                                )}
                                <AppMenuItem
                                  icon={<BookOpenText size={14} />}
                                  onClick={() => {
                                    void workbenchBus.launch({
                                      typeId: 'handout-studio',
                                      payload: { examId: item.id, examName: item.name },
                                      reason: 'api',
                                    });
                                  }}
                                >
                                  组卷及讲义 / 导出
                                </AppMenuItem>
                                <AppMenuSeparator />
                                <AppMenuItem
                                  icon={<PencilSimple size={14} />}
                                  onClick={() => {
                                    setRenameExamInput(item.name);
                                    setRenamingExam(item);
                                  }}
                                >
                                  重命名
                                </AppMenuItem>
                                <AppMenuItem
                                  icon={<Trash size={14} />}
                                  destructive
                                  onClick={() => onDeleteExam(item)}
                                >
                                  删除
                                </AppMenuItem>
                              </AppMenuGroup>
                            </AppMenuContent>
                          </AppMenu>
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {/* 5. Shared question sets (mine outgoing + colleagues received) */}
                {visibleSharedExams.map((share) => {
                  const ownNode = ownItemsById.get(share.resourceId) ?? null;
                  const isOwnShare = Boolean(ownNode);
                  const displayTitle = ownNode?.name || share.resourceTitle || share.resourceId;
                  const updatedVal = ownNode
                    ? ownNode.updatedAt
                    : typeof share.resourceMeta?.updatedAt === 'string' || typeof share.resourceMeta?.updatedAt === 'number'
                      ? (share.resourceMeta.updatedAt as string | number)
                      : share.createdAt;
                  const handleOpen = () => {
                    if (isOwnShare) {
                      onSelectExam(share.resourceId);
                    } else {
                      onSelectExam(share.resourceId, {
                        title: displayTitle,
                        readOnly: true,
                        dstuPath:
                          typeof share.resourceMeta?.dstuPath === 'string' && share.resourceMeta.dstuPath.trim()
                            ? share.resourceMeta.dstuPath.trim()
                            : `/${share.resourceId}`,
                      });
                    }
                  };
                  return (
                    <tr
                      key={`she:${share.id}`}
                      onClick={handleOpen}
                      className="group cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ClipboardText size={17} weight="duotone" className="shrink-0 text-primary/70" />
                          <span className="truncate font-medium text-foreground">
                            {displayTitle}
                          </span>
                          {isOwnShare && (
                            <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                              我共享的
                            </span>
                          )}
                          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                            {share.targetClassName
                              ? share.targetClassName
                              : share.targetSubjectName
                                ? `同科 · ${share.targetSubjectName}${share.targetGradeName ? `(${share.targetGradeName})` : ''}`
                                : share.targetUserName
                                  ? `定向 · ${share.targetUserName}`
                                  : shareCategoryLabel(share.category)}
                          </span>
                          {share.targetFolderName && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {share.targetFolderName}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{share.granterName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatExamTimestamp(updatedVal)}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <DsButton
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            onClick={handleOpen}
                          >
                            {isOwnShare ? '打开' : '查看'}
                          </DsButton>
                          {isOwnShare && ownNode && canShareItems ? (
                            <DsButton
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() => onShareExam(ownNode)}
                            >
                              <ShareNetwork size={13} />
                              共享范围
                            </DsButton>
                          ) : (
                            !isOwnShare && share.permission !== 'view' && (
                              <DsButton
                                variant="ghost"
                                size="sm"
                                disabled={copyingShareId === share.id}
                                className="h-7 gap-1 px-2 text-xs"
                                onClick={() => void handleCopyShare(share)}
                              >
                                <CopySimple size={13} />
                                {copyingShareId === share.id ? '复制中...' : '复制到我的'}
                              </DsButton>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CustomScrollArea>

      {/* Create / Rename Folder Dialog */}
      <DsDialog open={folderDialog !== null} onOpenChange={(open) => { if (!open) setFolderDialog(null); }}>
        <DsDialogHeader>
          <DsDialogTitle>
            {folderDialog?.mode === 'rename'
              ? '重命名文件夹'
              : folderDialog?.scope === 'school'
                ? '新建学校公共目录'
                : folderDialog?.scope === 'subject'
                  ? '新建同科公共目录'
                  : '新建文件夹'}
          </DsDialogTitle>
        </DsDialogHeader>
        <DsDialogBody>
          <form onSubmit={(e) => void handleSubmitFolderDialog(e)} className="space-y-4">
            <Input
              autoFocus
              value={folderNameInput}
              onChange={(e) => setFolderNameInput(e.target.value)}
              placeholder="请输入文件夹名称，例如：九年级一轮复习"
              maxLength={80}
            />
            <div className="flex justify-end gap-2">
              <DsButton type="button" variant="ghost" size="sm" onClick={() => setFolderDialog(null)}>
                取消
              </DsButton>
              <DsButton type="submit" size="sm" disabled={folderSaving || !folderNameInput.trim()}>
                {folderSaving ? '保存中...' : '确定'}
              </DsButton>
            </div>
          </form>
        </DsDialogBody>
      </DsDialog>

      {/* Move Exam to Folder Dialog (with shared-folder safety warning) */}
      <DsDialog open={movingExam !== null} onOpenChange={(open) => { if (!open) setMovingExam(null); }}>
        <DsDialogHeader>
          <DsDialogTitle>移动题目集到文件夹</DsDialogTitle>
        </DsDialogHeader>
        <DsDialogBody>
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              当前题目集：<strong className="text-foreground">{movingExam?.name}</strong>
            </p>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-muted-foreground">选择目标文件夹</label>
              <select
                value={moveTargetFolderId}
                onChange={(e) => setMoveTargetFolderId(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="">我的根目录（不归类到文件夹）</option>
                {personalFolderOptions.map(({ folder, depth }) => {
                  const shared = getFolderInheritedShares(folder.id).length > 0;
                  return (
                    <option key={folder.id} value={folder.id}>
                      {'　'.repeat(depth)}{folder.name}{shared ? ' [已共享]' : ''}
                    </option>
                  );
                })}
              </select>
            </div>
            {moveTargetInheritedShares.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                <WarningCircle size={16} className="mt-0.5 shrink-0" />
                <div>
                  <p className="font-medium">共享权限提示</p>
                  <p className="mt-0.5">
                    目标文件夹（或其上级文件夹）当前已配置 {moveTargetInheritedShares.length} 条共享规则，移入后该题目集将自动对相应接收方只读可见。
                  </p>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <DsButton type="button" variant="ghost" size="sm" onClick={() => setMovingExam(null)}>
                取消
              </DsButton>
              <DsButton type="button" size="sm" disabled={movingExamBusy} onClick={() => void handleConfirmMoveExam()}>
                {movingExamBusy ? '移动中...' : '确认移动'}
              </DsButton>
            </div>
          </div>
        </DsDialogBody>
      </DsDialog>

      {/* Rename Exam Dialog */}
      <DsDialog open={renamingExam !== null} onOpenChange={(open) => { if (!open) setRenamingExam(null); }}>
        <DsDialogHeader>
          <DsDialogTitle>重命名题目集</DsDialogTitle>
        </DsDialogHeader>
        <DsDialogBody>
          <form onSubmit={(e) => void handleConfirmRenameExam(e)} className="space-y-4">
            <Input
              autoFocus
              value={renameExamInput}
              onChange={(e) => setRenameExamInput(e.target.value)}
              maxLength={255}
            />
            <div className="flex justify-end gap-2">
              <DsButton type="button" variant="ghost" size="sm" onClick={() => setRenamingExam(null)}>
                取消
              </DsButton>
              <DsButton type="submit" size="sm" disabled={renamingExamBusy || !renameExamInput.trim()}>
                {renamingExamBusy ? '保存中...' : '保存'}
              </DsButton>
            </div>
          </form>
        </DsDialogBody>
      </DsDialog>

      {/* Safe Delete Folder Confirmation */}
      <DsAlertDialog
        open={deletingFolder !== null}
        onOpenChange={(open) => { if (!open && !deletingFolderBusy) setDeletingFolder(null); }}
        icon={<WarningCircle size={20} className="text-destructive" />}
        title="删除文件夹"
        description={
          deletingFolder
            ? `确认删除文件夹「${deletingFolder.name}」吗？该文件夹内的子文件夹和题目集不会被删除，将自动移回上级目录；同时会撤销针对该文件夹本身的共享规则。`
            : undefined
        }
        confirmText="确认删除"
        cancelText="取消"
        confirmVariant="danger"
        loading={deletingFolderBusy}
        onConfirm={() => { void handleConfirmDeleteFolder(); }}
      />
    </div>
  );
};
