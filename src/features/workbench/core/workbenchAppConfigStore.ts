/**
 * 工作台应用配置 Store（管理员级应用屏蔽 + 默认桌面图标配置）
 *
 * - 本地 / 单机模式通过 localStorage persist 保存；
 * - Web 多用户模式下，登录后自动从 `/api/auth/app-settings` 拉取校区统一配置，
 *   管理员修改时同步写入 `/api/admin/app-settings`，其他用户登录即可生效。
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useWorkspaceAuthStore, workspaceAuthApi } from '@/features/workspace-auth';

/** 默认屏蔽的应用 typeId 清单 */
export const DEFAULT_HIDDEN_APP_IDS: readonly string[] = [
  'flashcards',
  'taskDashboard',
  'pluginWorkshop',
  'templates',
  'essay',
  'aiDashboard',
  'todo',
  'student-assignments',
];

/** 默认添加桌面图标的应用 typeId 清单 */
export const DEFAULT_DESKTOP_ICON_APP_IDS: readonly string[] = [
  'handout-studio',
  'exam',
  'diagnosis',
];

/** 不允许被屏蔽的核心应用（防止管理员锁死设置入口） */
export const PROTECTED_APP_IDS: ReadonlySet<string> = new Set(['settings']);

function normalizeAppIds(ids: readonly string[], excludeProtected = false): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    if (excludeProtected && PROTECTED_APP_IDS.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export interface WorkbenchAppConfigState {
  /** 被屏蔽（隐藏）的应用 typeId 列表 */
  hiddenAppIds: string[];
  /** 配置为默认桌面图标的应用 typeId 列表 */
  defaultDesktopAppIds: string[];
  /** 是否已完成服务端配置拉取（多用户模式） */
  serverSynced: boolean;
  /** 是否正在同步/保存 */
  saving: boolean;
  /** 最近一次服务端更新时间 */
  updatedAt: string | null;
  /** 最近一次同步/保存错误 */
  error: string | null;

  /** 从服务端拉取当前校区的应用配置（多用户模式下有效） */
  fetchFromServer: () => Promise<void>;
  /** 批量设置配置（多用户模式下同时持久化到服务端） */
  saveConfig: (next: { hiddenAppIds: readonly string[]; defaultDesktopAppIds: readonly string[] }) => Promise<void>;
  /** 切换单个应用的屏蔽状态 */
  setAppHidden: (typeId: string, hidden: boolean) => Promise<void>;
  /** 切换单个应用的默认桌面图标状态 */
  setDefaultDesktopIcon: (typeId: string, enabled: boolean) => Promise<void>;
  /** 恢复代码默认配置 */
  resetToDefaults: () => Promise<void>;
}

export const WORKBENCH_APP_CONFIG_STORAGE_KEY = 'deep-student:workbench-app-config';

export const useWorkbenchAppConfigStore = create<WorkbenchAppConfigState>()(
  persist(
    (set, get) => ({
      hiddenAppIds: [...DEFAULT_HIDDEN_APP_IDS],
      defaultDesktopAppIds: [...DEFAULT_DESKTOP_ICON_APP_IDS],
      serverSynced: false,
      saving: false,
      updatedAt: null,
      error: null,

      async fetchFromServer() {
        const principal = useWorkspaceAuthStore.getState().principal;
        if (!principal) {
          set({ serverSynced: false, error: null });
          return;
        }
        try {
          const { settings } = await workspaceAuthApi.getAppSettings();
          set({
            hiddenAppIds: normalizeAppIds(settings.hiddenAppIds, true),
            defaultDesktopAppIds: normalizeAppIds(settings.defaultDesktopAppIds, false),
            serverSynced: true,
            updatedAt: settings.updatedAt ?? null,
            error: null,
          });
        } catch (err) {
          set({
            error: err instanceof Error ? err.message : '加载应用设置失败',
          });
        }
      },

      async saveConfig(next) {
        const prev = {
          hiddenAppIds: get().hiddenAppIds,
          defaultDesktopAppIds: get().defaultDesktopAppIds,
          updatedAt: get().updatedAt,
        };
        const hiddenAppIds = normalizeAppIds(next.hiddenAppIds, true);
        const defaultDesktopAppIds = normalizeAppIds(next.defaultDesktopAppIds, false);

        // 乐观更新本地状态，立即生效
        set({
          hiddenAppIds,
          defaultDesktopAppIds,
          saving: true,
          error: null,
        });

        const principal = useWorkspaceAuthStore.getState().principal;
        if (!principal) {
          set({ saving: false, updatedAt: new Date().toISOString() });
          return;
        }

        try {
          const { settings } = await workspaceAuthApi.updateAppSettings({
            hiddenAppIds,
            defaultDesktopAppIds,
          });
          set({
            hiddenAppIds: normalizeAppIds(settings.hiddenAppIds, true),
            defaultDesktopAppIds: normalizeAppIds(settings.defaultDesktopAppIds, false),
            serverSynced: true,
            saving: false,
            updatedAt: settings.updatedAt ?? new Date().toISOString(),
            error: null,
          });
        } catch (err) {
          // 服务端保存失败时回滚
          set({
            hiddenAppIds: prev.hiddenAppIds,
            defaultDesktopAppIds: prev.defaultDesktopAppIds,
            updatedAt: prev.updatedAt,
            saving: false,
            error: err instanceof Error ? err.message : '保存应用设置失败',
          });
          throw err;
        }
      },

      async setAppHidden(typeId, hidden) {
        if (PROTECTED_APP_IDS.has(typeId)) return;
        const current = get().hiddenAppIds;
        const nextHidden = hidden
          ? [...current, typeId]
          : current.filter((id) => id !== typeId);
        await get().saveConfig({
          hiddenAppIds: nextHidden,
          defaultDesktopAppIds: get().defaultDesktopAppIds,
        });
      },

      async setDefaultDesktopIcon(typeId, enabled) {
        const current = get().defaultDesktopAppIds;
        const nextDesktop = enabled
          ? [...current, typeId]
          : current.filter((id) => id !== typeId);
        await get().saveConfig({
          hiddenAppIds: get().hiddenAppIds,
          defaultDesktopAppIds: nextDesktop,
        });
      },

      async resetToDefaults() {
        await get().saveConfig({
          hiddenAppIds: [...DEFAULT_HIDDEN_APP_IDS],
          defaultDesktopAppIds: [...DEFAULT_DESKTOP_ICON_APP_IDS],
        });
      },
    }),
    {
      name: WORKBENCH_APP_CONFIG_STORAGE_KEY,
      version: 2,
      migrate: (persisted, version) => {
        if (!persisted || typeof persisted !== 'object') return persisted;
        const state = persisted as {
          hiddenAppIds?: unknown;
          defaultDesktopAppIds?: unknown;
          updatedAt?: unknown;
        };
        // v1 -> v2: 未经管理员/用户自定义的本地缓存同步为最新代码默认桌面应用清单
        if (version < 2 && !state.updatedAt) {
          return {
            ...state,
            defaultDesktopAppIds: [...DEFAULT_DESKTOP_ICON_APP_IDS],
          };
        }
        return persisted;
      },
      partialize: (state) => ({
        hiddenAppIds: state.hiddenAppIds,
        defaultDesktopAppIds: state.defaultDesktopAppIds,
        updatedAt: state.updatedAt,
      }),
    },
  ),
);
