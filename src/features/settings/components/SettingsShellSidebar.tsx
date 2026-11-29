import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingsSidebar } from './SettingsSidebar';
import { useSlot } from '@/ui-kernel/react';
import type { SettingsSection } from '@/ui-kernel/contracts/settings';
import { settingsNavigation } from '@/ui-plugins/official/settings/navigation';
import { isMobilePlatform } from '@/utils/platform';
import { useSettingsShellStore } from '@/stores/settingsShellStore';
import { mergeDataGovernanceSearchEntries } from './useSettingsNavigation';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';

interface SettingsShellSidebarProps {
  isSmallScreen: boolean;
  globalLeftPanelCollapsed: boolean;
  setSidebarOpen?: (open: boolean) => void;
  onBack?: () => void;
}

export const SettingsShellSidebar: React.FC<SettingsShellSidebarProps> = ({
  isSmallScreen,
  globalLeftPanelCollapsed,
  setSidebarOpen,
  onBack,
}) => {
  const [sidebarSearchQuery, setSidebarSearchQuery] = useState('');
  const [sidebarSearchFocused, setSidebarSearchFocused] = useState(false);
  const [internalSidebarOpen, setInternalSidebarOpen] = useState(false);
  const { t } = useTranslation(['settings', 'common', 'data', 'workbench', 'sync', 'cloudStorage']);
  const entries = useSlot<SettingsSection>('settings.sections');
  const isMobile = isMobilePlatform();
  const principal = useWorkspaceAuthStore((state) => state.principal);
  const activeMode = useWorkspaceAuthStore((state) => state.activeMode);
  const { sidebarNavItems, sidebarCategories, settingsSearchIndex } = useMemo(() => {
    const nav = settingsNavigation(entries, t, { isMobile });
    const hasDataGovernance = nav.sidebarNavItems.some((item) => item.value === 'data-governance');
    return {
      ...nav,
      settingsSearchIndex: hasDataGovernance
        ? mergeDataGovernanceSearchEntries(nav.settingsSearchIndex, t)
        : nav.settingsSearchIndex,
    };
  }, [entries, t, isMobile, principal, activeMode]);
  const activeTab = useSettingsShellStore((state) => state.activeTab);
  const requestTabChange = useSettingsShellStore((state) => state.requestTabChange);

  return (
    <SettingsSidebar
      isSmallScreen={isSmallScreen}
      globalLeftPanelCollapsed={globalLeftPanelCollapsed}
      desktopMode="slot"
      sidebarSearchQuery={sidebarSearchQuery}
      setSidebarSearchQuery={setSidebarSearchQuery}
      sidebarSearchFocused={sidebarSearchFocused}
      setSidebarSearchFocused={setSidebarSearchFocused}
      settingsSearchIndex={settingsSearchIndex}
      sidebarNavItems={sidebarNavItems}
      sidebarCategories={sidebarCategories}
      activeTab={activeTab}
      setActiveTab={requestTabChange}
      setSidebarOpen={setSidebarOpen ?? setInternalSidebarOpen}
      onBack={onBack}
    />
  );
};
