/**
 * 闪卡应用窗口（M3 薄包装）
 *
 * 对标 TaskDashboardAppWindow：WbSys 骨架 + 淡入 + launchPayload 透传。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MobileHeaderActiveViewSync,
  MobileHeaderNavProvider,
  MobileHeaderProvider,
} from '@/components/layout/MobileHeaderContext';
import type { AppWindowProps } from '../../core/types';
import { WbSysFade } from './SystemWindowShared';
import { useWbSysSize } from './useWbSysSize';
import { FlashcardsApp } from '@/features/flashcards/FlashcardsApp';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import { ResourceShareDialog } from '@/features/workspace-teaching/ResourceShareDialog';
import {
  SharedCategoryTabs,
  SharedResourceListPanel,
  type ResourceCategoryKey,
} from '@/features/workspace-teaching/SharedCategoryTabs';
import '@/features/flashcards/flashcards.css';
import '@/features/flashcards/flashcards-dashboard.css';

const FlashcardsAppWindow: React.FC<AppWindowProps> = ({
  launchPayload,
  isActive,
  onTitleChange,
}) => {
  const { t } = useTranslation('workbench');
  const { ref } = useWbSysSize();
  const appTitle = t('workbench:apps.flashcards');
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const [resourceCategory, setResourceCategory] = useState<ResourceCategoryKey>('mine');
  const [shareOpen, setShareOpen] = useState(false);

  const canShareDeck = useMemo(() => {
    if (!principal) return false;
    return principal.scopes.some(
      (s) =>
        s === 'resource:share:class' ||
        s === 'resource:share:subject_grade' ||
        s === 'resource:share:school' ||
        s === 'resource:share:teacher',
    );
  }, [principal]);

  const mobileHeaderNav = useMemo(
    () => ({ fallbackTitle: appTitle }),
    [appTitle],
  );

  useEffect(() => {
    onTitleChange(appTitle);
  }, [onTitleChange, appTitle]);

  const payloadDeckId =
    launchPayload && typeof launchPayload === 'object' && 'deckId' in launchPayload && typeof (launchPayload as { deckId?: unknown }).deckId === 'string'
      ? (launchPayload as { deckId: string }).deckId
      : '';
  const activeDeckId = payloadDeckId || 'deck:default';

  return (
    <div
      ref={ref}
      className="wb-fc-host relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-background"
      data-wb-sys-app="flashcards"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3 py-1.5">
        <SharedCategoryTabs resourceType="deck" value={resourceCategory} onChange={setResourceCategory} />
        {canShareDeck && (
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
          >
            共享卡组
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {resourceCategory !== 'mine' ? (
          <div className="h-full overflow-y-auto p-4">
            <SharedResourceListPanel resourceType="deck" category={resourceCategory} />
          </div>
        ) : (
          <WbSysFade>
            {/* 窗口内隔离 MobileHeaderContext：避免 360px 工作台模式下继承外层 chat-v2 顶栏标题与按钮 */}
            <MobileHeaderProvider>
              <MobileHeaderActiveViewSync activeView="flashcards" />
              <MobileHeaderNavProvider value={mobileHeaderNav}>
                <FlashcardsApp launchPayload={launchPayload} isActive={isActive} embedded />
              </MobileHeaderNavProvider>
            </MobileHeaderProvider>
          </WbSysFade>
        )}
      </div>
      <ResourceShareDialog
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        resourceType="deck"
        resourceId={activeDeckId}
        resourceTitle="闪卡记忆卡组"
      />
    </div>
  );
};

export default FlashcardsAppWindow;
