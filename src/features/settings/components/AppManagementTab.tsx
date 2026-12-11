import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowCounterClockwise,
  Desktop,
  EyeSlash,
  MagnifyingGlass,
  ShieldCheck,
  X,
} from '@phosphor-icons/react';
import {
  appRegistry,
  PROTECTED_APP_IDS,
  useWorkbenchAppConfigStore,
} from '@/features/workbench';
import { useWorkspaceAuthStore } from '@/features/workspace-auth';
import { DsButton } from '@/components/ui/DsButton';
import { Input } from '@/components/ui/shad/Input';
import { Switch } from '@/components/ui/shad/Switch';
import { showGlobalNotification } from '@/components/UnifiedNotification';
import { SettingsGroup } from './settingsTabPrimitives';
import { cn } from '@/utils/cn';

type AppFilterMode = 'all' | 'visible' | 'hidden' | 'desktop';

/**
 * 应用设置（仅管理员可配置）：
 * - 展示工作台可启动应用清单；
 * - 按需屏蔽应用（开启后在全部应用面板、Dock 与桌面对用户隐藏）；
 * - 配置默认桌面图标（开启/关闭后同步保存，其他用户登录时桌面自动新增/移除对应图标）。
 */
export const AppManagementTab: React.FC = () => {
  const { t } = useTranslation(['settings', 'workbench', 'plugin_manager']);
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const activeMode = useWorkspaceAuthStore((s) => s.activeMode);

  const hiddenAppIds = useWorkbenchAppConfigStore((s) => s.hiddenAppIds);
  const defaultDesktopAppIds = useWorkbenchAppConfigStore((s) => s.defaultDesktopAppIds);
  const saving = useWorkbenchAppConfigStore((s) => s.saving);
  const fetchFromServer = useWorkbenchAppConfigStore((s) => s.fetchFromServer);
  const setAppHidden = useWorkbenchAppConfigStore((s) => s.setAppHidden);
  const setDefaultDesktopIcon = useWorkbenchAppConfigStore((s) => s.setDefaultDesktopIcon);
  const resetToDefaults = useWorkbenchAppConfigStore((s) => s.resetToDefaults);

  const [registryVersion, setRegistryVersion] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<AppFilterMode>('all');

  useEffect(() => appRegistry.subscribe(() => setRegistryVersion((v) => v + 1)), []);

  useEffect(() => {
    void fetchFromServer();
  }, [fetchFromServer, principal?.userId]);

  const canManage =
    !principal ||
    ((principal.scopes.includes('admin:org:manage') ||
      principal.scopes.includes('admin:user:manage') ||
      principal.scopes.includes('ai:quota:manage')) &&
      activeMode !== 'teacher' &&
      activeMode !== 'student');

  const hiddenSet = useMemo(() => new Set(hiddenAppIds), [hiddenAppIds]);
  const desktopSet = useMemo(() => new Set(defaultDesktopAppIds), [defaultDesktopAppIds]);

  const allApps = useMemo(() => {
    void registryVersion;
    return appRegistry
      .list()
      .filter((app) => app.showInLauncher !== false)
      .map((app) => ({
        typeId: app.typeId,
        name: t(app.nameKey, { defaultValue: app.typeId }),
        icon: app.icon,
        isProtected: PROTECTED_APP_IDS.has(app.typeId),
        isHidden: !PROTECTED_APP_IDS.has(app.typeId) && hiddenSet.has(app.typeId),
        isDefaultDesktop: desktopSet.has(app.typeId),
      }));
  }, [registryVersion, t, hiddenSet, desktopSet]);

  const filteredApps = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allApps.filter((app) => {
      if (filterMode === 'visible' && app.isHidden) return false;
      if (filterMode === 'hidden' && !app.isHidden) return false;
      if (filterMode === 'desktop' && !app.isDefaultDesktop) return false;
      if (!q) return true;
      return app.name.toLowerCase().includes(q) || app.typeId.toLowerCase().includes(q);
    });
  }, [allApps, filterMode, searchQuery]);

  const stats = useMemo(() => {
    const hiddenCount = allApps.filter((a) => a.isHidden).length;
    const desktopCount = allApps.filter((a) => a.isDefaultDesktop).length;
    return {
      total: allApps.length,
      visible: allApps.length - hiddenCount,
      hidden: hiddenCount,
      desktop: desktopCount,
    };
  }, [allApps]);

  const handleToggleHidden = async (typeId: string, hidden: boolean) => {
    try {
      await setAppHidden(typeId, hidden);
    } catch (err) {
      showGlobalNotification(
        'error',
        err instanceof Error ? err.message : t('settings:app_management.save_failed'),
      );
    }
  };

  const handleToggleDesktop = async (typeId: string, enabled: boolean) => {
    try {
      await setDefaultDesktopIcon(typeId, enabled);
    } catch (err) {
      showGlobalNotification(
        'error',
        err instanceof Error ? err.message : t('settings:app_management.save_failed'),
      );
    }
  };

  const handleReset = async () => {
    try {
      await resetToDefaults();
      showGlobalNotification('success', t('settings:app_management.reset_success'));
    } catch (err) {
      showGlobalNotification(
        'error',
        err instanceof Error ? err.message : t('settings:app_management.save_failed'),
      );
    }
  };

  if (!canManage) {
    return (
      <div className="space-y-4 pb-10 text-left ui-fade-in-slow">
        <SettingsGroup
          title={t('settings:app_management.title')}
          description={t('settings:app_management.admin_only_desc')}
        >
          <div className="flex items-center gap-3 px-4 py-6 text-sm text-muted-foreground">
            <ShieldCheck size={20} className="shrink-0 text-muted-foreground" />
            <span>{t('settings:app_management.admin_only_hint')}</span>
          </div>
        </SettingsGroup>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-10 text-left ui-fade-in-slow" data-testid="settings-app-management-tab">
      <SettingsGroup
        title={t('settings:app_management.title')}
        description={t('settings:app_management.description')}
        actions={(
          <DsButton
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => void handleReset()}
            className="h-8 gap-1.5 px-2.5 text-xs"
            data-testid="app-management-reset-btn"
          >
            <ArrowCounterClockwise size={14} />
            {t('settings:app_management.reset_defaults')}
          </DsButton>
        )}
      >
        {/* 顶部搜索与筛选栏 */}
        <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-xs">
            <MagnifyingGlass
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('settings:app_management.search_placeholder')}
              className="h-8 pl-8 pr-7 text-xs"
              data-testid="app-management-search"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                aria-label={t('settings:sidebar.clear_search')}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                { id: 'all', label: t('settings:app_management.filter_all', { count: stats.total }) },
                { id: 'visible', label: t('settings:app_management.filter_visible', { count: stats.visible }) },
                { id: 'hidden', label: t('settings:app_management.filter_hidden', { count: stats.hidden }) },
                { id: 'desktop', label: t('settings:app_management.filter_desktop', { count: stats.desktop }) },
              ] as const
            ).map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilterMode(chip.id)}
                className={cn(
                  'rounded-full px-2.5 py-1 transition-colors',
                  filterMode === chip.id
                    ? 'bg-primary text-primary-foreground font-medium'
                    : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* 列头说明 */}
        <div className="hidden items-center justify-between bg-muted/25 px-4 py-2 text-xs font-medium text-muted-foreground sm:flex">
          <span>{t('settings:app_management.col_app')}</span>
          <div className="flex items-center gap-6">
            <span className="w-28 text-right">{t('settings:app_management.col_desktop_icon')}</span>
            <span className="w-24 text-right">{t('settings:app_management.col_hide_app')}</span>
          </div>
        </div>

        {/* 应用清单 */}
        {filteredApps.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground">
            {t('settings:app_management.empty_results')}
          </div>
        ) : (
          filteredApps.map((app) => (
            <div
              key={app.typeId}
              data-testid={`app-management-row-${app.typeId}`}
              className={cn(
                'flex flex-col gap-3 px-4 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between',
                app.isHidden && 'bg-muted/15',
              )}
            >
              <div className="flex min-w-0 items-center gap-3">
                <div
                  className={cn(
                    'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted/40 ring-1 ring-border/50 [&>img]:h-7 [&>img]:w-7 [&>svg]:h-6 [&>svg]:w-6',
                    app.isHidden && 'opacity-50 grayscale',
                  )}
                >
                  {app.icon}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        'truncate text-sm font-medium text-foreground',
                        app.isHidden && 'text-muted-foreground line-through',
                      )}
                    >
                      {app.name}
                    </span>
                    {app.isProtected ? (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {t('settings:app_management.badge_core')}
                      </span>
                    ) : null}
                    {app.isHidden ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        <EyeSlash size={11} />
                        {t('settings:app_management.badge_hidden')}
                      </span>
                    ) : null}
                    {app.isDefaultDesktop ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[10px] font-medium text-primary">
                        <Desktop size={11} />
                        {t('settings:app_management.badge_desktop')}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/75">
                    {app.typeId}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center justify-end gap-6">
                <label className="flex w-28 cursor-pointer items-center justify-end gap-2 text-xs text-muted-foreground">
                  <span className="sm:hidden">{t('settings:app_management.col_desktop_icon')}</span>
                  <Switch
                    size="sm"
                    checked={app.isDefaultDesktop}
                    disabled={saving}
                    aria-label={`${app.name} - ${t('settings:app_management.col_desktop_icon')}`}
                    data-testid={`app-desktop-switch-${app.typeId}`}
                    onCheckedChange={(checked) => void handleToggleDesktop(app.typeId, checked)}
                  />
                </label>

                <label
                  className={cn(
                    'flex w-24 items-center justify-end gap-2 text-xs text-muted-foreground',
                    app.isProtected ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                  )}
                  title={app.isProtected ? t('settings:app_management.core_cannot_hide') : undefined}
                >
                  <span className="sm:hidden">{t('settings:app_management.col_hide_app')}</span>
                  <Switch
                    size="sm"
                    checked={app.isHidden}
                    disabled={saving || app.isProtected}
                    aria-label={`${app.name} - ${t('settings:app_management.col_hide_app')}`}
                    data-testid={`app-hide-switch-${app.typeId}`}
                    onCheckedChange={(checked) => void handleToggleHidden(app.typeId, checked)}
                  />
                </label>
              </div>
            </div>
          ))
        )}
      </SettingsGroup>

      <div className="flex items-start gap-2 rounded-xl border border-border/60 bg-muted/25 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        <ShieldCheck size={16} className="mt-0.5 shrink-0 text-primary" />
        <span>{t('settings:app_management.sync_notice')}</span>
      </div>
    </div>
  );
};

export default AppManagementTab;
