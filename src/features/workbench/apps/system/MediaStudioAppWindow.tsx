/**
 * 音视频应用窗口（学习桌面）：薄包装经典壳同一个 MediaStudioApp（库页 / 学习页）。
 * 播放与引用跳转跟随窗口可见性（isVisible）而非焦点：边看视频边在别的窗口记笔记是常态。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppWindowProps } from '../../core/types';
import { WbSysFade } from './SystemWindowShared';
import { useWbSysSize } from './useWbSysSize';
import { MediaStudioApp } from '@/features/media-studio/MediaStudioApp';
import { useWorkspaceAuthStore } from '@/features/workspace-auth/authStore';
import { ResourceShareDialog } from '@/features/workspace-teaching/ResourceShareDialog';
import {
  SharedCategoryTabs,
  SharedResourceListPanel,
  type ResourceCategoryKey,
} from '@/features/workspace-teaching/SharedCategoryTabs';

const MediaStudioAppWindow: React.FC<AppWindowProps> = ({
  launchPayload,
  isVisible,
  onTitleChange,
}) => {
  const { t } = useTranslation('workbench');
  const { ref } = useWbSysSize();
  const appName = t('workbench:apps.media');
  const principal = useWorkspaceAuthStore((s) => s.principal);
  const [resourceCategory, setResourceCategory] = useState<ResourceCategoryKey>('mine');
  const [currentTitle, setCurrentTitle] = useState<string>('');
  const [shareOpen, setShareOpen] = useState(false);

  const canShareMedia = useMemo(() => {
    if (!principal) return false;
    return principal.scopes.some(
      (s) =>
        s === 'resource:share:class' ||
        s === 'resource:share:subject_grade' ||
        s === 'resource:share:school' ||
        s === 'resource:share:teacher',
    );
  }, [principal]);

  useEffect(() => {
    onTitleChange(appName);
  }, [appName, onTitleChange]);

  const handleTitleChange = useCallback((title: string | null) => {
    setCurrentTitle(title ?? '');
    onTitleChange(title ? `${appName} · ${title}` : appName);
  }, [appName, onTitleChange]);

  const payloadResourceId =
    launchPayload && typeof launchPayload === 'object' && 'resourceId' in launchPayload && typeof (launchPayload as { resourceId?: unknown }).resourceId === 'string'
      ? (launchPayload as { resourceId: string }).resourceId
      : '';
  const activeMediaId = payloadResourceId || (currentTitle ? `media:${currentTitle}` : 'media:library');

  return (
    <div
      ref={ref}
      className="relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-background"
      data-wb-sys-app="media"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3 py-1.5">
        <SharedCategoryTabs resourceType="media" value={resourceCategory} onChange={setResourceCategory} />
        {canShareMedia && (
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
          >
            共享当前音视频
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {resourceCategory !== 'mine' ? (
          <div className="h-full overflow-y-auto p-4">
            <SharedResourceListPanel resourceType="media" category={resourceCategory} />
          </div>
        ) : (
          <WbSysFade>
            <MediaStudioApp
              embedded
              isActive={isVisible}
              launchPayload={launchPayload}
              onTitleChange={handleTitleChange}
            />
          </WbSysFade>
        )}
      </div>
      <ResourceShareDialog
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        resourceType="media"
        resourceId={activeMediaId}
        resourceTitle={currentTitle || '音视频讲义'}
      />
    </div>
  );
};

export default MediaStudioAppWindow;
