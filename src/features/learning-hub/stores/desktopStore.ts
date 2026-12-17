/**
 * 桌面快捷方式存储
 *
 * 使用 zustand + persist 在前端维护桌面快捷方式。
 * 用户可以将常用的应用、资源、文件夹或智能文件夹添加到桌面，
 * 实现类似操作系统桌面的快捷访问体验。
 *
 * @since 2026-01-31
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import i18next from 'i18next';
import type { DstuNodeType } from '@/dstu/types';
import type { QuickAccessType } from './finderStore';
import {
  getPresetLabelFallback,
  isDesktopPresetKey,
  isLegacyDefaultPresetName,
  translatePresetLabel,
  type DesktopPresetKey,
} from './desktopShortcutLabels';

export {
  resolveShortcutName,
  useDesktopShortcutName,
  type DesktopPresetKey,
} from './desktopShortcutLabels';

/**
 * 快捷方式类型
 */
export type ShortcutType =
  /** 应用快捷方式：打开创建/编辑界面 */
  | 'app'
  /** 资源快捷方式：指向具体的资源（笔记、题目集等） */
  | 'resource'
  /** 文件夹快捷方式：指向文件夹 */
  | 'folder'
  /** 智能文件夹快捷方式：指向快捷入口（收藏、最近等） */
  | 'quickAccess';

/**
 * 应用类型（用于 app 类型快捷方式）
 */
export type AppType = 'note' | 'exam' | 'essay' | 'translation' | 'mindmap' | 'textbook' | 'handout' | 'materials' | 'teaching' | 'aiQuestions';

/**
 * 应用动作
 */
export type AppAction = 'create' | 'list';

/**
 * 桌面快捷方式
 */
export interface DesktopShortcut {
  /** 唯一标识 */
  id: string;
  /**
   * 显示名称（用户文本 / 资源标题；预设快捷方式为创建时的翻译快照）。
   * 展示时请用 resolveShortcutName / useDesktopShortcutName：带 presetKey 的预设
   * 会按当前语言实时解析。
   */
  name: string;
  /**
   * 预设标签的稳定身份（learningHub 命名空间 i18n key）。存在即表示该预设
   * 未被用户改名，名称跟随界面语言；renameShortcut 会清除它。
   */
  presetKey?: DesktopPresetKey;
  /** 快捷方式类型 */
  type: ShortcutType;
  /** 目标信息 */
  target: {
    /** 应用类型（type=app 时使用） */
    appType?: AppType;
    /** 应用动作（type=app 时使用） */
    action?: AppAction;
    /** 工作台应用 typeId（type=app 时用于任意工作台应用的桌面图标） */
    workbenchAppId?: string;
    /** 资源 ID（type=resource 时使用） */
    resourceId?: string;
    /** 资源类型（type=resource 时使用） */
    resourceType?: DstuNodeType;
    /** 资源路径（type=resource 时使用，用于显示） */
    resourcePath?: string;
    /** 文件夹 ID（type=folder 时使用） */
    folderId?: string;
    /** 文件夹路径（type=folder 时使用，用于显示） */
    folderPath?: string;
    /** 快捷入口类型（type=quickAccess 时使用） */
    quickAccessType?: QuickAccessType;
  };
  /** 自定义图标（暂不实现，预留字段） */
  icon?: string;
  /** 自定义颜色（暂不实现，预留字段） */
  color?: string;
  /** 排序位置（数字越小越靠前） */
  position: number;
  /** 创建时间 */
  createdAt: string;
}

/** Preset shortcut type (same shape as DesktopShortcut minus generated fields) */
export type PresetShortcut = Omit<DesktopShortcut, 'id' | 'position' | 'createdAt'>;

interface PresetDefinition {
  presetKey: DesktopPresetKey;
  type: ShortcutType;
  target: DesktopShortcut['target'];
}

/** 默认配置为添加默认桌面图标的工作台应用 typeId（讲义管理、题目集、学情诊断） */
export const DEFAULT_DESKTOP_WORKBENCH_APP_IDS: readonly string[] = [
  'handout-studio',
  'exam',
  'diagnosis',
];

