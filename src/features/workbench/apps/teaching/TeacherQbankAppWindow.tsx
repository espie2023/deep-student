import React from 'react';
import type { AppWindowProps } from '../../core/types';
import { TeacherWorkbench } from '@/features/workspace-teaching';

export default function TeacherQbankAppWindow({ launchPayload }: AppWindowProps) {
  return <TeacherWorkbench launchPayload={launchPayload} />;
}
