import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CaretRight,
  ClipboardText,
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
import {
  teachingApi,
  type EnrichedResourceShareItem,
  type QbankFolderItem,
  type QbankFolderScope,
  type SharedDiagnosisFolderContentsPayload,
} from '@/features/workspace-teaching/api';
import { SHARE_LEVEL_LABELS } from '@/features/workspace-teaching/ResourceShareDialog';
import { guides, type BackgroundJobState } from './analysis';

export type DiagnosisNavFilter = 'all' | 'recent' | 'mine' | 'class' | 'school' | 'teacher';
export type DiagnosisSortField = 'updatedAt' | 'name';

export interface DiagnosisListItem {
  id: string;
  title: string;
  ownerId?: string;
  ownerName?: string;
  subjectId?: string;
  status?: string;
  subject?: string;
  grade?: string;
  student?: string;
  exam?: string;
  date: string;
  levels: string[];
  activeJob?: BackgroundJobState | null;
}

export function formatDiagnosisTimestamp(value: number | string | null | undefined): string {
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

function statusBadgeMeta(status?: string, running?: boolean): { label: string; cls: string } | null {
  if (running) {
    return {
      label: status || '分析中',
      cls: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
    };
  }
  const s = (status ?? '').trim();
  if (!s) return null;
  if (s.includes('完成')) {
    return { label: s, cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' };
  }
  if (s.includes('核对') || s.includes('重试')) {
    return { label: s, cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' };
  }
  if (s.includes('处理') || s.includes('分析')) {
    return { label: s, cls: 'bg-sky-500/12 text-sky-700 dark:text-sky-300' };
  }
  return { label: s, cls: 'bg-muted text-muted-foreground' };
}

const NAV_TITLES: Record<DiagnosisNavFilter, string> = {
  all: '全部学情诊断',
  recent: '最近使用',
  mine: '我的学情诊断',
  class: '班级共享',
  school: '学校共享',
  teacher: '同科教师共享',
};

function shareCategoryLabel(category: 'class' | 'school' | 'teacher'): string {
  if (category === 'class') return '班级共享';
  if (category === 'school') return '学校共享';
  return '同科教师共享';
}

export interface DiagnosisLibraryMainViewProps {
  navFilter: DiagnosisNavFilter;
  activePersonalFolderId: string | null;
  activePublicFolderId: string | null;
  activeSharedFolderId: string | null;
  onSelectPersonalFolder: (folderId: string | null) => void;
  onSelectPublicFolder: (folderId: string | null) => void;
  onSelectSharedFolder: (folderId: string | null) => void;
  ownItems: DiagnosisListItem[];
  sharedItemsById: Map<string, DiagnosisListItem>;
  loading: boolean;
  error: string | null;
  query: string;
  onQueryChange: (next: string) => void;
  subjectFilter: string;
  onSubjectFilterChange: (next: string) => void;
  statusFilter: string;
  onStatusFilterChange: (next: string) => void;
  personalFolders: QbankFolderItem[];
  publicSchoolFolders: QbankFolderItem[];
  publicSubjectFolders: QbankFolderItem[];
  itemFolderMap: Record<string, string | null>;
  ownerNamesByDiagnosisId: Record<string, string>;
  defaultOwnerName: string;
  myShares: EnrichedResourceShareItem[];
  receivedDiagnosisShares: EnrichedResourceShareItem[];
  receivedFolderShares: EnrichedResourceShareItem[];
  canSeeTeacherShares: boolean;
  canShareItems: boolean;
  canManagePublicFolders: boolean;
  onRetry: () => void;
  onCreateDiagnosis: () => void;
  onOpenDiagnosis: (diagnosisId: string) => void;
  onRenameDiagnosis: (item: DiagnosisListItem, nextTitle: string) => Promise<void>;
  onDeleteDiagnosis: (item: DiagnosisListItem) => void;
  onShareDiagnosis: (item: DiagnosisListItem) => void;
  onShareFolder: (folder: QbankFolderItem) => void;
  onDirectoryChanged: () => void;
  sidebarToggleSlot?: React.ReactNode;
}

export const DiagnosisLibraryMainView: React.FC<DiagnosisLibraryMainViewProps> = ({
  navFilter,
  activePersonalFolderId,
  activePublicFolderId,
  activeSharedFolderId,
  onSelectPersonalFolder,
  onSelectPublicFolder,
  onSelectSharedFolder,
  ownItems,
  sharedItemsById,
  loading,
  error,
  query,
  onQueryChange,
  subjectFilter,
  onSubjectFilterChange,
  statusFilter,
  onStatusFilterChange,
  personalFolders,
  publicSchoolFolders,
  publicSubjectFolders,
  itemFolderMap,
  ownerNamesByDiagnosisId,
  defaultOwnerName,
  myShares,
  receivedDiagnosisShares,
  receivedFolderShares,
  canSeeTeacherShares,
  canShareItems,
  canManagePublicFolders,
  onRetry,
  onCreateDiagnosis,
  onOpenDiagnosis,
  onRenameDiagnosis,
  onDeleteDiagnosis,
  onShareDiagnosis,
  onShareFolder,
  onDirectoryChanged,
  sidebarToggleSlot,
}) => {
  const [sortField, setSortField] = useState<DiagnosisSortField>('updatedAt');
  const [sharedFolderContents, setSharedFolderContents] = useState<SharedDiagnosisFolderContentsPayload | null>(null);
  const [loadingSharedFolder, setLoadingSharedFolder] = useState(false);
  const [sharedFolderError, setSharedFolderError] = useState<string | null>(null);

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

  const [movingItem, setMovingItem] = useState<DiagnosisListItem | null>(null);
  const [moveTargetFolderId, setMoveTargetFolderId] = useState<string>('');
  const [movingBusy, setMovingBusy] = useState(false);

  const [renamingItem, setRenamingItem] = useState<DiagnosisListItem | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);

  // Load dynamic shared folder contents when drilling into a shared diagnosis folder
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
      .getSharedDiagnosisFolderContents(activeSharedFolderId)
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
  const activePublicFoldersList = useMemo(
    () => (navFilter === 'school' ? publicSchoolFolders : navFilter === 'teacher' ? publicSubjectFolders : []),
    [navFilter, publicSchoolFolders, publicSubjectFolders],
  );
  const publicFolderMap = useMemo(
    () => new Map(activePublicFoldersList.map((f) => [f.id, f])),
    [activePublicFoldersList],
  );

  // Count owned diagnoses recursively under each personal folder
  const personalFolderItemCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of ownItems) {
      let cursor = itemFolderMap[item.id] ?? null;
      const visited = new Set<string>();
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        counts.set(cursor, (counts.get(cursor) ?? 0) + 1);
        cursor = personalFolderMap.get(cursor)?.parentId ?? null;
      }
    }
    return counts;
  }, [ownItems, itemFolderMap, personalFolderMap]);

  // Share badge maps (direct + folder-inherited)
  const myDiagnosisSharesById = useMemo(() => {
    const map = new Map<string, EnrichedResourceShareItem[]>();
    for (const s of myShares) {
      if (s.resourceType === 'diagnosis') {
        const list = map.get(s.resourceId) ?? [];
        list.push(s);
        map.set(s.resourceId, list);
      }
    }
    return map;
  }, [myShares]);

  const myFolderSharesById = useMemo(() => {
    const map = new Map<string, EnrichedResourceShareItem[]>();
    for (const s of myShares) {
      if (s.resourceType === 'diagnosis_folder') {
        const list = map.get(s.resourceId) ?? [];
        list.push(s);
        map.set(s.resourceId, list);
      }
    }
    return map;
  }, [myShares]);

  const getFolderInheritedShares = (folderId: string | null): EnrichedResourceShareItem[] => {
    const result: EnrichedResourceShareItem[] = [];
    const seen = new Set<string>();
    let cursor = folderId;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      for (const s of myFolderSharesById.get(cursor) ?? []) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          result.push(s);
        }
      }
      cursor = personalFolderMap.get(cursor)?.parentId ?? null;
    }
    return result;
  };

  // Breadcrumbs
  const breadcrumbs = useMemo(() => {
    if (activeSharedFolderId && sharedFolderContents) {
      return sharedFolderContents.breadcrumbs;
    }
    if (navFilter === 'mine' && activePersonalFolderId) {
      const trail: Array<{ id: string; name: string }> = [];
      const visited = new Set<string>();
      let cursor: string | null = activePersonalFolderId;
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const f = personalFolderMap.get(cursor);
        if (!f) break;
        trail.unshift({ id: f.id, name: f.name });
        cursor = f.parentId;
      }
      return trail;
    }
    if ((navFilter === 'school' || navFilter === 'teacher') && activePublicFolderId) {
      const trail: Array<{ id: string; name: string }> = [];
      const visited = new Set<string>();
      let cursor: string | null = activePublicFolderId;
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const f = publicFolderMap.get(cursor);
        if (!f) break;
        trail.unshift({ id: f.id, name: f.name });
        cursor = f.parentId;
      }
      return trail;
    }
    return [];
  }, [activeSharedFolderId, sharedFolderContents, navFilter, activePersonalFolderId, activePublicFolderId, personalFolderMap, publicFolderMap]);

  const normalizedQuery = query.trim().toLowerCase();

  const matchesItemFilters = (item: {
    title?: string;
    student?: string;
    exam?: string;
    subject?: string;
    status?: string;
    ownerName?: string;
  }) => {
    if (subjectFilter && (item.subject ?? '') !== subjectFilter) return false;
    if (statusFilter && !(item.status ?? '').includes(statusFilter)) return false;
    if (!normalizedQuery) return true;
    const hay = `${item.title ?? ''} ${item.student ?? ''} ${item.exam ?? ''} ${item.subject ?? ''} ${item.ownerName ?? ''}`.toLowerCase();
    return hay.includes(normalizedQuery);
  };

  const sortFolders = (list: QbankFolderItem[]) =>
    [...list].sort((a, b) =>
      sortField === 'name'
        ? a.name.localeCompare(b.name, 'zh-CN')
        : Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );

  // 1. Personal subfolders visible in `mine`
  const visiblePersonalSubfolders = useMemo(() => {
    if (activeSharedFolderId || navFilter !== 'mine') return [];
    const list = personalFolders.filter((f) =>
      normalizedQuery ? f.name.toLowerCase().includes(normalizedQuery) : f.parentId === activePersonalFolderId,
    );
    return sortFolders(list);
  }, [activeSharedFolderId, navFilter, personalFolders, activePersonalFolderId, normalizedQuery, sortField]);

  // 2. Public subfolders visible in `school` / `teacher`
  const visiblePublicSubfolders = useMemo(() => {
    if (activeSharedFolderId || (navFilter !== 'school' && navFilter !== 'teacher')) return [];
    const list = activePublicFoldersList.filter((f) =>
      normalizedQuery ? f.name.toLowerCase().includes(normalizedQuery) : f.parentId === activePublicFolderId,
    );
    return sortFolders(list);
  }, [activeSharedFolderId, navFilter, activePublicFoldersList, activePublicFolderId, normalizedQuery, sortField]);

  // 3. Owned diagnoses visible in `all` / `recent` / `mine`
  const visibleOwnItems = useMemo(() => {
    if (activeSharedFolderId) return [];
    if (navFilter !== 'all' && navFilter !== 'recent' && navFilter !== 'mine') return [];
    let list = [...ownItems];
    if (navFilter === 'mine' && !normalizedQuery && !subjectFilter && !statusFilter) {
      list = list.filter((it) => (itemFolderMap[it.id] ?? null) === activePersonalFolderId);
    } else if (navFilter === 'mine' && activePersonalFolderId) {
      // When filtering inside a folder, scope to items inside this folder
      list = list.filter((it) => (itemFolderMap[it.id] ?? null) === activePersonalFolderId);
    }
    list = list.filter((it) =>
      matchesItemFilters({
        ...it,
        ownerName: ownerNamesByDiagnosisId[it.id] ?? it.ownerName ?? defaultOwnerName,
      }),
    );
    if (navFilter === 'recent') {
      return [...list].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 20);
    }
    return [...list].sort((a, b) =>
      sortField === 'name' ? a.title.localeCompare(b.title, 'zh-CN') : Date.parse(b.date) - Date.parse(a.date),
    );
  }, [
    activeSharedFolderId,
    navFilter,
    ownItems,
    itemFolderMap,
    activePersonalFolderId,
    normalizedQuery,
    subjectFilter,
    statusFilter,
    ownerNamesByDiagnosisId,
    defaultOwnerName,
    sortField,
  ]);

  // 4. Shared folders & shared individual diagnoses
  const visibleReceivedShares = useMemo(() => {
    if (activeSharedFolderId) return { folders: [] as EnrichedResourceShareItem[], items: [] as EnrichedResourceShareItem[] };
    const allowCategory = (cat: 'class' | 'school' | 'teacher') => {
      if (cat === 'teacher' && !canSeeTeacherShares) return false;
      if (navFilter === 'all') return true;
      if (navFilter === 'class') return cat === 'class';
      if (navFilter === 'school') return cat === 'school';
      if (navFilter === 'teacher') return cat === 'teacher';
      return false;
    };
    const matchPublicDir = (s: EnrichedResourceShareItem) => {
      if (navFilter !== 'school' && navFilter !== 'teacher') return true;
      if (normalizedQuery) return true;
      return (s.targetFolderId ?? null) === activePublicFolderId;
    };

    const folders = receivedFolderShares
      .filter(
        (s) =>
          allowCategory(s.category) &&
          matchPublicDir(s) &&
          (!normalizedQuery ||
            (s.resourceTitle || '').toLowerCase().includes(normalizedQuery) ||
            (s.granterName || '').toLowerCase().includes(normalizedQuery)),
      )
      .sort((a, b) =>
        sortField === 'name'
          ? (a.resourceTitle || a.resourceId).localeCompare(b.resourceTitle || b.resourceId, 'zh-CN')
          : Date.parse(b.createdAt) - Date.parse(a.createdAt),
      );

    const items = receivedDiagnosisShares
      .filter((s) => {
        if (!allowCategory(s.category) || !matchPublicDir(s)) return false;
        const meta = sharedItemsById.get(s.resourceId);
        return matchesItemFilters({
          title: meta?.title || s.resourceTitle || s.resourceId,
          student: meta?.student,
          exam: meta?.exam,
          subject: meta?.subject,
          status: meta?.status,
          ownerName: s.granterName,
        });
      })
      .sort((a, b) =>
        sortField === 'name'
          ? (a.resourceTitle || a.resourceId).localeCompare(b.resourceTitle || b.resourceId, 'zh-CN')
          : Date.parse(b.createdAt) - Date.parse(a.createdAt),
      );

    return { folders, items };
  }, [
    activeSharedFolderId,
    navFilter,
    activePublicFolderId,
    canSeeTeacherShares,
    receivedFolderShares,
    receivedDiagnosisShares,
    sharedItemsById,
    normalizedQuery,
    subjectFilter,
    statusFilter,
    sortField,
  ]);

  // Folder permissions
  const canCreateFolderHere =
    !activeSharedFolderId &&
    (navFilter === 'mine' || ((navFilter === 'school' || navFilter === 'teacher') && canManagePublicFolders));

  const createFolderScope: QbankFolderScope =
    navFilter === 'school' ? 'school' : navFilter === 'teacher' ? 'subject' : 'personal';
  const createFolderParentId: string | null =
    navFilter === 'mine' ? activePersonalFolderId : activePublicFolderId;

  // Flat folder tree options for Move dialog
  const personalFolderOptions = useMemo(() => {
    const byParent = new Map<string | null, QbankFolderItem[]>();
    for (const f of personalFolders) {
      const list = byParent.get(f.parentId) ?? [];
      list.push(f);
      byParent.set(f.parentId, list);
    }
    const out: Array<{ id: string; label: string }> = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const f of byParent.get(parentId) ?? []) {
        out.push({ id: f.id, label: `${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${f.name}` });
        if (depth < 5) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [personalFolders]);

  // Handlers
  const handleSaveFolder = async () => {
    if (!folderDialog) return;
    const trimmed = folderNameInput.trim();
    if (!trimmed) return;
    setFolderSaving(true);
    try {
      if (folderDialog.mode === 'create') {
        await teachingApi.createDiagnosisFolder({
          scope: folderDialog.scope,
          name: trimmed,
          parentId: folderDialog.parentId,
        });
        showGlobalNotification('success', `已创建文件夹「${trimmed}」`);
      } else {
        await teachingApi.updateDiagnosisFolder(folderDialog.folder.id, { name: trimmed });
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
      await teachingApi.deleteDiagnosisFolder(deletingFolder.id);
      if (activePersonalFolderId === deletingFolder.id) onSelectPersonalFolder(deletingFolder.parentId);
      if (activePublicFolderId === deletingFolder.id) onSelectPublicFolder(deletingFolder.parentId);
      showGlobalNotification('success', '文件夹已删除，内部学情诊断记录已移回上级目录');
      setDeletingFolder(null);
      onDirectoryChanged();
    } catch (err) {
      showGlobalNotification('error', err instanceof Error ? err.message : '删除文件夹失败');
    } finally {
      setDeletingFolderBusy(false);
    }
  };

  const handleConfirmMove = async () => {
    if (!movingItem) return;
    setMovingBusy(true);
    try {
      const targetId = moveTargetFolderId || null;
      const res = await teachingApi.moveDiagnosisToFolder({
        diagnosisId: movingItem.id,
        folderId: targetId,
      });
      const inheritedCount = res.inheritedShares?.length ?? 0;
      showGlobalNotification(
        'success',
        inheritedCount > 0
          ? `已移入目标文件夹，并自动继承该文件夹的 ${inheritedCount} 条共享策略`
          : '学情诊断位置已更新',
      );
      setMovingItem(null);
      onDirectoryChanged();
    } catch (err) {
      showGlobalNotification('error', err instanceof Error ? err.message : '移动失败');
    } finally {
      setMovingBusy(false);
    }
  };

  const handleConfirmRename = async () => {
    if (!renamingItem) return;
    const trimmed = renameInput.trim();
    if (!trimmed) return;
    setRenamingBusy(true);
    try {
      await onRenameDiagnosis(renamingItem, trimmed);
      setRenamingItem(null);
      setRenameInput('');
    } finally {
      setRenamingBusy(false);
    }
  };

  const totalVisibleRows = activeSharedFolderId
    ? (sharedFolderContents?.subfolders.length ?? 0) + (sharedFolderContents?.diagnoses.length ?? 0)
    : visiblePersonalSubfolders.length +
      visiblePublicSubfolders.length +
      visibleOwnItems.length +
      visibleReceivedShares.folders.length +
      visibleReceivedShares.items.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Top bar: sidebar toggle + breadcrumbs + search + subject/status filters + sort + actions */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          {sidebarToggleSlot}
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
              placeholder="搜索诊断或文件夹"
              aria-label="搜索学情诊断"
              className="h-8 w-44 pl-8 pr-7 text-xs sm:w-52"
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

          <select
            aria-label="按学科筛选"
            value={subjectFilter}
            onChange={(e) => onSubjectFilterChange(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
          >
            <option value="">全部学科</option>
            {Object.keys(guides).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <select
            aria-label="按状态筛选"
            value={statusFilter}
            onChange={(e) => onStatusFilterChange(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
          >
            <option value="">全部状态</option>
            <option value="待核对">待核对</option>
            <option value="已完成">已完成</option>
            <option value="处理中">分析中</option>
            <option value="保存">草稿</option>
          </select>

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
            <DsButton size="sm" className="h-8 gap-1.5 px-3 text-xs" onClick={onCreateDiagnosis}>
              <Plus size={14} />
              导入试卷
            </DsButton>
          )}
        </div>
      </div>

      {/* Main list / table (aligned with ExamLibraryMainView) */}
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
                    （动态继承，只读查看与导出）
                  </span>
                  <span>{SHARE_LEVEL_LABELS[sharedFolderContents.grantShare.shareLevel]}</span>
                </div>
              )}
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border/50 bg-muted/30 text-xs font-medium text-muted-foreground">
                    <th className="px-4 py-2.5">名称</th>
                    <th className="w-36 px-3 py-2.5">创建人</th>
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
                        {formatDiagnosisTimestamp(sf.updatedAt)}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <DsButton
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectSharedFolder(sf.id);
                          }}
                        >
                          打开
                        </DsButton>
                      </td>
                    </tr>
                  ))}
                  {sharedFolderContents.diagnoses.map((entry) => {
                    const badge = statusBadgeMeta(entry.status);
                    return (
                      <tr
                        key={`sd:${entry.diagnosisId}`}
                        onClick={() => onOpenDiagnosis(entry.diagnosisId)}
                        className="cursor-pointer transition-colors hover:bg-muted/40"
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <ClipboardText size={17} weight="duotone" className="shrink-0 text-primary" />
                            <span className="truncate font-medium text-foreground">{entry.title}</span>
                            {badge && (
                              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                                {badge.label}
                              </span>
                            )}
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                              只读
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-muted-foreground">{entry.ownerName}</td>
                        <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                          {formatDiagnosisTimestamp(entry.updatedAt)}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <DsButton
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenDiagnosis(entry.diagnosisId);
                            }}
                          >
                            查看
                          </DsButton>
                        </td>
                      </tr>
                    );
                  })}
                  {sharedFolderContents.subfolders.length === 0 &&
                    sharedFolderContents.diagnoses.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-4 py-10 text-center text-xs text-muted-foreground">
                          该共享文件夹下暂无学情诊断记录
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
          ) : null
        ) : error ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 py-12 text-center">
            <WarningCircle size={28} className="text-destructive" />
            <div className="text-sm font-medium text-foreground">加载失败</div>
            <p className="max-w-md text-xs text-muted-foreground">{error}</p>
            <DsButton size="sm" variant="outline" onClick={onRetry}>
              重试
            </DsButton>
          </div>
        ) : loading && totalVisibleRows === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground">正在加载学情诊断列表...</div>
        ) : totalVisibleRows === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 bg-muted/15 py-16 text-center">
            <FolderSimple size={32} className="text-muted-foreground/60" />
            <div className="text-sm font-medium text-foreground">
              {normalizedQuery || subjectFilter || statusFilter
                ? '没有匹配的学情诊断或文件夹'
                : navFilter === 'class' || navFilter === 'school' || navFilter === 'teacher'
                  ? `暂无${NAV_TITLES[navFilter]}内容`
                  : activePersonalFolderId
                    ? '当前文件夹为空'
                    : '从一份试卷开始学情诊断'}
            </div>
            <p className="max-w-md text-xs text-muted-foreground">
              {navFilter === 'mine'
                ? '支持 PDF、JPG、PNG 混选导入；可新建多级文件夹整理诊断，并将单个诊断或整个文件夹共享给同科老师。'
                : navFilter === 'class' || navFilter === 'school' || navFilter === 'teacher'
                  ? '老师共享到该范围的学情诊断或文件夹将自动出现在此处（支持只读查看与报告导出）。'
                  : '支持 PDF、JPG、PNG 混选导入；后台小批量多模态直读原图，支持双栏核对与离线报告导出。'}
            </p>
            {(navFilter === 'all' || navFilter === 'mine' || navFilter === 'recent') &&
              !normalizedQuery &&
              !subjectFilter &&
              !statusFilter && (
                <div className="mt-1 flex items-center gap-2">
                  {canCreateFolderHere && (
                    <DsButton
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setFolderNameInput('');
                        setFolderDialog({
                          mode: 'create',
                          scope: createFolderScope,
                          parentId: createFolderParentId,
                        });
                      }}
                    >
                      <FolderPlus size={14} className="mr-1" />
                      新建文件夹
                    </DsButton>
                  )}
                  <DsButton size="sm" onClick={onCreateDiagnosis}>
                    <Plus size={14} className="mr-1" />
                    导入试卷
                  </DsButton>
                </div>
              )}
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
                  const count = personalFolderItemCounts.get(folder.id) ?? 0;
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
                        {formatDiagnosisTimestamp(folder.updatedAt)}
                      </td>
                      <td className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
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
                          公共目录
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-xs text-muted-foreground">{folder.ownerName}</td>
                    <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                      {formatDiagnosisTimestamp(folder.updatedAt)}
                    </td>
                    <td className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center justify-end gap-1">
                        <DsButton
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => onSelectPublicFolder(folder.id)}
                        >
                          进入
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

                {/* 3. Owned diagnoses */}
                {visibleOwnItems.map((item) => {
                  const isRunning = Boolean(item.activeJob?.running);
                  const badge = statusBadgeMeta(item.status, isRunning);
                  const directShares = myDiagnosisSharesById.get(item.id) ?? [];
                  const folderId = itemFolderMap[item.id] ?? null;
                  const inheritedShares = getFolderInheritedShares(folderId);
                  const totalShareCount = directShares.length + inheritedShares.length;
                  const ownerName = ownerNamesByDiagnosisId[item.id] ?? item.ownerName ?? defaultOwnerName;
                  const folderName = folderId ? personalFolderMap.get(folderId)?.name : null;

                  return (
                    <tr
                      key={`own:${item.id}`}
                      onClick={() => onOpenDiagnosis(item.id)}
                      className="group cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ClipboardText size={17} weight="duotone" className="shrink-0 text-primary" />
                          <span className="truncate font-medium text-foreground">{item.title}</span>
                          {badge && (
                            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                          )}
                          {folderName && navFilter !== 'mine' && (
                            <span className="hidden shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline-flex">
                              <Folder size={10} />
                              {folderName}
                            </span>
                          )}
                          {totalShareCount > 0 && (
                            <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                              已共享 ({totalShareCount})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{ownerName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatDiagnosisTimestamp(item.date)}
                      </td>
                      <td className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center justify-end gap-1">
                          {canShareItems && (
                            <DsButton
                              variant="ghost"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() => onShareDiagnosis(item)}
                            >
                              <ShareNetwork size={13} />
                              共享
                            </DsButton>
                          )}
                          <AppMenu>
                            <AppMenuTrigger asChild>
                              <DsButton variant="ghost" size="icon" iconOnly className="h-7 w-7" aria-label="诊断操作">
                                <DotsThree size={15} weight="bold" />
                              </DsButton>
                            </AppMenuTrigger>
                            <AppMenuContent align="end" width={168} style={{ zIndex: Z_INDEX.contextMenu }}>
                              <AppMenuGroup>
                                <AppMenuItem
                                  icon={<ClipboardText size={14} />}
                                  onClick={() => onOpenDiagnosis(item.id)}
                                >
                                  {item.status?.includes('核对') ? '继续核对' : '查看'}
                                </AppMenuItem>
                                <AppMenuItem
                                  icon={<FolderSimple size={14} />}
                                  onClick={() => {
                                    setMoveTargetFolderId(folderId ?? '');
                                    setMovingItem(item);
                                  }}
                                >
                                  移动到文件夹
                                </AppMenuItem>
                                {canShareItems && (
                                  <AppMenuItem
                                    icon={<ShareNetwork size={14} />}
                                    onClick={() => onShareDiagnosis(item)}
                                  >
                                    共享设置
                                  </AppMenuItem>
                                )}
                                <AppMenuItem
                                  icon={<PencilSimple size={14} />}
                                  onClick={() => {
                                    setRenameInput(item.title);
                                    setRenamingItem(item);
                                  }}
                                >
                                  重命名
                                </AppMenuItem>
                                <AppMenuSeparator />
                                <AppMenuItem
                                  icon={<Trash size={14} />}
                                  destructive
                                  onClick={() => onDeleteDiagnosis(item)}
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

                {/* 4. Shared folders received from other teachers */}
                {visibleReceivedShares.folders.map((share) => (
                  <tr
                    key={`rf:${share.id}`}
                    onClick={() => onSelectSharedFolder(share.resourceId)}
                    className="group cursor-pointer transition-colors hover:bg-muted/40"
                  >
                    <td className="px-4 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Folder size={18} weight="duotone" className="shrink-0 text-primary" />
                        <span className="truncate font-medium text-foreground">
                          {share.resourceTitle || share.resourceId}
                        </span>
                        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                          共享文件夹
                        </span>
                        {navFilter === 'all' && (
                          <span className="hidden shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline-block">
                            {shareCategoryLabel(share.category)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-xs text-muted-foreground">{share.granterName}</td>
                    <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                      {formatDiagnosisTimestamp(share.createdAt)}
                    </td>
                    <td className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <DsButton
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => onSelectSharedFolder(share.resourceId)}
                      >
                        打开
                      </DsButton>
                    </td>
                  </tr>
                ))}

                {/* 5. Shared individual diagnoses received from other teachers (read-only view & export) */}
                {visibleReceivedShares.items.map((share) => {
                  const meta = sharedItemsById.get(share.resourceId);
                  const badge = statusBadgeMeta(meta?.status, meta?.activeJob?.running);
                  return (
                    <tr
                      key={`rd:${share.id}`}
                      onClick={() => onOpenDiagnosis(share.resourceId)}
                      className="group cursor-pointer transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ClipboardText size={17} weight="duotone" className="shrink-0 text-muted-foreground" />
                          <span className="truncate font-medium text-foreground">
                            {meta?.title || share.resourceTitle || share.resourceId}
                          </span>
                          {badge && (
                            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                              {badge.label}
                            </span>
                          )}
                          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                            {navFilter === 'all'
                              ? shareCategoryLabel(share.category)
                              : SHARE_LEVEL_LABELS[share.shareLevel]}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground">{share.granterName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-muted-foreground">
                        {formatDiagnosisTimestamp(meta?.date || share.createdAt)}
                      </td>
                      <td className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                        <DsButton
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => onOpenDiagnosis(share.resourceId)}
                        >
                          查看
                        </DsButton>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CustomScrollArea>

      {/* Dialog: Create / Rename Folder */}
      <DsDialog open={Boolean(folderDialog)} onOpenChange={(open) => !open && setFolderDialog(null)}>
        <DsDialogHeader>
          <DsDialogTitle>
            {folderDialog?.mode === 'rename'
              ? '重命名文件夹'
              : folderDialog?.scope === 'personal'
                ? '新建个人文件夹'
                : folderDialog?.scope === 'school'
                  ? '新建学校公共目录'
                  : '新建同科公共目录'}
          </DsDialogTitle>
        </DsDialogHeader>
        <DsDialogBody>
          <div className="space-y-3">
            <Input
              autoFocus
              value={folderNameInput}
              onChange={(e) => setFolderNameInput(e.target.value)}
              placeholder="输入文件夹名称（如：九年级期中诊断）"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && folderNameInput.trim() && !folderSaving) {
                  void handleSaveFolder();
                }
              }}
            />
            <div className="flex justify-end gap-2">
              <DsButton variant="outline" size="sm" onClick={() => setFolderDialog(null)}>
                取消
              </DsButton>
              <DsButton
                size="sm"
                disabled={!folderNameInput.trim() || folderSaving}
                onClick={() => void handleSaveFolder()}
              >
                {folderSaving ? '保存中...' : '确定'}
              </DsButton>
            </div>
          </div>
        </DsDialogBody>
      </DsDialog>

      {/* Dialog: Delete Folder (safe non-destructive) */}
      <DsAlertDialog
        open={Boolean(deletingFolder)}
        onOpenChange={(open) => { if (!open && !deletingFolderBusy) setDeletingFolder(null); }}
        icon={<WarningCircle size={20} className="text-destructive" />}
        title="删除文件夹"
        description={
          deletingFolder
            ? `确定删除文件夹「${deletingFolder.name}」吗？该操作不会删除其中的学情诊断记录，所有子文件夹与诊断将自动移回上级目录，同时撤销该文件夹的共享链接。`
            : undefined
        }
        confirmText="确认删除"
        cancelText="取消"
        confirmVariant="danger"
        loading={deletingFolderBusy}
        onConfirm={() => {
          void handleConfirmDeleteFolder();
        }}
      />

      {/* Dialog: Move Diagnosis to Folder */}
      <DsDialog open={Boolean(movingItem)} onOpenChange={(open) => !open && setMovingItem(null)}>
        <DsDialogHeader>
          <DsDialogTitle>移动到文件夹</DsDialogTitle>
        </DsDialogHeader>
        <DsDialogBody>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              将「<strong className="text-foreground">{movingItem?.title}</strong>」移动到：
            </p>
            <select
              value={moveTargetFolderId}
              onChange={(e) => setMoveTargetFolderId(e.target.value)}
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            >
              <option value="">我的学情诊断（根目录）</option>
              {personalFolderOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              提示：若目标文件夹已开启共享，移入后的学情诊断将自动继承该文件夹的只读共享权限。
            </p>
            <div className="flex justify-end gap-2">
              <DsButton variant="outline" size="sm" onClick={() => setMovingItem(null)}>
                取消
              </DsButton>
              <DsButton size="sm" disabled={movingBusy} onClick={() => void handleConfirmMove()}>
                {movingBusy ? '移动中...' : '确定移动'}
              </DsButton>
            </div>
          </div>
        </DsDialogBody>
      </DsDialog>

      {/* Dialog: Rename Diagnosis */}
      <DsDialog open={Boolean(renamingItem)} onOpenChange={(open) => !open && setRenamingItem(null)}>
        <DsDialogHeader>
          <DsDialogTitle>重命名学情诊断</DsDialogTitle>
        </DsDialogHeader>
        <DsDialogBody>
          <div className="space-y-3">
            <Input
              autoFocus
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              placeholder="输入新名称"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && renameInput.trim() && !renamingBusy) {
                  void handleConfirmRename();
                }
              }}
            />
            <div className="flex justify-end gap-2">
              <DsButton variant="outline" size="sm" onClick={() => setRenamingItem(null)}>
                取消
              </DsButton>
              <DsButton
                size="sm"
                disabled={!renameInput.trim() || renamingBusy}
                onClick={() => void handleConfirmRename()}
              >
                {renamingBusy ? '保存中...' : '确定'}
              </DsButton>
            </div>
          </div>
        </DsDialogBody>
      </DsDialog>
    </div>
  );
};