/** 工作台应用 typeId → 预设索引（复用已有的精美插画图标与多语言 presetKey） */
export const WORKBENCH_APP_TO_PRESET_INDEX: Readonly<Record<string, number>> = {
  notes: 0,
  exam: 1,
  essay: 2,
  translation: 3,
  'handout-studio': 12,
  files: 13,
  'teacher-qbank': 14,
  'ai-questions': 15,
};

/** 桌面预设 AppType → 工作台应用 typeId */
export const APP_TYPE_TO_WORKBENCH_APP_ID: Readonly<Record<Exclude<AppType, 'textbook'>, string>> = {
  note: 'notes',
  exam: 'exam',
  essay: 'essay',
  translation: 'translation',
  mindmap: 'notes',
  handout: 'handout-studio',
  materials: 'files',
  teaching: 'teacher-qbank',
  aiQuestions: 'ai-questions',
};

/** 解析一条桌面快捷方式对应的工作台应用 typeId（若不是应用快捷方式返回 null） */
export function getWorkbenchAppIdForShortcut(shortcut: Pick<DesktopShortcut, 'type' | 'target'>): string | null {
  if (shortcut.type !== 'app') return null;
  if (shortcut.target.workbenchAppId) return shortcut.target.workbenchAppId;
  const appType = shortcut.target.appType;
  if (!appType || appType === 'textbook') return null;
  return APP_TYPE_TO_WORKBENCH_APP_ID[appType] ?? null;
}

/** 预设定义（顺序即 addFromPreset 的索引，勿随意调整） */
const PRESET_DEFINITIONS: readonly PresetDefinition[] = [
  { presetKey: 'resourceType.note', type: 'app', target: { appType: 'note', action: 'list' } },
  { presetKey: 'resourceType.exam', type: 'app', target: { appType: 'exam', action: 'list' } },
  { presetKey: 'resourceType.essay', type: 'app', target: { appType: 'essay', action: 'list' } },
  { presetKey: 'resourceType.translation', type: 'app', target: { appType: 'translation', action: 'list' } },
  { presetKey: 'resourceType.mindmap', type: 'app', target: { appType: 'mindmap', action: 'list' } },
  { presetKey: 'desktop.presets.allNotes', type: 'quickAccess', target: { quickAccessType: 'notes' } },
  { presetKey: 'desktop.presets.allExams', type: 'quickAccess', target: { quickAccessType: 'exams' } },
  { presetKey: 'desktop.presets.allEssays', type: 'quickAccess', target: { quickAccessType: 'essays' } },
  { presetKey: 'desktop.presets.allTranslations', type: 'quickAccess', target: { quickAccessType: 'translations' } },
  { presetKey: 'desktop.presets.mindmaps', type: 'quickAccess', target: { quickAccessType: 'mindmaps' } },
  { presetKey: 'desktop.presets.favorites', type: 'quickAccess', target: { quickAccessType: 'favorites' } },
  { presetKey: 'desktop.presets.recentAccess', type: 'quickAccess', target: { quickAccessType: 'recent' } },
  { presetKey: 'resourceType.handout', type: 'app', target: { appType: 'handout', action: 'list' } },
  { presetKey: 'desktop.presets.materials', type: 'app', target: { appType: 'materials', action: 'list' } },
  { presetKey: 'desktop.presets.teaching', type: 'app', target: { appType: 'teaching', action: 'list' } },
  { presetKey: 'desktop.presets.aiQuestions', type: 'app', target: { appType: 'aiQuestions', action: 'list' } },
];

/**
 * 预设的应用快捷方式（用户可以添加到桌面）
 * 返回当前语言的翻译版本，需在运行时调用（i18next 已初始化后）。
 * 每项携带 presetKey，桌面展示时据此跟随界面语言。
 */
export function getPresetAppShortcuts(): PresetShortcut[] {
  return PRESET_DEFINITIONS.map((preset) => ({
    name: translatePresetLabel(preset.presetKey, getPresetLabelFallback(preset.presetKey)),
    presetKey: preset.presetKey,
    type: preset.type,
    target: { ...preset.target },
  }));
}

