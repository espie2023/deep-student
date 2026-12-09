/**
 * Native Workbench App registration for Handout Studio (讲义管理).
 */
import React from 'react';
import { BookOpenText } from '@phosphor-icons/react';
import { contributeWorkbenchApp } from '../../core/appContributions';
import { workbenchBus } from '../../core/workbenchBus';
import type { AppDefinition } from '../../core/types';

export const HANDOUT_STUDIO_TYPE_ID = 'handout-studio';

const handoutStudioAppDefinition: AppDefinition = {
  typeId: HANDOUT_STUDIO_TYPE_ID,
  nameKey: 'workbench:apps.handoutStudio',
  icon: <BookOpenText className="h-7 w-7 text-primary" weight="duotone" />,
  instanceMode: 'single',
  memoryWeight: 2,
  defaultFrame: { w: 1180, h: 760 },
  minSize: { w: 720, h: 500 },
  render: React.lazy(() => import('./HandoutStudioAppWindow')),
};

let registered = false;

export function registerHandoutWorkbenchApp(): void {
  if (registered) return;
  registered = true;
  contributeWorkbenchApp(handoutStudioAppDefinition);
  if (typeof window !== 'undefined') {
    window.addEventListener('ds-open-handout-studio', (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      void workbenchBus.launch({
        typeId: HANDOUT_STUDIO_TYPE_ID,
        payload: detail,
        reason: 'api',
      });
    });
  }
}

registerHandoutWorkbenchApp();
