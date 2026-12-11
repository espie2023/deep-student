/**
 * 注册管理员专属「应用设置」分类（settings.sections 扩展点）。
 *
 * 通过 `settingsFeatureContributions` 挂载到 `dstu.ui.settings`，
 * 既不破坏设置官方插件的既有 17 项 golden 快照，又在主应用启动时自动生效。
 */
import React from 'react';
import { AppWindow } from '@phosphor-icons/react';
import type { Context } from '@deepseek-ai/cordis';
import type { SettingsSectionRegistration } from '@/ui-kernel/contracts/settings';
import { settingsFeatureContributions } from '@/ui-plugins/official/settings';

const LazyAppManagementTab = React.lazy(() =>
  import('@/features/settings/components/AppManagementTab').then((module) => ({
    default: module.AppManagementTab,
  })),
);

export const APP_MANAGEMENT_SECTION_ID = 'app-management';

export function createAppManagementSection(): SettingsSectionRegistration {
  return {
    id: APP_MANAGEMENT_SECTION_ID,
    group: 'apps',
    order: 145,
    titleKey: 'settings:tabs.app_management',
    placement: 'main',
    component: function AppManagementSettingsSection() {
      return <LazyAppManagementTab />;
    },
    navigation: {
      order: 65,
      legacyGroup: 1,
      icon: AppWindow,
      mobileDescriptionKey: 'settings:mobile_descriptions.app_management',
      mobileAccent: 'var(--settings-nav-accent-blue)',
      category: {
        id: 'apps',
        titleKey: 'settings:categories.apps',
        icon: AppWindow,
        order: 25,
      },
      categoryOrder: 10,
    },
    searchDetails: [
      {
        order: 10,
        labelKey: 'settings:app_management.title',
        keywords: [
          'app',
          'apps',
          '应用设置',
          '应用管理',
          '屏蔽应用',
          '默认桌面图标',
          '桌面图标',
          'desktop icon',
          'hide app',
        ],
      },
    ],
  };
}

export function mountAppManagementSettings(ctx: Context): void {
  ctx.ui.settings.register(createAppManagementSection());
}

settingsFeatureContributions.announce(mountAppManagementSettings);