/** 快捷方式目标对应的预设（app 仅匹配 list 动作的学习应用入口） */
function findPresetForTarget(
  shortcut: Pick<DesktopShortcut, 'type' | 'target'>,
): PresetDefinition | undefined {
  return PRESET_DEFINITIONS.find((preset) => {
    if (preset.type !== shortcut.type) return false;
    if (preset.type === 'app') {
      return preset.target.appType === shortcut.target?.appType
        && preset.target.action === shortcut.target?.action;
    }
    if (preset.type === 'quickAccess') {
      return preset.target.quickAccessType === shortcut.target?.quickAccessType;
    }
    return false;
  });
}

/**
 * 为旧版持久化的预设快捷方式回填 presetKey：仅当目标匹配某预设、且名称是该
 * 预设在任一语言（含历史版本）下的默认名称时回填——用户改过的名称保持不变。
 */
export function backfillPresetKeys(shortcuts: DesktopShortcut[]): DesktopShortcut[] {
  let changed = false;
  const migrated = shortcuts.map((shortcut) => {
    if (!shortcut || typeof shortcut !== 'object') return shortcut;
    if (isDesktopPresetKey(shortcut.presetKey)) return shortcut;
    const preset = findPresetForTarget(shortcut);
    if (!preset || !isLegacyDefaultPresetName(preset.presetKey, shortcut.name)) return shortcut;
    changed = true;
    return { ...shortcut, presetKey: preset.presetKey };
  });
  return changed ? migrated : shortcuts;
}

/** 将旧版“新建…”桌面图标升级为对应学习应用入口。 */
export function migrateCreateShortcutsToAppEntries(
  shortcuts: DesktopShortcut[],
): DesktopShortcut[] {
  const entryByType = new Map(
    getPresetAppShortcuts()
      .filter(
        (preset): preset is PresetShortcut & {
          target: { appType: AppType; action: 'list' };
        } => preset.type === 'app' && preset.target.action === 'list' && Boolean(preset.target.appType),
      )
      .map((preset) => [preset.target.appType, preset]),
  );

  let changed = false;
  const migrated = shortcuts.map((shortcut) => {
    if (
      shortcut.type !== 'app'
      || shortcut.target.action !== 'create'
      || !shortcut.target.appType
    ) {
      return shortcut;
    }
    const entry = entryByType.get(shortcut.target.appType);
    if (!entry) return shortcut;
    changed = true;
    return {
      ...shortcut,
      name: entry.name,
      presetKey: entry.presetKey,
      target: { ...shortcut.target, action: 'list' as const },
    };
  });

  return changed ? migrated : shortcuts;
}

/**
 * @deprecated Use getPresetAppShortcuts() for i18n support
 */
export const PRESET_APP_SHORTCUTS = getPresetAppShortcuts;

/**
 * 生成唯一 ID
 */
function generateId(): string {
  return `shortcut_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * 桌面根目录配置
 */
export interface DesktopRootConfig {
  /** 根目录文件夹 ID（null 表示使用根路径） */
  folderId: string | null;
  /** 根目录文件夹名称（用于显示） */
  folderName: string | null;
  /** 根目录文件夹路径（用于显示） */
  folderPath: string | null;
}

/**
 * 桌面快捷方式状态
 */
interface DesktopState {
  /** 快捷方式列表 */
  shortcuts: DesktopShortcut[];

  /** 上一次已同步到桌面的管理员默认桌面应用 typeId 列表（用于感知新增/移除） */
  appliedDefaultAppIds: string[];

  /** 桌面根目录配置 */
  desktopRoot: DesktopRootConfig;

  /**
   * 添加快捷方式
   * @param shortcut 快捷方式数据（不含 id、position、createdAt）
   * @returns 新创建的快捷方式 ID
   */
  addShortcut: (shortcut: Omit<DesktopShortcut, 'id' | 'position' | 'createdAt'>) => string;

  /**
   * 从预设添加快捷方式
   * @param presetIndex 预设索引
   * @returns 新创建的快捷方式 ID，如果已存在则返回 null
   */
  addFromPreset: (presetIndex: number) => string | null;

  /**
   * 添加资源快捷方式
   * @param resourceId 资源 ID
   * @param name 资源名称
   * @param resourceType 资源类型
   * @param resourcePath 资源路径（可选）
   * @returns 新创建的快捷方式 ID，如果已存在则返回 null
   */
  addResourceShortcut: (
    resourceId: string,
    name: string,
    resourceType: DstuNodeType,
    resourcePath?: string
  ) => string | null;

  /**
   * 添加文件夹快捷方式
   * @param folderId 文件夹 ID
   * @param name 文件夹名称
   * @param folderPath 文件夹路径（可选）
   * @returns 新创建的快捷方式 ID，如果已存在则返回 null
   */
  addFolderShortcut: (folderId: string, name: string, folderPath?: string) => string | null;

  /**
   * 移除快捷方式
   * @param id 快捷方式 ID
   */
  removeShortcut: (id: string) => void;

  /**
   * ★ 悬挂引用清理：移除目标资源/文件夹已被删除的快捷方式。
   *
   * 由删除流程（软删/永久删/清空回收站）调用，targetIds 为被删除的
   * 资源或文件夹 ID。返回被移除的快捷方式，供软删 Undo 时原样恢复。
   */
  pruneShortcutsForTargets: (targetIds: Iterable<string>) => DesktopShortcut[];

  /**
   * ★ 恢复此前被 pruneShortcutsForTargets 移除的快捷方式
   *（软删 Undo 场景；按原 id/position 放回，已存在同 id 则跳过）。
   */
  restoreShortcuts: (shortcuts: DesktopShortcut[]) => void;

  /**
   * 更新快捷方式名称
   * @param id 快捷方式 ID
   * @param name 新名称
   */
  renameShortcut: (id: string, name: string) => void;

  /**
   * 移动快捷方式位置
   * @param id 快捷方式 ID
   * @param newPosition 新位置
   */
  moveShortcut: (id: string, newPosition: number) => void;

  /**
   * 交换两个快捷方式的位置
   * @param id1 第一个快捷方式 ID
   * @param id2 第二个快捷方式 ID
   */
  swapShortcuts: (id1: string, id2: string) => void;

  /**
   * 检查资源是否已添加到桌面
   * @param resourceId 资源 ID
   * @returns 是否已存在
   */
  hasResourceShortcut: (resourceId: string) => boolean;

  /**
   * 检查文件夹是否已添加到桌面
   * @param folderId 文件夹 ID
   * @returns 是否已存在
   */
  hasFolderShortcut: (folderId: string) => boolean;

  /**
   * 检查快捷入口是否已添加到桌面
   * @param quickAccessType 快捷入口类型
   * @returns 是否已存在
   */
  hasQuickAccessShortcut: (quickAccessType: QuickAccessType) => boolean;

  /**
   * 检查应用快捷方式是否已添加到桌面
   * @param appType 应用类型
   * @param action 动作
   * @returns 是否已存在
   */
  hasAppShortcut: (appType: AppType, action: AppAction) => boolean;

  /**
   * 获取排序后的快捷方式列表
   * @returns 按 position 排序的列表
   */
  getSortedShortcuts: () => DesktopShortcut[];

  /**
   * 清空所有快捷方式
   */
  clearShortcuts: () => void;

  /**
   * 初始化默认快捷方式（首次使用时调用）
   */
  initDefaultShortcuts: (
    desiredAppIds?: readonly string[],
    resolveLabel?: (typeId: string) => string,
  ) => void;

  /**
   * 按管理员配置的默认桌面应用列表同步桌面图标：
   * - 新增：管理员新开启的应用自动添加到桌面；
   * - 移除：管理员关闭的原有默认应用自动从桌面移除；
   * - 用户自行添加的资源/文件夹/快捷入口不受影响。
   */
  syncAdminDefaultDesktopApps: (
    desiredAppIds: readonly string[],
    resolveLabel?: (typeId: string) => string,
  ) => void;

  /**
   * 设置桌面根目录
   * @param folderId 文件夹 ID（null 表示使用根路径）
   * @param folderName 文件夹名称
   * @param folderPath 文件夹路径
   */
  setDesktopRoot: (folderId: string | null, folderName?: string | null, folderPath?: string | null) => void;

  /**
   * 获取桌面根目录配置
   */
  getDesktopRoot: () => DesktopRootConfig;
}

/**
 * 持久化版本：
 * - 0（无版本）：预设快捷方式只存翻译后的 name
 * - 1：预设快捷方式携带 presetKey，名称随界面语言解析
 */
export const DESKTOP_STORE_VERSION = 4;

/** 根据工作台应用 typeId 构造对应的桌面快捷方式载荷（不含 id/position/createdAt） */
function buildShortcutForWorkbenchApp(
  typeId: string,
  resolveLabel?: (typeId: string) => string,
): Omit<DesktopShortcut, 'id' | 'position' | 'createdAt'> {
  const presetIndex = WORKBENCH_APP_TO_PRESET_INDEX[typeId];
  if (presetIndex !== undefined) {
    const preset = getPresetAppShortcuts()[presetIndex];
    if (preset) {
      return {
        ...preset,
        target: { ...preset.target, workbenchAppId: typeId },
      };
    }
  }
  return {
    name: resolveLabel?.(typeId) || typeId,
    type: 'app',
    target: {
      workbenchAppId: typeId,
      action: 'list',
    },
  };
}

/** zustand persist migrate：旧数据回填 presetKey、升级旧「新建…」入口、初始化默认应用同步追踪 */
export function migrateDesktopPersistedState(persisted: unknown, version?: number): unknown {
  if (!persisted || typeof persisted !== 'object') return persisted;
  const state = persisted as { shortcuts?: unknown; appliedDefaultAppIds?: unknown };
  if (!Array.isArray(state.shortcuts)) return persisted;
  const shortcuts = backfillPresetKeys(
    migrateCreateShortcutsToAppEntries(state.shortcuts as DesktopShortcut[]),
  );

  // 兼容 v4 之前的持久化数据：将原有默认应用快捷方式登记为 appliedDefaultAppIds，
  // 以便后续 syncAdminDefaultDesktopApps 能正确按管理员默认列表收敛增删。
  const existingApplied = Array.isArray(state.appliedDefaultAppIds)
    ? state.appliedDefaultAppIds.filter((id): id is string => typeof id === 'string')
    : null;

  if (existingApplied !== null && (version === undefined || version >= 4)) {
    return { ...state, shortcuts, appliedDefaultAppIds: existingApplied };
  }

  const inferredApplied = new Set<string>();
  for (const s of shortcuts) {
    const appId = getWorkbenchAppIdForShortcut(s);
    if (appId) inferredApplied.add(appId);
  }
  return {
    ...state,
    shortcuts,
    appliedDefaultAppIds: [...inferredApplied],
  };
}

/**
 * 桌面快捷方式 Store
 *
 * 使用 localStorage 持久化，key 为 'learning-hub-desktop'
 */
export const useDesktopStore = create<DesktopState>()(
  persist(
    (set, get) => ({
      shortcuts: [],
      appliedDefaultAppIds: [],
      desktopRoot: {
        folderId: null,
        folderName: null,
        folderPath: null,
      },

      addShortcut: (shortcut) => {
        const { shortcuts } = get();
        const id = generateId();
        const maxPosition = shortcuts.length > 0 
          ? Math.max(...shortcuts.map(s => s.position)) 
          : -1;

        const newShortcut: DesktopShortcut = {
          ...shortcut,
          id,
          position: maxPosition + 1,
          createdAt: new Date().toISOString(),
        };

        set({ shortcuts: [...shortcuts, newShortcut] });
        return id;
      },

      addFromPreset: (presetIndex) => {
        const presets = getPresetAppShortcuts();
        const preset = presets[presetIndex];
        if (!preset) return null;

        // 检查是否已存在
        const { shortcuts } = get();
        const exists = shortcuts.some(s => {
          if (preset.type === 'app' && s.type === 'app') {
            return s.target.appType === preset.target.appType 
              && s.target.action === preset.target.action;
          }
          if (preset.type === 'quickAccess' && s.type === 'quickAccess') {
            return s.target.quickAccessType === preset.target.quickAccessType;
          }
          return false;
        });

        if (exists) return null;

        return get().addShortcut(preset);
      },

      addResourceShortcut: (resourceId, name, resourceType, resourcePath) => {
        if (get().hasResourceShortcut(resourceId)) return null;

        return get().addShortcut({
          name,
          type: 'resource',
          target: { resourceId, resourceType, resourcePath },
        });
      },

      addFolderShortcut: (folderId, name, folderPath) => {
        if (get().hasFolderShortcut(folderId)) return null;

        return get().addShortcut({
          name,
          type: 'folder',
          target: { folderId, folderPath },
        });
      },

      removeShortcut: (id) => {
        set({ shortcuts: get().shortcuts.filter(s => s.id !== id) });
      },

      pruneShortcutsForTargets: (targetIds) => {
        const idSet = targetIds instanceof Set ? targetIds : new Set(targetIds);
        if (idSet.size === 0) return [];

        const { shortcuts } = get();
        const removed = shortcuts.filter(s =>
          (s.type === 'resource' && s.target.resourceId != null && idSet.has(s.target.resourceId)) ||
          (s.type === 'folder' && s.target.folderId != null && idSet.has(s.target.folderId))
        );
        if (removed.length === 0) return [];

        const removedIds = new Set(removed.map(s => s.id));
        set({ shortcuts: shortcuts.filter(s => !removedIds.has(s.id)) });
        return removed;
      },

      restoreShortcuts: (toRestore) => {
        if (toRestore.length === 0) return;
        const { shortcuts } = get();
        const existingIds = new Set(shortcuts.map(s => s.id));
        const additions = toRestore.filter(s => !existingIds.has(s.id));
        if (additions.length === 0) return;
        set({ shortcuts: [...shortcuts, ...additions] });
      },

      renameShortcut: (id, name) => {
        set({
          shortcuts: get().shortcuts.map(s => {
            if (s.id !== id) return s;
            // 用户自定义名称优先：解除与预设本地化标签的绑定
            const { presetKey: _presetKey, ...rest } = s;
            return { ...rest, name };
          }),
        });
      },

      moveShortcut: (id, newPosition) => {
        const { shortcuts } = get();
        const shortcut = shortcuts.find(s => s.id === id);
        if (!shortcut) return;

        const others = shortcuts.filter(s => s.id !== id);
        
        // 重新计算位置
        const sorted = [...others].sort((a, b) => a.position - b.position);
        const updated: DesktopShortcut[] = [];
        
        let inserted = false;
        sorted.forEach((s, index) => {
          if (!inserted && index >= newPosition) {
            updated.push({ ...shortcut, position: index });
            inserted = true;
          }
          updated.push({ ...s, position: inserted ? index + 1 : index });
        });
        
        if (!inserted) {
          updated.push({ ...shortcut, position: sorted.length });
        }

        set({ shortcuts: updated });
      },

      swapShortcuts: (id1, id2) => {
        const { shortcuts } = get();
        const s1 = shortcuts.find(s => s.id === id1);
        const s2 = shortcuts.find(s => s.id === id2);
        if (!s1 || !s2) return;

        set({
          shortcuts: shortcuts.map(s => {
            if (s.id === id1) return { ...s, position: s2.position };
            if (s.id === id2) return { ...s, position: s1.position };
            return s;
          }),
        });
      },

      hasResourceShortcut: (resourceId) => {
        return get().shortcuts.some(
          s => s.type === 'resource' && s.target.resourceId === resourceId
        );
      },

      hasFolderShortcut: (folderId) => {
        return get().shortcuts.some(
          s => s.type === 'folder' && s.target.folderId === folderId
        );
      },

      hasQuickAccessShortcut: (quickAccessType) => {
        return get().shortcuts.some(
          s => s.type === 'quickAccess' && s.target.quickAccessType === quickAccessType
        );
      },

      hasAppShortcut: (appType, action) => {
        return get().shortcuts.some(
          s => s.type === 'app' 
            && s.target.appType === appType 
            && s.target.action === action
        );
      },

      getSortedShortcuts: () => {
        return [...get().shortcuts].sort((a, b) => a.position - b.position);
      },

      clearShortcuts: () => set({ shortcuts: [] }),

      initDefaultShortcuts: (desiredAppIds, resolveLabel) => {
        const shortcuts = backfillPresetKeys(
          migrateCreateShortcutsToAppEntries(get().shortcuts),
        );
        if (shortcuts !== get().shortcuts) {
          set({ shortcuts });
        }
        if (shortcuts.length > 0) return; // 已有快捷方式，仅执行兼容迁移

        const targetAppIds = desiredAppIds ?? DEFAULT_DESKTOP_WORKBENCH_APP_IDS;
        const uniqueIds = [...new Set(targetAppIds)];
        uniqueIds.forEach((appId) => {
          get().addShortcut(buildShortcutForWorkbenchApp(appId, resolveLabel));
        });
        set({ appliedDefaultAppIds: uniqueIds });
      },

      syncAdminDefaultDesktopApps: (desiredAppIds, resolveLabel) => {
        const desiredList = [...new Set(desiredAppIds)];
        const desiredSet = new Set(desiredList);
        const currentShortcuts = backfillPresetKeys(
          migrateCreateShortcutsToAppEntries(get().shortcuts),
        );
        const prevApplied = get().appliedDefaultAppIds ?? [];
        const prevAppliedSet = new Set(prevApplied);

        // 首次桌面为空且从未同步过：直接按管理员配置初始化
        if (currentShortcuts.length === 0 && prevApplied.length === 0) {
          get().initDefaultShortcuts(desiredList, resolveLabel);
          return;
        }

        // 1. 移除管理员已关闭的默认桌面应用图标（保留非应用快捷方式与其他未变更图标）
        const removedAppIds = new Set<string>();
        for (const oldId of prevAppliedSet) {
          if (!desiredSet.has(oldId)) removedAppIds.add(oldId);
        }

        let nextShortcuts = removedAppIds.size > 0
          ? currentShortcuts.filter((s) => {
              const appId = getWorkbenchAppIdForShortcut(s);
              return !appId || !removedAppIds.has(appId);
            })
          : currentShortcuts;

        // 2. 添加管理员新开启的默认桌面应用图标（若桌面尚无对应应用图标）
        const existingAppIds = new Set<string>();
        for (const s of nextShortcuts) {
          const appId = getWorkbenchAppIdForShortcut(s);
          if (appId) existingAppIds.add(appId);
        }

        const toAdd = desiredList.filter((id) => !prevAppliedSet.has(id) && !existingAppIds.has(id));
        if (toAdd.length > 0) {
          let nextPos = nextShortcuts.length > 0
            ? Math.max(...nextShortcuts.map((s) => s.position)) + 1
            : 0;
          const now = new Date().toISOString();
          const additions: DesktopShortcut[] = toAdd.map((appId) => ({
            ...buildShortcutForWorkbenchApp(appId, resolveLabel),
            id: generateId(),
            position: nextPos++,
            createdAt: now,
          }));
          nextShortcuts = [...nextShortcuts, ...additions];
        }

        const appliedChanged =
          prevApplied.length !== desiredList.length ||
          desiredList.some((id, idx) => prevApplied[idx] !== id);

        if (nextShortcuts !== get().shortcuts || appliedChanged) {
          set({
            shortcuts: nextShortcuts,
            appliedDefaultAppIds: desiredList,
          });
        }
      },

      setDesktopRoot: (folderId, folderName = null, folderPath = null) => {
        set({
          desktopRoot: {
            folderId,
            folderName,
            folderPath,
          },
        });
      },

      getDesktopRoot: () => get().desktopRoot,
    }),
    {
      name: 'learning-hub-desktop',
      version: DESKTOP_STORE_VERSION,
      migrate: (persisted, version) => migrateDesktopPersistedState(persisted, version) as DesktopState,
    }
  )
);
